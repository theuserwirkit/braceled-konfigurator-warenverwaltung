"use server"

import { requireRole } from "@/lib/auth"
import { reserveQuoteStock } from "@/lib/actions/quote-booking-internal"

// Client-erreichbar (u.a. components/admin/quote-warehouse-panel.tsx) → Admin-Auth erforderlich.
// Die eigentliche, nicht-Session-gebundene Buchungslogik lebt in
// lib/actions/quote-booking-internal.ts und wird u.a. vom öffentlichen Angebots-Flow
// (Anfrage anlegen) sowie vom Stripe-Webhook (Zahlungseingang) direkt genutzt.
export async function ensureQuoteBooking(
  quoteId: number,
): Promise<{ success: boolean; error?: string; bookingId?: number }> {
  await requireRole(["ADMIN"])

  const { getQuoteByIdInternal, finalizeOutstandingSaleBooking } = await import("@/lib/quotes-internal")
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
  if (quote.status === "paid") return finalizeOutstandingSaleBooking(quoteId)
  return reserveQuoteStock(quoteId)
}
