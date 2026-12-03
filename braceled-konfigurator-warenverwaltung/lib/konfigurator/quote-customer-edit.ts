import type { QuoteConfig } from "@/lib/konfigurator/types"
import type { AvailabilityStressLevel } from "@/lib/konfigurator/availability-stress"
import { resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import { getMandatoryKanalanzahl } from "@/lib/konfigurator/leuchtgruppen"
import { showDesignSchema, showScenesForGroups } from "@/lib/konfigurator/show-design"

const LOCKED_KEYS: (keyof QuoteConfig)[] = [
  "von",
  "bis",
  "kontaktName",
  "kontaktFirma",
  "kontaktTelefon",
  "kontaktStrasse",
  "kontaktPlz",
  "kontaktLand",
  "kontaktOrt",
  "produkt",
  "modus",
  "station",
  "stationModus",
  "land",
  "szenario",
  "variante",
]

/** Erlaubte Kunden-Felder: Menge, Logo/Branding, Techniker, Druck, Flex, Lieferoptionen, Gruppen (PRO) */
export function mergeCustomerEditConfig(
  previous: QuoteConfig,
  incoming: QuoteConfig,
): QuoteConfig {
  const { staffFineGroups: _untrusted, ...editable } = incoming
  const next: QuoteConfig = editable
  for (const key of LOCKED_KEYS) {
    ;(next as Record<string, unknown>)[key as string] = previous[key]
  }
  if (previous.staffFineGroups === true) {
    next.staffFineGroups = true
    next.menge = previous.menge
    next.gruppen = previous.gruppen
    next.gruppenGroessen = previous.gruppenGroessen
    next.baenderProGruppe = previous.baenderProGruppe
  }
  if (!next.showDesign && previous.showDesign) {
    next.showDesign = next.gruppen > 0
      ? showScenesForGroups(previous.showDesign, next.gruppen)
      : previous.showDesign
  }
  next.kanalanzahl = resolveLagerKanalanzahl(
    next.produkt,
    getMandatoryKanalanzahl(next.gruppen) ?? previous.kanalanzahl,
  )
  return next
}

export function buildChangeSummary(before: QuoteConfig, after: QuoteConfig): string {
  const parts: string[] = []
  if (before.menge !== after.menge) parts.push(`Menge ${before.menge}→${after.menge}`)
  if (before.logoId !== after.logoId) parts.push("Logo")
  if (before.druck !== after.druck || before.druckArt !== after.druckArt) parts.push("Druck")
  if (Boolean(before.druckTextilband) !== Boolean(after.druckTextilband)) {
    parts.push("Textilband-Druck")
  }
  if (before.probedruckOption !== after.probedruckOption) parts.push("Probedruck")
  if (
    Boolean(before.techniker) !== Boolean(after.techniker) ||
    before.technikerTage !== after.technikerTage ||
    before.technikerSteuerpult !== after.technikerSteuerpult
  ) {
    parts.push("Techniker")
  }
  if (Boolean(before.vorprogrammiertZusenden) !== Boolean(after.vorprogrammiertZusenden)) {
    parts.push("Vorprogrammiert")
  }
  if (Boolean(before.repeaterBasisstation) !== Boolean(after.repeaterBasisstation)) {
    parts.push("Repeater")
  }
  if (Boolean(before.flexRueckgabe ?? before.flex) !== Boolean(after.flexRueckgabe ?? after.flex)) {
    parts.push("Flex")
  }
  if (before.lieferpaket !== after.lieferpaket || before.lieferart !== after.lieferart || before.lieferzeit !== after.lieferzeit) {
    parts.push("Lieferung")
  }
  if (before.gruppen !== after.gruppen) {
    parts.push(`Gruppen ${before.gruppen}→${after.gruppen}`)
  } else {
    const beforeSizes = JSON.stringify(before.gruppenGroessen ?? [])
    const afterSizes = JSON.stringify(after.gruppenGroessen ?? [])
    if (beforeSizes !== afterSizes) parts.push("Gruppenaufteilung")
  }
  const previousShow = showDesignSchema.safeParse(before.showDesign).data
  const nextShow = showDesignSchema.safeParse(after.showDesign).data
  if (previousShow?.name !== nextShow?.name) {
    parts.push("Showname")
  }
  if (JSON.stringify(previousShow?.scenes ?? []) !== JSON.stringify(nextShow?.scenes ?? [])) {
    parts.push("Show-Szenen")
  }
  if (JSON.stringify(previousShow?.placement) !== JSON.stringify(nextShow?.placement)) {
    parts.push("Logo-Platzierung")
  }
  return parts.length ? parts.join(" · ") : "Konfiguration angepasst"
}

export function mapStressToAvailabilityLevel(
  level: AvailabilityStressLevel,
): AvailabilityStressLevel {
  return level
}
