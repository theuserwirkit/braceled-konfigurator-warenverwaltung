import "server-only"

import { getBookingById, getRentalReturnProgress } from "@/lib/actions/bookings"
import type { QuoteStationInfo } from "@/lib/actions/quote-warehouse"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import type { BookingWithRelations } from "@/lib/types"
import { resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import { parseLeuchtgruppeName, parseTextilbandGruppeName } from "@/lib/konfigurator/leuchtgruppen"
import { orderHasReturn } from "@/lib/konfigurator/order-workflow"
import { requiredStationCount, warehouseStationMode } from "@/lib/konfigurator/warehouse-material"

export function getQuoteStationInfo(config: QuoteConfig): QuoteStationInfo | null {
  if (!config.station || config.station === "keine") return null
  return {
    station: config.station,
    stationModus: warehouseStationMode(config),
    requiredBases: requiredStationCount(config),
    gruppen: config.gruppen ?? 0,
    baenderProGruppe: config.baenderProGruppe ?? 0,
  }
}

export async function getQuoteWarehouseSummary(quote: QuoteRequest) {
  const [primaryBooking, returnProgress] = await Promise.all([
    quote.booking_id ? getBookingById(quote.booking_id) : null,
    quote.booking_id ? getRentalReturnProgress(quote.booking_id) : null,
  ])
  const returnRequired = orderHasReturn(quote.config_json) || Boolean(returnProgress?.positions.length)
  return { primaryBooking, returnProgress, returnRequired, stationInfo: getQuoteStationInfo(quote.config_json) }
}

type AllocationItem = Pick<BookingWithRelations["items"][number],
  "base_id" | "anzahl_basen" | "anzahl" | "group_id" | "batch_id" | "movement_mode">
  & { base?: Pick<NonNullable<BookingWithRelations["items"][number]["base"]>, "seriennummer" | "station_typ" | "kanalanzahl"> | null
      group?: { name: string } | null }

export function getQuoteAllocationReadiness(quote: Pick<QuoteRequest, "config_json">, booking: {
  status?: BookingWithRelations["status"]
  items: AllocationItem[]
} | null) {
  const config = quote.config_json
  const requiredBases = requiredStationCount(config)
  const bases = booking?.items.filter((item) => item.base_id != null) ?? []
  const serials = new Set(bases.map((item) => item.base?.seriennummer?.trim().toLowerCase()))
  const channels = resolveLagerKanalanzahl(config.produkt, config.kanalanzahl)
  const baseComplete = bases.length === requiredBases && serials.size === requiredBases &&
    bases.every((item) => Boolean(item.base?.seriennummer?.trim()) &&
      item.base?.station_typ === config.station?.toLowerCase() &&
      item.base?.kanalanzahl === (channels ?? 1) &&
      (item.anzahl_basen || item.anzahl) === 1 &&
      (item.movement_mode ?? warehouseStationMode(config)) === warehouseStationMode(config))
  const bands = booking?.items.filter((item) => item.group_id != null) ?? []
  const bandComplete = booking?.status !== "STORNIERT" && bands.length > 0 &&
    bands.every((item) => {
      if (item.batch_id == null || item.anzahl <= 0) return false
      if (config.produkt === "armband") return parseLeuchtgruppeName(item.group?.name ?? "")?.kanalanzahl === channels
      if (config.produkt === "textilband") return Boolean(parseTextilbandGruppeName(item.group?.name ?? ""))
      return true
    }) && bands.reduce((sum, item) => sum + item.anzahl, 0) === config.menge
  return { baseComplete, bandComplete }
}
