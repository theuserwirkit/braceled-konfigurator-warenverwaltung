import type { QuoteConfig } from "@/lib/konfigurator/types"

export function requiredStationCount(config: Pick<QuoteConfig, "station" | "repeaterBasisstation">): number {
  const station = config.station?.toLowerCase()
  if (!station || station === "keine") return 0
  return station === "pro" && config.repeaterBasisstation ? 2 : 1
}

export function warehouseStationMode(config: Pick<QuoteConfig, "station" | "stationModus" | "modus">): "miete" | "kauf" {
  return config.station?.toLowerCase() !== "pro" &&
    (config.stationModus || config.modus)?.toLowerCase() === "kauf" ? "kauf" : "miete"
}
