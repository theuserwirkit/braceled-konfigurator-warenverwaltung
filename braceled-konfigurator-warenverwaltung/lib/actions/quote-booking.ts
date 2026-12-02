"use server"

import { withInteractiveTransaction } from "@/lib/db"
import { requireRole } from "@/lib/auth"
import { ensureQuoteRentalBooking, revalidateBookingPaths } from "@/lib/actions/quote-booking-internal"
import { ensureQuoteReservation, finalizeOutstandingSaleBooking, getQuoteByIdInternal } from "@/lib/quotes-internal"

export async function ensureQuoteBooking(
  quoteId: number,
): Promise<{ success: boolean; error?: string; bookingId?: number }> {
  await requireRole(["ADMIN"])

  const result = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.archived_at) return { success: false, error: "Anfrage nicht gefunden" } as const
    if (quote.booking_id && quote.status === "paid") return { success: true, bookingId: quote.booking_id } as const
    if (quote.status === "paid") {
      return String(quote.config_json.modus).toLowerCase() === "kauf"
        ? { success: false, outstandingSale: true } as const
        : ensureQuoteRentalBooking(quote, query, true)
    }
    if (String(quote.config_json.modus).toLowerCase() !== "miete") {
      return { success: false, error: "Für Kauf-Anfragen wird die Buchung erst bei Zahlung angelegt" } as const
    }
    return ensureQuoteReservation(quoteId, query)
  })
  if ("outstandingSale" in result) return finalizeOutstandingSaleBooking(quoteId)
  if (result.success) revalidateBookingPaths()
  return result
}
