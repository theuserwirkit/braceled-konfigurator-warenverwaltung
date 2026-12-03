import "server-only"

import { acquireResourceLocks, type SqlRow, type TxQuery, withInteractiveTransaction } from "@/lib/db"
import { reconcileBandLots } from "@/lib/actions/band-lots-internal"
import { readBandBalances, readRentalAvailability, readRentalReturnProgress, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"
import { resolveSkuId, resolveLotId } from "@/lib/actions/sku-lot-internal"
import { stockPositionKey, type RentalWindow } from "@/lib/rental-stock"
import type { CreateBookingInput } from "@/lib/types"
import { resolveMieteBookingWindow } from "@/lib/utils/booking"
import { revalidatePath } from "next/cache"

type BookingWriteResult =
  | { success: true; data: SqlRow }
  | { success: false; error: string }

const RETURN_REQUEST_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const positive = (value: number) => Number.isSafeInteger(value) && value > 0
const quantityValid = (value: number) => Number.isSafeInteger(value) && value >= 0
const returnableSteps = ["versandt", "ruecksendung_angekommen", "zurueckgepackt"]
const needsAvailability = ["MIETE_AUSGABE", "VERKAUF"]

export function revalidateWarehouseBookings() {
  revalidatePath("/")
  revalidatePath("/admin")
  revalidatePath("/kalender")
  revalidatePath("/warenverwaltung")
  revalidatePath("/warenverwaltung/buchungen")
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath("/warenverwaltung/auftraege/[id]", "page")
}

async function writeRentalReturn(query: TxQuery, input: CreateBookingInput): Promise<BookingWriteResult> {
  const { referenceRentalId, returnRequestId, expectedReturnBookingIds, returnItems } = input
  if (!referenceRentalId || !positive(referenceRentalId) || !returnRequestId || !RETURN_REQUEST_ID.test(returnRequestId) || !returnItems?.length ||
    !Array.isArray(expectedReturnBookingIds) || expectedReturnBookingIds.some((id) => !positive(id))) {
    return { success: false, error: "Bitte die Rückgabe aus der zugehörigen Buchung öffnen und die Mengen eingeben." }
  }
  if (returnItems.some(({ rentalItemId, anzahl, anzahlFehlt }) => !positive(rentalItemId) ||
    !quantityValid(anzahl) || !quantityValid(anzahlFehlt) || anzahl + anzahlFehlt === 0) ||
    new Set(returnItems.map(({ rentalItemId }) => rentalItemId)).size !== returnItems.length) {
    return { success: false, error: "Bitte gültige Rückgabemengen je Ausgabeposition angeben." }
  }

  const orders = await query(
    `SELECT id, status, fulfillment_status FROM quote_requests WHERE booking_id = $1 ORDER BY id FOR UPDATE`,
    [referenceRentalId],
  )
  const [rental] = await query("SELECT * FROM bookings WHERE id = $1 FOR UPDATE", [referenceRentalId])
  if (!rental || rental.status !== "BESTAETIGT" || orders.length > 1 ||
    orders.some((order) => order.status !== "paid" || !returnableSteps.includes(order.fulfillment_status))) {
    return { success: false, error: "Die bestätigte und ausgegebene Mietbuchung wurde nicht gefunden." }
  }

  const [replay] = await query("SELECT * FROM bookings WHERE return_request_id = $1", [returnRequestId])
  if (replay) {
    const saved = await query(`SELECT reference_rental_item_id, anzahl, anzahl_fehlt FROM booking_items WHERE booking_id = $1`, [replay.id])
    const matches = saved.length === returnItems.length && returnItems.every((item) => saved.some((row) =>
      Number(row.reference_rental_item_id) === item.rentalItemId && Number(row.anzahl) === item.anzahl &&
      Number(row.anzahl_fehlt ?? 0) === item.anzahlFehlt))
    return matches && Number(replay.reference_rental_id) === referenceRentalId && replay.status !== "STORNIERT"
      ? { success: true, data: replay }
      : { success: false, error: "Diese Rückgabe wurde bereits mit anderen Angaben erfasst." }
  }

  const progress = (await readRentalReturnProgress([referenceRentalId], query)).get(referenceRentalId)
  if (!progress || expectedReturnBookingIds.length !== progress.returnBookingIds.length ||
    progress.returnBookingIds.some((id) => !expectedReturnBookingIds.includes(id))) {
    return { success: false, error: "Inzwischen wurde eine Rückgabe geändert oder gebucht. Bitte den Dialog erneut öffnen." }
  }
  const positions = new Map(progress.positions.map((position) => [position.itemId, position]))
  for (const { rentalItemId, anzahl, anzahlFehlt } of returnItems) {
    const position = positions.get(rentalItemId)
    if (!position || anzahl + anzahlFehlt > position.open) {
      return { success: false, error: "Mindestens eine Menge übersteigt den noch offenen Bestand einer Ausgabeposition. Bitte den Dialog erneut öffnen." }
    }
  }
  const changedPositions = returnItems.map(({ rentalItemId }) => positions.get(rentalItemId)!)
  await acquireResourceLocks(query, changedPositions.map(stockPositionKey))

  const [booking] = await query(
    `INSERT INTO bookings (booking_type, status, customer_id, datum_rueckgabe_ist, reference_rental_id, return_request_id, bemerkung)
     VALUES ('MIETE_RUECKGABE', 'BESTAETIGT', $1, NOW(), $2, $3, $4) RETURNING *`,
    [rental.customer_id, referenceRentalId, returnRequestId, input.bemerkung || null],
  )
  for (const { rentalItemId, anzahl, anzahlFehlt } of returnItems) {
    await query(
      `INSERT INTO booking_items (booking_id, group_id, sku_id, lot_id, batch_id, base_id, anzahl, anzahl_fehlt,
        anzahl_basen, reference_rental_item_id, movement_mode)
       SELECT $1, group_id, sku_id, lot_id, batch_id, base_id, $2, $3,
        CASE WHEN base_id IS NULL THEN 0 ELSE $2 END, id, 'miete'
       FROM booking_items WHERE id = $4 AND booking_id = $5`,
      [booking.id, anzahl, anzahlFehlt, rentalItemId, referenceRentalId],
    )
  }
  await reconcileBandLots(query, changedPositions.flatMap(({ groupId, batchId }) =>
    groupId == null ? [] : [{ groupId, batchId }]))
  if (orders.length) {
    await query("UPDATE quote_requests SET return_booking_id = $1, updated_at = NOW() WHERE id = $2", [booking.id, orders[0].id])
  }
  return { success: true, data: booking }
}

async function writeOutgoingBooking(query: TxQuery, input: CreateBookingInput, minimumWindow?: RentalWindow): Promise<BookingWriteResult> {
  const items = input.items ?? []
  const bases = input.baseItems ?? []
  const batchIdFor = (item: { batchId?: number }) => item.batchId ?? input.batchId ?? null
  if ((!items.length && !bases.length) ||
    items.some((item) => !positive(item.groupId) || !positive(item.anzahl) || !positive(batchIdFor(item) ?? 0)) ||
    bases.some((item) => !positive(item.baseId) || !positive(item.anzahl))) {
    return { success: false, error: "Bitte gültige Mengen, Gruppen, Chargen und Basisstationen wählen." }
  }

  let departure = input.datumAusgabe
  let plannedReturn = input.datumRueckgabeGeplant
  if (input.bookingType === "MIETE_AUSGABE") {
    const window = resolveMieteBookingWindow({ datumAusgabe: departure, datumRueckgabeGeplant: plannedReturn })
    if (!window.ok) return { success: false, error: window.error }
    departure = window.ausgabe
    plannedReturn = window.rueckgabe
  }

  const bandQuantities = new Map<string, { groupId: number; batchId: number; quantity: number }>()
  for (const item of items) {
    const batchId = batchIdFor(item)!
    const key = stockPositionKey({ groupId: item.groupId, batchId, baseId: null })
    bandQuantities.set(key, { groupId: item.groupId, batchId, quantity: (bandQuantities.get(key)?.quantity ?? 0) + item.anzahl })
  }
  const baseQuantities = new Map<number, number>()
  for (const item of bases) baseQuantities.set(item.baseId, (baseQuantities.get(item.baseId) ?? 0) + item.anzahl)
  await acquireResourceLocks(query, [...bandQuantities.keys(), ...[...baseQuantities.keys()].map((id) => `base:${id}`)])

  if (needsAvailability.includes(input.bookingType)) {
    const sale = input.bookingType === "VERKAUF"
    const from = sale ? new Date() : departure!
    const to = sale ? STOCK_FOREVER : plannedReturn!
    const options = { query, permanent: sale, minimumWindow }
    const groupIds = items.map(({ groupId }) => groupId)
    const [availableBands, availableBases] = await Promise.all([
      sale ? readBandBalances(groupIds, { query }) : readRentalAvailability({ groupIds }, from, to, options),
      readRentalAvailability({ baseIds: [...baseQuantities.keys()] }, from, to, options),
    ])
    const bandStock = new Map(availableBands.map((line) => [stockPositionKey({ ...line, baseId: null }), line.verfuegbar]))
    for (const [key, { groupId, batchId, quantity }] of bandQuantities) {
      const available = bandStock.get(key) ?? 0
      if (available < quantity) {
        const [group] = await query("SELECT name FROM groups WHERE id = $1", [groupId])
        const [batch] = await query("SELECT code FROM batches WHERE id = $1", [batchId])
        return { success: false, error: `${group?.name ?? "Gruppe"} / ${batch?.code ?? "Charge"}: ${available} verfügbar, ${quantity} benötigt.` }
      }
    }
    const baseStock = new Map(availableBases.map(({ baseId, verfuegbar }) => [baseId, verfuegbar]))
    if ([...baseQuantities].some(([id, quantity]) => (baseStock.get(id) ?? 0) < quantity)) {
      return { success: false, error: "Mindestens eine Basisstation ist nicht ausreichend verfügbar." }
    }
  }

  let customerId = input.customerId ?? null
  if (customerId == null && input.customerName) {
    const [existing] = await query("SELECT id FROM customers WHERE LOWER(name) = LOWER($1) ORDER BY id LIMIT 1", [input.customerName])
    const [customer] = existing ? [existing] : await query("INSERT INTO customers (name) VALUES ($1) RETURNING id", [input.customerName])
    customerId = Number(customer.id)
  }
  const [booking] = await query(
    `INSERT INTO bookings (booking_type, status, customer_id, datum_ausgabe, datum_rueckgabe_geplant, bemerkung)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [input.bookingType, input.status || "BESTAETIGT", customerId, departure?.toISOString() ?? null, plannedReturn?.toISOString() ?? null, input.bemerkung || null],
  )

  for (const { groupId, batchId, quantity } of bandQuantities.values()) {
    const skuId = await resolveSkuId(query, groupId)
    if (input.bookingType === "ZUGANG") {
      await query(
        "INSERT INTO inventory_lots (sku_id, batch_id, menge) VALUES ($1, $2, 0) ON CONFLICT (sku_id, batch_id) DO NOTHING",
        [skuId, batchId],
      )
    }
    const lotId = await resolveLotId(query, skuId, batchId)
    await query(
      `INSERT INTO booking_items (booking_id, group_id, sku_id, lot_id, batch_id, anzahl)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [booking.id, groupId, skuId, lotId, batchId, quantity],
    )
  }
  const mode = input.bookingType === "VERKAUF" ? "kauf" : input.bookingType === "MIETE_AUSGABE" ? "miete" : null
  for (const [id, quantity] of baseQuantities) {
    await query(`INSERT INTO booking_items (booking_id, base_id, anzahl_basen, anzahl, movement_mode)
      VALUES ($1, $2, $3, $3, $4)`, [booking.id, id, quantity, mode])
  }
  if (input.bookingType !== "MIETE_AUSGABE") await reconcileBandLots(query, [...bandQuantities.values()])
  return { success: true, data: booking }
}

export async function createBookingInternal(input: CreateBookingInput, transactionQuery?: TxQuery, minimumWindow?: RentalWindow): Promise<BookingWriteResult> {
  if (!["ZUGANG", "VERKAUF", "MIETE_AUSGABE", "MIETE_RUECKGABE"].includes(input.bookingType) ||
    (input.status && !["ANFRAGE", "BESTAETIGT", "STORNIERT"].includes(input.status))) {
    return { success: false, error: "Ungültige Buchungsart oder ungültiger Status." }
  }
  const write = (query: TxQuery) => input.bookingType === "MIETE_RUECKGABE"
    ? writeRentalReturn(query, input)
    : writeOutgoingBooking(query, input, minimumWindow)
  if (transactionQuery) return write(transactionQuery)
  try {
    const result = await withInteractiveTransaction(write, { isolationLevel: "ReadCommitted" })
    if (result.success) revalidateWarehouseBookings()
    return result
  } catch {
    return { success: false, error: "Fehler beim Erstellen der Buchung" }
  }
}
