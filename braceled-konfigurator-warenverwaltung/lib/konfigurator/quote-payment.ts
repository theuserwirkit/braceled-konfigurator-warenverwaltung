import type Stripe from "stripe"
import { getAcceptedGrossCents } from "@/lib/konfigurator/offer-acceptance-price"
import { getStripeChargeAmount } from "@/lib/pricing/display"
import type { QuoteRequest } from "@/lib/konfigurator/types"
import { getStripeOfferFeeGrossCents, readLateStripeLink } from "./stripe-offer-fee"

export const QUOTE_PAYMENT_CURRENCY = "eur"

export function getQuotePaymentAmountCents(quote: Pick<QuoteRequest, "price_snapshot_json">): number {
  const acceptedCents = getAcceptedGrossCents(quote.price_snapshot_json)
  const gross = Number(quote.price_snapshot_json.gesamt_brutto)
  const lateLink = readLateStripeLink(quote.price_snapshot_json)
  const cents = lateLink
    ? lateLink.baseGrossCents + getStripeOfferFeeGrossCents(lateLink.feeNetCents)
    : acceptedCents ?? Math.round(getStripeChargeAmount({ gesamt_brutto: gross }) * 100)
  return Number.isSafeInteger(cents) && cents >= 50 && cents <= 99_999_999 ? cents : 0
}

export type StripeCheckoutPayment = {
  sessionId: string
  paymentIntentId: string
  amountCents: number
  currency: string
  receivedAt: string
  invoiceId: string | null
  usesSevdeskInvoice: boolean
}

type CheckoutPaymentSession = Pick<Stripe.Checkout.Session,
  "id" | "mode" | "payment_status" | "payment_intent" | "invoice" | "invoice_creation" | "amount_total" | "currency" | "metadata">

export function isSevdeskInvoiceCheckout(session: Pick<CheckoutPaymentSession, "metadata" | "invoice" | "invoice_creation">): boolean {
  return session.metadata?.invoice_owner === "sevdesk" && !session.invoice && !session.invoice_creation?.enabled
}

export function readStripeCheckoutPayment(session: CheckoutPaymentSession, eventCreated: number): StripeCheckoutPayment | null {
  if (session.mode !== "payment" || session.payment_status !== "paid") return null
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id
  const invoiceId = typeof session.invoice === "string" ? session.invoice : session.invoice?.id ?? null
  if (!paymentIntentId || !session.amount_total || !Number.isSafeInteger(session.amount_total) ||
      session.amount_total < 1 || !session.currency) {
    throw new Error("Unvollständige Stripe-Zahlungsdaten")
  }
  return {
    sessionId: session.id,
    paymentIntentId,
    amountCents: session.amount_total,
    currency: session.currency,
    receivedAt: new Date(eventCreated * 1000).toISOString(),
    invoiceId,
    usesSevdeskInvoice: isSevdeskInvoiceCheckout(session),
  }
}

export function matchesStripeCheckoutPayment(
  quote: Pick<QuoteRequest, "stripe_checkout_session_id" | "price_snapshot_json">,
  payment: StripeCheckoutPayment,
): boolean {
  return quote.stripe_checkout_session_id === payment.sessionId &&
    payment.amountCents === getQuotePaymentAmountCents(quote) &&
    payment.currency === QUOTE_PAYMENT_CURRENCY
}
