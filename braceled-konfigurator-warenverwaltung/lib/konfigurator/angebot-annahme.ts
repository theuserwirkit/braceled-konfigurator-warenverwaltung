import type { QuoteRequest } from "@/lib/konfigurator/types"
import { readLateStripeLink } from "./stripe-offer-fee"

/** Wie lange ein versendetes Angebot bzw. ein angenommenes Stripe-Angebot reserviert bleibt. */
export const OFFER_VALIDITY_DAYS = 7

export function computeOfferExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + OFFER_VALIDITY_DAYS * 24 * 60 * 60 * 1000)
}

export function isOfferExpired(
  quote: Pick<QuoteRequest, "expires_at"> & Partial<Pick<QuoteRequest, "status" | "offer_payment_mode" | "accepted_at">>,
): boolean {
  if (quote.status === "payment_pending" && quote.offer_payment_mode === "manual" && quote.accepted_at) return false
  return quote.expires_at != null && new Date(quote.expires_at).getTime() <= Date.now()
}

export function isOfferAwaitingAcceptance(
  quote: Pick<QuoteRequest, "status" | "offer_payment_mode" | "accepted_at"> & Partial<Pick<QuoteRequest, "expires_at" | "payment_received_at">>,
): boolean {
  return quote.status === "approved" && quote.offer_payment_mode != null && !quote.accepted_at && !quote.payment_received_at &&
    !isOfferExpired({ expires_at: quote.expires_at ?? null })
}

export function canRecordStaffOfferDecision(
  quote: Pick<QuoteRequest, "status" | "accepted_at" | "manual_offer_delivery" | "payment_received_at">,
): boolean {
  return quote.status === "approved" && !quote.accepted_at && !quote.payment_received_at &&
    (!quote.manual_offer_delivery || quote.manual_offer_delivery === "email_sent")
}

export function canPayOnline(
  quote: Pick<QuoteRequest, "status" | "offer_payment_mode" | "accepted_at"> &
    Partial<Pick<QuoteRequest, "expires_at" | "payment_received_at" | "archived_at" | "price_snapshot_json">>,
): boolean {
  return (
    quote.status === "payment_pending" &&
    (quote.offer_payment_mode === "stripe" || Boolean(quote.price_snapshot_json && readLateStripeLink(quote.price_snapshot_json))) &&
    quote.accepted_at != null &&
    !quote.payment_received_at && !quote.archived_at &&
    !isOfferExpired({ ...quote, expires_at: quote.expires_at ?? null })
  )
}

export function buildAnnahmeUrl(statusUrl: string): string {
  return `${statusUrl}?annehmen=1`
}

export function buildBezahlenUrl(statusUrl: string): string {
  return `${statusUrl}/bezahlen`
}
