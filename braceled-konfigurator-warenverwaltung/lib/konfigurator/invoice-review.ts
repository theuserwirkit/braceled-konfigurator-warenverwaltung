import type { QuoteRequest } from "./types"

export type InvoiceReview = {
  created: boolean
  number: string | null
  offerGrossCents: number | null
  invoiceGrossCents: number | null
  revision: string | null
  reviewedAt: string | null
  sentAt: string | null
  filename: string | null
  differenceAcknowledged: boolean
  creationStartedAt?: string | null
}

export function canPrepareStripeInvoice(
  quote: Pick<QuoteRequest, "offer_payment_mode" | "payment_received_at" | "stripe_uses_sevdesk_invoice">,
) {
  return quote.offer_payment_mode === "stripe" && Boolean(quote.payment_received_at) && quote.stripe_uses_sevdesk_invoice === true
}

export function requiresInvoiceReview(
  quote: Pick<QuoteRequest, "offer_payment_mode" | "sevdesk_order_id" | "payment_received_at" | "stripe_uses_sevdesk_invoice">,
) {
  return Boolean(quote.sevdesk_order_id) && (quote.offer_payment_mode === "manual" || canPrepareStripeInvoice(quote))
}

export function grossCents(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || !String(value).trim()) return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= 2147483647 ? cents : null
}
