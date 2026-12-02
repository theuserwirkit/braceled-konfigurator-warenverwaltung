import 'server-only'

import { getDb, type SqlRow, type TxQuery } from '@/lib/db'
import { asIsoString } from '@/lib/utils/date'
import { bufferedRentalPeriod, peakRentalQuantity, stockPositionKey, summarizeRentalReturns } from '@/lib/rental-stock'

const quoteJoin = `
  LEFT JOIN LATERAL (
    SELECT config_json FROM quote_requests WHERE booking_id = b.id ORDER BY id LIMIT 1
  ) q ON bi.base_id IS NOT NULL AND b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF')`
const movementMode = `CASE WHEN bi.base_id IS NOT NULL THEN
  COALESCE(bi.movement_mode, CASE WHEN q.config_json IS NOT NULL THEN
    CASE WHEN LOWER(q.config_json->>'station') IS DISTINCT FROM 'pro'
      AND LOWER(COALESCE(NULLIF(q.config_json->>'stationModus', ''), q.config_json->>'modus')) = 'kauf'
      THEN 'kauf' ELSE 'miete' END END,
    CASE WHEN b.booking_type = 'VERKAUF' THEN 'kauf' ELSE 'miete' END)
  ELSE CASE WHEN b.booking_type = 'VERKAUF' THEN 'kauf' ELSE 'miete' END END`
const positionQuantity = `CASE WHEN bi.base_id IS NULL THEN bi.anzahl
  ELSE COALESCE(NULLIF(bi.anzahl_basen, 0), bi.anzahl) END`

export async function readBookingBuffer(query: TxQuery = getDb().query) {
  const rows = await query("SELECT key, value FROM system_settings WHERE key IN ('departure_buffer_days', 'return_buffer_days')")
  const values = new Map(rows.map(({ key, value }) => [key, Number(value)]))
  const departure = values.get('departure_buffer_days')
  const arrival = values.get('return_buffer_days')
  return {
    departureBufferDays: departure != null && Number.isSafeInteger(departure) && departure >= 0 ? departure : 6,
    returnBufferDays: arrival != null && Number.isSafeInteger(arrival) && arrival >= 0 ? arrival : 5,
  }
}

function position(row: SqlRow) {
  return {
    groupId: row.group_id == null ? null : Number(row.group_id),
    batchId: row.batch_id == null ? null : Number(row.batch_id),
    baseId: row.base_id == null ? null : Number(row.base_id),
  }
}

async function readRentals(query: TxQuery, filter: string, ids: number[]) {
  return query(`
    SELECT b.id AS booking_id, bi.id AS item_id, b.status,
      CASE WHEN b.booking_type = 'VERKAUF' THEN NULLIF(q.config_json->>'von', '') END AS event_start,
      CASE WHEN b.booking_type = 'VERKAUF' THEN NULLIF(q.config_json->>'bis', '') END AS event_end,
      b.datum_ausgabe AS departure, b.datum_rueckgabe_geplant AS planned_return,
      bi.group_id, bi.batch_id, bi.base_id, ${positionQuantity} AS quantity
    FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
    ${quoteJoin}
    WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND (${movementMode}) = 'miete'
      AND b.status IS DISTINCT FROM 'STORNIERT' AND (${filter}) AND (${positionQuantity}) > 0
  `, [ids])
}

async function summarizeRows(query: TxQuery, items: SqlRow[]) {
  if (!items.length) return summarizeRentalReturns([], [])
  const rows = await query(`
    SELECT b.id AS return_booking_id, b.reference_rental_id AS booking_id,
      COALESCE(b.datum_rueckgabe_ist, b.created_at) AS returned_at,
      bi.reference_rental_item_id, bi.group_id, bi.batch_id, bi.base_id,
      ${positionQuantity} AS quantity, bi.anzahl_fehlt
    FROM bookings b JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.booking_type = 'MIETE_RUECKGABE' AND b.status IS DISTINCT FROM 'STORNIERT'
      AND b.reference_rental_id = ANY($1::int[])
    ORDER BY COALESCE(b.datum_rueckgabe_ist, b.created_at), b.id, bi.id
  `, [[...new Set(items.map((item) => Number(item.booking_id)))]])
  return summarizeRentalReturns(items.map((item) => ({
    ...position(item), itemId: Number(item.item_id), bookingId: Number(item.booking_id), quantity: Number(item.quantity),
  })), rows.map((row) => ({
    ...position(row), bookingId: Number(row.booking_id), returnBookingId: Number(row.return_booking_id),
    rentalItemId: row.reference_rental_item_id == null ? null : Number(row.reference_rental_item_id),
    quantity: Number(row.quantity), damaged: Number(row.anzahl_fehlt ?? 0), returnedAt: asIsoString(row.returned_at),
  })))
}

export async function readRentalReturnProgress(bookingIds: number[], query = getDb().query) {
  if (!bookingIds.length) return summarizeRentalReturns([], [])
  return summarizeRows(query, await readRentals(query, 'b.id = ANY($1::int[])', bookingIds))
}

type AvailabilityOptions = {
  excludeBookingId?: number
  query?: TxQuery
  permanent?: boolean
}

export async function readRentalAvailability(
  resource: { groupIds: number[] } | { baseIds: number[] },
  departure: Date,
  plannedReturn: Date,
  { excludeBookingId, query = getDb().query, permanent = false }: AvailabilityOptions = {},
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
  const window = bufferedRentalPeriod(departure, plannedReturn, permanent
    ? { departureBufferDays: 0, returnBufferDays: 0 } : buffer)
  if (!window) return []

  const byPosition = new Map(resources.map((row) => {
    const resource = position(row)
    return [stockPositionKey(resource), { ...resource, total: bands ? 0 : 1, sold: 0, damaged: 0, saleHolds: 0 }]
  }))
  for (const row of stockRows) {
    const resource = position(row)
    const received = row.received == null ? (bands ? 0 : 1) : Number(row.received)
    const sold = Number(row.sold ?? 0)
    const damaged = Number(row.damaged ?? 0)
    const saleHolds = Number(row.sale_holds ?? 0)
    byPosition.set(stockPositionKey(resource), { ...resource, total: Math.max(0, received - sold - damaged), sold, damaged, saleHolds })
  }
  const progress = await summarizeRows(query, items)
  const rowsByItem = new Map(items.map((item) => [Number(item.item_id), item]))
  const occupiedByPosition = new Map<string, Array<{ from: Date; to: Date; quantity: number }>>()
  for (const [bookingId, summary] of progress) {
    if (bookingId === excludeBookingId) continue
    for (const item of summary.positions) {
      if (!item.open) continue
      const row = rowsByItem.get(item.itemId)!
      // An undated confirmed legacy issue remains unavailable until returned.
      const eventStart = row.event_start ?? row.departure
      const eventEnd = row.event_end ?? row.planned_return ?? row.event_start
      const dated = eventStart && bufferedRentalPeriod(new Date(eventStart), eventEnd ? new Date(eventEnd) : null, buffer, row.status === 'BESTAETIGT')
      const period = dated || (row.status === 'BESTAETIGT' ? window : null)
      if (!period) continue
      const key = stockPositionKey(item)
      const periods = occupiedByPosition.get(key) ?? []
      periods.push({ ...period, quantity: item.open })
      occupiedByPosition.set(key, periods)
    }
  }
  return [...byPosition].map(([key, { total, sold, damaged, saleHolds, ...resource }]) => {
    const occupied = peakRentalQuantity(occupiedByPosition.get(key) ?? [], window.from, window.to)
    return { ...resource, gesamtsumme: total, inVermietung: occupied, verfuegbar: Math.max(0, total - occupied - saleHolds), verkauft: sold, defekt: damaged, reserviertVerkauf: saleHolds }
  })
}

export const STOCK_FOREVER = new Date('9999-12-30T00:00:00Z')

export async function readBandBalances(groupIds: number[], options: { batchId?: number; query?: TxQuery; excludeBookingId?: number } = {}) {
  const rows = await readRentalAvailability({ groupIds }, new Date(), STOCK_FOREVER, { ...options, permanent: true })
  return rows.flatMap(({ groupId, batchId, baseId: _baseId, ...row }) =>
    groupId != null && (options.batchId == null || batchId === options.batchId) ? [{ groupId, batchId, ...row }] : [])
}
