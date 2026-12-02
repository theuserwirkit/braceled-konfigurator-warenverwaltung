import "server-only"

// Interne Buchungslogik ohne "use server"-Export: wird von serverseitigen, nicht
// Session-gebundenen Aufrufern verwendet (n8n-Webhook-Buchungen, Stripe-Zahlungsabschluss
// über lib/actions/quote-booking-internal.ts). Dadurch ist diese Funktion nie Teil der
// Server-Actions-Oberfläche und kann nicht direkt aus dem Client aufgerufen werden.
// Die öffentliche, auth-geschützte Variante ist createBooking in lib/actions/bookings.ts.

import { withInteractiveTransaction, acquireResourceLocks, type TxQuery, type SqlRow } from "@/lib/db"
import { revalidatePath } from "next/cache"
import type { CreateBookingInput } from "@/lib/types"
import {
  getAvailabilityForGroupInternal,
  getAvailabilityForGroupBatchesByDateRange,
  getBaseAvailabilityByDateRangeInternal,
} from "@/lib/actions/bookings"
import { resolveSkuId, resolveLotId } from "@/lib/actions/sku-lot-internal"
import { resolveMieteBookingWindow } from "@/lib/utils/booking"
import { readRentalReturnProgress } from "@/lib/actions/rental-stock-internal"
import { rentalStockKey } from "@/lib/rental-stock"

type BookingWriteResult =
  | { success: true; data: SqlRow }
  | { success: false; error: string }

/**
 * C-04/C-06: zentraler Schreib-Choke-Point für alle Buchungsanlagen (n8n-Reservierungen,
 * Verkaufsbuchung beim Zahlungsabschluss, manuelle Admin-Buchungen, Rückgaben). Der
 * Verfügbarkeits-Check und der eigentliche Schreibvorgang laufen gemeinsam unter einem
 * Advisory-Lock auf die betroffene(n) (Gruppe, Charge)-Ressource(n) in EINER echten,
 * interaktiven Transaktion.
 * Dadurch ist es unerheblich, wer den Aufruf auslöst (n8n-Webhook, Stripe-Payment,
 * Admin-UI) — zwei parallele Aufrufe für dieselbe Ressource können nicht mehr beide den
 * "genug verfügbar"-Zweig durchlaufen, bevor einer von beiden committet hat: der zweite
 * sieht nach Lock-Erwerb den bereits committeten Stand und bekommt ggf. die reguläre
 * "nicht genügend verfügbar"-Fehlermeldung statt eine stille Überbuchung.
 *
 * Verfügbarkeit unter Lock:
 * - VERKAUF: Point-Stock via getAvailabilityForGroupInternal
 * - MIETE_AUSGABE: resolveMieteBookingWindow (Ausgabedatum Pflicht, Rückgabe +3 Tage
 *   Fallback) + Kalender+Buffer via getAvailabilityForGroupBatchesByDateRange
 *   — inventory_lots.menge ist NICHT die Quelle der Wahrheit für Miet-Verfügbarkeit
 * - MIETE_RUECKGABE: offene Positionen der referenzierten Mietbuchung
 */
export async function createBookingInternal(
  submitted: CreateBookingInput,
  transactionQuery?: TxQuery,
): Promise<BookingWriteResult> {
  try {
    const isReturn = submitted.bookingType === "MIETE_RUECKGABE"
    const validQuantity = (value: number) => Number.isSafeInteger(value) && value >= 0
    const allItems = [...submitted.items, ...(submitted.baseItems ?? [])]
    if (allItems.some((item) => !validQuantity(item.anzahl) || !validQuantity(item.anzahlFehlt ?? 0))) {
      return { success: false, error: "Ungültige Menge" }
    }
    if (isReturn && !submitted.referenceRentalId) {
      return { success: false, error: "Bitte die Rückgabe aus der zugehörigen Buchung öffnen." }
    }
    const hasQuantity = (item: { anzahl: number; anzahlFehlt?: number }) =>
      item.anzahl > 0 || (isReturn && (item.anzahlFehlt ?? 0) > 0)
    const input = {
      ...submitted,
      items: submitted.items.filter(hasQuantity),
      baseItems: (submitted.baseItems ?? []).filter(hasQuantity),
    }
    if (!input.items.length && !input.baseItems.length) {
      return { success: false, error: "Bitte mindestens eine Position mit Menge erfassen." }
    }

    const lockKeys = input.items.map((item) => `band:${item.groupId}:${item.batchId ?? input.batchId ?? null}`)
    lockKeys.push(...input.baseItems.map((item) => `base:${item.baseId}`))
    if (isReturn) lockKeys.push(`rental-return:${input.referenceRentalId}`)

    const writeBooking = async (query: TxQuery): Promise<BookingWriteResult> => {
      if (isReturn) {
        const orders = await query(`SELECT status FROM quote_requests WHERE booking_id = $1 ORDER BY id FOR UPDATE`, [input.referenceRentalId])
        if (orders.length && orders.every((order) => order.status !== "paid")) {
          return { success: false, error: "Der Auftrag ist noch nicht für die Rückgabe freigegeben." }
        }
      }
      await acquireResourceLocks(query, lockKeys)

      let mieteAusgabe: Date | undefined = input.datumAusgabe
      let mieteRueckgabe: Date | undefined = input.datumRueckgabeGeplant

      let customerId: number | null = null
      if (isReturn) {
        const rentalId = input.referenceRentalId!
        const [rental] = await query(`SELECT customer_id FROM bookings WHERE id = $1 AND status IS DISTINCT FROM 'STORNIERT' AND status IS DISTINCT FROM 'ANFRAGE'`, [rentalId])
        const progress = (await readRentalReturnProgress([rentalId], query)).get(rentalId)
        if (!rental || !progress) return { success: false, error: "Mietbuchung für die Rückgabe fehlt." }
        if (input.expectedReturnBookingIds && (progress.returnBookingIds.length !== input.expectedReturnBookingIds.length ||
          input.expectedReturnBookingIds.some((id) => !progress.returnBookingIds.includes(id)))) {
          return { success: false, error: "Inzwischen wurde eine Rückgabe gebucht. Bitte öffne den Dialog erneut und prüfe die offenen Mengen." }
        }
        customerId = rental.customer_id == null ? null : Number(rental.customer_id)
        const open = new Map(progress.positions.map((position) => [rentalStockKey(position), position.open]))
        const submittedPositions = [
          ...input.items.map((item) => ({ ...item, key: rentalStockKey({ groupId: item.groupId, batchId: item.batchId ?? input.batchId ?? null, baseId: null }) })),
          ...input.baseItems.map((item) => ({ ...item, key: rentalStockKey({ groupId: null, batchId: null, baseId: item.baseId }) })),
        ]
        for (const item of submittedPositions) {
          const left = (open.get(item.key) ?? 0) - item.anzahl - (item.anzahlFehlt ?? 0)
          if (left < 0) return { success: false, error: "Die Rückgabe überschreitet die offene Menge einer Charge oder Basis. Bitte lade die Mietbuchung erneut." }
          open.set(item.key, left)
        }
      }

      if (input.bookingType === "VERKAUF") {
        for (const item of input.items) {
          const availability = await getAvailabilityForGroupInternal(item.groupId, item.batchId || input.batchId, query)
          if (availability.verfuegbar < item.anzahl) {
            const groups = await query(`SELECT name FROM groups WHERE id = $1`, [item.groupId])
            const batchId = item.batchId || input.batchId
            const batches = batchId ? await query(`SELECT code FROM batches WHERE id = $1`, [batchId]) : []
            return {
              success: false,
              error: `Nicht genügend verfügbare Artikel für ${groups[0]?.name || "Gruppe"} mit Charge ${batches[0]?.code || ""}. Verfügbar: ${availability.verfuegbar}, Angefordert: ${item.anzahl}`,
            }
          }
        }
      }

      if (input.bookingType === "MIETE_AUSGABE") {
        const window = resolveMieteBookingWindow({
          datumAusgabe: input.datumAusgabe,
          datumRueckgabeGeplant: input.datumRueckgabeGeplant,
        })
        if (!window.ok) {
          return { success: false, error: window.error }
        }
        mieteAusgabe = window.ausgabe
        mieteRueckgabe = window.rueckgabe
        const rows = await getAvailabilityForGroupBatchesByDateRange(
          input.items.map(({ groupId }) => groupId), window.ausgabe, window.rueckgabe, { query },
        )
        const remaining = new Map(rows.map(({ groupId, batchId, verfuegbar }) => [`${groupId}:${batchId}`, verfuegbar]))
        for (const item of input.items) {
          const batchId = item.batchId || input.batchId
          if (!batchId) {
            return { success: false, error: "Mietbuchung braucht Charge (batchId)" }
          }
          const key = `${item.groupId}:${batchId}`
          const verfuegbar = remaining.get(key) ?? 0
          if (verfuegbar < item.anzahl) {
            const groups = await query(`SELECT name FROM groups WHERE id = $1`, [item.groupId])
            const batches = await query(`SELECT code FROM batches WHERE id = $1`, [batchId])
            return {
              success: false,
              error: `Nicht genügend verfügbare Artikel für ${groups[0]?.name || "Gruppe"} mit Charge ${batches[0]?.code || ""}. Verfügbar: ${verfuegbar}, Angefordert: ${item.anzahl}`,
            }
          }
          remaining.set(key, verfuegbar - item.anzahl)
        }
        const baseQuantities = new Map<number, number>()
        for (const item of input.baseItems) {
          baseQuantities.set(item.baseId, (baseQuantities.get(item.baseId) ?? 0) + item.anzahl)
        }
        for (const [baseId, quantity] of baseQuantities) {
          const availability = await getBaseAvailabilityByDateRangeInternal(baseId, window.ausgabe, window.rueckgabe, { query })
          if (availability.verfuegbar < quantity) return { success: false, error: "Die Basis-Station ist im gewählten Zeitraum nicht ausreichend verfügbar." }
        }
      }

      if (!isReturn && input.customerName) {
        const existing = await query(
          `SELECT id, name FROM customers WHERE LOWER(name) = LOWER($1) LIMIT 1`,
          [input.customerName],
        )
        if (existing.length > 0) {
          customerId = Number(existing[0].id)
        } else {
          const newCustomer = await query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [
            input.customerName,
          ])
          customerId = Number(newCustomer[0].id)
        }
      }

      const datumAusgabeIso =
        input.bookingType === "MIETE_AUSGABE"
          ? mieteAusgabe?.toISOString() || null
          : input.datumAusgabe?.toISOString() || null
      const datumRueckgabeIso =
        input.bookingType === "MIETE_AUSGABE"
          ? mieteRueckgabe?.toISOString() || null
          : input.datumRueckgabeGeplant?.toISOString() || null

      const bookings = await query(
        `INSERT INTO bookings (booking_type, status, customer_id, datum_ausgabe, datum_rueckgabe_geplant, datum_rueckgabe_ist, reference_rental_id, bemerkung)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          input.bookingType,
          isReturn ? "BESTAETIGT" : input.status || "BESTAETIGT",
          customerId,
          datumAusgabeIso,
          datumRueckgabeIso,
          isReturn ? new Date().toISOString() : input.datumRueckgabeIst?.toISOString() || null,
          input.referenceRentalId || null,
          input.bemerkung || null,
        ],
      )
      const booking = bookings[0]

      for (const item of input.items) {
        const skuId = await resolveSkuId(query, item.groupId)
        const batchIdToUse = item.batchId || input.batchId
        const lotId = await resolveInventoryLotForBookingItem(query, {
          skuId,
          batchIdToUse,
          bookingType: input.bookingType,
          status: input.status,
          anzahl: item.anzahl,
          anzahlFehlt: item.anzahlFehlt ?? 0,
        })

        const anzahlFehlt = item.anzahlFehlt !== undefined && item.anzahlFehlt > 0 ? item.anzahlFehlt : 0
        await query(
          `INSERT INTO booking_items (booking_id, group_id, sku_id, lot_id, batch_id, anzahl, anzahl_fehlt)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [booking.id, item.groupId, skuId, lotId, batchIdToUse ?? null, item.anzahl, anzahlFehlt],
        )
      }

      if (input.baseItems && input.baseItems.length > 0) {
        for (const baseItem of input.baseItems) {
          const anzahlFehlt =
            baseItem.anzahlFehlt !== undefined && baseItem.anzahlFehlt > 0 ? baseItem.anzahlFehlt : 0
          await query(
            `INSERT INTO booking_items (booking_id, base_id, anzahl_basen, anzahl, anzahl_fehlt)
             VALUES ($1, $2, $3, $4, $5)`,
            [booking.id, baseItem.baseId, baseItem.anzahl, baseItem.anzahl, anzahlFehlt],
          )
        }
      }

      if (isReturn) {
        await query(`UPDATE quote_requests SET return_booking_id = $1, updated_at = NOW() WHERE booking_id = $2`,
          [booking.id, input.referenceRentalId])
      }
      return { success: true, data: booking }
    }

    if (transactionQuery) return await writeBooking(transactionQuery)
    const result = await withInteractiveTransaction(writeBooking, { isolationLevel: "ReadCommitted" })
    if (result.success) {
      revalidatePath("/")
      revalidatePath("/admin")
      revalidatePath("/kalender")
      revalidatePath("/warenverwaltung/buchungen")
      if (isReturn) revalidatePath("/warenverwaltung/auftraege/[id]", "page")
    }
    return result
  } catch (error) {
    if (transactionQuery) throw error
    return { success: false, error: "Fehler beim Erstellen der Buchung" }
  }
}

/**
 * Ersetzt das vorherige Check-then-Update-Pattern (SELECT menge, dann UPDATE menge = alt+delta)
 * durch ein atomares Single-Statement-UPDATE/UPSERT — verhindert einen Lost-Update selbst ohne
 * Advisory-Lock, da Postgres `SET menge = menge + $delta` pro Zeile atomar ausführt. Verhalten
 * bei fehlendem Lot bleibt identisch zur bisherigen Logik (nur ZUGANG legt einen neuen Lot an;
 * VERKAUF/MIETE_RUECKGABE ohne bestehenden Lot ändern nichts; MIETE_AUSGABE liest nur).
 */
async function resolveInventoryLotForBookingItem(
  query: TxQuery,
  params: {
    skuId: number
    batchIdToUse: number | undefined
    bookingType: CreateBookingInput["bookingType"]
    status?: CreateBookingInput["status"]
    anzahl: number
    anzahlFehlt: number
  },
): Promise<number | null> {
  const { skuId, batchIdToUse, bookingType, status, anzahl, anzahlFehlt } = params
  if (!batchIdToUse) return null

  if (bookingType === "ZUGANG") {
    const upserted = await query(
      `INSERT INTO inventory_lots (sku_id, batch_id, menge) VALUES ($1, $2, $3)
       ON CONFLICT (sku_id, batch_id) DO UPDATE SET menge = inventory_lots.menge + EXCLUDED.menge
       RETURNING id`,
      [skuId, batchIdToUse, anzahl],
    )
    return Number(upserted[0].id)
  }

  if (bookingType === "VERKAUF" && status !== "ANFRAGE") {
    const updated = await query(
      `UPDATE inventory_lots SET menge = menge - $1 WHERE sku_id = $2 AND batch_id = $3 RETURNING id`,
      [anzahl, skuId, batchIdToUse],
    )
    return updated.length > 0 ? Number(updated[0].id) : null
  }

  if (bookingType === "MIETE_RUECKGABE") {
    const updated = await query(
      `UPDATE inventory_lots SET menge = GREATEST(0, menge - $1) WHERE sku_id = $2 AND batch_id = $3 RETURNING id`,
      [anzahlFehlt, skuId, batchIdToUse],
    )
    return updated.length > 0 ? Number(updated[0].id) : null
  }

  // MIETE_AUSGABE: menge (Lagerbestand) bleibt unverändert, nur Lot-Referenz für Nachverfolgung.
  return resolveLotId(query, skuId, batchIdToUse)
}
