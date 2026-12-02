"use server"

import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction, acquireResourceLocks } from "@/lib/db"
import { isAuthenticated, getUser, canEdit, requireRole } from "@/lib/auth"
import { toSafeErrorMessage } from "@/lib/safe-error"
import { resolveSkuId, resolveLotId } from "@/lib/actions/sku-lot-internal"
import {
  getBookingById,
  getAvailabilityForGroupInternal,
  getAvailabilityForGroupBatchesByDateRange,
  getBaseAvailability,
  getBaseAvailabilityByDateRange,
} from "@/lib/actions/bookings"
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
  returnBooking: BookingWithRelations | null
  remainingByGroup: Record<number, number>
  stationInfo: QuoteStationInfo | null
  availableBases: QuoteWarehouseBaseOption[]
  bandBatchPools: BandBatchPool[]
}

function resolveKanalanzahlForBases(config: QuoteConfig): number {
  return resolveLagerKanalanzahl(config.produkt, config.kanalanzahl) ?? 1
}

function resolveDefaultBaseAnzahl(config: QuoteConfig): number {
  const station = String(config.station || "keine").toLowerCase()
  if (station === "pro") return config.gruppen ?? 1
  return 1
}

async function loadAvailableBases(
  station: string,
  kanalanzahl: number,
): Promise<QuoteWarehouseBaseOption[]> {
  const sql = getDb()
  const stationTyp = station.toLowerCase()
  const rows = await sql`
    SELECT bs.id, bs.bezeichnung, bs.hersteller, bs.kanalanzahl, bs.seriennummer,
      COALESCE(SUM(CASE b.booking_type
        WHEN 'ZUGANG' THEN COALESCE(bi.anzahl_basen, bi.anzahl)
        WHEN 'VERKAUF' THEN -COALESCE(bi.anzahl_basen, bi.anzahl)
        WHEN 'MIETE_RUECKGABE' THEN -bi.anzahl_fehlt
        ELSE 0 END), 0) AS stock,
      COALESCE(SUM(CASE b.booking_type
        WHEN 'MIETE_AUSGABE' THEN COALESCE(bi.anzahl_basen, bi.anzahl)
        WHEN 'MIETE_RUECKGABE' THEN -(COALESCE(bi.anzahl_basen, bi.anzahl, 0) + COALESCE(bi.anzahl_fehlt, 0))
        ELSE 0 END), 0) AS rented
    FROM bases bs
    LEFT JOIN booking_items bi ON bi.base_id = bs.id
    LEFT JOIN bookings b ON b.id = bi.booking_id AND b.status IS DISTINCT FROM 'STORNIERT'
    WHERE bs.station_typ = ${stationTyp} AND bs.kanalanzahl = ${kanalanzahl}
    GROUP BY bs.id
    ORDER BY bs.bezeichnung ASC
  `
  return rows.map((row) => ({
    id: Number(row.id),
    bezeichnung: String(row.bezeichnung),
    hersteller: String(row.hersteller ?? ""),
    kanalanzahl: Number(row.kanalanzahl),
    seriennummer: row.seriennummer ? String(row.seriennummer) : null,
    verfuegbar: Math.max(Number(row.stock), 1) - Number(row.rented),
  }))
}

async function loadAllocationOptions(quote: QuoteRequest, primaryBooking: BookingWithRelations | null) {
  const stationInfo = getQuoteStationInfo(quote.config_json)
  const [availableBases, bandBatchPools] = await Promise.all([
    stationInfo ? loadAvailableBases(stationInfo.station, resolveKanalanzahlForBases(quote.config_json)) : [],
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

  const sql = getDb()
  const groupIds = groups.map((group) => group.id)
  const pairs = await sql`
    WITH pairs AS (
      SELECT bi.group_id, bi.batch_id
      FROM booking_items bi
      WHERE bi.group_id = ANY(${groupIds}) AND bi.batch_id IS NOT NULL
      UNION
      SELECT s.group_id, il.batch_id
      FROM inventory_lots il
      JOIN skus s ON s.id = il.sku_id
      WHERE s.group_id = ANY(${groupIds}) AND il.batch_id IS NOT NULL
    )
    SELECT p.group_id, p.batch_id, ba.code AS batch_code,
      COALESCE(SUM(CASE b.booking_type
        WHEN 'ZUGANG' THEN bi.anzahl
        WHEN 'VERKAUF' THEN -bi.anzahl
        WHEN 'MIETE_RUECKGABE' THEN -bi.anzahl_fehlt
        ELSE 0 END), 0) AS stock,
      COALESCE(SUM(CASE b.booking_type
        WHEN 'MIETE_AUSGABE' THEN bi.anzahl
        WHEN 'MIETE_RUECKGABE' THEN -(COALESCE(bi.anzahl, 0) + COALESCE(bi.anzahl_fehlt, 0))
        ELSE 0 END), 0) AS rented
    FROM pairs p
    LEFT JOIN batches ba ON ba.id = p.batch_id
    LEFT JOIN booking_items bi ON bi.group_id = p.group_id AND bi.batch_id = p.batch_id
    LEFT JOIN bookings b ON b.id = bi.booking_id AND b.status IS DISTINCT FROM 'STORNIERT'
    GROUP BY p.group_id, p.batch_id, ba.code
    ORDER BY p.group_id ASC, p.batch_id ASC
  `

  const rentalProposal = !primaryBooking && config.modus === "miete"
  const from = config.von ? new Date(`${config.von.slice(0, 10)}T00:00:00`) : null
  const to = config.bis ? new Date(`${config.bis.slice(0, 10)}T00:00:00`) : from
  if (rentalProposal && (!from || !to || !Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to < from)) return []
  const rentalAvailability = new Map<string, { verfuegbar: number; gesamtsumme: number; inVermietung: number }>(rentalProposal && from && to
    ? (await getAvailabilityForGroupBatchesByDateRange(groupIds, from, to))
        .map((item) => [`${item.groupId}:${item.batchId}`, item] as const)
    : [])

  const bandItems =
    primaryBooking?.items.filter((item) => item.group_id != null && item.batch_id != null) ?? []
  const ownByPair = new Map<string, number>()
  for (const item of bandItems) {
    const key = `${item.group_id}:${item.batch_id}`
    ownByPair.set(key, (ownByPair.get(key) || 0) + (item.anzahl || 0))
  }

  const groupNames = new Map(groups.map((group) => [group.id, group.name]))
  return pairs.map((pair) => {
    const groupId = Number(pair.group_id)
    const batchId = Number(pair.batch_id)
    const key = `${groupId}:${batchId}`
    const rental = rentalAvailability.get(key)
    const ownQty = ownByPair.get(key) || 0
    const total = Number(pair.stock) + ownQty
    const rented = Number(pair.rented)
    return {
      groupId,
      groupName: groupNames.get(groupId) ?? "",
      batchId,
      batchCode: String(pair.batch_code ?? `#${batchId}`),
      verfuegbar: rentalProposal ? rental?.verfuegbar ?? 0 : total - rented,
      gesamtsumme: rental?.gesamtsumme ?? total,
      inVermietung: rental?.inVermietung ?? rented,
    }
  }).sort((a, b) => b.verfuegbar - a.verfuegbar)
}

export async function getQuoteBandAllocationSuggestion(
  quoteId: number,
): Promise<BandAllocationLine[]> {
  await ensureAuthed()
  const data = await getQuoteWarehouseData(quoteId)
  return suggestBandAllocation(data.menge, data.bandBatchPools)
}

async function checkBaseAvailabilityForBooking(
  baseId: number,
  neededAnzahl: number,
  booking: BookingWithRelations,
  existingBaseItem: BookingWithRelations["items"][number] | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sameBase = existingBaseItem?.base_id === baseId
  const currentAnzahl = existingBaseItem
    ? (existingBaseItem.anzahl_basen ?? existingBaseItem.anzahl ?? 0)
    : 0

  if (booking.booking_type === "MIETE_AUSGABE") {
    const ausgabe = booking.datum_ausgabe ? new Date(booking.datum_ausgabe) : null
    const rueckgabe = booking.datum_rueckgabe_geplant
      ? new Date(booking.datum_rueckgabe_geplant)
      : ausgabe
    if (!ausgabe) {
      return { ok: false, error: "Ausgabedatum fehlt für Verfügbarkeitsprüfung" }
    }

    const availability = await getBaseAvailabilityByDateRange(baseId, ausgabe, rueckgabe || ausgabe)
    const effective = sameBase ? availability.verfuegbar + currentAnzahl : availability.verfuegbar
    if (effective < neededAnzahl) {
      return {
        ok: false,
        error: `Nicht genügend verfügbar. Verfügbar: ${effective}, benötigt: ${neededAnzahl}`,
      }
    }
    return { ok: true }
  }

  const availability = await getBaseAvailability(baseId)
  const effective = sameBase ? availability.verfuegbar + currentAnzahl : availability.verfuegbar
  if (effective < neededAnzahl) {
    return {
      ok: false,
      error: `Nicht genügend verfügbar. Verfügbar: ${effective}, benötigt: ${neededAnzahl}`,
    }
  }

  return { ok: true }
}

export async function updateQuoteBookingBaseAllocation(
  quoteId: number,
  input: { baseId: number; anzahl?: number },
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getUser()
    if (!(await canEdit(user))) return { success: false, error: "Keine Berechtigung" }

    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
    if (!quote.booking_id) {
      return { success: false, error: "Keine Buchung mit dieser Anfrage verknüpft" }
    }
    if (!ACTIVE_QUOTE_STATUSES.includes(quote.status)) {
      return { success: false, error: `Zuweisung bei Status ${quote.status} nicht erlaubt` }
    }

    const booking = await getBookingById(quote.booking_id)
    if (!booking) return { success: false, error: "Buchung nicht gefunden" }
    if (booking.booking_type !== "MIETE_AUSGABE" && booking.booking_type !== "VERKAUF") {
      return { success: false, error: "Zuweisung nur für Miet- oder Verkaufsbuchungen möglich" }
    }

    const config = quote.config_json
    const anzahl = input.anzahl ?? resolveDefaultBaseAnzahl(config)
    const baseItems = booking.items.filter((item) => item.base_id != null)
    const existingBaseItem = baseItems[0] ?? null
    const currentAnzahl = existingBaseItem
      ? (existingBaseItem.anzahl_basen ?? existingBaseItem.anzahl ?? 0)
      : 0

    const sql = getDb()
    const baseRow = await sql`
      SELECT seriennummer FROM bases WHERE id = ${input.baseId} LIMIT 1
    `
    const seriennummer = baseRow[0]?.seriennummer
      ? String(baseRow[0].seriennummer).trim()
      : ""
    if (!seriennummer) {
      return {
        success: false,
        error: "Basis hat keine Seriennummer. Bitte unter Admin eine eindeutige Seriennummer pflegen.",
      }
    }

    // C-05: Verfügbarkeits-Check + Schreiben laufen unter einem Advisory-Lock auf die
    // betroffene(n) Basis-Ressource(n) in EINER echten Transaktion (TOCTOU-Schutz) —
    // die fachliche Prüfung selbst (checkBaseAvailabilityForBooking) bleibt unverändert,
    // sie läuft nur garantiert erst NACH Lock-Erwerb, sodass kein zweiter, paralleler
    // Aufruf für dieselbe Basis mehr dazwischenkommen kann, bevor committet wurde.
    const lockKeys = [`base:${input.baseId}`]
    if (existingBaseItem?.base_id != null && existingBaseItem.base_id !== input.baseId) {
      lockKeys.push(`base:${existingBaseItem.base_id}`)
    }

    const result = await withInteractiveTransaction(async (query) => {
      await acquireResourceLocks(query, lockKeys)

      const sameAllocation =
        existingBaseItem?.base_id === input.baseId && currentAnzahl === anzahl
      if (!sameAllocation) {
        const availabilityCheck = await checkBaseAvailabilityForBooking(
          input.baseId,
          anzahl,
          booking,
          existingBaseItem,
        )
        if (!availabilityCheck.ok) {
          return { success: false as const, error: availabilityCheck.error }
        }
      }

      if (existingBaseItem) {
        await query(
          `UPDATE booking_items SET base_id = $1, anzahl_basen = $2, anzahl = $3 WHERE id = $4`,
          [input.baseId, anzahl, anzahl, existingBaseItem.id],
        )
      } else {
        await query(
          `INSERT INTO booking_items (booking_id, base_id, anzahl_basen, anzahl, anzahl_fehlt)
           VALUES ($1, $2, $3, $4, 0)`,
          [quote.booking_id, input.baseId, anzahl, anzahl],
        )
      }

      return { success: true as const }
    }, { isolationLevel: "RepeatableRead" })

    if (!result.success) return result

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/buchungen")
    revalidatePath("/kalender")
    revalidatePath("/")

    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "updateQuoteBookingBaseAllocation") }
  }
}

async function effectiveBandAvailability(
  groupId: number,
  batchId: number,
  booking: BookingWithRelations,
  bandItems: BookingWithRelations["items"],
): Promise<number> {
  const availability = await getAvailabilityForGroupInternal(groupId, batchId)
  const ownQty = bandItems
    .filter((item) => item.group_id === groupId && item.batch_id === batchId)
    .reduce((sum, item) => sum + (item.anzahl || 0), 0)
  return availability.verfuegbar + ownQty
}

export async function saveQuoteBandAllocations(
  quoteId: number,
  allocations: Array<{ groupId: number; batchId: number; anzahl: number }>,
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getUser()
    if (!(await canEdit(user))) return { success: false, error: "Keine Berechtigung" }

    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
    if (!quote.booking_id) {
      return { success: false, error: "Keine Buchung mit dieser Anfrage verknüpft" }
    }
    if (!ACTIVE_QUOTE_STATUSES.includes(quote.status)) {
      return { success: false, error: `Zuweisung bei Status ${quote.status} nicht erlaubt` }
    }

    const requiredMenge = quote.config_json.menge
    const normalized = allocations
      .map((row) => ({
        groupId: Number(row.groupId),
        batchId: Number(row.batchId),
        anzahl: Number(row.anzahl),
      }))
      .filter((row) => row.anzahl > 0)

    if (normalized.length === 0) {
      return { success: false, error: "Mindestens eine Zuweisungszeile erforderlich" }
    }

    const total = normalized.reduce((sum, row) => sum + row.anzahl, 0)
    if (total !== requiredMenge) {
      return {
        success: false,
        error: `Summe (${total}) muss exakt der Auftragsmenge (${requiredMenge}) entsprechen`,
      }
    }

    const booking = await getBookingById(quote.booking_id)
    if (!booking) return { success: false, error: "Buchung nicht gefunden" }
    if (booking.booking_type !== "MIETE_AUSGABE" && booking.booking_type !== "VERKAUF") {
      return { success: false, error: "Zuweisung nur für Miet- oder Verkaufsbuchungen möglich" }
    }

    const bandItems = booking.items.filter((item) => item.group_id != null)

    // C-05/C-07: Verfügbarkeits-Check + DELETE/INSERT laufen jetzt gemeinsam unter
    // Advisory-Locks auf ALLE betroffenen (Gruppe, Charge)-Ressourcen in EINER echten
    // Transaktion. Das behebt zwei Dinge gleichzeitig: (a) TOCTOU zwischen Check und
    // Schreiben (C-05) und (b) die DELETE+INSERT-Schleife war vorher nicht atomar
    // (C-07) — bei einem Fehler mitten in der Schleife blieben alte Positionen bereits
    // gelöscht, ohne dass alle neuen Positionen geschrieben wurden. Jetzt: alles oder
    // nichts. Die fachliche Verfügbarkeitsberechnung (effectiveBandAvailability) bleibt
    // unverändert.
    const lockKeys = new Set<string>()
    for (const item of bandItems) {
      if (item.group_id != null && item.batch_id != null) {
        lockKeys.add(`band:${item.group_id}:${item.batch_id}`)
      }
    }
    for (const row of normalized) {
      lockKeys.add(`band:${row.groupId}:${row.batchId}`)
    }

    const result = await withInteractiveTransaction(async (query) => {
      await acquireResourceLocks(query, Array.from(lockKeys))

      for (const row of normalized) {
        const effective = await effectiveBandAvailability(row.groupId, row.batchId, booking, bandItems)
        if (effective < row.anzahl) {
          const groupRows = await getDb()`SELECT name FROM groups WHERE id = ${row.groupId} LIMIT 1`
          const batchRows = await getDb()`SELECT code FROM batches WHERE id = ${row.batchId} LIMIT 1`
          return {
            success: false as const,
            error: `Nicht genügend verfügbar für ${groupRows[0]?.name ?? "Gruppe"} / ${batchRows[0]?.code ?? "Charge"}. Verfügbar: ${effective}, benötigt: ${row.anzahl}`,
          }
        }
      }

      const bandItemIds = bandItems.map((item) => item.id)
      if (bandItemIds.length > 0) {
        await query(`DELETE FROM booking_items WHERE id = ANY($1)`, [bandItemIds])
      }

      for (const row of normalized) {
        const skuId = await resolveSkuId(query, row.groupId)
        const lotId = await resolveLotId(query, skuId, row.batchId)
        await query(
          `INSERT INTO booking_items (booking_id, group_id, sku_id, lot_id, batch_id, anzahl, anzahl_fehlt)
           VALUES ($1, $2, $3, $4, $5, $6, 0)`,
          [quote.booking_id, row.groupId, skuId, lotId, row.batchId, row.anzahl],
        )
      }

      return { success: true as const }
    }, { isolationLevel: "RepeatableRead" })

    if (!result.success) return result

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/buchungen")
    revalidatePath("/kalender")
    revalidatePath("/")

    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "saveQuoteBandAllocations") }
  }
}

export async function updateQuoteBookingAllocation(
  quoteId: number,
  input: { groupId: number; batchId: number; bookingItemId?: number },
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getUser()
    if (!(await canEdit(user))) return { success: false, error: "Keine Berechtigung" }

    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
    if (!quote.booking_id) {
      return { success: false, error: "Keine Buchung mit dieser Anfrage verknüpft" }
    }
    if (!ACTIVE_QUOTE_STATUSES.includes(quote.status)) {
      return { success: false, error: `Zuweisung bei Status ${quote.status} nicht erlaubt` }
    }

    const booking = await getBookingById(quote.booking_id)
    if (!booking) return { success: false, error: "Buchung nicht gefunden" }
    if (booking.booking_type !== "MIETE_AUSGABE" && booking.booking_type !== "VERKAUF") {
      return { success: false, error: "Zuweisung nur für Miet- oder Verkaufsbuchungen möglich" }
    }

    const bandItems = booking.items.filter((item) => item.group_id != null)
    const targetItem = input.bookingItemId
      ? bandItems.find((item) => item.id === input.bookingItemId)
      : bandItems[0]
    if (!targetItem) {
      return { success: false, error: "Kein Leuchtgruppen-Position in der Buchung gefunden" }
    }

    // C-05: Verfügbarkeits-Check + Schreiben unter Advisory-Lock auf alte und neue
    // (Gruppe, Charge)-Ressource in EINER echten Transaktion (TOCTOU-Schutz), fachliche
    // Prüfung (effectiveBandAvailability) unverändert.
    const lockKeys = new Set<string>([`band:${input.groupId}:${input.batchId}`])
    if (targetItem.group_id != null && targetItem.batch_id != null) {
      lockKeys.add(`band:${targetItem.group_id}:${targetItem.batch_id}`)
    }

    const result = await withInteractiveTransaction(async (query) => {
      await acquireResourceLocks(query, Array.from(lockKeys))

      const sameAllocation =
        targetItem.group_id === input.groupId && targetItem.batch_id === input.batchId
      if (!sameAllocation) {
        const effective = await effectiveBandAvailability(input.groupId, input.batchId, booking, bandItems)
        if (effective < targetItem.anzahl) {
          return {
            success: false as const,
            error: `Nicht genügend verfügbar. Verfügbar: ${effective}, benötigt: ${targetItem.anzahl}`,
          }
        }
      }

      const newSkuId = await resolveSkuId(query, input.groupId)
      const newLotId = await resolveLotId(query, newSkuId, input.batchId)

      await query(
        `UPDATE booking_items SET group_id = $1, batch_id = $2, sku_id = $3, lot_id = $4 WHERE id = $5`,
        [input.groupId, input.batchId, newSkuId, newLotId, targetItem.id],
      )

      return { success: true as const }
    }, { isolationLevel: "RepeatableRead" })

    if (!result.success) return result

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/buchungen")
    revalidatePath("/kalender")
    revalidatePath("/")

    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "updateQuoteBookingAllocation") }
  }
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
