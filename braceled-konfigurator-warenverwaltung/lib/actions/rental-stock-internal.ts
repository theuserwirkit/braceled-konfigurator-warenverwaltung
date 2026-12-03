import 'server-only'

import { getDb, type SqlRow, type TxQuery } from '@/lib/db'
import { asIsoString } from '@/lib/utils/date'
import { getFlexRentalWindow, type LogisticsConfig } from '@/lib/konfigurator/logistics-timeline'
import { bufferedRentalPeriod, peakRentalQuantity, stockPositionKey, summarizeRentalReturns, type RentalWindow } from '@/lib/rental-stock'

const quoteJoin = `
  LEFT JOIN LATERAL (
    SELECT config_json FROM quote_requests WHERE booking_id = b.id ORDER BY id LIMIT 1
  ) q ON b.booking_type = 'MIETE_AUSGABE' OR (bi.base_id IS NOT NULL AND b.booking_type = 'VERKAUF')`
const movementMode = `CASE WHEN bi.base_id IS NOT NULL THEN
  COALESCE(bi.movement_mode, CASE WHEN bi.base_id IS NOT NULL AND q.config_json IS NOT NULL THEN
    CASE WHEN LOWER(q.config_json->>'station') IS DISTINCT FROM 'pro'
      AND LOWER(COALESCE(NULLIF(q.config_json->>'stationModus', ''), q.config_json->>'modus')) = 'kauf'
      THEN 'kauf' ELSE 'miete' END END,
    CASE WHEN b.booking_type = 'VERKAUF' THEN 'kauf' ELSE 'miete' END)
  ELSE CASE WHEN b.booking_type = 'VERKAUF' THEN 'kauf' ELSE 'miete' END END`
const positionQuantity = `CASE WHEN bi.base_id IS NULL THEN bi.anzahl
  ELSE COALESCE(NULLIF(bi.anzahl_basen, 0), bi.anzahl) END`

function bookingBuffer(rows: SqlRow[]) {
  const values = new Map(rows.map(({ key, value }) => [key, Number(value)]))
  const departure = values.get('departure_buffer_days')
  const arrival = values.get('return_buffer_days')
  return {
    departureBufferDays: departure != null && Number.isSafeInteger(departure) && departure >= 0 ? departure : 6,
    returnBufferDays: arrival != null && Number.isSafeInteger(arrival) && arrival >= 0 ? arrival : 5,
  }
}

export async function readBookingBuffer(query: TxQuery = getDb().query) {
  return bookingBuffer(await query("SELECT key, value FROM system_settings WHERE key IN ('departure_buffer_days', 'return_buffer_days')"))
}

function position(row: SqlRow) {
  return {
    groupId: row.group_id == null ? null : Number(row.group_id),
    batchId: row.batch_id == null ? null : Number(row.batch_id),
    baseId: row.base_id == null ? null : Number(row.base_id),
  }
}

const rentalFields = `
  b.id AS booking_id, bi.id AS item_id, b.status,
  CASE WHEN b.booking_type = 'VERKAUF' THEN NULLIF(q.config_json->>'von', '') END AS event_start,
  CASE WHEN b.booking_type = 'VERKAUF' THEN NULLIF(q.config_json->>'bis', '') END AS event_end,
  b.datum_ausgabe AS departure, b.datum_rueckgabe_geplant AS planned_return,
  q.config_json->>'von' AS quote_event_start, q.config_json->>'bis' AS quote_event_end,
  q.config_json->>'lieferpaket' AS delivery_package, q.config_json->>'lieferzeit' AS delivery_speed,
  q.config_json->>'lieferart' AS delivery_type, q.config_json->'flexRueckgabe' AS flex_return,
  q.config_json->'flex' AS legacy_flex,
  bi.group_id, bi.batch_id, bi.base_id, ${positionQuantity} AS quantity`
const returnFields = `
  b.id AS return_booking_id, b.reference_rental_id AS booking_id,
  COALESCE(b.datum_rueckgabe_ist, b.created_at) AS returned_at,
  bi.id AS return_item_id, bi.reference_rental_item_id, bi.group_id, bi.batch_id, bi.base_id,
  ${positionQuantity} AS quantity, bi.anzahl_fehlt`

async function readRentals(query: TxQuery, filter: string, ids: number[]) {
  return query(`
    SELECT ${rentalFields}
    FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
    ${quoteJoin}
    WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND (${movementMode}) = 'miete'
      AND b.status IS DISTINCT FROM 'STORNIERT' AND (${filter}) AND (${positionQuantity}) > 0
  `, [ids])
}

async function summarizeRows(query: TxQuery, items: SqlRow[]) {
  if (!items.length) return summarizeRentalReturns([], [])
  const rows = await query(`
    SELECT ${returnFields}
    FROM bookings b JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.booking_type = 'MIETE_RUECKGABE' AND b.status IS DISTINCT FROM 'STORNIERT'
      AND b.reference_rental_id = ANY($1::int[])
    ORDER BY COALESCE(b.datum_rueckgabe_ist, b.created_at), b.id, bi.id
  `, [[...new Set(items.map((item) => Number(item.booking_id)))]])
  return summarizeMovements(items, rows)
}

function summarizeMovements(items: SqlRow[], returns: SqlRow[]) {
  return summarizeRentalReturns(items.map((item) => ({
    ...position(item), itemId: Number(item.item_id), bookingId: Number(item.booking_id), quantity: Number(item.quantity),
  })), returns.map((row) => ({
    ...position(row), bookingId: Number(row.booking_id), returnBookingId: Number(row.return_booking_id),
    rentalItemId: row.reference_rental_item_id == null ? null : Number(row.reference_rental_item_id),
    quantity: Number(row.quantity), damaged: Number(row.anzahl_fehlt ?? 0), returnedAt: asIsoString(row.returned_at),
  })))
}

export async function readRentalReturnProgress(bookingIds: number[], query = getDb().query) {
  if (!bookingIds.length) return summarizeRentalReturns([], [])
  return summarizeRows(query, await readRentals(query, 'b.id = ANY($1::int[])', bookingIds))
}

type AvailabilityResource = { groupIds: number[] } | { baseIds: number[] }

type AvailabilityOptions = {
  excludeBookingId?: number
  query?: TxQuery
  permanent?: boolean
  minimumWindow?: RentalWindow
}

type StockRecord = ReturnType<typeof position> & {
  received: number
  sold: number
  ownSold: number
  damaged: number
  saleHolds: number
}

function availabilityReader(
  buffer: ReturnType<typeof bookingBuffer>,
  stockRows: SqlRow[],
  resources: SqlRow[],
  items: SqlRow[],
  progress: ReturnType<typeof summarizeMovements>,
  excludeBookingId?: number,
) {
  const byPosition = new Map<string, StockRecord>()
  for (const row of resources) {
    const resource = position(row)
    byPosition.set(stockPositionKey(resource), {
      ...resource, received: resource.baseId == null ? 0 : 1, sold: 0, ownSold: 0, damaged: 0, saleHolds: 0,
    })
  }
  for (const row of stockRows) {
    const resource = position(row)
    byPosition.set(stockPositionKey(resource), {
      ...resource, received: row.received == null ? (resource.baseId == null ? 0 : 1) : Number(row.received),
      sold: Number(row.sold ?? 0), ownSold: Number(row.own_sold ?? 0),
      damaged: Number(row.damaged ?? 0), saleHolds: Number(row.sale_holds ?? 0),
    })
  }

  const rowsByItem = new Map(items.map((item) => [Number(item.item_id), item]))
  const occupiedByPosition = new Map<string, Array<{ from: Date; to: Date; quantity: number }>>()
  const now = new Date()
  const undatedPeriod = { from: new Date(-8.64e15), to: new Date(8.64e15) }
  const flexWindows = new Map<number, RentalWindow | undefined>()
  for (const [bookingId, summary] of progress) {
    if (bookingId === excludeBookingId) continue
    for (const item of summary.positions) {
      if (!item.open) continue
      const row = rowsByItem.get(item.itemId)!
      const eventStart = row.event_start ?? row.departure
      const eventEnd = row.event_end ?? row.planned_return ?? row.event_start
      if (!flexWindows.has(bookingId)) {
        flexWindows.set(bookingId, getFlexRentalWindow({
          von: row.quote_event_start, bis: row.quote_event_end, lieferpaket: row.delivery_package,
          lieferzeit: row.delivery_speed, lieferart: row.delivery_type,
          flexRueckgabe: typeof row.flex_return === 'boolean' ? row.flex_return : undefined,
          flex: row.legacy_flex === true,
        } as LogisticsConfig))
      }
      const dated = eventStart && bufferedRentalPeriod(new Date(eventStart), eventEnd ? new Date(eventEnd) : null,
        buffer, row.status === 'BESTAETIGT', now, flexWindows.get(bookingId))
      // An undated confirmed legacy issue remains unavailable until returned.
      const period = dated || (row.status === 'BESTAETIGT' ? undatedPeriod : null)
      if (!period) continue
      const key = stockPositionKey(item)
      const periods = occupiedByPosition.get(key) ?? []
      periods.push({ ...period, quantity: item.open })
      occupiedByPosition.set(key, periods)
    }
  }

  return (resource: AvailabilityResource, departure: Date, plannedReturn: Date,
    { permanent = false, minimumWindow }: Pick<AvailabilityOptions, 'permanent' | 'minimumWindow'> = {}) => {
    const window = bufferedRentalPeriod(departure, plannedReturn, permanent
      ? { departureBufferDays: 0, returnBufferDays: 0 } : buffer, false, now, permanent ? undefined : minimumWindow)
    if (!window) return []
    const ids = new Set('groupIds' in resource ? resource.groupIds : resource.baseIds)
    return [...byPosition].flatMap(([key, { received, sold, ownSold, damaged, saleHolds, ...entry }]) => {
      const included = 'groupIds' in resource
        ? entry.baseId == null && entry.groupId != null && ids.has(entry.groupId)
        : entry.baseId != null && ids.has(entry.baseId)
      if (!included) return []
      const confirmedSales = sold - (permanent ? ownSold : 0)
      const total = Math.max(0, received - confirmedSales - damaged)
      const occupied = peakRentalQuantity(occupiedByPosition.get(key) ?? [], window.from, window.to)
      return [{
        ...entry, gesamtsumme: total, inVermietung: occupied, verfuegbar: Math.max(0, total - occupied - saleHolds),
        verkauft: confirmedSales, defekt: damaged, reserviertVerkauf: saleHolds,
      }]
    })
  }
}

export async function readRentalAvailability(
  resource: AvailabilityResource,
  departure: Date,
  plannedReturn: Date,
  { excludeBookingId, query = getDb().query, permanent = false, minimumWindow }: AvailabilityOptions = {},
) {
  const bands = 'groupIds' in resource
  const ids = [...new Set(bands ? resource.groupIds : resource.baseIds)]
  if (!ids.length) return []
  const filter = bands ? 'bi.group_id = ANY($1::int[]) AND bi.base_id IS NULL' : 'bi.base_id = ANY($1::int[])'
  const [buffer, items, stockRows, resources] = await Promise.all([
    readBookingBuffer(query),
    readRentals(query, filter, ids),
    query(`
      SELECT bi.group_id, bi.batch_id, bi.base_id,
        SUM(${positionQuantity}) FILTER (WHERE b.booking_type = 'ZUGANG') AS received,
        SUM(${positionQuantity}) FILTER (WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF')
          AND (${movementMode}) = 'kauf' AND b.status IS DISTINCT FROM 'ANFRAGE'
          AND b.id IS DISTINCT FROM $2::int) AS sold,
        SUM(${positionQuantity}) FILTER (WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF')
          AND (${movementMode}) = 'kauf' AND b.status = 'ANFRAGE'
          AND b.id IS DISTINCT FROM $3::int) AS sale_holds,
        SUM(bi.anzahl_fehlt) FILTER (WHERE b.booking_type = 'MIETE_RUECKGABE') AS damaged
      FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
      ${quoteJoin}
      WHERE ${filter} AND b.status IS DISTINCT FROM 'STORNIERT'
      GROUP BY bi.group_id, bi.batch_id, bi.base_id
    `, [ids, permanent ? (excludeBookingId ?? null) : null, excludeBookingId ?? null]),
    bands ? query(`
      SELECT DISTINCT s.group_id, il.batch_id, NULL::int AS base_id
      FROM inventory_lots il JOIN skus s ON s.id = il.sku_id WHERE s.group_id = ANY($1::int[])
    `, [ids]) : query(`
      SELECT id AS base_id, NULL::int AS group_id, NULL::int AS batch_id
      FROM bases WHERE id = ANY($1::int[])
    `, [ids]),
  ])
  const progress = await summarizeRows(query, items)
  return availabilityReader(buffer, stockRows, resources, items, progress, excludeBookingId)(
    resource, departure, plannedReturn, { permanent, minimumWindow },
  )
}

export type RentalAvailabilitySnapshot = {
  balances: ReturnType<typeof availabilityReader>
}

/** All resources for a preview share one PostgreSQL statement snapshot. */
export async function readRentalAvailabilitySnapshot(
  { groupIds = [], baseIds = [] }: { groupIds?: number[]; baseIds?: number[] },
  { excludeBookingId, query }: Pick<AvailabilityOptions, 'excludeBookingId' | 'query'> = {},
): Promise<RentalAvailabilitySnapshot> {
  const groupKeys = [...new Set(groupIds)]
  const baseKeys = [...new Set(baseIds)]
  if (!groupKeys.length && !baseKeys.length) return { balances: () => [] }

  const [snapshot] = await (query ?? getDb().query)(`
    WITH positions AS (
      SELECT ${rentalFields}, b.booking_type, ${movementMode} AS mode, bi.anzahl_fehlt
      FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
      ${quoteJoin}
      WHERE b.status IS DISTINCT FROM 'STORNIERT'
        AND ((bi.base_id IS NULL AND bi.group_id = ANY($1::int[])) OR bi.base_id = ANY($2::int[]))
    ), rentals AS (
      SELECT * FROM positions
      WHERE booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND mode = 'miete' AND quantity > 0
    ), returns AS (
      SELECT ${returnFields}
      FROM bookings b JOIN booking_items bi ON bi.booking_id = b.id
      WHERE b.booking_type = 'MIETE_RUECKGABE' AND b.status IS DISTINCT FROM 'STORNIERT'
        AND b.reference_rental_id IN (SELECT booking_id FROM rentals)
    ), stock AS (
      SELECT group_id, batch_id, base_id,
        SUM(quantity) FILTER (WHERE booking_type = 'ZUGANG') AS received,
        SUM(quantity) FILTER (WHERE booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND mode = 'kauf'
          AND status IS DISTINCT FROM 'ANFRAGE') AS sold,
        SUM(quantity) FILTER (WHERE booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND mode = 'kauf'
          AND status IS DISTINCT FROM 'ANFRAGE' AND booking_id = $3::int) AS own_sold,
        SUM(quantity) FILTER (WHERE booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND mode = 'kauf'
          AND status = 'ANFRAGE' AND booking_id IS DISTINCT FROM $3::int) AS sale_holds,
        SUM(anzahl_fehlt) FILTER (WHERE booking_type = 'MIETE_RUECKGABE') AS damaged
      FROM positions GROUP BY group_id, batch_id, base_id
    ), resources AS (
      SELECT DISTINCT s.group_id, il.batch_id, NULL::int AS base_id
      FROM inventory_lots il JOIN skus s ON s.id = il.sku_id WHERE s.group_id = ANY($1::int[])
      UNION ALL
      SELECT NULL::int AS group_id, NULL::int AS batch_id, id AS base_id FROM bases WHERE id = ANY($2::int[])
    ), buffers AS (
      SELECT key, value FROM system_settings WHERE key IN ('departure_buffer_days', 'return_buffer_days')
    )
    SELECT
      COALESCE((SELECT jsonb_agg(row) FROM buffers row), '[]'::jsonb) AS buffers,
      COALESCE((SELECT jsonb_agg(row) FROM stock row), '[]'::jsonb) AS stock,
      COALESCE((SELECT jsonb_agg(row) FROM resources row), '[]'::jsonb) AS resources,
      COALESCE((SELECT jsonb_agg(row) FROM rentals row), '[]'::jsonb) AS rentals,
      COALESCE((SELECT jsonb_agg(row ORDER BY returned_at, return_booking_id, return_item_id) FROM returns row), '[]'::jsonb) AS returns
  `, [groupKeys, baseKeys, excludeBookingId ?? null])

  const { buffers, stock, resources, rentals, returns } = snapshot
  const progress = summarizeMovements(rentals, returns)
  return { balances: availabilityReader(bookingBuffer(buffers), stock, resources, rentals, progress, excludeBookingId) }
}

export const STOCK_FOREVER = new Date('9999-12-30T00:00:00Z')

export async function readBandBalances(groupIds: number[], options: { batchId?: number; query?: TxQuery; excludeBookingId?: number } = {}) {
  const rows = await readRentalAvailability({ groupIds }, new Date(), STOCK_FOREVER, { ...options, permanent: true })
  return rows.flatMap(({ groupId, batchId, baseId: _baseId, ...row }) =>
    groupId != null && (options.batchId == null || batchId === options.batchId) ? [{ groupId, batchId, ...row }] : [])
}
