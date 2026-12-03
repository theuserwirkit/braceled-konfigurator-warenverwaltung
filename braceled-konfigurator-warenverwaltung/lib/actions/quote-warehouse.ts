"use server"

import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction, acquireResourceLocks } from "@/lib/db"
import { isAuthenticated, requireRole } from "@/lib/auth"
import { toSafeErrorMessage } from "@/lib/safe-error"
import { resolveSkuId, resolveLotId } from "@/lib/actions/sku-lot-internal"
import { getBookingById } from "@/lib/actions/bookings"
import { readRentalAvailability, readRentalReturnProgress, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"
import { reconcileBandLots } from "@/lib/actions/band-lots-internal"
import { requiredStationCount, warehouseStationMode } from "@/lib/konfigurator/warehouse-material"
import { resolveMieteBookingWindow } from "@/lib/utils/booking"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getFlexRentalWindow } from "@/lib/konfigurator/logistics-timeline"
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
  requiredBases: number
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

type AllocationWindow = { from: Date; to: Date; permanent: boolean }

function allocationWindow(
  mode: string,
  config: QuoteConfig,
  booking: Pick<BookingWithRelations, "datum_ausgabe" | "datum_rueckgabe_geplant"> | null,
): AllocationWindow | null {
  if (mode === "kauf") {
    return { from: new Date(), to: STOCK_FOREVER, permanent: true }
  }
  const start = config.von || booking?.datum_ausgabe
  const end = config.bis || booking?.datum_rueckgabe_geplant
  const window = resolveMieteBookingWindow({
    datumAusgabe: start ? new Date(start) : undefined,
    datumRueckgabeGeplant: end ? new Date(end) : undefined,
  })
  return window.ok ? { from: window.ausgabe, to: window.rueckgabe, permanent: false } : null
}

async function loadAvailableBases(
  quote: QuoteRequest,
  booking: BookingWithRelations | null,
): Promise<QuoteWarehouseBaseOption[]> {
  const config = quote.config_json
  if (requiredStationCount(config) === 0) return []
  const window = allocationWindow(warehouseStationMode(config), config, booking)
  if (!window) return []
  const rows = await getDb().query(
    `SELECT id, bezeichnung, hersteller, kanalanzahl, seriennummer
     FROM bases WHERE station_typ = $1 AND kanalanzahl = $2
       AND NULLIF(BTRIM(seriennummer), '') IS NOT NULL
     ORDER BY bezeichnung, id`,
    [config.station.toLowerCase(), resolveKanalanzahlForBases(config)],
  )
  const availability = await readRentalAvailability(
    { baseIds: rows.map((row) => Number(row.id)) }, window.from, window.to,
    { permanent: window.permanent, excludeBookingId: booking?.id, minimumWindow: getFlexRentalWindow(config) },
  )
  const availableById = new Map(availability.map((row) => [row.baseId, row.verfuegbar]))
  return rows.map((row) => ({
    id: Number(row.id),
    bezeichnung: String(row.bezeichnung),
    hersteller: String(row.hersteller ?? ""),
    kanalanzahl: Number(row.kanalanzahl),
    seriennummer: String(row.seriennummer),
    verfuegbar: availableById.get(Number(row.id)) ?? 0,
  }))
}

async function loadAllocationOptions(quote: QuoteRequest, primaryBooking: BookingWithRelations | null) {
  const [availableBases, bandBatchPools] = await Promise.all([
    loadAvailableBases(quote, primaryBooking),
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

  return {
    booking,
    requiredMenge: quote.config_json.menge,
    stationInfo: mode === "reservation" ? null : getQuoteStationInfo(quote.config_json),
    ...(mode === "reservation" ? { availableBases: [], bandBatchPools: await loadBandBatchPools(quote, null) }
      : await loadAllocationOptions(quote, booking)),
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
  if (nextStep === "zurueckgepackt") {
    const quote = await getQuoteByIdInternal(quoteId)
    const bookingId = quote?.booking_id
    const progress = bookingId ? (await readRentalReturnProgress([bookingId])).get(bookingId) : null
    if (!progress?.positions.length || progress.positions.some(({ open }) => open > 0)) {
      return "Bitte zuerst alle offenen Mietpositionen zurückbuchen."
    }
  }
  return readWarehouseFulfillmentBlock(quoteId, nextStep)
}

async function loadBandBatchPools(
  quote: Awaited<ReturnType<typeof getQuoteByIdInternal>>,
  primaryBooking: BookingWithRelations | null,
): Promise<BandBatchPool[]> {
  if (!quote) return []

  const config = quote.config_json
  const produkt = String(config.produkt || "").toLowerCase()
  if (!isWristlinkProdukt(produkt)) return []

  const kanalanzahl = resolveLagerKanalanzahl(produkt, config.kanalanzahl)
  const groups = await resolveGroupsForProduct(produkt, kanalanzahl)
  if (groups.length === 0) return []

  const window = allocationWindow(config.modus.toLowerCase(), config, primaryBooking)
  if (!window) return []
  const [availability, batches] = await Promise.all([
    readRentalAvailability({ groupIds: groups.map((group) => group.id) }, window.from, window.to, {
      permanent: window.permanent, excludeBookingId: primaryBooking?.id, minimumWindow: getFlexRentalWindow(config),
    }),
    getDb().query("SELECT id, code FROM batches"),
  ])
  const batchNames = new Map(batches.map((batch) => [Number(batch.id), String(batch.code)]))
  const groupNames = new Map(groups.map((group) => [group.id, group.name]))
  return availability.flatMap((row) => row.groupId != null && row.batchId != null ? [{
    groupId: row.groupId,
    groupName: groupNames.get(row.groupId) ?? "",
    batchId: row.batchId,
    batchCode: batchNames.get(row.batchId) ?? `#${row.batchId}`,
    verfuegbar: row.verfuegbar,
    gesamtsumme: row.gesamtsumme,
    inVermietung: row.inVermietung,
  }] : []).sort((a, b) => b.verfuegbar - a.verfuegbar)
}

export async function getQuoteBandAllocationSuggestion(
  quoteId: number,
): Promise<BandAllocationLine[]> {
  await ensureAuthed()
  const data = await getQuoteWarehouseData(quoteId)
  return suggestBandAllocation(data.menge, data.bandBatchPools)
}

type BandAssignment = { groupId: number; batchId: number; anzahl: number }
type ExpectedItem = Pick<BookingWithRelations["items"][number], "id" | "group_id" | "batch_id" | "base_id" | "anzahl" | "anzahl_basen" | "movement_mode">

function bandKey(groupId: number, batchId: number) {
  return `${groupId}:${batchId}`
}

function isPositiveInteger(value: number) {
  return Number.isSafeInteger(value) && value > 0
}

export async function saveQuoteMaterialAllocations(
  quoteId: number,
  input: { bands: BandAssignment[]; baseIds: number[]; expectedItems?: ExpectedItem[] },
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireRole(["ADMIN", "EDITOR"])
    if (!Array.isArray(input?.bands) || input.bands.length === 0 ||
        !input.bands.every((row) => row && isPositiveInteger(row.groupId) &&
          isPositiveInteger(row.batchId) && isPositiveInteger(row.anzahl)) ||
        !Array.isArray(input.baseIds) || !input.baseIds.every(isPositiveInteger) ||
        new Set(input.baseIds).size !== input.baseIds.length) {
      return { success: false, error: "Bitte gültige Chargen, Mengen und eindeutige Basis-Stationen auswählen." }
    }

    const assignments = new Map<string, BandAssignment>()
    for (const row of input.bands) {
      const key = bandKey(row.groupId, row.batchId)
      const anzahl = row.anzahl + (assignments.get(key)?.anzahl ?? 0)
      assignments.set(key, { ...row, anzahl })
    }
    const bands = [...assignments.values()]

    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote?.booking_id || quote.archived_at || !ACTIVE_QUOTE_STATUSES.includes(quote.status)) {
        return { success: false, error: "Für diesen Auftrag ist keine aktive Lagerbuchung vorhanden." }
      }
      if (quote.fulfillment_status && !["angenommen", "vorbereitet"].includes(quote.fulfillment_status)) {
        return { success: false, error: "Gepacktes oder versandtes Material kann hier nicht umgebucht werden." }
      }

      const config = quote.config_json
      if (bands.reduce((sum, row) => sum + row.anzahl, 0) !== config.menge) {
        return { success: false, error: `Die Summe muss der Auftragsmenge von ${config.menge} entsprechen.` }
      }
      if (input.baseIds.length !== requiredStationCount(config)) {
        return { success: false, error: "Die Anzahl der Basis-Stationen entspricht nicht dem Auftrag." }
      }

      const [booking] = await query(
        `SELECT id, booking_type, status, datum_ausgabe, datum_rueckgabe_geplant
         FROM bookings WHERE id = $1 FOR UPDATE`, [quote.booking_id],
      )
      if (!booking || booking.status === "STORNIERT" || !["MIETE_AUSGABE", "VERKAUF"].includes(booking.booking_type)) {
        return { success: false, error: "Die verknüpfte Lagerbuchung ist nicht aktiv." }
      }
      const [existingReturn] = await query(
        `SELECT id FROM bookings WHERE reference_rental_id = $1 AND booking_type = 'MIETE_RUECKGABE'
         LIMIT 1`, [quote.booking_id],
      )
      if (existingReturn) return { success: false, error: "Für diese Ausgabe gibt es bereits Rückgaben." }

      const produkt = config.produkt.toLowerCase()
      const groups = isWristlinkProdukt(produkt)
        ? await resolveGroupsForProduct(produkt, resolveLagerKanalanzahl(produkt, config.kanalanzahl))
        : []
      const validGroups = new Set(groups.map((group) => group.id))
      if (bands.some((row) => !validGroups.has(row.groupId))) {
        return { success: false, error: "Die Leuchtgruppe passt nicht zu Produkt und Kanalzahl des Auftrags." }
      }

      const existing = await query(
        `SELECT id, group_id, batch_id, base_id, anzahl, anzahl_basen, movement_mode
         FROM booking_items WHERE booking_id = $1 ORDER BY id`, [quote.booking_id],
      )
      const existingById = new Map(existing.map((item) => [Number(item.id), item]))
      if (input.expectedItems && (input.expectedItems.length !== existing.length || input.expectedItems.some((expected) => {
        const actual = existingById.get(expected.id)
        return !actual || actual.group_id !== expected.group_id || actual.batch_id !== expected.batch_id ||
          actual.base_id !== (expected.base_id ?? null) || actual.anzahl !== expected.anzahl ||
          (actual.anzahl_basen ?? 0) !== (expected.anzahl_basen ?? 0) || actual.movement_mode !== (expected.movement_mode ?? null)
      }))) {
        return { success: false, error: "Die Materialzuweisung wurde inzwischen geändert. Bitte öffne sie erneut." }
      }
      const stationMode = warehouseStationMode(config)
      const existingKeys = new Set(existing.map((row) => row.base_id != null
        ? `base:${row.base_id}` : `band:${row.group_id}:${row.batch_id}`))
      const sameAllocation = existing.length === bands.length + input.baseIds.length &&
        existingKeys.size === existing.length && existing.every((row) =>
        row.base_id != null
          ? input.baseIds.includes(Number(row.base_id)) && Number(row.anzahl_basen || row.anzahl) === 1 &&
            (row.movement_mode ?? stationMode) === stationMode
          : assignments.get(bandKey(Number(row.group_id), Number(row.batch_id)))?.anzahl === Number(row.anzahl),
      )
      const lockKeys = [
        ...bands.map((row) => `band:${bandKey(row.groupId, row.batchId)}`),
        ...input.baseIds.map((id) => `base:${id}`),
        ...existing.flatMap((row) => {
          if (row.base_id != null) return [`base:${row.base_id}`]
          if (row.group_id != null && row.batch_id != null) return [`band:${bandKey(row.group_id, row.batch_id)}`]
          return []
        }),
      ]
      await acquireResourceLocks(query, lockKeys)

      const bandMode = booking.booking_type === "VERKAUF" ? "kauf" : "miete"
      const dates = {
        datum_ausgabe: booking.datum_ausgabe?.toISOString?.() ?? booking.datum_ausgabe,
        datum_rueckgabe_geplant: booking.datum_rueckgabe_geplant?.toISOString?.() ?? booking.datum_rueckgabe_geplant,
      }
      const bandWindow = allocationWindow(bandMode, config, dates)
      if (!bandWindow) return { success: false, error: "Der Mietzeitraum für die Bänder fehlt." }
      const bandAvailability = await readRentalAvailability(
        { groupIds: [...new Set(bands.map((row) => row.groupId))] }, bandWindow.from, bandWindow.to,
        { query, excludeBookingId: quote.booking_id, permanent: bandWindow.permanent, minimumWindow: getFlexRentalWindow(config) },
      )
      const freeBands = new Map(bandAvailability.flatMap((row) => row.groupId != null && row.batchId != null
        ? [[bandKey(row.groupId, row.batchId), row.verfuegbar] as const] : []))
      for (const row of bands) {
        const free = freeBands.get(bandKey(row.groupId, row.batchId)) ?? 0
        if (free < row.anzahl) {
          return { success: false, error: `Charge #${row.batchId}: ${free} Bänder verfügbar, ${row.anzahl} benötigt.` }
        }
      }

      if (input.baseIds.length > 0) {
        const baseWindow = allocationWindow(stationMode, config, dates)
        if (!baseWindow) return { success: false, error: "Der Mietzeitraum für die Basis-Station fehlt." }
        const bases = await query(
          `SELECT id, seriennummer FROM bases WHERE id = ANY($1::int[])
           AND station_typ = $2 AND kanalanzahl = $3 AND NULLIF(BTRIM(seriennummer), '') IS NOT NULL`,
          [input.baseIds, config.station.toLowerCase(), resolveKanalanzahlForBases(config)],
        )
        const serials = new Set(bases.map((row) => String(row.seriennummer).trim().toLowerCase()))
        if (serials.size !== input.baseIds.length) {
          return { success: false, error: "Die Basis-Stationen müssen zum Auftrag passen und eindeutige Seriennummern haben." }
        }
        const availability = await readRentalAvailability(
          { baseIds: input.baseIds }, baseWindow.from, baseWindow.to,
          { query, excludeBookingId: quote.booking_id, permanent: baseWindow.permanent, minimumWindow: getFlexRentalWindow(config) },
        )
        if (availability.filter((row) => row.verfuegbar >= 1).length !== input.baseIds.length) {
          return { success: false, error: "Mindestens eine Basis-Station ist im Auftragszeitraum nicht verfügbar." }
        }
        if (!sameAllocation && stationMode === "miete" && bandMode === "kauf") {
          await query(`UPDATE bookings SET datum_ausgabe = $2, datum_rueckgabe_geplant = $3 WHERE id = $1`,
            [quote.booking_id, baseWindow.from.toISOString(), baseWindow.to.toISOString()])
        }
      }

      if (sameAllocation) return { success: true }
      await query("DELETE FROM booking_items WHERE booking_id = $1", [quote.booking_id])
      for (const row of bands) {
        const skuId = await resolveSkuId(query, row.groupId)
        const lotId = await resolveLotId(query, skuId, row.batchId)
        await query(
          `INSERT INTO booking_items (booking_id, group_id, sku_id, lot_id, batch_id, anzahl)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [quote.booking_id, row.groupId, skuId, lotId, row.batchId, row.anzahl],
        )
      }
      for (const baseId of input.baseIds) {
        await query(
          `INSERT INTO booking_items (booking_id, base_id, anzahl_basen, anzahl, movement_mode)
           VALUES ($1, $2, 1, 1, $3)`,
          [quote.booking_id, baseId, stationMode],
        )
      }
      await reconcileBandLots(query, [
        ...bands,
        ...existing.flatMap((row) => row.group_id == null ? [] : [{
          groupId: Number(row.group_id),
          batchId: row.batch_id == null ? null : Number(row.batch_id),
        }]),
      ])
      await query("UPDATE quote_order_operations SET packing_checks = '{}'::jsonb WHERE quote_id = $1", [quoteId])
      await query(`UPDATE quote_requests SET packing_docs_printed_at = NULL, updated_at = NOW() WHERE id = $1`, [quoteId])
      return { success: true }
    })

    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/buchungen")
      revalidatePath("/kalender")
      revalidatePath("/")
    }
    return result
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "saveQuoteMaterialAllocations") }
  }
}

export async function confirmPackingDocsPrinted(
  quoteId: number,
): Promise<{ success: true } | { success: false; error: string }> {
  try {
    await requireRole(["ADMIN", "EDITOR"])

    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.archived_at || quote.status !== "paid") {
        return { success: false as const, error: "Für diesen Auftrag ist die Druckbestätigung nicht verfügbar." }
      }
      if (quote.packing_docs_printed_at) return { success: true as const }
      const booking = quote.booking_id ? await getBookingById(quote.booking_id) : null
      const { bandComplete, baseComplete } = getQuoteAllocationReadiness(quote, booking)
      if (!bandComplete || !baseComplete) {
        return {
          success: false as const,
          error: "Erst Leuchtgruppen, Chargen und Basis-Station vollständig zuweisen.",
        }
      }
      await query("UPDATE quote_requests SET packing_docs_printed_at = NOW() WHERE id = $1", [quoteId])
      return { success: true as const }
    })
    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/auftraege")
    }
    return result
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
