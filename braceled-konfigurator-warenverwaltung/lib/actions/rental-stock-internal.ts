import 'server-only'

import { cache } from 'react'
import { getDb, type SqlRow, type TxQuery } from '@/lib/db'
import { readBandBalances } from '@/lib/actions/band-stock-internal'
import { asIsoString } from '@/lib/utils/date'
import {
  bufferedRentalPeriod,
  peakRentalQuantity,
  rentalStockKey,
  summarizeRentalReturns,
  type RentalReturnMovement,
  type RentalStockMovement,
  type RentalStockPosition,
} from '@/lib/rental-stock'

const linkedQuoteJoin = `
  LEFT JOIN LATERAL (SELECT config_json FROM quote_requests WHERE booking_id = b.id ORDER BY id LIMIT 1) q
    ON b.booking_type IN ('VERKAUF', 'MIETE_AUSGABE') AND bi.base_id IS NOT NULL`
const rentedBaseOnSale = `b.booking_type = 'VERKAUF' AND bi.base_id IS NOT NULL
  AND (q.config_json->>'station' = 'pro' OR q.config_json->>'stationModus' = 'miete')`
const purchasedBaseOnRental = `b.booking_type = 'MIETE_AUSGABE' AND bi.base_id IS NOT NULL
  AND q.config_json->>'station' IS DISTINCT FROM 'pro' AND q.config_json->>'stationModus' = 'kauf'`
const isRentalPosition = `((b.booking_type = 'MIETE_AUSGABE' AND NOT COALESCE((${purchasedBaseOnRental}), FALSE))
  OR (${rentedBaseOnSale}))`

export const readBookingBuffer = cache(async () => {
  const rows = await getDb()`SELECT key, value FROM system_settings WHERE key IN ('departure_buffer_days', 'return_buffer_days')`
  const values = new Map(rows.map(({ key, value }) => [key, Number.parseInt(value, 10)]))
  const departure = values.get('departure_buffer_days')
  const arrival = values.get('return_buffer_days')
  return {
    departureBufferDays: departure != null && departure >= 0 ? departure : 6,
    returnBufferDays: arrival != null && arrival >= 0 ? arrival : 5,
  }
})

function mapPosition(row: SqlRow): RentalStockPosition {
  return {
    groupId: row.group_id == null ? null : Number(row.group_id),
    batchId: row.batch_id == null ? null : Number(row.batch_id),
    baseId: row.base_id == null ? null : Number(row.base_id),
  }
}

function mapRentalItem(row: SqlRow): RentalStockMovement {
  return {
    ...mapPosition(row),
    bookingId: Number(row.booking_id),
    quantity: Number((row.base_id == null ? row.anzahl : row.anzahl_basen || row.anzahl) ?? 0),
    damaged: Number(row.anzahl_fehlt ?? 0),
  }
}

async function readRentalItems(query: TxQuery, filter: string, ids: number[]) {
  return query(`
    SELECT b.id AS booking_id, b.status, b.datum_ausgabe, b.datum_rueckgabe_geplant,
      CASE WHEN b.booking_type = 'VERKAUF' THEN q.config_json->>'von' END AS event_start,
      CASE WHEN b.booking_type = 'VERKAUF' THEN q.config_json->>'bis' END AS event_end,
      bi.group_id, bi.batch_id, bi.base_id, bi.anzahl, bi.anzahl_basen
    FROM booking_items bi
    JOIN bookings b ON b.id = bi.booking_id
    ${linkedQuoteJoin}
    WHERE ${isRentalPosition} AND b.status IS DISTINCT FROM 'STORNIERT' AND (${filter})
  `, [ids])
}

async function readReturnItems(query: TxQuery, bookingIds: number[]): Promise<RentalReturnMovement[]> {
  if (!bookingIds.length) return []
  const rows = await query(`
    SELECT b.id AS return_booking_id, b.reference_rental_id AS booking_id,
      COALESCE(b.datum_rueckgabe_ist, b.created_at) AS returned_at,
      bi.group_id, bi.batch_id, bi.base_id, bi.anzahl, bi.anzahl_basen, bi.anzahl_fehlt
    FROM bookings b
    JOIN booking_items bi ON bi.booking_id = b.id
    WHERE b.booking_type = 'MIETE_RUECKGABE' AND b.status IS DISTINCT FROM 'STORNIERT'
      AND b.reference_rental_id = ANY($1::int[])
  `, [bookingIds])
  return rows.map((row) => ({
    ...mapRentalItem(row),
    returnBookingId: Number(row.return_booking_id),
    returnedAt: asIsoString(row.returned_at),
  }))
}

export async function readRentalReturnProgress(bookingIds: number[], query = getDb().query) {
  const ids = [...new Set(bookingIds)]
  if (!ids.length) return summarizeRentalReturns([], [])
  const [items, returns] = await Promise.all([
    readRentalItems(query, 'b.id = ANY($1::int[])', ids),
    readReturnItems(query, ids),
  ])
  return summarizeRentalReturns(items.map(mapRentalItem), returns)
}

type AvailabilityOptions = {
  excludeBookingId?: number
  query?: TxQuery
}

export async function readRentalAvailability(
  resource: { groupIds: number[] } | { baseIds: number[] },
  departure: Date,
  plannedReturn: Date,
  { excludeBookingId, query = getDb().query }: AvailabilityOptions = {},
) {
  const bands = 'groupIds' in resource
  const ids = [...new Set(bands ? resource.groupIds : resource.baseIds)]
  if (!ids.length) return []
  const resourceFilter = bands
    ? 'bi.group_id = ANY($1::int[]) AND bi.batch_id IS NOT NULL'
    : 'bi.base_id = ANY($1::int[])'
  const [buffer, rentalRows, stockRows, resourceRows] = await Promise.all([
    readBookingBuffer(),
    readRentalItems(query, resourceFilter, ids),
    bands ? readBandBalances(ids, { query }).then((rows) => rows.flatMap((row) => row.batchId == null ? [] : [{
      group_id: row.groupId, batch_id: row.batchId, base_id: null, stock: row.gesamtsumme,
    }])) : query(`
      SELECT bi.group_id, bi.batch_id, bi.base_id,
        SUM(CASE WHEN b.booking_type = 'ZUGANG' THEN CASE WHEN bi.base_id IS NULL THEN bi.anzahl ELSE COALESCE(NULLIF(bi.anzahl_basen, 0), bi.anzahl) END ELSE 0 END)::int AS received,
        SUM(CASE WHEN (b.booking_type = 'VERKAUF' AND NOT COALESCE((${rentedBaseOnSale}), FALSE))
          OR (${purchasedBaseOnRental}) THEN CASE WHEN bi.base_id IS NULL THEN bi.anzahl ELSE COALESCE(NULLIF(bi.anzahl_basen, 0), bi.anzahl) END ELSE 0 END)::int AS sold,
        SUM(CASE WHEN b.booking_type = 'MIETE_RUECKGABE' THEN bi.anzahl_fehlt ELSE 0 END)::int AS damaged
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      ${linkedQuoteJoin}
      WHERE ${resourceFilter} AND b.status IS DISTINCT FROM 'STORNIERT'
      GROUP BY bi.group_id, bi.batch_id, bi.base_id
    `, [ids]),
    bands
      ? query(`SELECT DISTINCT s.group_id, il.batch_id, NULL::int AS base_id
          FROM inventory_lots il JOIN skus s ON s.id = il.sku_id
          WHERE s.group_id = ANY($1::int[]) AND il.batch_id IS NOT NULL`, [ids])
      : query(`SELECT id AS base_id, NULL::int AS group_id, NULL::int AS batch_id
          FROM bases WHERE id = ANY($1::int[])`, [ids]),
  ])
  const search = bufferedRentalPeriod(departure, plannedReturn, buffer)
  if (!search) return []
  const stockByKey = new Map<string, RentalStockPosition & { stock: number; sold: number; damaged: number }>()
  for (const row of resourceRows) {
    const position = mapPosition(row)
    stockByKey.set(rentalStockKey(position), { ...position, stock: bands ? 0 : 1, sold: 0, damaged: 0 })
  }
  for (const row of stockRows as SqlRow[]) {
    const position = mapPosition(row)
    const received = Number(row.received) || 1
    const sold = Number(row.sold ?? 0)
    const damaged = Number(row.damaged ?? 0)
    const stock = Math.max(0, bands ? Number(row.stock) : received - sold - damaged)
    stockByKey.set(rentalStockKey(position), { ...position, stock, sold, damaged })
  }

  const rentalItems = rentalRows.map(mapRentalItem)
  const rentalIds = [...new Set(rentalItems.map((item) => item.bookingId))]
  const returns = await readReturnItems(query, rentalIds)
  const progressByRental = summarizeRentalReturns(rentalItems, returns)
  const rowsByRental = new Map(rentalRows.map((row) => [Number(row.booking_id), row]))
  const occupiedByKey = new Map<string, Array<{ from: Date; to: Date; quantity: number }>>()
  for (const [bookingId, progress] of progressByRental) {
    if (bookingId === excludeBookingId) continue
    const row = rowsByRental.get(bookingId)
    if (!row) continue
    const rentalStart = row.event_start ?? row.datum_ausgabe
    const rentalEnd = row.event_end ?? row.datum_rueckgabe_geplant ?? row.event_start
    if (!rentalStart) continue
    const period = bufferedRentalPeriod(
      new Date(rentalStart), rentalEnd ? new Date(rentalEnd) : null, buffer, row.status === 'BESTAETIGT',
    )
    if (!period) continue
    for (const position of progress.positions) {
      if (position.open <= 0) continue
      const key = rentalStockKey(position)
      if (!occupiedByKey.has(key)) occupiedByKey.set(key, [])
      occupiedByKey.get(key)!.push({ ...period, quantity: position.open })
    }
  }

  return [...stockByKey].map(([key, { stock, sold, damaged, ...position }]) => {
    const occupied = peakRentalQuantity(occupiedByKey.get(key) ?? [], search.from, search.to)
    return { ...position, gesamtsumme: stock, inVermietung: occupied, verfuegbar: Math.max(0, stock - occupied), verkauft: sold, defekt: damaged }
  })
}
