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
}

export function requiresInvoiceReview(quote: Pick<QuoteRequest, "offer_payment_mode" | "sevdesk_order_id">) {
  return quote.offer_payment_mode === "manual" && Boolean(quote.sevdesk_order_id)
}

export function grossCents(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || !String(value).trim()) return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= 2147483647 ? cents : null
}
