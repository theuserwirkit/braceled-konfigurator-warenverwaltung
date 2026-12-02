"use server"

import { acquireResourceLocks, getDb, type TxQuery, withInteractiveTransaction } from "@/lib/db"
import type { CreateBookingInput, BookingStatus, BookingType, GroupRow, BatchRow, CustomerRow, BaseRow, BookingWithRelations } from "@/lib/types"
import { isAuthenticated, getUser, canEdit } from "@/lib/auth"
import { asIsoString } from "@/lib/utils/date"
import { createBookingInternal, revalidateWarehouseBookings } from "@/lib/actions/bookings-internal"
import { reconcileBandLots } from "@/lib/actions/band-lots-internal"
import { readBandBalances, readBookingBuffer, readRentalAvailability, readRentalReturnProgress, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"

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
    if (!(await canEdit(await getUser()))) return { success: false, error: "Keine Berechtigung" }
    if (!["ANFRAGE", "BESTAETIGT", "STORNIERT"].includes(status)) {
      return { success: false, error: "Unbekannter Buchungsstatus" }
    }
    const result = await withInteractiveTransaction(async (query) => {
      const [booking] = await query("SELECT status, booking_type FROM bookings WHERE id = $1 FOR UPDATE", [bookingId])
      if (!booking || booking.booking_type !== "MIETE_AUSGABE" || booking.status === "STORNIERT") {
        return { success: false, error: "Nur laufende, eigenständige Mietbuchungen können hier geändert werden." }
      }
      const [related] = await query(`SELECT EXISTS (SELECT 1 FROM quote_requests WHERE booking_id = $1)
        OR EXISTS (SELECT 1 FROM bookings WHERE reference_rental_id = $1 AND status IS DISTINCT FROM 'STORNIERT') AS found`, [bookingId])
      if (related.found) return { success: false, error: "Bitte die verknüpfte Buchung über den Auftrag oder die Rückgabe bearbeiten." }
      const items = await query("SELECT group_id, batch_id, base_id FROM booking_items WHERE booking_id = $1", [bookingId])
      await acquireResourceLocks(query, items.map((item) => item.base_id != null
        ? `base:${item.base_id}` : `band:${item.group_id}:${item.batch_id}`))
      // Reversal of an expired tentative booking would recreate blocked stock
      // without a fresh availability check. A new booking performs that check.
      if (booking.status === "ANFRAGE" && status === "BESTAETIGT") {
        const [period] = await query("SELECT datum_rueckgabe_geplant, datum_ausgabe FROM bookings WHERE id = $1", [bookingId])
        if (!period.datum_ausgabe || new Date(period.datum_rueckgabe_geplant ?? period.datum_ausgabe) < new Date()) {
          return { success: false, error: "Der geplante Zeitraum ist vorbei. Bitte bei Bedarf eine neue Buchung anlegen." }
        }
      }
      await query("UPDATE bookings SET status = $1 WHERE id = $2", [status, bookingId])
      await reconcileBandLots(query, items.flatMap((item) => item.group_id == null ? [] : [{
        groupId: Number(item.group_id), batchId: item.batch_id ?? null,
      }]))
      return { success: true }
    }, { isolationLevel: "ReadCommitted" })
    if (result.success) revalidateWarehouseBookings()
    return result
  } catch {
    return { success: false, error: "Fehler beim Aktualisieren des Status" }
  }
}

export async function getAvailabilityForGroup(groupId: number, batchId?: number) {
  await ensureAuthed()
  return getAvailabilityForGroupInternal(groupId, batchId)
}

export async function getAvailabilityForGroupInternal(groupId: number, batchId?: number, query?: TxQuery) {
  const rows = await readBandBalances([groupId], { batchId, query })
  return rows.reduce((stats, row) => ({
    verfuegbar: stats.verfuegbar + row.verfuegbar,
    inVermietung: stats.inVermietung + row.inVermietung,
    gesamtsumme: stats.gesamtsumme + row.gesamtsumme,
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
}): Promise<BookingWithRelations[]> {
  await ensureAuthed()
  const sql = getDb()
  const limit = Math.min(Math.max(Math.floor(filters?.limit ?? 200), 1), 1000)

  const bookings = await sql`
    SELECT b.*,
      c.id as customer_id_ref, c.name as customer_name,
      COALESCE(qr.id, return_order.id) AS quote_id, COALESCE(qr.config_json, return_order.config_json)->>'modus' AS quote_modus, qr.status AS quote_status, qr.fulfillment_status
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN quote_requests qr ON qr.booking_id = b.id
    LEFT JOIN quote_requests return_order ON return_order.booking_id = b.reference_rental_id
    ORDER BY b.created_at DESC
    LIMIT ${limit}
  `

  if (!bookings.length) return []
  const bookingIds = bookings.map((booking: any) => Number(booking.id))

  const allItems = await sql`
    SELECT bi.*, g.id as group_id_ref, g.name as group_name,
      ba.id as batch_id_ref, ba.code as batch_code, ba.funktionsumfang as batch_funktionsumfang,
      ba.lieferant as batch_lieferant, ba.lieferdatum as batch_lieferdatum,
      bases.id as base_id_ref, bases.bezeichnung as base_bezeichnung, bases.hersteller as base_hersteller,
      bases.kanalanzahl as base_kanalanzahl, bases.seriennummer as base_seriennummer,
      bases.station_typ as base_station_typ
    FROM booking_items bi
    LEFT JOIN groups g ON g.id = bi.group_id
    LEFT JOIN batches ba ON ba.id = bi.batch_id
    LEFT JOIN bases ON bases.id = bi.base_id
    WHERE bi.booking_id = ANY(${bookingIds})
  `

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
      base_id: item.base_id, movement_mode: item.movement_mode, reference_rental_item_id: item.reference_rental_item_id,
      group: item.group_id_ref ? { id: item.group_id_ref, name: item.group_name } : null,
      batch: item.batch_id_ref ? {
        id: item.batch_id_ref, code: item.batch_code,
        funktionsumfang: item.batch_funktionsumfang,
        lieferant: item.batch_lieferant, lieferdatum: item.batch_lieferdatum
      } : null,
      base: item.base_id_ref ? {
        id: item.base_id_ref, bezeichnung: item.base_bezeichnung,
        hersteller: item.base_hersteller, kanalanzahl: item.base_kanalanzahl,
        seriennummer: item.base_seriennummer ?? null, station_typ: item.base_station_typ,
      } : null,
    })
  }

  const rentalProgress = await readRentalReturnProgress(bookings.filter((row) =>
    row.booking_type === "MIETE_AUSGABE" || row.booking_type === "VERKAUF").map((row) => row.id))
  return bookings.map((b) => ({
    ...b,
    id: Number(b.id),
    booking_type: b.booking_type as BookingType,
    created_at: asIsoString(b.created_at) ?? undefined,
    datum_ausgabe: asIsoString(b.datum_ausgabe),
    datum_rueckgabe_geplant: asIsoString(b.datum_rueckgabe_geplant),
    datum_rueckgabe_ist: asIsoString(b.datum_rueckgabe_ist),
    bemerkung: b.bemerkung,
    rental_open_quantity: rentalProgress.get(b.id)?.positions.reduce((total, item) => total + item.open, 0) ?? 0,
    rental_return_allowed: b.status === "BESTAETIGT" && (!b.quote_id ||
      (b.quote_status === "paid" && ["versandt", "ruecksendung_angekommen", "zurueckgepackt"].includes(b.fulfillment_status))),
    quote_id: b.quote_id != null ? Number(b.quote_id) : null,
    quote_modus: b.quote_modus ?? null,
    customer: b.customer_name ? { id: b.customer_id_ref, name: b.customer_name } : null,
    items: itemsByBooking.get(b.id) || [],
  }))
}

export async function getStats(filters?: { groupId?: number }) {
  await ensureAuthed()
  const groups = await getDb()`SELECT id, name FROM groups ORDER BY name ASC`
  const visible = groups.filter((group) => !filters?.groupId || group.id === filters.groupId)
  const rows = await readBandBalances(visible.map((row) => row.id))
  return visible.map((group) => ({
    groupId: group.id,
    groupName: group.name,
    ...sumBalances(rows.filter((row) => row.groupId === group.id)),
  }))
}

function sumBalances(rows: Array<{
  verfuegbar: number; inVermietung: number; gesamtsumme: number; verkauft: number; defekt: number
}>) {
  return rows.reduce((sum, row) => ({
    verfuegbar: sum.verfuegbar + row.verfuegbar,
    inVermietung: sum.inVermietung + row.inVermietung,
    gesamtsumme: sum.gesamtsumme + row.gesamtsumme,
    verkauft: sum.verkauft + row.verkauft,
    defekt: sum.defekt + row.defekt,
  }), { verfuegbar: 0, inVermietung: 0, gesamtsumme: 0, verkauft: 0, defekt: 0 })
}

export async function getGroups(): Promise<GroupRow[]> {
  await ensureAuthed()
  const sql = getDb()
  return (await sql`SELECT * FROM groups ORDER BY name ASC`) as unknown as GroupRow[]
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

// Ungeschützte Kernlogik: wird auch vom öffentlichen Konfigurator (Verfügbarkeitsanzeige
// für nicht angemeldete Interessenten, siehe lib/konfigurator/station-availability.ts)
// ohne Admin-Session aufgerufen. Der auth-geschützte Wrapper unten ist für
// Client-Komponenten im Warenverwaltungsbereich gedacht.
export async function getBaseAvailabilityInternal(baseId: number, query?: TxQuery) {
  const rows = await readRentalAvailability({ baseIds: [baseId] }, new Date(), STOCK_FOREVER, { permanent: true, query })
  return sumBalances(rows)
}

export async function getBaseAvailability(baseId: number) {
  await ensureAuthed()
  return getBaseAvailabilityInternal(baseId)
}

export async function getBufferSettings() {
  await ensureAuthed()
  return readBookingBuffer()
}

type AvailabilityOptions = { query?: TxQuery; excludeBookingId?: number }

export async function getAvailabilityForGroupBatchesByDateRange(
  groupIds: number[],
  ausgabedatum: Date,
  rueckgabedatum: Date,
  options?: AvailabilityOptions,
) {
  const rows = await readRentalAvailability({ groupIds }, ausgabedatum, rueckgabedatum, options)
  return rows.flatMap(({ groupId, batchId, baseId: _baseId, ...row }) =>
    groupId != null && batchId != null ? [{ groupId, batchId, ...row }] : [])
}

export async function getAvailabilityForGroupByDateRange(groupId: number, batchId: number, ausgabedatum: Date, rueckgabedatum: Date) {
  await ensureAuthed()
  const rows = await getAvailabilityForGroupBatchesByDateRange([groupId], ausgabedatum, rueckgabedatum)
  return sumBalances(rows.filter((row) => row.batchId === batchId))
}

export async function getBaseAvailabilityByDateRangeInternal(
  baseId: number,
  ausgabedatum: Date,
  rueckgabedatum: Date,
  options?: AvailabilityOptions,
) {
  return sumBalances(await readRentalAvailability({ baseIds: [baseId] }, ausgabedatum, rueckgabedatum, options))
}

export async function getBaseAvailabilityByDateRange(baseId: number, ausgabedatum: Date, rueckgabedatum: Date) {
  await ensureAuthed()
  return getBaseAvailabilityByDateRangeInternal(baseId, ausgabedatum, rueckgabedatum)
}

export async function getBaseTotalStats() {
  const { gesamtsumme, ...totals } = sumBalances(await getBaseStats())
  return { totalStock: gesamtsumme, ...totals }
}

export async function getBaseStats() {
  await ensureAuthed()
  const bases = await getDb()`SELECT id, bezeichnung, hersteller FROM bases ORDER BY bezeichnung ASC`
  const stats = await readRentalAvailability({ baseIds: bases.map((row) => row.id) }, new Date(), STOCK_FOREVER, { permanent: true })
  return bases.map((base) => ({
    baseId: base.id,
    bezeichnung: base.bezeichnung,
    hersteller: base.hersteller,
    ...sumBalances(stats.filter((row) => row.baseId === base.id)),
  }))
}

export async function getOpenRentals() {
  await ensureAuthed()
  const rows = await getDb()`
    SELECT b.id, c.name AS customer_name, b.bemerkung, b.status, b.datum_ausgabe, b.datum_rueckgabe_geplant
    FROM bookings b
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN quote_requests qr ON qr.booking_id = b.id
    WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND b.status = 'BESTAETIGT'
      AND (qr.id IS NULL OR (qr.status = 'paid' AND qr.fulfillment_status IN ('versandt', 'ruecksendung_angekommen', 'zurueckgepackt')))
    ORDER BY b.datum_rueckgabe_geplant ASC NULLS LAST
  `
  const summaries = await readRentalReturnProgress(rows.map((row) => row.id))
  return rows.filter((row) => summaries.get(row.id)?.positions.some((position) => position.open > 0)).map((row) => ({
    id: row.id,
    customerName: row.customer_name,
    bemerkung: row.bemerkung,
    status: row.status,
    datumAusgabe: asIsoString(row.datum_ausgabe),
    datumRueckgabePlan: asIsoString(row.datum_rueckgabe_geplant),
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

export async function getTotalStats() {
  const { gesamtsumme, defekt, ...totals } = sumBalances(await getStats())
  return {
    ...totals, totalStock: gesamtsumme, totalDefekt: defekt,
    vermietungsquote: gesamtsumme > 0 ? (totals.inVermietung / gesamtsumme) * 100 : 0,
  }
}

export async function exportBookingsToCSV() {
  const bookings = await getBookings()

  if (!bookings || bookings.length === 0) return ""

  const headers = ["Datum", "Buchungstyp", "Kunde", "Leuchtgruppe", "Charge", "Anzahl Baender", "Basis", "Anzahl Basen", "Defekt/Verloren", "Bemerkung"]
  const rows: string[][] = [headers]

  for (const booking of bookings) {
    const datum = booking.created_at ? new Date(booking.created_at).toLocaleDateString("de-DE") : ""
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
  const [bookings, bandStats, baseStats, orphanQuotes] = await Promise.all([
    sql`
      SELECT b.id, b.booking_type, b.status, b.datum_ausgabe, b.datum_rueckgabe_geplant, b.bemerkung,
        c.name AS customer_name, qr.id AS quote_id, qr.config_json
      FROM bookings b
      LEFT JOIN customers c ON c.id = b.customer_id
      LEFT JOIN quote_requests qr ON qr.booking_id = b.id
      WHERE b.booking_type IN ('MIETE_AUSGABE', 'VERKAUF') AND b.status IS DISTINCT FROM 'STORNIERT'
      ORDER BY b.datum_ausgabe ASC
    `,
    getStats(),
    getBaseStats(),
    sql`
      SELECT qr.id, qr.status, qr.config_json, COALESCE(l.firma, l.name, l.email) AS customer_name
      FROM quote_requests qr JOIN leads l ON l.id = qr.lead_id
      WHERE qr.config_json->>'modus' = 'miete' AND qr.config_json->>'von' IS NOT NULL
        AND qr.status IN ('submitted', 'payment_pending', 'approved', 'paid') AND qr.booking_id IS NULL
    `,
  ])
  const progress = await readRentalReturnProgress(bookings.map((row) => row.id))
  const byGroup = new Map(bandStats.map(({ groupId, groupName }) => [groupId, groupName]))
  const byBase = new Map(baseStats.map(({ baseId, bezeichnung }) => [baseId, bezeichnung]))
  const rentalEvents = bookings.flatMap((booking) => {
    const summary = progress.get(booking.id)
    if (!summary?.positions.length) return []
    const stationOnly = booking.booking_type === "VERKAUF"
    return [{
      id: booking.id,
      customerName: booking.customer_name ?? "Unbekannt",
      bemerkung: booking.bemerkung,
      status: booking.status,
      datumAusgabe: asIsoString(stationOnly ? booking.config_json?.von || booking.datum_ausgabe : booking.datum_ausgabe),
      datumRueckgabePlan: asIsoString(stationOnly ? booking.config_json?.bis || booking.config_json?.von : booking.datum_rueckgabe_geplant),
      datumRueckgabeIst: summary.returnedAt,
      isReturned: summary.positions.every(({ open }) => open === 0),
      bands: summary.positions.flatMap(({ groupId, quantity, open }) => groupId == null ? [] : [{
        groupId, groupName: byGroup.get(groupId) ?? "Unbekannt", anzahl: quantity, open,
      }]),
      bases: summary.positions.flatMap(({ baseId, quantity, open }) => baseId == null ? [] : [{
        baseId, baseBezeichnung: byBase.get(baseId) ?? "Unbekannt", anzahl: quantity, open,
      }]),
      quoteId: booking.quote_id ?? undefined,
    }]
  }).concat(orphanQuotes.map((quote) => ({
    id: -Number(quote.id),
    customerName: quote.customer_name ?? "Unbekannt",
    bemerkung: `Anfrage #${quote.id}`,
    status: "ANFRAGE",
    datumAusgabe: asIsoString(quote.config_json?.von),
    datumRueckgabePlan: asIsoString(quote.config_json?.bis || quote.config_json?.von),
    datumRueckgabeIst: null,
    isReturned: false,
    bands: [{ groupId: 0, groupName: quote.config_json?.produkt || "Unbekannt", anzahl: Number(quote.config_json?.menge) || 0, open: 0 }],
    bases: [],
    quoteId: Number(quote.id),
    isQuoteOnly: true,
  })))

  const sales = bookings.filter((booking) => booking.booking_type === "VERKAUF")
  const saleItems = sales.length ? await sql`
    SELECT booking_id, group_id, anzahl FROM booking_items
    WHERE booking_id = ANY(${sales.map(({ id }) => id)}) AND group_id IS NOT NULL AND base_id IS NULL
  ` : []
  return {
    rentalEvents,
    saleEvents: sales.map((booking) => ({
      id: booking.id,
      customerName: booking.customer_name ?? "Unbekannt",
      bemerkung: booking.bemerkung,
      status: booking.status,
      datumAusgabe: asIsoString(booking.datum_ausgabe),
      bands: saleItems.filter((item) => item.booking_id === booking.id).map((item) => ({
        groupId: item.group_id, groupName: byGroup.get(item.group_id) ?? "Unbekannt", anzahl: item.anzahl,
      })),
      quoteId: booking.quote_id ?? undefined,
    })),
    bandStock: bandStats.map(({ groupId, groupName, gesamtsumme }) => ({ groupId, groupName, totalStock: gesamtsumme })),
    baseStock: baseStats.map(({ baseId, bezeichnung, gesamtsumme }) => ({ baseId, baseBezeichnung: bezeichnung, totalStock: gesamtsumme })),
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
      bases.kanalanzahl as base_kanalanzahl, bases.seriennummer as base_seriennummer,
      bases.station_typ as base_station_typ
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
      movement_mode: item.movement_mode, reference_rental_item_id: item.reference_rental_item_id,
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
      base: item.base_id_ref ? { id: item.base_id_ref, bezeichnung: item.base_bezeichnung, hersteller: item.base_hersteller, kanalanzahl: item.base_kanalanzahl, seriennummer: item.base_seriennummer ?? null, station_typ: item.base_station_typ } : null,
    })),
  } as BookingWithRelations
}

export async function getRentalReturnProgress(rentalBookingId: number) {
  await ensureAuthed()
  const progress = await readRentalReturnProgress([rentalBookingId])
  return progress.get(rentalBookingId) ?? null
}
