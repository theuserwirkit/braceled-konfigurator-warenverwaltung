"use server"

import { getDb, type TxQuery } from "@/lib/db"
import { revalidatePath } from "next/cache"
import type {
  CreateBookingInput,
  BookingStatus,
  BookingType,
  GroupRow,
  BatchRow,
  CustomerRow,
  BaseRow,
  BookingWithRelations,
} from "@/lib/types"
import { isAuthenticated, getUser, canEdit } from "@/lib/auth"
import { asIsoString } from "@/lib/utils/date"
import { createBookingInternal } from "@/lib/actions/bookings-internal"
import { readBandBalances } from "@/lib/actions/band-stock-internal"
import { readBookingBuffer, readRentalAvailability, readRentalReturnProgress } from "@/lib/actions/rental-stock-internal"

// Guard für lesende Admin-Actions. Wirft, wenn keine gültige Admin-Session vorliegt.
async function ensureAuthed() {
  const authed = await isAuthenticated()
  if (!authed) throw new Error("Nicht authentifiziert")
}

export async function createBooking(input: CreateBookingInput) {
  const user = await getUser()
  if (!(await canEdit(user))) return { success: false, error: "Keine Berechtigung" }
  return createBookingInternal(input)
}

export async function updateBookingStatus(bookingId: number, status: BookingStatus) {
  try {
  const user = await getUser()
  if (!(await canEdit(user))) return { success: false, error: "Keine Berechtigung" }

  const sql = getDb()
    const updated = await sql`
      UPDATE bookings SET status = ${status}
      WHERE id = ${bookingId}
        AND NOT (booking_type = 'VERKAUF' AND status = 'ANFRAGE'
          AND EXISTS (SELECT 1 FROM quote_requests WHERE booking_id = ${bookingId}))
      RETURNING id
    `
    if (!updated.length) return { success: false, error: "Diese Kaufreservierung wird im zugehörigen Auftrag bearbeitet." }
    revalidatePath("/")
    revalidatePath("/admin")
    return { success: true }
  } catch (error) {
    return { success: false, error: "Fehler beim Aktualisieren des Status" }
  }
}

export async function getAvailabilityForGroup(groupId: number, batchId?: number) {
  await ensureAuthed()
  return getAvailabilityForGroupInternal(groupId, batchId)
}

export async function getAvailabilityForGroupInternal(groupId: number, batchId?: number, query?: TxQuery) {
  const balances = await readBandBalances([groupId], { batchId: batchId || undefined, query })
  return balances.reduce((total, balance) => ({
    verfuegbar: total.verfuegbar + balance.verfuegbar,
    inVermietung: total.inVermietung + balance.inVermietung,
    gesamtsumme: total.gesamtsumme + balance.gesamtsumme,
  }), { verfuegbar: 0, inVermietung: 0, gesamtsumme: 0 })
}

export async function getBookings(filters?: {
  startDate?: Date
  endDate?: Date
  bookingType?: BookingType
  groupId?: number
  customerId?: number
  searchTerm?: string
  limit?: number
}) {
  await ensureAuthed()
  const sql = getDb()
  const limit = Math.min(Math.max(Math.floor(filters?.limit ?? 200), 1), 1000)

  const bookings = await sql`
    SELECT b.*,
      c.id as customer_id_ref, c.name as customer_name,
      COALESCE(qr.id, return_order.id) AS quote_id, COALESCE(qr.config_json, return_order.config_json)->>'modus' AS quote_modus,
      qr.config_json->>'stationModus' AS quote_station_modus
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN quote_requests qr ON qr.booking_id = b.id
    LEFT JOIN quote_requests return_order ON return_order.booking_id = b.reference_rental_id
    ORDER BY b.created_at DESC
    LIMIT ${limit}
  `

  if (!bookings.length) return []
  const bookingIds = bookings.map((booking: any) => Number(booking.id))

  const rentalIds = bookings.filter((b) => b.booking_type === "MIETE_AUSGABE" ||
    (b.booking_type === "VERKAUF" && b.quote_station_modus === "miete"))
    .map((b) => Number(b.id))
  const [allItems, progressByRental] = await Promise.all([sql`
    SELECT bi.*, g.id as group_id_ref, g.name as group_name,
      ba.id as batch_id_ref, ba.code as batch_code, ba.funktionsumfang as batch_funktionsumfang,
      ba.lieferant as batch_lieferant, ba.lieferdatum as batch_lieferdatum,
      bases.id as base_id_ref, bases.bezeichnung as base_bezeichnung, bases.hersteller as base_hersteller,
      bases.kanalanzahl as base_kanalanzahl, bases.seriennummer as base_seriennummer
    FROM booking_items bi
    LEFT JOIN groups g ON g.id = bi.group_id
    LEFT JOIN batches ba ON ba.id = bi.batch_id
    LEFT JOIN bases ON bases.id = bi.base_id
    WHERE bi.booking_id = ANY(${bookingIds})
  `, readRentalReturnProgress(rentalIds)])

  const itemsByBooking = new Map<number, any[]>()
  for (const item of allItems) {
    if (!itemsByBooking.has(item.booking_id)) {
      itemsByBooking.set(item.booking_id, [])
    }
    itemsByBooking.get(item.booking_id)!.push({
      id: item.id,
      group_id: item.group_id,
      anzahl: item.anzahl,
      anzahl_fehlt: item.anzahl_fehlt,
      anzahl_basen: item.anzahl_basen,
      batch_id: item.batch_id,
      base_id: item.base_id,
      group: item.group_id_ref ? { id: item.group_id_ref, name: item.group_name } : null,
      batch: item.batch_id_ref ? {
        id: item.batch_id_ref, code: item.batch_code,
        funktionsumfang: item.batch_funktionsumfang,
        lieferant: item.batch_lieferant, lieferdatum: item.batch_lieferdatum
      } : null,
      base: item.base_id_ref ? {
        id: item.base_id_ref, bezeichnung: item.base_bezeichnung,
        hersteller: item.base_hersteller, kanalanzahl: item.base_kanalanzahl,
        seriennummer: item.base_seriennummer ?? null,
      } : null,
    })
  }

  return bookings.map((b: any) => ({
    ...b,
    quote_id: b.quote_id != null ? Number(b.quote_id) : null,
    quote_modus: b.quote_modus ?? null,
    rental_return_open: b.status !== "ANFRAGE" &&
      Boolean(progressByRental.get(Number(b.id))?.positions.some((position) => position.open > 0)),
    customer: b.customer_name ? { id: b.customer_id_ref, name: b.customer_name } : null,
    items: itemsByBooking.get(b.id) || [],
  }))
}

export async function getStats(filters?: { groupId?: number }) {
  await ensureAuthed()
  const sql = getDb()

  const groups = await sql`SELECT id, name FROM groups ORDER BY name ASC`
  if (!groups || groups.length === 0) return []

  let items
  if (filters?.groupId) {
    items = await sql`
      SELECT bi.group_id, bi.anzahl, bi.anzahl_fehlt, b.booking_type, b.status
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      WHERE bi.group_id = ${filters.groupId}
        AND b.status IS DISTINCT FROM 'STORNIERT'
    `
  } else {
    items = await sql`
      SELECT bi.group_id, bi.anzahl, bi.anzahl_fehlt, b.booking_type, b.status
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      WHERE b.status IS DISTINCT FROM 'STORNIERT'
    `
  }

  const itemsByGroup = new Map<number, any[]>()
  for (const item of items || []) {
    if (!itemsByGroup.has(item.group_id)) {
      itemsByGroup.set(item.group_id, [])
    }
    itemsByGroup.get(item.group_id)!.push(item)
  }

  return groups.map((group: any) => {
    const groupItems = itemsByGroup.get(group.id) || []
    let totalStock = 0, totalSold = 0, saleHolds = 0, totalRented = 0, totalReturned = 0, totalDefekt = 0

    for (const item of groupItems) {
      const anzahl = item.anzahl || 0
      switch (item.booking_type) {
        case "ZUGANG": totalStock += anzahl; break
        case "VERKAUF":
          if (item.status === "ANFRAGE") saleHolds += anzahl
          else totalSold += anzahl
          break
        case "MIETE_AUSGABE": totalRented += anzahl; break
        case "MIETE_RUECKGABE":
          totalReturned += anzahl
          totalDefekt += item.anzahl_fehlt || 0
          break
      }
    }

    const inVermietung = totalRented - (totalReturned + totalDefekt)
    const gesamtsumme = totalStock - totalSold - totalDefekt
    const verfuegbar = gesamtsumme - inVermietung - saleHolds

    return {
      groupId: group.id, groupName: group.name,
      verfuegbar, inVermietung, gesamtsumme, verkauft: totalSold, defekt: totalDefekt,
    }
  })
}

export async function getGroups(): Promise<GroupRow[]> {
  await ensureAuthed()
  const sql = getDb()
  return (await sql`SELECT * FROM groups ORDER BY name ASC`) as unknown as GroupRow[]
}

export async function getReturnBookingFormOptions() {
  const user = await getUser()
  if (!(await canEdit(user))) throw new Error("Keine Berechtigung")

  const [groups, batches, customers, bases] = await Promise.all([
    getGroups(), getBatches(), getCustomers(), getBases(),
  ])
  return { groups, batches, customers, bases }
}

export async function getBatches(): Promise<BatchRow[]> {
  await ensureAuthed()
  const sql = getDb()
  const rows = (await sql`SELECT * FROM batches ORDER BY lieferdatum DESC`) as unknown as BatchRow[]
  return rows.map((row) => ({
    ...row,
    lieferdatum: asIsoString(row.lieferdatum) ?? undefined,
  }))
}

export async function getCustomers(limit = 500): Promise<CustomerRow[]> {
  await ensureAuthed()
  const sql = getDb()
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 2000)
  return (await sql`SELECT * FROM customers ORDER BY name ASC LIMIT ${safeLimit}`) as unknown as CustomerRow[]
}

export async function getBases(limit = 500): Promise<BaseRow[]> {
  await ensureAuthed()
  const sql = getDb()
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 2000)
  return (await sql`
    SELECT b.*, ba.code as batch_code, ba.funktionsumfang as batch_funktionsumfang
    FROM bases b
    LEFT JOIN batches ba ON ba.id = b.batch_id
    ORDER BY b.bezeichnung ASC
    LIMIT ${safeLimit}
  `) as unknown as BaseRow[]
}

export async function getBasesByBatch(batchId: number) {
  await ensureAuthed()
  const sql = getDb()
  return await sql`
    SELECT b.*, ba.code as batch_code
    FROM bases b
    LEFT JOIN batches ba ON ba.id = b.batch_id
    WHERE b.batch_id = ${batchId} OR b.batch_id IS NULL
    ORDER BY b.bezeichnung ASC
  `
}

export async function getBaseAvailabilityInternal(baseId: number) {
  const rows = await readRentalAvailability({ baseIds: [baseId] }, new Date(), new Date('9999-12-31T00:00:00Z'))
  return rows[0] ?? { verfuegbar: 0, inVermietung: 0, gesamtsumme: 0 }
}

export async function getBaseAvailability(baseId: number) {
  await ensureAuthed()
  return getBaseAvailabilityInternal(baseId)
}

export async function getBufferSettingsInternal() {
  return readBookingBuffer()
}

export async function getBufferSettings() {
  await ensureAuthed()
  return getBufferSettingsInternal()
}

export async function getAvailabilityForGroupBatchesByDateRange(
  groupIds: number[],
  ausgabedatum: Date,
  rueckgabedatum: Date,
  options?: { excludeBookingId?: number; query?: TxQuery },
) {
  const rows = await readRentalAvailability({ groupIds }, ausgabedatum, rueckgabedatum, options)
  return rows.flatMap(({ groupId, batchId, verfuegbar, inVermietung, gesamtsumme }) =>
    groupId == null || batchId == null ? [] : [{ groupId, batchId, verfuegbar, inVermietung, gesamtsumme }],
  )
}

export async function getAvailabilityForGroupByDateRange(
  groupId: number,
  batchId: number,
  ausgabedatum: Date,
  rueckgabedatum: Date,
) {
  await ensureAuthed()
  const rows = await getAvailabilityForGroupBatchesByDateRange([groupId], ausgabedatum, rueckgabedatum)
  return rows.find((row) => row.groupId === groupId && row.batchId === batchId) ??
    { verfuegbar: 0, inVermietung: 0, gesamtsumme: 0 }
}

export async function getBaseAvailabilityByDateRangeInternal(
  baseId: number,
  ausgabedatum: Date,
  rueckgabedatum: Date,
  options?: { excludeBookingId?: number; query?: TxQuery },
) {
  const rows = await readRentalAvailability({ baseIds: [baseId] }, ausgabedatum, rueckgabedatum, options)
  return rows[0] ?? { verfuegbar: 0, inVermietung: 0, gesamtsumme: 0 }
}

export async function getBaseAvailabilityByDateRange(baseId: number, ausgabedatum: Date, rueckgabedatum: Date) {
  await ensureAuthed()
  return getBaseAvailabilityByDateRangeInternal(baseId, ausgabedatum, rueckgabedatum)
}

export async function getBaseTotalStats() {
  const rows = await getBaseStats()
  return rows.reduce((totals, row) => ({
    totalStock: totals.totalStock + row.gesamtsumme,
    verfuegbar: totals.verfuegbar + row.verfuegbar,
    inVermietung: totals.inVermietung + row.inVermietung,
    verkauft: totals.verkauft + row.verkauft,
    defekt: totals.defekt + row.defekt,
  }), { totalStock: 0, verfuegbar: 0, inVermietung: 0, verkauft: 0, defekt: 0 })
}

export async function getBaseStats() {
  await ensureAuthed()
  const bases = await getDb()`SELECT id, bezeichnung, hersteller FROM bases ORDER BY bezeichnung ASC`
  const rows = await readRentalAvailability({ baseIds: bases.map((base) => Number(base.id)) }, new Date(), new Date())
  const balances = new Map(rows.map((row) => [row.baseId, row]))
  return bases.map((base) => {
    const value = balances.get(Number(base.id))
    return {
      baseId: Number(base.id), bezeichnung: String(base.bezeichnung), hersteller: String(base.hersteller),
      verfuegbar: value?.verfuegbar ?? 0, inVermietung: value?.inVermietung ?? 0,
      gesamtsumme: value?.gesamtsumme ?? 0, verkauft: value?.verkauft ?? 0, defekt: value?.defekt ?? 0,
    }
  })
}

export async function getOpenRentals() {
  await ensureAuthed()
  const sql = getDb()
  const rentals = await sql`
    SELECT b.id, c.name as customer_name, b.bemerkung, b.status,
      b.datum_ausgabe, b.datum_rueckgabe_geplant
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.status IS DISTINCT FROM 'STORNIERT' AND b.status IS DISTINCT FROM 'ANFRAGE'
      AND (b.booking_type = 'MIETE_AUSGABE' OR (b.booking_type = 'VERKAUF' AND EXISTS (
        SELECT 1 FROM quote_requests q WHERE q.booking_id = b.id AND q.config_json->>'stationModus' = 'miete'
      )))
    ORDER BY b.datum_rueckgabe_geplant ASC NULLS LAST
  `
  const progress = await readRentalReturnProgress(rentals.map((rental) => Number(rental.id)))
  return rentals.filter((rental) => progress.get(Number(rental.id))?.positions.some((position) => position.open > 0))
    .map((rental) => ({
      id: rental.id,
      customerName: rental.customer_name,
      bemerkung: rental.bemerkung,
      status: rental.status,
      datumAusgabe: asIsoString(rental.datum_ausgabe),
      datumRueckgabePlan: asIsoString(rental.datum_rueckgabe_geplant),
    }))
}

export async function getInventoryLots(limit = 500): Promise<Array<Record<string, unknown> & { id: number }>> {
  await ensureAuthed()
  const sql = getDb()
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 2000)
  const rows = (await sql`
    SELECT il.*, g.id as group_id_ref, g.name as group_name,
      ba.id as batch_id_ref, ba.code as batch_code, ba.funktionsumfang as batch_funktionsumfang,
      ba.lieferdatum as batch_lieferdatum
    FROM inventory_lots il
    LEFT JOIN skus s ON s.id = il.sku_id
    LEFT JOIN groups g ON g.id = s.group_id
    LEFT JOIN batches ba ON ba.id = il.batch_id
    ORDER BY il.created_at DESC
    LIMIT ${safeLimit}
  `) as Array<Record<string, unknown> & { id: number }>
  return rows.map((row) => ({
    ...row,
    created_at: asIsoString(row.created_at),
    updated_at: asIsoString(row.updated_at),
    batch_lieferdatum: asIsoString(row.batch_lieferdatum),
  }))
}

export async function getRentedItemsByGroup(batchId?: number) {
  await ensureAuthed()
  return getRentedItemsByGroupInternal(batchId)
}

// Ungeschützte Kernlogik: wird von createBookingInternal (lib/actions/bookings-internal.ts)
// für interne, nicht-Session-gebundene Buchungspfade benötigt.
export async function getRentedItemsByGroupInternal(batchId?: number) {
  const sql = getDb()

  let items
  if (batchId) {
    items = await sql`
      SELECT bi.group_id, bi.anzahl, bi.anzahl_fehlt, b.booking_type
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      WHERE bi.batch_id = ${batchId}
        AND b.status IS DISTINCT FROM 'STORNIERT'
    `
  } else {
    items = await sql`
      SELECT bi.group_id, bi.anzahl, bi.anzahl_fehlt, b.booking_type
      FROM booking_items bi
      JOIN bookings b ON b.id = bi.booking_id
      WHERE b.status IS DISTINCT FROM 'STORNIERT'
    `
  }

  const rentedByGroup = new Map<number, number>()
  for (const item of items || []) {
    const groupId = item.group_id
    const anzahl = item.anzahl || 0
    const anzahlFehlt = item.anzahl_fehlt || 0
    if (item.booking_type === "MIETE_AUSGABE") {
      rentedByGroup.set(groupId, (rentedByGroup.get(groupId) || 0) + anzahl)
    } else if (item.booking_type === "MIETE_RUECKGABE") {
      rentedByGroup.set(groupId, Math.max(0, (rentedByGroup.get(groupId) || 0) - anzahl - anzahlFehlt))
    }
  }
  return rentedByGroup
}

export async function getTotalStats() {
  await ensureAuthed()
  const sql = getDb()

  const items = await sql`
    SELECT bi.anzahl, bi.anzahl_fehlt, b.booking_type
    FROM booking_items bi
    JOIN bookings b ON b.id = bi.booking_id
    WHERE b.status IS DISTINCT FROM 'STORNIERT'
  `

  if (!items || items.length === 0) {
    return { totalStock: 0, verfuegbar: 0, verkauft: 0, inVermietung: 0, totalDefekt: 0, vermietungsquote: 0 }
  }

  let totalZugang = 0, totalVerkauft = 0, totalRented = 0, totalReturned = 0, totalDefekt = 0

  for (const item of items) {
    const anzahl = item.anzahl || 0
    if (item.booking_type === "ZUGANG") totalZugang += anzahl
    else if (item.booking_type === "VERKAUF") totalVerkauft += anzahl
    else if (item.booking_type === "MIETE_AUSGABE") totalRented += anzahl
    else if (item.booking_type === "MIETE_RUECKGABE") {
      totalReturned += anzahl
      totalDefekt += item.anzahl_fehlt || 0
    }
  }

  const totalStock = totalZugang - totalVerkauft - totalDefekt
  const inVermietung = totalRented - (totalReturned + totalDefekt)
  const verfuegbar = totalStock - inVermietung
  const vermietungsquote = totalStock > 0 ? (inVermietung / totalStock) * 100 : 0

  return { totalStock, verfuegbar, verkauft: totalVerkauft, inVermietung, totalDefekt, vermietungsquote }
}

export async function exportBookingsToCSV() {
  const bookings = await getBookings()

  if (!bookings || bookings.length === 0) return ""

  const headers = ["Datum", "Buchungstyp", "Kunde", "Leuchtgruppe", "Charge", "Anzahl Baender", "Basis", "Anzahl Basen", "Defekt/Verloren", "Bemerkung"]
  const rows: string[][] = [headers]

  for (const booking of bookings) {
    const datum = new Date(booking.created_at).toLocaleDateString("de-DE")
    const buchungstyp = booking.booking_type
    const kunde = (booking as any).customer?.name || "-"
    const bemerkung = booking.bemerkung || "-"
    const items = (booking as any).items || []

    if (items.length === 0) {
      rows.push([datum, buchungstyp, kunde, "-", "-", "0", "-", "0", "0", bemerkung])
    } else {
      for (const item of items) {
        rows.push([datum, buchungstyp, kunde, item.group?.name || "-", item.batch?.code || "-", (item.anzahl || 0).toString(), item.base?.bezeichnung || "-", (item.anzahl_basen || 0).toString(), (item.anzahl_fehlt || 0).toString(), bemerkung])
      }
    }
  }

  const csvContent = rows.map((row) =>
    row.map((cell) => {
      const cellStr = cell.toString()
      if (cellStr.includes(",") || cellStr.includes('"') || cellStr.includes("\n")) {
        return `"${cellStr.replace(/"/g, '""')}"`
      }
      return cellStr
    }).join(",")
  ).join("\n")

  return "\uFEFF" + csvContent
}

export async function getCalendarData() {
  await ensureAuthed()
  const sql = getDb()

  // Get all MIETE_AUSGABE bookings with their items (stornierte Soft-Cancels ausblenden)
  const rentals = await sql`
    SELECT b.id, b.booking_type, b.status, b.bemerkung,
      b.datum_ausgabe, b.datum_rueckgabe_geplant,
      CASE WHEN b.booking_type = 'VERKAUF' THEN qr.config_json->>'von' END AS event_start,
      CASE WHEN b.booking_type = 'VERKAUF' THEN COALESCE(qr.config_json->>'bis', qr.config_json->>'von') END AS event_end,
      c.name as customer_name,
      qr.id as quote_id
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN quote_requests qr ON qr.booking_id = b.id
    WHERE (b.booking_type = 'MIETE_AUSGABE' OR (b.booking_type = 'VERKAUF' AND qr.config_json->>'stationModus' = 'miete'))
      AND b.status IS DISTINCT FROM 'STORNIERT'
    ORDER BY b.datum_ausgabe ASC
  `

  const sales = await sql`
    SELECT b.id, b.booking_type, b.status, b.datum_ausgabe, b.bemerkung,
      c.name as customer_name,
      qr.id as quote_id
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN quote_requests qr ON qr.booking_id = b.id
    WHERE b.booking_type = 'VERKAUF'
    ORDER BY b.datum_ausgabe ASC
  `

  const rentalIds = rentals.map((rental) => Number(rental.id))
  const [returnProgress, groups, bases] = await Promise.all([
    readRentalReturnProgress(rentalIds),
    sql`SELECT id, name FROM groups`,
    sql`SELECT id, bezeichnung FROM bases`,
  ])
  const groupNames = new Map(groups.map(({ id, name }) => [Number(id), String(name)]))
  const baseNames = new Map(bases.map(({ id, bezeichnung }) => [Number(id), String(bezeichnung)]))

  const saleBookingIds = sales.map((sale: any) => Number(sale.id))
  const saleItems = saleBookingIds.length > 0
    ? await sql`
        SELECT bi.booking_id, bi.group_id, bi.anzahl,
          g.name as group_name
        FROM booking_items bi
        LEFT JOIN groups g ON g.id = bi.group_id
        WHERE bi.booking_id = ANY(${saleBookingIds})
          AND bi.group_id IS NOT NULL
      `
    : []

  const itemsBySale = new Map<number, any[]>()
  for (const item of saleItems) {
    if (!itemsBySale.has(item.booking_id)) itemsBySale.set(item.booking_id, [])
    itemsBySale.get(item.booking_id)!.push(item)
  }

  // Total stock (LED bands per group, bases per base)
  const bandStock = await sql`
    SELECT bi.group_id, g.name as group_name,
      SUM(CASE WHEN b.booking_type = 'ZUGANG' THEN bi.anzahl ELSE 0 END) as total_zugang,
      SUM(CASE WHEN b.booking_type = 'VERKAUF' THEN bi.anzahl ELSE 0 END) as total_verkauft,
      SUM(CASE WHEN b.booking_type = 'MIETE_RUECKGABE' THEN bi.anzahl_fehlt ELSE 0 END) as total_defekt
    FROM booking_items bi
    JOIN bookings b ON b.id = bi.booking_id
    JOIN groups g ON g.id = bi.group_id
    WHERE bi.group_id IS NOT NULL
      AND b.status IS DISTINCT FROM 'STORNIERT'
    GROUP BY bi.group_id, g.name
    ORDER BY g.name ASC
  `

  const baseStock = await readRentalAvailability({ baseIds: bases.map((base) => Number(base.id)) }, new Date(), new Date())

  const orphanQuotes = await sql`
    SELECT qr.id, qr.status, qr.booking_id, qr.config_json,
      l.email as lead_email,
      COALESCE(l.firma, l.name, l.email) as customer_name
    FROM quote_requests qr
    JOIN leads l ON l.id = qr.lead_id
    WHERE qr.config_json->>'modus' = 'miete'
      AND qr.config_json->>'von' IS NOT NULL
      AND qr.status IN ('submitted', 'payment_pending', 'approved', 'paid')
      AND qr.booking_id IS NULL
  `

  const rentalEvents = [
    ...rentals.flatMap((rental) => {
      const progress = returnProgress.get(Number(rental.id))
      if (!progress?.positions.length && rental.booking_type === "VERKAUF") return []
      const positions = progress?.positions ?? []
      const isReturned = positions.length > 0 && positions.every((position) => position.open === 0)
      const bands = positions.flatMap(({ groupId, rented, open }) => groupId == null ? [] : [{
        groupId, groupName: groupNames.get(groupId) ?? "", anzahl: rented, offen: open,
      }])
      const bases = positions.flatMap(({ baseId, rented, open }) => baseId == null ? [] : [{
        baseId, baseBezeichnung: baseNames.get(baseId) ?? "", anzahl: rented, offen: open,
      }])
      return [{
        id: Number(rental.id),
        customerName: rental.customer_name || "Unbekannt",
        bemerkung: rental.bemerkung,
        status: rental.status || "BESTAETIGT",
        datumAusgabe: asIsoString(rental.event_start ?? rental.datum_ausgabe),
        datumRueckgabePlan: asIsoString(rental.event_end ?? rental.datum_rueckgabe_geplant),
        datumRueckgabeIst: isReturned ? progress?.returnedAt ?? null : null,
        isReturned,
        bands,
        bases,
        quoteId: rental.quote_id != null ? Number(rental.quote_id) : undefined,
      }]
    }),
    ...orphanQuotes.map((qr: any) => {
      const config = typeof qr.config_json === "string" ? JSON.parse(qr.config_json) : qr.config_json
      const quoteId = Number(qr.id)
      return {
        id: -quoteId,
        customerName: qr.customer_name || "Unbekannt",
        bemerkung: `Konfigurator #${quoteId}`,
        status: qr.status === "paid" ? "BESTAETIGT" : "ANFRAGE",
        datumAusgabe: config?.von ?? null,
        datumRueckgabePlan: config?.bis || config?.von || null,
        datumRueckgabeIst: null,
        isReturned: false,
        bands: [{
          groupId: 0,
          groupName: config?.produkt || "Unbekannt",
          anzahl: Number(config?.menge) || 0,
        }],
        bases: [] as Array<{ baseId: number; baseBezeichnung: string; anzahl: number }>,
        quoteId,
        isQuoteOnly: true as const,
      }
    }),
  ]

  const saleEvents = sales.map((sale: any) => {
    const items = itemsBySale.get(sale.id) || []
    const bands = items.map((item: any) => ({
      groupId: item.group_id,
      groupName: item.group_name,
      anzahl: item.anzahl || 0,
    }))

    return {
      id: sale.id,
      customerName: sale.customer_name || "Unbekannt",
      bemerkung: sale.bemerkung,
      status: sale.status || "BESTAETIGT",
      datumAusgabe: sale.datum_ausgabe,
      bands,
      quoteId: sale.quote_id != null ? Number(sale.quote_id) : undefined,
    }
  })

  return {
    rentalEvents,
    saleEvents,
    bandStock: bandStock.map((s: any) => ({
      groupId: s.group_id,
      groupName: s.group_name,
      totalStock: Math.max(0, (s.total_zugang || 0) - (s.total_verkauft || 0) - (s.total_defekt || 0)),
    })),
    baseStock: baseStock.flatMap(({ baseId, gesamtsumme }) => baseId == null ? [] : [{
      baseId, baseBezeichnung: baseNames.get(baseId) ?? "", totalStock: gesamtsumme,
    }]),
  }
}

export async function getBookingById(bookingId: number): Promise<BookingWithRelations | null> {
  await ensureAuthed()
  const sql = getDb()

  const bookings = await sql`
    SELECT b.*, c.id as customer_id_ref, c.name as customer_name
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.id = ${bookingId}
  `

  if (bookings.length === 0) return null

  const items = await sql`
    SELECT bi.*, g.id as group_id_ref, g.name as group_name,
      ba.id as batch_id_ref, ba.code as batch_code, ba.funktionsumfang as batch_funktionsumfang,
      ba.lieferant as batch_lieferant, ba.lieferdatum as batch_lieferdatum,
      bases.id as base_id_ref, bases.bezeichnung as base_bezeichnung, bases.hersteller as base_hersteller,
      bases.kanalanzahl as base_kanalanzahl, bases.seriennummer as base_seriennummer
    FROM booking_items bi
    LEFT JOIN groups g ON g.id = bi.group_id
    LEFT JOIN batches ba ON ba.id = bi.batch_id
    LEFT JOIN bases ON bases.id = bi.base_id
    WHERE bi.booking_id = ${bookingId}
  `

  const booking = bookings[0]
  return {
    ...booking,
    datum_ausgabe: asIsoString(booking.datum_ausgabe),
    datum_rueckgabe_geplant: asIsoString(booking.datum_rueckgabe_geplant),
    datum_rueckgabe_ist: asIsoString(booking.datum_rueckgabe_ist),
    created_at: asIsoString(booking.created_at) ?? undefined,
    customer: booking.customer_name ? { id: booking.customer_id_ref, name: booking.customer_name } : null,
    items: items.map((item: any) => ({
      id: item.id, group_id: item.group_id, anzahl: item.anzahl, anzahl_fehlt: item.anzahl_fehlt,
      anzahl_basen: item.anzahl_basen, batch_id: item.batch_id, base_id: item.base_id,
      group: item.group_id_ref ? { id: item.group_id_ref, name: item.group_name } : null,
      batch: item.batch_id_ref
        ? {
            id: item.batch_id_ref,
            code: item.batch_code,
            funktionsumfang: item.batch_funktionsumfang,
            lieferant: item.batch_lieferant,
            lieferdatum: asIsoString(item.batch_lieferdatum),
          }
        : null,
      base: item.base_id_ref ? { id: item.base_id_ref, bezeichnung: item.base_bezeichnung, hersteller: item.base_hersteller, kanalanzahl: item.base_kanalanzahl, seriennummer: item.base_seriennummer ?? null } : null,
    })),
  } as BookingWithRelations
}

export async function getRentalReturnProgress(rentalBookingId: number) {
  await ensureAuthed()
  const progress = await readRentalReturnProgress([rentalBookingId])
  return progress.get(rentalBookingId) ?? { positions: [], returnBookingIds: [], returnedAt: null }
}

export async function getRemainingRentalAmounts(rentalBookingId: number) {
  const { positions } = await getRentalReturnProgress(rentalBookingId)
  const remaining = new Map<number, number>()
  for (const { groupId, open } of positions) {
    if (groupId != null) remaining.set(groupId, (remaining.get(groupId) ?? 0) + open)
  }
  return remaining
}
