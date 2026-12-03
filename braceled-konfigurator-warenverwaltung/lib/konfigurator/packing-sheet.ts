import type { QuoteWarehouseData } from "@/lib/actions/quote-warehouse"
import { allocateGroupProgramming, type InventoryGroupPool } from "@/lib/konfigurator/group-programming"
import { FULFILLMENT_STATUS_LABELS } from "@/lib/konfigurator/fulfillment-status"
import {
  formatPackingDeadline,
  getAnlieferungDeadlineForPacking,
  getVersandDeadlineForPacking,
} from "@/lib/konfigurator/fulfillment-timing"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { parseLeuchtgruppeName } from "@/lib/konfigurator/leuchtgruppen"
import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import {
  getLieferpaketLabel,
  normalizeLieferpaket,
} from "@/lib/konfigurator/lieferpaket"
import {
  DRUCK_ART_OPTIONS,
  SZENARIO_OPTIONS,
  getProbedruckLabel,
  normalizeDruckArt,
  normalizeProbedruckOption,
} from "@/lib/konfigurator/product-info"
import {
  STATION_TYP_LABELS,
  isBaseStationTyp,
} from "@/lib/konfigurator/station-types"
import type { QuoteFulfillmentEvent, QuoteRequest } from "@/lib/konfigurator/types"
import type { BookingWithRelations } from "@/lib/types"
import { formatDate } from "@/lib/utils/date"

export function formatPhysicalGroupDisplay(name: string): string {
  return name.trim().replace(/_/g, " ")
}

type SlotWarehouseAssignment = {
  lagerGruppe: string | null
  charge: string | null
}

function buildInventoryPoolsFromBooking(
  bandItems: BookingWithRelations["items"],
): InventoryGroupPool[] {
  const byGroup = new Map<number, InventoryGroupPool>()

  for (const item of bandItems) {
    if (item.group_id == null || item.base_id != null || item.anzahl <= 0) continue
    const groupId = item.group_id
    const name = item.group?.name ?? `Gruppe ${groupId}`
    const parsed = parseLeuchtgruppeName(name)
    const existing = byGroup.get(groupId)

    if (existing) {
      existing.frei += item.anzahl
      continue
    }

    byGroup.set(groupId, {
      groupId,
      name,
      kanalanzahl: parsed?.kanalanzahl ?? 40,
      frei: item.anzahl,
    })
  }

  return [...byGroup.values()]
}

export function resolveSlotWarehouseAssignments(
  gruppenGroessen: number[],
  bookingItems: BookingWithRelations["items"],
): SlotWarehouseAssignment[] {
  const pools = buildInventoryPoolsFromBooking(bookingItems)
  const { slots } = allocateGroupProgramming(gruppenGroessen, pools)
  const lotsByGroup = new Map<number, { code: string | null; open: number }[]>()
  for (const item of bookingItems) {
    if (item.group_id == null || item.base_id != null || item.anzahl <= 0) continue
    const lots = lotsByGroup.get(item.group_id) ?? []
    lots.push({ code: item.batch?.code ?? null, open: item.anzahl })
    lotsByGroup.set(item.group_id, lots)
  }

  return gruppenGroessen.map((_, index) => {
    const allocations = slots[index]?.zuteilungen ?? []
    const charges = new Set<string>()
    for (const allocation of allocations) {
      let open = allocation.anzahl
      for (const lot of lotsByGroup.get(allocation.groupId) ?? []) {
        if (open === 0) break
        const quantity = Math.min(open, lot.open)
        if (quantity > 0 && lot.code) charges.add(lot.code)
        lot.open -= quantity
        open -= quantity
      }
    }
    return {
      lagerGruppe: allocations.map(({ name }) => formatPhysicalGroupDisplay(name)).join(", ") || null,
      charge: [...charges].join(", ") || null,
    }
  })
}

export type PackingBagLabel = {
  slot: number
  totalSlots: number
  anzahl: number
  lagerGruppe: string | null
  charge: string | null
}

export type PackingWarehouseRow = {
  slot: number
  anzahl: number
  lagerGruppe: string | null
  charge: string | null
}

export type PackingBookingRow = {
  lagerGruppe: string
  charge: string | null
  anzahl: number
}

export type PackingBaseRow = {
  bezeichnung: string
  hersteller: string
  seriennummer: string | null
  anzahl: number
}

export type PackingEventChecklistItem = {
  gegenstand: string
  menge: string | null
  anmerkung: string | null
}

export const PACKING_DOCUMENTS = [
  { value: "labels", label: "Tüten-Labels" },
  { value: "checkliste", label: "Checkliste" },
  { value: "uebersicht", label: "Übersicht" },
] as const

export type PackingDocument = typeof PACKING_DOCUMENTS[number]["value"]

export type PackingSheetData = {
  quoteId: number
  kunde: string
  ansprechpartner: string | null
  eventLabel: string | null
  eventDatum: string | null
  modus: string
  menge: number
  gruppenAnzahl: number
  druck: boolean
  druckLabel: string
  probedruckLabel: string | null
  hasLogo: boolean
  logoUrl: string | null
  lieferpaket: string
  station: string | null
  stationModus: string | null
  adresse: string | null
  telefon: string | null
  fulfillmentStatus: string | null
  versandDatum: string | null
  anlieferungDatum: string | null
  bagLabels: PackingBagLabel[]
  warehouseRows: PackingWarehouseRow[]
  bookingRows: PackingBookingRow[]
  baseRows: PackingBaseRow[]
  checklistAccessories: string[]
  eventChecklistItems: PackingEventChecklistItem[]
}

export type PackingSheetQuote = Pick<QuoteRequest,
  "id" | "config_json" | "lead_email" | "fulfillment_status" | "paid_at" | "submitted_at" | "print_required_at">

function szenarioLabel(value?: string): string | null {
  if (!value) return null
  return SZENARIO_OPTIONS.find((o) => o.value === value)?.label ?? value
}

function formatEventDateRange(von?: string, bis?: string): string | null {
  if (!von) return null
  const start = formatDate(von)
  if (bis && bis !== von) {
    return `${start} – ${formatDate(bis)}`
  }
  return start
}

function getDruckLabel(config: QuoteRequest["config_json"]): string {
  const labels = []
  if (config.druck) {
    const art = DRUCK_ART_OPTIONS.find((option) => option.value === normalizeDruckArt(config))?.label ?? "Ja"
    labels.push(config.produkt === "textilband" ? `LED-Element: ${art}` : art)
  }
  if (config.produkt === "textilband" && config.druckTextilband) labels.push("Textilband bedruckt")
  return labels.join(" · ") || "Nein"
}

function buildChecklistAccessories(
  modus: string,
  station: string,
  gruppenAnzahl: number,
  printChecks: string[],
  hasLogo: boolean,
): string[] {
  const items: string[] = []

  if (printChecks.length) {
    items.push("Zusammengepackt")
    items.push(...printChecks)
    if (hasLogo) {
      items.push("Logo-Datei geprüft / verfügbar")
    }
  }

  if (modus === "miete") {
    items.push(
      "Versandlabel erstellt",
      "Rückgabe-Label erstellt",
      "Rückgabelabel und Protokoll mit verpackt",
    )
  } else {
    items.push("Versandlabel erstellt")
  }

  if (station !== "keine") {
    const stationLabel = isBaseStationTyp(station)
      ? STATION_TYP_LABELS[station]
      : station
    items.push(`Basis-Station (${stationLabel})`)
  }

  if (gruppenAnzahl > 0) {
    items.push("DMX-Konfiguration geprüft")
  }

  return items
}

function buildEventChecklistItems(
  menge: number,
  station: string,
  gruppenAnzahl: number,
  warehouseRows: PackingWarehouseRow[],
): PackingEventChecklistItem[] {
  const groupNote =
    warehouseRows.length > 0
      ? warehouseRows
          .map((row) => {
            const lager = row.lagerGruppe ? `${row.lagerGruppe}` : `Gruppe ${row.slot}`
            const charge = row.charge ? ` · ${row.charge}` : ""
            return `${lager}${charge}: ${row.anzahl}`
          })
          .join("; ")
      : gruppenAnzahl > 0
        ? `${gruppenAnzahl} Lichtgruppe${gruppenAnzahl === 1 ? "" : "n"}`
        : null

  const controllerMenge = station !== "keine" ? "1" : null
  const controllerNote =
    station === "eco"
      ? "ECO Handcontroller"
      : station === "pro"
        ? "PRO Basis-Station (DMX)"
        : null

  return [
    {
      gegenstand: "LED-Armbänder",
      menge: String(menge),
      anmerkung: groupNote,
    },
    {
      gegenstand: "Controller",
      menge: controllerMenge,
      anmerkung: controllerNote,
    },
    { gegenstand: "Showcase", menge: null, anmerkung: null },
    { gegenstand: "Events Magazin", menge: null, anmerkung: null },
    { gegenstand: "Blöcke", menge: null, anmerkung: null },
    { gegenstand: "Stifte", menge: null, anmerkung: null },
    { gegenstand: "Schlüsselanhänger (Lanyards)", menge: null, anmerkung: null },
    {
      gegenstand: "Checkliste / Übersicht (Kunde)",
      menge: "1",
      anmerkung: "Immer beilegen",
    },
    {
      gegenstand: "Postkarten",
      menge: "3",
      anmerkung: "Immer beilegen",
    },
    { gegenstand: "Visitenkarten", menge: null, anmerkung: null },
    { gegenstand: "Event Psychologie", menge: null, anmerkung: null },
    { gegenstand: "Roll ups", menge: null, anmerkung: null },
  ]
}

export function buildPackingSheetData(
  quote: PackingSheetQuote,
  warehouse: Pick<QuoteWarehouseData, "primaryBooking">,
  fulfillmentEvents: QuoteFulfillmentEvent[] = [],
): PackingSheetData {
  const config = quote.config_json
  const gruppenGroessen = normalizeGruppenGroessen(config)
  const totalSlots = gruppenGroessen.length
  const station = config.station || "keine"
  const isMiete = config.modus === "miete"
  const bookingItems = warehouse.primaryBooking?.items ?? []
  const slotAssignments = resolveSlotWarehouseAssignments(gruppenGroessen, bookingItems)

  let bagLabels: PackingBagLabel[] = gruppenGroessen.map((anzahl, index) => ({
    slot: index + 1,
    totalSlots,
    anzahl,
    lagerGruppe: slotAssignments[index]?.lagerGruppe ?? null,
    charge: slotAssignments[index]?.charge ?? null,
  }))

  let warehouseRows: PackingWarehouseRow[] = gruppenGroessen.map((anzahl, index) => ({
    slot: index + 1,
    anzahl,
    lagerGruppe: slotAssignments[index]?.lagerGruppe ?? null,
    charge: slotAssignments[index]?.charge ?? null,
  }))

  if (bagLabels.length === 0 && config.menge > 0) {
    const fallbackAssignment = resolveSlotWarehouseAssignments([config.menge], bookingItems)[0]
    bagLabels = [
      {
        slot: 1,
        totalSlots: 1,
        anzahl: config.menge,
        lagerGruppe: fallbackAssignment?.lagerGruppe ?? null,
        charge: fallbackAssignment?.charge ?? null,
      },
    ]
    warehouseRows = [
      {
        slot: 1,
        anzahl: config.menge,
        lagerGruppe: fallbackAssignment?.lagerGruppe ?? null,
        charge: fallbackAssignment?.charge ?? null,
      },
    ]
  }

  const bookingRows: PackingBookingRow[] = bookingItems
    .filter((item) => item.group_id != null)
    .map((item) => ({
      lagerGruppe: formatPhysicalGroupDisplay(item.group?.name ?? `Gruppe ${item.group_id}`),
      charge: item.batch?.code ?? null,
      anzahl: item.anzahl,
    }))

  const baseRows: PackingBaseRow[] = bookingItems
    .filter((item) => item.base_id != null)
    .map((item) => ({
      bezeichnung: item.base?.bezeichnung ?? "Basis-Station",
      hersteller: item.base?.hersteller ?? "",
      seriennummer: item.base?.seriennummer ?? null,
      anzahl: item.anzahl_basen ?? item.anzahl,
    }))

  const printChecks = []
  if (config.druck) {
    printChecks.push(config.produkt === "textilband" ? "LED-Element bedruckt" : "Bedruckung abgeschlossen")
  }
  if (config.produkt === "textilband" && config.druckTextilband) printChecks.push("Textilband bedruckt")
  const manualPrint = Boolean(quote.print_required_at && !printChecks.length)
  if (manualPrint) printChecks.push("Bedruckung abgeschlossen")
  const probedruckOption = normalizeProbedruckOption(config)
  const hasLogo = Boolean(config.logoId)

  const adresse = formatKontaktAdresse(config)
  const eventLabel =
    szenarioLabel(config.szenario) ??
    (isMiete ? formatEventDateRange(config.von, config.bis) : null)

  const versandEvent = [...fulfillmentEvents]
    .reverse()
    .find((e) => e.to_status === "versand_beauftragt" || e.to_status === "versandt")

  const versandDatum =
    versandEvent != null
      ? formatDate(versandEvent.created_at)
      : formatPackingDeadline(getVersandDeadlineForPacking(quote))

  const anlieferungDatum = formatPackingDeadline(getAnlieferungDeadlineForPacking(quote))

  return {
    quoteId: quote.id,
    kunde: config.kontaktFirma || config.kontaktName || quote.lead_email || "–",
    ansprechpartner: config.kontaktName?.trim() || null,
    eventLabel,
    eventDatum: isMiete && config.von ? formatDate(config.von) : null,
    modus: config.modus,
    menge: config.menge,
    gruppenAnzahl: config.gruppen,
    druck: printChecks.length > 0,
    druckLabel: manualPrint ? "Druck nachträglich aktiviert" : getDruckLabel(config),
    probedruckLabel: getProbedruckLabel(probedruckOption),
    hasLogo,
    logoUrl: hasLogo && config.logoId ? `/api/konfigurator/logo/${encodeURIComponent(config.logoId)}?auftrag=${quote.id}` : null,
    lieferpaket: getLieferpaketLabel(normalizeLieferpaket(config)),
    station: station === "keine" ? null : station,
    stationModus: station === "keine" ? null : config.stationModus || config.modus,
    adresse: adresse || null,
    telefon: config.kontaktTelefon?.trim() || null,
    fulfillmentStatus: quote.fulfillment_status
      ? FULFILLMENT_STATUS_LABELS[quote.fulfillment_status]
      : null,
    versandDatum,
    anlieferungDatum,
    bagLabels,
    warehouseRows,
    bookingRows,
    baseRows,
    checklistAccessories: buildChecklistAccessories(
      config.modus,
      station,
      config.gruppen,
      printChecks,
      hasLogo,
    ),
    eventChecklistItems: buildEventChecklistItems(
      config.menge,
      station,
      config.gruppen,
      warehouseRows,
    ),
  }
}
