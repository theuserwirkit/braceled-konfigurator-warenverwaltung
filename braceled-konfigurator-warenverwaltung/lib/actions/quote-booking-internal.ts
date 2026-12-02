import "server-only"

// Interne Buchungslogik für Angebote, ohne "use server"-Export: wird von serverseitigen,
// nicht Session-gebundenen Aufrufern verwendet (öffentlicher Angebots-Flow beim Anlegen einer
// Anfrage, Stripe-Webhook bei Zahlungseingang, Ablauf abgelaufener Reservierungen), siehe
// lib/quotes-internal.ts. Dadurch sind diese Funktionen nie Teil der Server-Actions-Oberfläche
// und können nicht direkt aus dem Client aufgerufen werden.
// Der einzige Client-erreichbare Einstiegspunkt ist ensureQuoteBooking in
// lib/actions/quote-booking.ts (auth-geschützt).

import { acquireResourceLocks, getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { allocateAvailableBands, createN8nBooking, resolveBookingCustomer } from "@/lib/actions/n8n-api"
import { createBookingInternal } from "@/lib/actions/bookings-internal"
import { readBandBalances, readRentalAvailability, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"
import { getFulfillmentDueDate } from "@/lib/konfigurator/fulfillment-timing"
import { normalizeKanalanzahl, resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import {
  isWristlinkProdukt,
  resolveGroupsForProduct,
} from "@/lib/product-mapping"
import { revalidatePath } from "next/cache"
import { requiredStationCount, warehouseStationMode } from "@/lib/konfigurator/warehouse-material"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"

const BOOKING_REVALIDATE_PATHS = [
  "/warenverwaltung",
  "/warenverwaltung/buchungen",
  "/warenverwaltung/auftraege",
  "/kalender",
] as const

export function revalidateBookingPaths() {
  revalidatePath("/")
  for (const path of BOOKING_REVALIDATE_PATHS) {
    revalidatePath(path)
  }
}

export async function linkQuoteToBooking(quoteId: number, bookingId: number, query?: TxQuery): Promise<void> {
  const write = query ?? getDb().query
  await write(
    "UPDATE quote_requests SET booking_id = $1, updated_at = NOW() WHERE id = $2",
    [bookingId, quoteId],
  )
}

type QuoteBookingResult = { success: boolean; bookingId?: number; error?: string; stockUnavailable?: boolean }
type BookingQuote = Pick<QuoteRequest, "id" | "lead_id" | "lead_email" | "booking_id" | "config_json">

function stockWindow(config: QuoteConfig) {
  return {
    departure: new Date(`${config.von?.slice(0, 10)}T00:00:00`),
    plannedReturn: new Date(`${(config.bis || config.von)?.slice(0, 10)}T00:00:00`),
  }
}

async function compatibleGroups(config: QuoteConfig) {
  const product = String(config.produkt).toLowerCase()
  if (!isWristlinkProdukt(product)) return []
  const channelCount = resolveLagerKanalanzahl(product, config.kanalanzahl)
  return (await resolveGroupsForProduct(product, channelCount)).map(({ id }) => id)
}

export async function checkQuoteBandCapacity(
  config: QuoteConfig,
  options: { query?: TxQuery; excludeBookingId?: number } = {},
): Promise<{ available: boolean; free: number }> {
  const mode = String(config.modus).toLowerCase()
  const groupIds = await compatibleGroups(config)
  if (mode === "miete") {
    const { departure, plannedReturn } = stockWindow(config)
    if (!Number.isFinite(departure.getTime()) || !Number.isFinite(plannedReturn.getTime()) || plannedReturn < departure) {
      return { available: false, free: 0 }
    }
    const rows = await readRentalAvailability({ groupIds }, departure, plannedReturn, options)
    return {
      available: Boolean(allocateAvailableBands(rows, config.menge)),
      free: rows.reduce((total, row) => total + (row.batchId == null ? 0 : row.verfuegbar), 0),
    }
  }
  if (mode !== "kauf") return { available: false, free: 0 }
  const rows = await readBandBalances(groupIds, options)
  return {
    available: Boolean(allocateAvailableBands(rows, config.menge)),
    free: rows.reduce((total, row) => total + (row.batchId == null ? 0 : row.verfuegbar), 0),
  }
}

export async function ensureQuoteStations(
  config: QuoteConfig,
  query: TxQuery = getDb().query,
  options: { bookingId?: number; lock?: boolean; confirmed?: boolean } = {},
): Promise<string | null> {
  const count = requiredStationCount(config)
  if (count === 0) return null
  const mode = warehouseStationMode(config)
  const { departure, plannedReturn } = stockWindow(config)
  if (mode === "miete" && (!Number.isFinite(departure.getTime()) || !Number.isFinite(plannedReturn.getTime()) || plannedReturn < departure)) {
    return "Eine Mietstation braucht einen gültigen Eventzeitraum."
  }
  const station = String(config.station).trim().toLowerCase()
  const channels = config.produkt === "textilband" ? 40 : normalizeKanalanzahl(config.kanalanzahl)
  const ids = (await query(`SELECT b.id FROM bases b
    WHERE LOWER(b.station_typ) = $1 AND b.kanalanzahl = $2 AND NULLIF(BTRIM(b.seriennummer), '') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM bases other WHERE other.id <> b.id
        AND LOWER(BTRIM(other.seriennummer)) = LOWER(BTRIM(b.seriennummer)))
    ORDER BY b.id`,
    [station, channels])).map(({ id }) => Number(id))
  if (options.lock) await acquireResourceLocks(query, ids.map((id) => `base:${id}`))
  const rows = await readRentalAvailability({ baseIds: ids },
    mode === "kauf" ? new Date() : departure, mode === "kauf" ? STOCK_FOREVER : plannedReturn,
    { query, permanent: mode === "kauf", excludeBookingId: options.bookingId })
  const free = new Set(rows.filter((row) => row.baseId != null && row.verfuegbar > 0).map((row) => row.baseId!))
  if (free.size < count) return `Es sind nur ${free.size} passende Basisstationen verfügbar, ${count} benötigt.`
  if (options.lock && options.bookingId && (mode === "miete" || options.confirmed)) {
    const held = await query(`SELECT base_id, anzahl_basen, movement_mode FROM booking_items
      WHERE booking_id = $1 AND base_id IS NOT NULL ORDER BY base_id`, [options.bookingId])
    const selected = [...new Set(held.map(({ base_id }) => Number(base_id)).filter((id) => free.has(id)))].slice(0, count)
    for (const id of ids) {
      if (selected.length >= count) break
      if (free.has(id) && !selected.includes(id)) selected.push(id)
    }
    const matches = held.length === count && held.every(({ base_id, anzahl_basen, movement_mode }) =>
      selected.includes(Number(base_id)) && Number(anzahl_basen) === 1 && (!movement_mode || movement_mode === mode))
    if (!matches) {
      await query("DELETE FROM booking_items WHERE booking_id = $1 AND base_id IS NOT NULL", [options.bookingId])
      for (const id of selected) {
        await query(`INSERT INTO booking_items (booking_id, base_id, anzahl, anzahl_basen, movement_mode)
          VALUES ($1, $2, 1, 1, $3)`, [options.bookingId, id, mode])
      }
    }
  }
  return null
}

export async function createQuoteHoldBooking(
  quoteId: number,
  config: QuoteConfig,
  email?: string,
  query?: TxQuery,
  options?: { leadId?: number; confirmed?: boolean },
): Promise<QuoteBookingResult> {
  const mode = String(config.modus).toLowerCase()
  if (mode === "kauf") return { success: true }
  if (mode !== "miete" || !config.von) return { success: false, error: "Ungültiger Mietzeitraum oder Auftragsmodus." }

  const result = await createN8nBooking({
    produkt: config.produkt,
    modus: mode,
    menge: config.menge,
    von: config.von,
    bis: config.bis || config.von,
    kanalanzahl: resolveLagerKanalanzahl(String(config.produkt).toLowerCase(), config.kanalanzahl),
    kunde_email: email,
    kunde_name: config.kontaktFirma || config.kontaktName,
    leadId: options?.leadId,
    event: `Auftrag #${quoteId}`,
    status: options?.confirmed ? "BESTAETIGT" : "ANFRAGE",
  }, query)
  if (!result.success) return result
  const bookingId = Number(result.data.id)
  if (!Number.isSafeInteger(bookingId) || bookingId < 1) {
    return { success: false, error: "Buchung konnte nicht angelegt werden" }
  }
  if (!query) revalidateBookingPaths()
  return { success: true, bookingId }
}

export async function releaseQuoteBooking(bookingId: number | null | undefined, query?: TxQuery): Promise<void> {
  if (!bookingId) return
  const write = query ?? getDb().query
  await write("UPDATE bookings SET status = 'STORNIERT' WHERE id = $1 AND status IS DISTINCT FROM 'STORNIERT'", [bookingId])
  if (!query) revalidateBookingPaths()
}

export async function ensureQuoteRentalBooking(
  quote: BookingQuote,
  query: TxQuery,
  confirmed = false,
): Promise<QuoteBookingResult> {
  const { config_json: config } = quote
  const { departure, plannedReturn } = stockWindow(config)
  if (String(config.modus).toLowerCase() !== "miete" || !Number.isFinite(departure.getTime()) ||
      !Number.isFinite(plannedReturn.getTime()) || plannedReturn < departure) {
    return { success: false, error: "Bitte zuerst einen gültigen Mietzeitraum eintragen." }
  }

  if (quote.booking_id) {
    const [existing] = await query(
      "SELECT id, status, booking_type, datum_ausgabe, datum_rueckgabe_geplant FROM bookings WHERE id = $1 FOR UPDATE",
      [quote.booking_id],
    )
    if (existing && existing.status !== "STORNIERT" && existing.booking_type === "MIETE_AUSGABE") {
      const groupIds = await compatibleGroups(config)
      const rows = await readRentalAvailability({ groupIds }, departure, plannedReturn, { query, excludeBookingId: quote.booking_id })
      await acquireResourceLocks(query, rows.flatMap(({ groupId, batchId }) =>
        groupId == null || batchId == null ? [] : [`band:${groupId}:${batchId}`]))
      const free = new Map((await readRentalAvailability({ groupIds }, departure, plannedReturn, { query, excludeBookingId: quote.booking_id }))
        .map(row => [`${row.groupId}:${row.batchId}`, row.verfuegbar]))
      const held = await query(`SELECT group_id, batch_id, SUM(anzahl)::int AS quantity
        FROM booking_items WHERE booking_id = $1 AND base_id IS NULL GROUP BY group_id, batch_id`, [quote.booking_id])
      const matches = new Date(existing.datum_ausgabe).getTime() === departure.getTime() &&
        new Date(existing.datum_rueckgabe_geplant).getTime() === plannedReturn.getTime() &&
        held.reduce((total, row) => total + Number(row.quantity), 0) === config.menge &&
        held.every(row => row.batch_id != null && Number(row.quantity) > 0 &&
          (free.get(`${row.group_id}:${row.batch_id}`) ?? 0) >= Number(row.quantity))
      if (matches) {
        const customerId = await resolveBookingCustomer(query, {
          leadId: quote.lead_id, email: quote.lead_email, name: config.kontaktFirma || config.kontaktName,
        })
        const stationError = await ensureQuoteStations(config, query, { bookingId: quote.booking_id, lock: true, confirmed })
        if (stationError) return { success: false, bookingId: quote.booking_id, error: stationError }
        await query(`UPDATE bookings SET status = CASE WHEN $2 THEN 'BESTAETIGT' ELSE status END,
          customer_id = COALESCE($3, customer_id) WHERE id = $1`, [quote.booking_id, confirmed, customerId ?? null])
        return { success: true, bookingId: quote.booking_id }
      }
    }
    if (existing && existing.booking_type !== "MIETE_AUSGABE") {
      return { success: false, error: "Die verknüpfte Buchung gehört nicht zur Miete. Bitte die Zuordnung prüfen." }
    }
    if (existing) {
      const [reference] = await query("SELECT id FROM bookings WHERE reference_rental_id = $1 LIMIT 1", [existing.id])
      if (reference) return { success: false, error: "Die Mietbuchung hat bereits eine Rückgabe. Bitte die Zuordnung prüfen." }
    }
    await releaseQuoteBooking(quote.booking_id, query)
    await query("UPDATE quote_requests SET booking_id = NULL, reservation_expires_at = NULL WHERE id = $1", [quote.id])
  }

  const hold = await createQuoteHoldBooking(quote.id, config, quote.lead_email, query, { leadId: quote.lead_id })
  if (!hold.success || !hold.bookingId) return hold
  await linkQuoteToBooking(quote.id, hold.bookingId, query)
  const stationError = await ensureQuoteStations(config, query, { bookingId: hold.bookingId, lock: true, confirmed })
  if (stationError) return { success: false, bookingId: hold.bookingId, error: stationError }
  if (confirmed) await query("UPDATE bookings SET status = 'BESTAETIGT' WHERE id = $1", [hold.bookingId])
  return hold
}

export async function finalizeQuoteBookingOnPayment(
  quoteId: number,
  quote: Pick<QuoteRequest, "booking_id" | "config_json" | "paid_at" | "submitted_at" | "fulfillment_status">,
  options?: {
    leadId?: number
    leadEmail?: string
    leadName?: string | null
    leadFirma?: string | null
    query?: TxQuery
  },
): Promise<QuoteBookingResult> {
  const config = quote.config_json
  const mode = String(config.modus).toLowerCase()
  const write = async (query: TxQuery): Promise<QuoteBookingResult> => {
    if (mode === "miete") {
      const [order] = options?.leadId ? [{ lead_id: options.leadId }] :
        await query("SELECT lead_id FROM quote_requests WHERE id = $1 FOR UPDATE", [quoteId])
      if (!order) return { success: false, error: "Anfrage nicht gefunden" }
      return ensureQuoteRentalBooking({
        id: quoteId, lead_id: Number(order.lead_id), booking_id: quote.booking_id,
        lead_email: options?.leadEmail, config_json: config,
      }, query, true)
    }
    if (mode !== "kauf") return { success: false, error: "Ungültiger Auftragsmodus." }
    const groupIds = await compatibleGroups(config)
    const candidates = await readBandBalances(groupIds, { query })
    await acquireResourceLocks(query, candidates.flatMap(({ groupId, batchId }) =>
      batchId == null ? [] : [`band:${groupId}:${batchId}`]))
    const locked = new Set(candidates.map(({ groupId, batchId }) => `${groupId}:${batchId}`))
    const rows = (await readBandBalances(groupIds, { query })).filter(({ groupId, batchId }) => locked.has(`${groupId}:${batchId}`))
    const items = allocateAvailableBands(rows, config.menge)
    if (!items) return { success: false, stockUnavailable: true, error: "Nicht genug verkaufbarer Bestand in passenden Chargen." }

    const dueDate = getFulfillmentDueDate(quote)
    const customerName = config.kontaktFirma || config.kontaktName || options?.leadFirma || options?.leadName || options?.leadEmail
    const customerId = await resolveBookingCustomer(query, { leadId: options?.leadId, email: options?.leadEmail, name: customerName })
    const stationError = await ensureQuoteStations(config, query, { lock: true })
    if (stationError) return { success: false, error: stationError }
    const result = await createBookingInternal({
      bookingType: "VERKAUF",
      status: "BESTAETIGT",
      customerId,
      customerName,
      datumAusgabe: dueDate || (quote.paid_at ? new Date(quote.paid_at) : new Date()),
      bemerkung: `Auftrag #${quoteId}`,
      items,
    }, query)
    if (!result.success) return result
    const bookingId = Number(result.data.id)
    if (!Number.isSafeInteger(bookingId) || bookingId < 1) {
      return { success: false, error: "Verkaufsbuchung konnte nicht angelegt werden" }
    }
    await linkQuoteToBooking(quoteId, bookingId, query)
    const assignmentError = await ensureQuoteStations(config, query, { bookingId, lock: true, confirmed: true })
    if (assignmentError) throw new Error(assignmentError)
    return { success: true, bookingId }
  }

  if (options?.query) return write(options.query)
  const result = await withInteractiveTransaction(write)
  if (result.success) revalidateBookingPaths()
  return result
}
