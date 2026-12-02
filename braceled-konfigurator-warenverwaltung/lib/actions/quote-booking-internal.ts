import "server-only"

// Interne Buchungslogik für Angebote, ohne "use server"-Export: wird von serverseitigen,
// nicht Session-gebundenen Aufrufern verwendet (öffentlicher Angebots-Flow beim Anlegen einer
// Anfrage, Stripe-Webhook bei Zahlungseingang, Ablauf abgelaufener Reservierungen), siehe
// lib/quotes-internal.ts. Dadurch sind diese Funktionen nie Teil der Server-Actions-Oberfläche
// und können nicht direkt aus dem Client aufgerufen werden.
// Der einzige Client-erreichbare Einstiegspunkt ist ensureQuoteBooking in
// lib/actions/quote-booking.ts (auth-geschützt).

import { acquireResourceLocks, getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { createN8nBooking } from "@/lib/actions/n8n-api"
import { createBookingInternal } from "@/lib/actions/bookings-internal"
import { getAvailabilityForGroupInternal } from "@/lib/actions/bookings"
import { getFulfillmentDueDate } from "@/lib/konfigurator/fulfillment-timing"
import { resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import {
  isWristlinkProdukt,
  resolveGroupsForProduct,
  type WristlinkProdukt,
} from "@/lib/product-mapping"
import { computeOfferExpiry } from "@/lib/konfigurator/angebot-annahme"
import { revalidatePath } from "next/cache"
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

async function findBestSaleAllocation(
  produkt: WristlinkProdukt,
  menge: number,
  kanalanzahl?: number,
): Promise<{ groupId: number; batchId: number } | null> {
  const groups = await resolveGroupsForProduct(produkt, kanalanzahl)
  if (groups.length === 0) return null

  const sql = getDb()
  let best: { groupId: number; batchId: number; verfuegbar: number } | null = null

  for (const group of groups) {
    const batches = await sql`
      SELECT DISTINCT batch_id
      FROM (
        SELECT bi.batch_id
        FROM booking_items bi
        WHERE bi.group_id = ${group.id} AND bi.batch_id IS NOT NULL
        UNION
        SELECT il.batch_id
        FROM inventory_lots il
        JOIN skus s ON s.id = il.sku_id
        WHERE s.group_id = ${group.id} AND il.batch_id IS NOT NULL
      ) AS batches
    `

    for (const row of batches) {
      const batchId = Number(row.batch_id)
      if (!Number.isFinite(batchId)) continue

      const availability = await getAvailabilityForGroupInternal(group.id, batchId)
      if (
        availability.verfuegbar >= menge &&
        (!best || availability.verfuegbar > best.verfuegbar)
      ) {
        best = { groupId: group.id, batchId, verfuegbar: availability.verfuegbar }
      }
    }
  }

  return best ? { groupId: best.groupId, batchId: best.batchId } : null
}

export async function createQuoteHoldBooking(
  quoteId: number,
  config: QuoteConfig,
  email?: string,
  query?: TxQuery,
): Promise<{ success: boolean; bookingId?: number; error?: string }> {
  if (config.modus === "kauf") {
    const product = String(config.produkt || "").toLowerCase()
    if (!isWristlinkProdukt(product)) return { success: false, error: "Für dieses Produkt fehlt eine Lagerzuordnung." }
    const allocation = await findBestSaleAllocation(product, config.menge, resolveLagerKanalanzahl(product, config.kanalanzahl))
    if (!allocation) return { success: false, error: "Keine passende Charge mit ausreichendem Bestand gefunden." }
    const result = await createBookingInternal({
      bookingType: "VERKAUF", status: "ANFRAGE", customerName: config.kontaktFirma || config.kontaktName || email,
      datumAusgabe: config.von ? new Date(config.von) : new Date(),
      bemerkung: `Auftrag #${quoteId}`,
      items: [{ groupId: allocation.groupId, batchId: allocation.batchId, anzahl: config.menge }],
    }, query)
    if (!result.success) return { success: false, error: result.error }
    return result.data?.id ? { success: true, bookingId: Number(result.data.id) }
      : { success: false, error: "Die Kaufreservierung konnte nicht angelegt werden." }
  }
  if (config.modus !== "miete" || !config.von) {
    return { success: true }
  }

  const result = await createN8nBooking({
    produkt: config.produkt,
    modus: config.modus,
    menge: config.menge,
    von: config.von,
    bis: config.bis || config.von,
    kanalanzahl: resolveLagerKanalanzahl(config.produkt, config.kanalanzahl),
    kunde_email: email,
    event: `Auftrag #${quoteId}`,
    status: "ANFRAGE",
  }, query)

  if (!result.success) {
    return { success: false, error: result.error }
  }

  const bookingId = result.data?.id as number | undefined
  if (!bookingId) {
    return { success: false, error: "Buchung konnte nicht angelegt werden" }
  }

  if (!query) revalidateBookingPaths()
  return { success: true, bookingId }
}

export async function reserveQuoteStock(quoteId: number) {
  const result = await withInteractiveTransaction(async (query) => {
    const [quote] = await query(`
      SELECT qr.status, qr.config_json, qr.booking_id, qr.archived_at, l.email
      FROM quote_requests qr JOIN leads l ON l.id = qr.lead_id
      WHERE qr.id = $1 FOR UPDATE OF qr
    `, [quoteId])
    if (!quote || quote.archived_at || !["submitted", "approved", "payment_pending"].includes(quote.status)) {
      return { success: false, error: "Für diese Anfrage kann kein Bestand reserviert werden." }
    }
    if (quote.booking_id) {
      const [booking] = await query("SELECT status FROM bookings WHERE id = $1", [quote.booking_id])
      if (booking && booking.status !== "STORNIERT") return { success: true, bookingId: Number(quote.booking_id) }
    }
    const config: QuoteConfig = quote.config_json
    const hold = await createQuoteHoldBooking(quoteId, config, quote.email, query)
    if (!hold.success || !hold.bookingId) return hold
    await linkQuoteToBooking(quoteId, hold.bookingId, query)
    if (quote.status === "submitted") {
      await query("UPDATE quote_requests SET expires_at = COALESCE(expires_at, $2) WHERE id = $1", [
        quoteId, computeOfferExpiry().toISOString(),
      ])
    }
    return hold
  })
  if (result.success) revalidateBookingPaths()
  return result
}

async function confirmSaleReservation(bookingId: number, issueDate: Date | null, query: TxQuery) {
  const [reservation] = await query("SELECT status FROM bookings WHERE id = $1 AND booking_type = 'VERKAUF' FOR UPDATE", [bookingId])
  if (!reservation || reservation.status === "STORNIERT") return false
  if (reservation.status === "BESTAETIGT") return true
  const items = await query("SELECT group_id, batch_id, sku_id, anzahl FROM booking_items WHERE booking_id = $1", [bookingId])
  await acquireResourceLocks(query, items.map((item) => `band:${item.group_id}:${item.batch_id}`))
  for (const item of items) {
    await query("UPDATE inventory_lots SET menge = menge - $1 WHERE sku_id = $2 AND batch_id = $3", [
      item.anzahl, item.sku_id, item.batch_id,
    ])
  }
  await query("UPDATE bookings SET status = 'BESTAETIGT', datum_ausgabe = COALESCE($2, datum_ausgabe) WHERE id = $1", [
    bookingId, issueDate?.toISOString() ?? null,
  ])
  return true
}

export async function confirmQuoteBooking(bookingId: number, query?: TxQuery): Promise<void> {
  const write = query ?? getDb().query
  await write("UPDATE bookings SET status = 'BESTAETIGT' WHERE id = $1", [bookingId])
  if (!query) revalidateBookingPaths()
}

export async function releaseQuoteBooking(bookingId: number | null | undefined): Promise<void> {
  if (!bookingId) return
  const sql = getDb()
  await sql`UPDATE bookings SET status = 'STORNIERT' WHERE id = ${bookingId} AND status <> 'STORNIERT'`
  revalidateBookingPaths()
}

export async function finalizeQuoteBookingOnPayment(
  quoteId: number,
  quote: Pick<QuoteRequest, "booking_id" | "config_json" | "paid_at" | "submitted_at" | "fulfillment_status">,
  options?: {
    leadEmail?: string
    leadName?: string | null
    leadFirma?: string | null
    query?: TxQuery
  },
): Promise<{ success: boolean; bookingId?: number; error?: string; stockUnavailable?: boolean }> {
  const config = quote.config_json
  let bookingId: number | undefined

  if (config.modus === "miete" && config.von) {
    if (quote.booking_id) {
      await confirmQuoteBooking(quote.booking_id, options?.query)
      bookingId = quote.booking_id
    } else {
      const result = await createN8nBooking({
        produkt: config.produkt,
        modus: config.modus,
        menge: config.menge,
        von: config.von,
        bis: config.bis || config.von,
        kanalanzahl:
          resolveLagerKanalanzahl(config.produkt, config.kanalanzahl),
        kunde_email: options?.leadEmail,
        event: `Auftrag #${quoteId}`,
        status: "BESTAETIGT",
      }, options?.query)

      if (!result.success) {
        return { success: false, error: result.error || "Mietbuchung fehlgeschlagen" }
      }

      const newBookingId = result.data?.id as number | undefined
      if (!newBookingId) {
        return { success: false, error: "Mietbuchung konnte nicht angelegt werden" }
      }

      bookingId = newBookingId
      await linkQuoteToBooking(quoteId, newBookingId, options?.query)
    }
  } else if (config.modus === "kauf") {
    if (quote.booking_id) {
      const confirm = (query: TxQuery) => confirmSaleReservation(quote.booking_id!, getFulfillmentDueDate(quote), query)
      const confirmed = options?.query ? await confirm(options.query) : await withInteractiveTransaction(confirm)
      return confirmed ? { success: true, bookingId: quote.booking_id }
        : { success: false, stockUnavailable: true, error: "Die Verkaufsreservierung ist nicht mehr aktiv." }
    }
    const produkt = String(config.produkt || "").toLowerCase()
    if (!isWristlinkProdukt(produkt)) {
      return { success: false, error: `Unbekanntes Produkt: ${config.produkt}` }
    }

    const kanalanzahl = resolveLagerKanalanzahl(produkt, config.kanalanzahl)
    const allocation = await findBestSaleAllocation(produkt, config.menge, kanalanzahl)

    if (!allocation) {
      return { success: false, stockUnavailable: true, error: "Keine passende Charge mit ausreichendem Bestand gefunden." }
    }

    const dueDate = getFulfillmentDueDate(quote)
    const datumAusgabe = dueDate || (quote.paid_at ? new Date(quote.paid_at) : new Date())
    const customerName =
      config.kontaktFirma ||
      config.kontaktName ||
      options?.leadFirma ||
      options?.leadName ||
      options?.leadEmail

    const result = await createBookingInternal({
      bookingType: "VERKAUF",
      status: "BESTAETIGT",
      customerName: customerName || undefined,
      datumAusgabe,
      bemerkung: `Auftrag #${quoteId}`,
      items: [{
        groupId: allocation.groupId,
        batchId: allocation.batchId,
        anzahl: config.menge,
      }],
    }, options?.query)

    if (!result.success) {
      return { success: false, error: result.error || "Verkaufsbuchung fehlgeschlagen" }
    }

    const newBookingId = result.data?.id as number | undefined
    if (!newBookingId) {
      return { success: false, error: "Verkaufsbuchung konnte nicht angelegt werden" }
    }

    bookingId = newBookingId
    await linkQuoteToBooking(quoteId, newBookingId, options?.query)
  }

  if (!options?.query) revalidateBookingPaths()
  return { success: true, bookingId }
}
