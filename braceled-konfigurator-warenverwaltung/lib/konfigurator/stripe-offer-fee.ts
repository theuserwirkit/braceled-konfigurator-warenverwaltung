import type { PreisPosition } from "@/lib/pricing/types"

export const STRIPE_OFFER_FEE_LABEL = "Zahlungsabwicklung Stripe (1,5 %)"
export const STRIPE_OFFER_FEE_TAX_RATE = 19

type OfferTotals = {
  gesamt_netto: number
  mwst_19: number
  gesamt_brutto: number
}

export function getStripeOfferFeeNetCents(net: number) {
  return Math.round(Math.round(net * 100) * 15 / 1000)
}

export function getStripeOfferFeeGrossCents(netCents: number) {
  return netCents + Math.round(netCents * STRIPE_OFFER_FEE_TAX_RATE / 100)
}

export function readStripeOfferFeeNetCents(price: Record<string, unknown>) {
  const cents = price.stripe_offer_fee_net_cents
  return typeof cents === "number" && Number.isSafeInteger(cents) && cents >= 0 ? cents : null
}

export function stripeOfferFeePosition(netCents: number): PreisPosition {
  return { pos: STRIPE_OFFER_FEE_LABEL, menge: 1, einzel: netCents / 100, summe: netCents / 100 }
}

/** Update only the managed fee. Checkout always uses the resulting offer total or an agreed override. */
export function priceWithOfferPayment<T extends OfferTotals & { positionen: PreisPosition[] }>(
  price: T, payment: "manual" | "stripe",
): T & { stripe_offer_fee_net_cents?: number } {
  const { stripe_offer_fee_net_cents: previous, ...original } = price as T & { stripe_offer_fee_net_cents?: number }
  const previousNet = previous ?? 0
  const previousGross = getStripeOfferFeeGrossCents(previousNet)
  const baseNet = Math.round(price.gesamt_netto * 100) - previousNet
  const baseGross = Math.round(price.gesamt_brutto * 100) - previousGross
  const baseTax = Math.round(price.mwst_19 * 100) - (previousGross - previousNet)
  const feeNet = payment === "stripe" ? getStripeOfferFeeNetCents(baseNet / 100) : 0
  const feeGross = getStripeOfferFeeGrossCents(feeNet)
  return {
    ...original,
    ...(payment === "stripe" ? { stripe_offer_fee_net_cents: feeNet } : {}),
    positionen: [
      ...price.positionen.filter(({ pos }) => pos !== STRIPE_OFFER_FEE_LABEL),
      ...(feeNet > 0 ? [stripeOfferFeePosition(feeNet)] : []),
    ],
    gesamt_netto: (baseNet + feeNet) / 100,
    mwst_19: (baseTax + feeGross - feeNet) / 100,
    gesamt_brutto: (baseGross + feeGross) / 100,
  } as T & { stripe_offer_fee_net_cents?: number }
}

export function getOfferDraftPaymentError(price: Record<string, unknown>, payment: "manual" | "stripe", stripeConfigured: boolean) {
  if (price.stripe_offer_fee_needs_sync === true) return "Bitte Zahlungsart und Angebots-PDF erneut übernehmen."
  const hasFee = (readStripeOfferFeeNetCents(price) ?? 0) > 0
  if (payment === "stripe") {
    if (!stripeConfigured) return "Stripe ist derzeit nicht eingerichtet."
    if (!hasFee) return "Bitte zuerst die Stripe-Zahlungsart für den Entwurf mit 1,5 % Zahlungsabwicklung übernehmen."
  } else if (hasFee) {
    return "Bitte zuerst die Zahlungsart Rechnung / Überweisung im Angebotsentwurf übernehmen."
  }
  return null
}
