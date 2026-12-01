import "server-only"

import { getBookingById, getRemainingRentalAmounts } from "@/lib/actions/bookings"
import type { QuoteStationInfo } from "@/lib/actions/quote-warehouse"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import type { BookingWithRelations } from "@/lib/types"

export function getQuoteStationInfo(config: QuoteConfig): QuoteStationInfo | null {
  if (!config.station || config.station === "keine") return null
  return {
    station: config.station,
    stationModus: config.stationModus || config.modus,
    gruppen: config.gruppen ?? 0,
    baenderProGruppe: config.baenderProGruppe ?? 0,
  }
}

export async function getQuoteWarehouseSummary(quote: QuoteRequest) {
  const [primaryBooking, returnBooking, remaining] = await Promise.all([
    quote.booking_id ? getBookingById(quote.booking_id) : null,
    quote.return_booking_id ? getBookingById(quote.return_booking_id) : null,
    quote.booking_id && quote.config_json.modus === "miete"
      ? getRemainingRentalAmounts(quote.booking_id)
      : [],
  ])
  return {
    primaryBooking,
    returnBooking,
    remainingByGroup: Object.fromEntries(remaining),
    stationInfo: getQuoteStationInfo(quote.config_json),
  }
}

export function getQuoteAllocationReadiness(quote: QuoteRequest, booking: BookingWithRelations | null) {
  const station = quote.config_json.station?.toLowerCase()
  const baseComplete = !station || station === "keine" || Boolean(
    booking?.items.some((item) => item.base_id != null && (item.anzahl_basen ?? item.anzahl ?? 0) >= 1),
  )
  const bands = booking?.items.filter((item) => item.group_id != null) ?? []
  const bandComplete = bands.length > 0 &&
    bands.every((item) => item.batch_id != null) &&
    bands.reduce((sum, item) => sum + (item.anzahl || 0), 0) === quote.config_json.menge
  return { baseComplete, bandComplete }
}
