"use server"

import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction, acquireResourceLocks, type TxQuery } from "@/lib/db"
import { isAuthenticated, getUser, canEdit, requireRole } from "@/lib/auth"
import { toSafeErrorMessage } from "@/lib/safe-error"
import { resolveSkuId, resolveLotId } from "@/lib/actions/sku-lot-internal"
import { getBookingById, getAvailabilityForGroupBatchesByDateRange } from "@/lib/actions/bookings"
import { readBandBalances } from "@/lib/actions/band-stock-internal"
import { readRentalAvailability } from "@/lib/actions/rental-stock-internal"
import { resolveMieteBookingWindow } from "@/lib/utils/booking"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { fulfillmentStepRequiresFullAllocation, getWarehouseStepBlockMessage } from "@/lib/konfigurator/warehouse-fulfillment"
import { getQuoteAllocationReadiness, getQuoteStationInfo, getQuoteWarehouseSummary } from "@/lib/konfigurator/warehouse-summary"
import { resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import {
  suggestBandAllocation,
  type BandAllocationLine,
  type BandBatchPool,
} from "@/lib/konfigurator/band-allocation"
import { isWristlinkProdukt, resolveGroupsForProduct } from "@/lib/product-mapping"
import type { FulfillmentStatus, QuoteConfig, QuoteRequest, QuoteStatus } from "@/lib/konfigurator/types"
import type { RentalReturnProgress } from "@/lib/rental-stock"
import type { BookingWithRelations } from "@/lib/types"

async function ensureAuthed() {
  const authed = await isAuthenticated()
  if (!authed) throw new Error("Nicht authentifiziert")
}

const ACTIVE_QUOTE_STATUSES: QuoteStatus[] = [
  "submitted",
  "payment_pending",
  "approved",
  "paid",
]

export type QuoteStationInfo = {
  station: string
  stationModus: string
  gruppen: number
  baenderProGruppe: number
}

export type QuoteWarehouseBaseOption = {
  id: number
  bezeichnung: string
  hersteller: string
  kanalanzahl: number
  seriennummer: string | null
  verfuegbar: number
}

export type QuoteWarehouseData = {
  quoteId: number
  modus: string
  menge: number
  bookingId: number | null
  returnBookingId: number | null
  primaryBooking: BookingWithRelations | null
  returnProgress: RentalReturnProgress | null
  returnRequired: boolean
  stationInfo: QuoteStationInfo | null
  availableBases: QuoteWarehouseBaseOption[]
  bandBatchPools: BandBatchPool[]
}

function resolveKanalanzahlForBases(config: QuoteConfig): number {
  return resolveLagerKanalanzahl(config.produkt, config.kanalanzahl) ?? 1
}

function allocationWindow(quote: Pick<QuoteRequest, "config_json">, booking: Pick<BookingWithRelations, "booking_type" | "datum_ausgabe" | "datum_rueckgabe_geplant"> | null) {
  const from = booking?.booking_type === "MIETE_AUSGABE" ? booking.datum_ausgabe : quote.config_json.von || booking?.datum_ausgabe
  const to = booking?.booking_type === "MIETE_AUSGABE" ? booking.datum_rueckgabe_geplant : quote.config_json.bis || quote.config_json.von
  return resolveMieteBookingWindow({ datumAusgabe: from ? new Date(from) : null, datumRueckgabeGeplant: to ? new Date(to) : null })
}

async function baseAvailability(quote: QuoteRequest, booking: BookingWithRelations | null, baseIds: number[], query?: TxQuery) {
  const rented = quote.config_json.station === "pro" || (quote.config_json.stationModus || quote.config_json.modus) === "miete"
  const window = rented ? allocationWindow(quote, booking) : null
  if (window && !window.ok) return new Map<number, number>()
  const rows = await readRentalAvailability({ baseIds }, window?.ausgabe ?? new Date(), window?.rueckgabe ?? new Date("9999-12-31T00:00:00Z"), {
    excludeBookingId: booking?.id, query,
  })
  return new Map(rows.flatMap(({ baseId, verfuegbar }) => baseId == null ? [] : [[
    baseId, verfuegbar + (rented ? 0 : (booking?.items ?? [])
      .filter((item) => item.base_id === baseId).reduce((sum, item) => sum + (item.anzahl_basen || item.anzahl), 0)),
  ]]))
}

async function loadAvailableBases(quote: QuoteRequest, booking: BookingWithRelations | null): Promise<QuoteWarehouseBaseOption[]> {
  const station = quote.config_json.station?.toLowerCase()
  const kanalanzahl = resolveKanalanzahlForBases(quote.config_json)
  const rows = await getDb()`
    SELECT id, bezeichnung, hersteller, kanalanzahl, seriennummer
    FROM bases WHERE station_typ = ${station} AND kanalanzahl = ${kanalanzahl}
    ORDER BY bezeichnung ASC
  `
  const availability = await baseAvailability(quote, booking, rows.map((row) => Number(row.id)))
  return rows.map((row) => ({
    id: Number(row.id),
    bezeichnung: String(row.bezeichnung),
    hersteller: String(row.hersteller ?? ""),
    kanalanzahl: Number(row.kanalanzahl),
    seriennummer: row.seriennummer ? String(row.seriennummer) : null,
    verfuegbar: availability.get(Number(row.id)) ?? 0,
  }))
}

async function loadAllocationOptions(quote: QuoteRequest, primaryBooking: BookingWithRelations | null) {
  const stationInfo = getQuoteStationInfo(quote.config_json)
  const [availableBases, bandBatchPools] = await Promise.all([
    stationInfo ? loadAvailableBases(quote, primaryBooking) : [],
    loadBandBatchPools(quote, primaryBooking),
  ])
  return { availableBases, bandBatchPools }
}

export async function getQuoteWarehouseData(quoteId: number): Promise<QuoteWarehouseData> {
  await ensureAuthed()
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) throw new Error("Anfrage nicht gefunden")

  const summary = await getQuoteWarehouseSummary(quote)
  const options = await loadAllocationOptions(quote, summary.primaryBooking)
  return {
    quoteId: quote.id,
    modus: quote.config_json.modus,
    menge: quote.config_json.menge,
    bookingId: quote.booking_id,
    returnBookingId: quote.return_booking_id,
    ...summary,
    ...options,
  }
}

export async function getQuoteWarehouseAllocationOptions(quoteId: number, mode: "allocation" | "reservation" = "allocation") {
  await requireRole(["ADMIN", "EDITOR"])
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote || quote.archived_at || !ACTIVE_QUOTE_STATUSES.includes(quote.status)) return null
  const storedBooking = quote.booking_id ? await getBookingById(quote.booking_id) : null
  const booking = storedBooking?.status === "STORNIERT" ? null : storedBooking
  if (mode === "reservation" ? booking || quote.status === "paid" : !booking) return null
  const options = mode === "reservation"
    ? { availableBases: [], bandBatchPools: await loadBandBatchPools(quote, null) }
    : await loadAllocationOptions(quote, booking)
  return {
    booking,
    requiredMenge: quote.config_json.menge,
    stationInfo: mode === "reservation" ? null : getQuoteStationInfo(quote.config_json),
    ...options,
  }
}

const ALLOCATION_REQUIRED_ERROR =
  "Bitte zuerst Leuchtgruppe und Charge im Lager-Panel zuweisen."

async function readAllocationReadiness(quoteId: number) {
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return { quote, bandComplete: false, baseComplete: false }
  const booking = quote.booking_id ? await getBookingById(quote.booking_id) : null
  return { quote, ...getQuoteAllocationReadiness(quote, booking) }
}

export async function isQuoteBaseAllocationComplete(quoteId: number): Promise<boolean> {
  return (await readAllocationReadiness(quoteId)).baseComplete
}

export async function isQuoteAllocationComplete(quoteId: number): Promise<boolean> {
  return (await readAllocationReadiness(quoteId)).bandComplete
}

export async function isQuoteWarehouseReadyForPrint(quoteId: number): Promise<boolean> {
  const { bandComplete, baseComplete } = await readAllocationReadiness(quoteId)
  return bandComplete && baseComplete
}

async function readWarehouseFulfillmentBlock(quoteId: number, step: FulfillmentStatus | null) {
  if (step === "vorbereitet") {
    const quote = await getQuoteByIdInternal(quoteId)
    return getWarehouseStepBlockMessage(step, {
      hasBooking: Boolean(quote?.booking_id),
      bandComplete: false,
      baseComplete: false,
    })
  }
  if (step && fulfillmentStepRequiresFullAllocation(step)) {
    const { quote, bandComplete, baseComplete } = await readAllocationReadiness(quoteId)
    return getWarehouseStepBlockMessage(step, {
      hasBooking: Boolean(quote?.booking_id), bandComplete, baseComplete,
    })
  }
  return null
}

export async function validateWarehouseForFulfillmentStep(
  quoteId: number,
  targetStep: FulfillmentStatus,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const error = await readWarehouseFulfillmentBlock(quoteId, targetStep)
  return error ? { ok: false, error } : { ok: true }
}

export async function getWarehouseFulfillmentBlockMessage(
  quoteId: number,
  nextStep: FulfillmentStatus | null,
): Promise<string | null> {
  await ensureAuthed()
  return readWarehouseFulfillmentBlock(quoteId, nextStep)
}

async function availableBandBalances(quote: QuoteRequest, booking: BookingWithRelations | null, groupIds: number[], query?: TxQuery) {
  if (quote.config_json.modus === "miete") {
    const window = allocationWindow(quote, booking)
    if (!window.ok) return []
    return getAvailabilityForGroupBatchesByDateRange(groupIds, window.ausgabe, window.rueckgabe, {
      excludeBookingId: booking?.id, query,
    })
  }
  const rows = await readBandBalances(groupIds, { query })
  const own = new Map<string, number>()
  for (const { group_id, batch_id, anzahl } of booking?.items ?? []) {
    const key = `${group_id}:${batch_id}`
    own.set(key, (own.get(key) ?? 0) + anzahl)
  }
  return rows.flatMap(({ groupId, batchId, verfuegbar, gesamtsumme, ...row }) => {
    if (batchId == null) return []
    const reserved = own.get(`${groupId}:${batchId}`) ?? 0
    return [{ ...row, groupId, batchId, verfuegbar: verfuegbar + reserved, gesamtsumme: gesamtsumme + reserved }]
  })
}

async function compatibleGroups(config: QuoteConfig) {
  const produkt = String(config.produkt || "").toLowerCase()
  return isWristlinkProdukt(produkt) ? resolveGroupsForProduct(produkt, resolveLagerKanalanzahl(produkt, config.kanalanzahl)) : []
}

async function loadBandBatchPools(quote: QuoteRequest, booking: BookingWithRelations | null): Promise<BandBatchPool[]> {
  const groups = await compatibleGroups(quote.config_json)
  const balances = await availableBandBalances(quote, booking, groups.map((group) => group.id))
  if (!balances.length) return []
  const batchIds = [...new Set(balances.map((row) => row.batchId))]
  const batches = await getDb()`SELECT id, code FROM batches WHERE id = ANY(${batchIds}::int[])`
  const groupNames = new Map(groups.map(({ id, name }) => [id, name]))
  const batchNames = new Map(batches.map(({ id, code }) => [Number(id), String(code)]))
  return balances.map((row) => ({
    ...row, groupName: groupNames.get(row.groupId) ?? "", batchCode: batchNames.get(row.batchId) ?? `#${row.batchId}`,
  })).sort((a, b) => b.verfuegbar - a.verfuegbar || a.groupId - b.groupId || a.batchId - b.batchId)
}

export async function getQuoteBandAllocationSuggestion(
  quoteId: number,
): Promise<BandAllocationLine[]> {
  await ensureAuthed()
  const data = await getQuoteWarehouseData(quoteId)
  return suggestBandAllocation(data.menge, data.bandBatchPools)
}

type AllocationLine = { groupId: number; batchId: number; anzahl: number }
type BaseAllocation = { baseId: number; anzahl?: number }
type AllocationChange = {
  bands?: AllocationLine[]
  base?: BaseAllocation
  moveBand?: { groupId: number; batchId: number; bookingItemId?: number }
  expectedItems?: Array<Pick<BookingWithRelations["items"][number], "id" | "group_id" | "batch_id" | "base_id" | "anzahl" | "anzahl_basen">>
}

function aggregateBands(items: AllocationLine[]) {
  const totals = new Map<string, AllocationLine>()
  for (const row of items) {
    const key = `${row.groupId}:${row.batchId}`
    totals.set(key, { ...row, anzahl: (totals.get(key)?.anzahl ?? 0) + row.anzahl })
  }
  return totals
}

export async function saveQuoteMaterialAllocation(
  quoteId: number,
  input: AllocationChange,
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!(await canEdit(await getUser()))) return { success: false, error: "Keine Berechtigung" }
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote?.booking_id) return { success: false, error: "Keine Buchung mit dieser Anfrage verknüpft" }
      if (quote.archived_at || !ACTIVE_QUOTE_STATUSES.includes(quote.status)) return { success: false, error: "Dieser Auftrag kann nicht mehr umgebucht werden." }
      const id = quote.booking_id
      const [bookingRow] = await query(`SELECT id, booking_type, status, datum_ausgabe, datum_rueckgabe_geplant FROM bookings WHERE id = $1 FOR UPDATE`, [id])
      if (!bookingRow || bookingRow.status === "STORNIERT" || !["MIETE_AUSGABE", "VERKAUF"].includes(bookingRow.booking_type)) {
        return { success: false, error: "Die Buchung ist für Materialzuweisungen nicht verfügbar." }
      }
      const itemRows = await query(`SELECT id, group_id, batch_id, base_id, anzahl, anzahl_basen, lot_id FROM booking_items WHERE booking_id = $1 ORDER BY id`, [id])
      const booking = { ...bookingRow, items: itemRows } as unknown as BookingWithRelations
      const oldBandItems = booking.items.filter((item) => item.group_id != null)
      const oldBaseItem = booking.items.find((item) => item.base_id != null)
      const oldBands = oldBandItems.flatMap(({ group_id, batch_id, anzahl }) => group_id == null || batch_id == null ? [] : [{ groupId: group_id, batchId: batch_id, anzahl }])
      const itemsById = new Map(booking.items.map((item) => [item.id, item]))
      if (input.expectedItems && (input.expectedItems.length !== itemsById.size || input.expectedItems.some((expected) => {
        const actual = itemsById.get(expected.id)
        return !actual || actual.group_id !== expected.group_id || actual.batch_id !== expected.batch_id ||
          (actual.base_id ?? null) !== (expected.base_id ?? null) || actual.anzahl !== expected.anzahl ||
          (actual.anzahl_basen ?? 0) !== (expected.anzahl_basen ?? 0)
      }))) {
        return { success: false, error: "Die Materialzuweisung wurde inzwischen geändert. Bitte öffne sie erneut." }
      }
      let bands = input.bands
      if (input.moveBand) {
        const move = input.moveBand
        const target = oldBandItems.find((item) => item.id === (move.bookingItemId ?? oldBandItems[0]?.id))
        if (!target) return { success: false, error: "Leuchtgruppen-Position nicht gefunden." }
        bands = oldBandItems.map((item) => item.id === target.id
          ? { groupId: move.groupId, batchId: move.batchId, anzahl: item.anzahl }
          : { groupId: item.group_id!, batchId: item.batch_id ?? 0, anzahl: item.anzahl })
      }
      const valid = (value: number) => Number.isSafeInteger(value) && value > 0
      if (bands?.some(({ groupId, batchId, anzahl }) => !valid(groupId) || !valid(batchId) || !Number.isSafeInteger(anzahl) || anzahl < 0)) {
        return { success: false, error: "Bitte gültige Leuchtgruppen, Chargen und Mengen wählen." }
      }
      const chosenBands = bands ? aggregateBands(bands.filter(({ anzahl }) => anzahl > 0)) : null
      const currentBands = aggregateBands(oldBands)
      const sameBands = chosenBands == null || (oldBandItems.every(({ batch_id }) => batch_id != null) &&
        chosenBands.size === currentBands.size && [...chosenBands].every(([key, { anzahl }]) => currentBands.get(key)?.anzahl === anzahl))
      const base = input.base
      const baseQuantity = base ? base.anzahl ?? 1 : 0
      const sameBase = !base || (base.baseId === oldBaseItem?.base_id && baseQuantity === (oldBaseItem.anzahl_basen || oldBaseItem.anzahl))
      if (sameBands && sameBase) return { success: true }
      if (quote.return_booking_id || ["versandt", "ruecksendung_angekommen", "zurueckgepackt"].includes(quote.fulfillment_status ?? "")) {
        return { success: false, error: "Material kann nach Versand oder erfasster Rückgabe nicht mehr umgebucht werden." }
      }
      const locks = [
        ...oldBands.map(({ groupId, batchId }) => `band:${groupId}:${batchId}`),
        ...[...chosenBands?.values() ?? []].map(({ groupId, batchId }) => `band:${groupId}:${batchId}`),
        ...booking.items.flatMap(({ base_id }) => base_id == null ? [] : [`base:${base_id}`]),
        ...(base ? [`base:${base.baseId}`] : []),
      ]
      await acquireResourceLocks(query, locks)

      if (chosenBands) {
        const total = [...chosenBands.values()].reduce((sum, item) => sum + item.anzahl, 0)
        if (total !== quote.config_json.menge) return { success: false, error: `Die Summe (${total}) muss der Auftragsmenge (${quote.config_json.menge}) entsprechen.` }
        const groups = await compatibleGroups(quote.config_json)
        const availability = await availableBandBalances(quote, booking, groups.map((group) => group.id), query)
        const available = new Map(availability.map((row) => [`${row.groupId}:${row.batchId}`, row.verfuegbar]))
        for (const [key, { groupId, batchId, anzahl }] of chosenBands) {
          const free = available.get(key) ?? 0
          if (free < anzahl) {
            const group = groups.find(({ id }) => id === groupId)
            const [batch] = await query(`SELECT code FROM batches WHERE id = $1`, [batchId])
            return { success: false, error: `${group?.name ?? "Leuchtgruppe"} · ${batch?.code ?? "Charge"}: ${free} verfügbar, ${anzahl} benötigt.` }
          }
        }
      }
      if (base) {
        if (!valid(base.baseId) || !valid(baseQuantity)) return { success: false, error: "Bitte eine gültige Basis und Stückzahl auswählen." }
        const [candidate] = await query(`SELECT station_typ, kanalanzahl, seriennummer FROM bases WHERE id = $1`, [base.baseId])
        if (!candidate || candidate.station_typ !== quote.config_json.station?.toLowerCase() || candidate.kanalanzahl !== resolveKanalanzahlForBases(quote.config_json) || !candidate.seriennummer?.trim()) {
          return { success: false, error: "Bitte eine passende Basis-Station mit Seriennummer auswählen." }
        }
        const free = (await baseAvailability(quote, booking, [base.baseId], query)).get(base.baseId) ?? 0
        if (free < baseQuantity) return { success: false, error: `Basis-Station: ${free} verfügbar, ${baseQuantity} benötigt.` }
      }

      if (!sameBands && chosenBands) {
        const completedSale = booking.booking_type === "VERKAUF" && booking.status !== "ANFRAGE"
        if (completedSale) {
          for (const old of itemRows.filter((item) => item.group_id != null && item.lot_id != null)) {
            await query(`UPDATE inventory_lots SET menge = menge + $1 WHERE id = $2`, [old.anzahl, old.lot_id])
          }
        }
        await query(`DELETE FROM booking_items WHERE booking_id = $1 AND group_id IS NOT NULL AND base_id IS NULL`, [id])
        for (const { groupId, batchId, anzahl } of chosenBands.values()) {
          const skuId = await resolveSkuId(query, groupId)
          const lotId = await resolveLotId(query, skuId, batchId)
          await query(`INSERT INTO booking_items (booking_id, group_id, batch_id, sku_id, lot_id, anzahl, anzahl_fehlt)
            VALUES ($1, $2, $3, $4, $5, $6, 0)`, [id, groupId, batchId, skuId, lotId, anzahl])
          if (completedSale && lotId) await query(`UPDATE inventory_lots SET menge = menge - $1 WHERE id = $2`, [anzahl, lotId])
        }
      }
      if (!sameBase && base) {
        if (oldBaseItem) {
          await query(`UPDATE booking_items SET base_id = $1, anzahl_basen = $2, anzahl = $2 WHERE id = $3`, [base.baseId, baseQuantity, oldBaseItem.id])
        } else {
          await query(`INSERT INTO booking_items (booking_id, base_id, anzahl_basen, anzahl, anzahl_fehlt)
            VALUES ($1, $2, $3, $3, 0)`, [id, base.baseId, baseQuantity])
        }
      }
      await query(`UPDATE quote_requests SET packing_docs_printed_at = NULL, updated_at = NOW() WHERE id = $1`, [quoteId])
      return { success: true }
    }, { isolationLevel: "ReadCommitted" })
    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/auftraege")
      revalidatePath("/warenverwaltung/buchungen")
      revalidatePath("/kalender")
    }
    return result
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "saveQuoteMaterialAllocation") }
  }
}

export async function saveQuoteBandAllocations(quoteId: number, bands: AllocationLine[]) {
  return saveQuoteMaterialAllocation(quoteId, { bands })
}

export async function updateQuoteBookingBaseAllocation(quoteId: number, base: BaseAllocation) {
  return saveQuoteMaterialAllocation(quoteId, { base })
}

export async function updateQuoteBookingAllocation(quoteId: number, moveBand: AllocationChange["moveBand"]) {
  return saveQuoteMaterialAllocation(quoteId, { moveBand })
}

export async function confirmPackingDocsPrinted(
  quoteId: number,
): Promise<{ success: true } | { success: false; error: string }> {
  try {
    await ensureAuthed()

    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) {
      return { success: false, error: "Auftrag nicht gefunden." }
    }

    if (quote.packing_docs_printed_at) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      return { success: true }
    }

    const ready = await isQuoteWarehouseReadyForPrint(quoteId)
    if (!ready) {
      return {
        success: false,
        error: "Erst Leuchtgruppen, Chargen und Basis-Station vollständig zuweisen.",
      }
    }

    const sql = getDb()
    await sql`
      UPDATE quote_requests
      SET packing_docs_printed_at = NOW()
      WHERE id = ${quoteId}
    `

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/auftraege")
    return { success: true }
  } catch (error) {
    // Bekannter Ops-Hinweis (keine internen Details) bleibt erhalten; alles andere
    // läuft über die generische, sichere Fehlermeldung.
    if (error instanceof Error && error.message.includes("packing_docs_printed_at")) {
      console.error("confirmPackingDocsPrinted failed:", error)
      return {
        success: false,
        error: "Datenbank-Migration 21 fehlt (packing_docs_printed_at). Bitte pnpm db:migrate ausführen.",
      }
    }
    return { success: false, error: toSafeErrorMessage(error, "confirmPackingDocsPrinted") }
  }
}

export async function getWarehousePipelineContext(quoteId: number): Promise<{
  allocationComplete: boolean
  packingDocsPrinted: boolean
}> {
  await ensureAuthed()

  const { quote, bandComplete, baseComplete } = await readAllocationReadiness(quoteId)

  return {
    allocationComplete: bandComplete && baseComplete,
    packingDocsPrinted: Boolean(quote?.packing_docs_printed_at),
  }
}
