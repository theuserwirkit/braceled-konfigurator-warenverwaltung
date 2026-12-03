import type { QuoteConfig } from "@/lib/konfigurator/types"
import { normalizeKanalanzahl, type Kanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import { usesArmbandLager } from "@/lib/konfigurator/product-info"
import { getMandatoryKanalanzahl } from "@/lib/konfigurator/leuchtgruppen"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { checkStationAvailability } from "@/lib/konfigurator/station-availability"
import { checkGroupProgrammingAvailability } from "@/lib/konfigurator/group-allocation"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"

type AvailabilityContext = { excludeBookingId?: number }

async function isKanalanzahlViable(config: QuoteConfig, kanalanzahl: Kanalanzahl, context: AvailabilityContext): Promise<boolean> {
  if (!config.von) return true

  const prod = await checkProductAvailability({
    produkt: config.produkt,
    modus: config.modus,
    menge: config.menge,
    von: config.von,
    bis: config.bis,
    kanalanzahl,
  }, context)
  if (!prod.verfuegbar) return false

  if (config.station && config.station !== "keine") {
    const station = await checkStationAvailability({ ...config, kanalanzahl }, context)
    if (!station.verfuegbar) return false
  }

  const gruppen = config.gruppen ?? 0
  if (gruppen > 0 && config.station === "pro") {
    const groupAvail = await checkGroupProgrammingAvailability({
      von: config.von,
      bis: config.bis,
      kanalanzahl,
      produkt: config.produkt,
      modus: config.modus,
      gruppenGroessen: normalizeGruppenGroessen(config).slice(0, gruppen),
    }, context)
    if (!groupAvail.verfuegbar) return false
  }

  return true
}

/** Ermittelt die passende Kanalanzahl – Nutzer wählt nicht selbst. */
export async function resolveKanalanzahlForConfig(config: QuoteConfig, context: AvailabilityContext = {}): Promise<Kanalanzahl> {
  if (!usesArmbandLager(config.produkt)) return 40
  if (config.produkt === "textilband") return 40

  const gruppen = config.gruppen ?? 0
  const mandatory = getMandatoryKanalanzahl(gruppen)
  if (mandatory) return mandatory

  if (!config.von) return normalizeKanalanzahl(config.kanalanzahl)

  for (const ch of [40, 80] as const) {
    if (await isKanalanzahlViable(config, ch, context)) return ch
  }

  return 40
}
