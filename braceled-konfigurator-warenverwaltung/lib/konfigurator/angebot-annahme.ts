import type { QuoteRequest } from "@/lib/konfigurator/types"

/** Wie lange ein versendetes Angebot bzw. ein angenommenes Stripe-Angebot reserviert bleibt. */
export const OFFER_VALIDITY_DAYS = 7

export function computeOfferExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + OFFER_VALIDITY_DAYS * 24 * 60 * 60 * 1000)
}

export function isOfferExpired(quote: Pick<QuoteRequest, "expires_at">): boolean {
  return quote.expires_at != null && new Date(quote.expires_at).getTime() <= Date.now()
}

export function isOfferAwaitingAcceptance(
  quote: Pick<QuoteRequest, "status" | "offer_payment_mode" | "accepted_at"> & Partial<Pick<QuoteRequest, "expires_at" | "payment_received_at">>,
): boolean {
  return quote.status === "approved" && quote.offer_payment_mode != null && !quote.accepted_at && !quote.payment_received_at &&
    !isOfferExpired({ expires_at: quote.expires_at ?? null })
}

export function canPayOnline(
  quote: Pick<QuoteRequest, "status" | "offer_payment_mode" | "accepted_at"> & Partial<Pick<QuoteRequest, "expires_at" | "payment_received_at">>,
): boolean {
  return (
    quote.status === "payment_pending" &&
    quote.offer_payment_mode === "stripe" &&
    quote.accepted_at != null && !quote.payment_received_at &&
    !isOfferExpired({ expires_at: quote.expires_at ?? null })
  )
}

export function buildAnnahmeUrl(statusUrl: string): string {
  return `${statusUrl}?annehmen=1`
}

export function buildBezahlenUrl(statusUrl: string): string {
  return `${statusUrl}/bezahlen`
}
