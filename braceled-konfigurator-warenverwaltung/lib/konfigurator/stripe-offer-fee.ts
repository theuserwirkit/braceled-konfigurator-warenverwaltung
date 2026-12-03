import type { PreisPosition } from "@/lib/pricing/types"
import { getAcceptedGrossCents } from "./offer-acceptance-price"
import { grossCents } from "./invoice-review"

export const STRIPE_FEE_RATE_OPTIONS = [
  { value: 0, label: "Kein Aufschlag" },
  { value: 150, label: "1,5 % Aufschlag" },
  { value: 300, label: "3 % Aufschlag" },
] as const
export type StripeFeeRateBps = (typeof STRIPE_FEE_RATE_OPTIONS)[number]["value"]
export const DEFAULT_STRIPE_FEE_RATE_BPS: StripeFeeRateBps = 150
export const STRIPE_OFFER_FEE_TAX_RATE = 19
export const STRIPE_OFFER_FEE_LABEL = "Zahlungsabwicklung Stripe (1,5 %)"

export function isStripeFeeRateBps(value: unknown): value is StripeFeeRateBps {
  return STRIPE_FEE_RATE_OPTIONS.some((option) => option.value === value)
}

export function stripeOfferFeeLabel(rate: StripeFeeRateBps) {
  return rate === 300 ? "Zahlungsabwicklung Stripe (3 %)" : STRIPE_OFFER_FEE_LABEL
}

export function isStripeOfferFeeLabel(name: string) {
  return name === STRIPE_OFFER_FEE_LABEL || name === stripeOfferFeeLabel(300)
}

type OfferTotals = {
  gesamt_netto: number
  mwst_19: number
  gesamt_brutto: number
}

export function getStripeOfferFeeNetCents(net: number, rateBps: StripeFeeRateBps = DEFAULT_STRIPE_FEE_RATE_BPS) {
  return Math.round(Math.round(net * 100) * rateBps / 10_000)
}

export function getStripeOfferFeeGrossCents(netCents: number) {
  return netCents + Math.round(netCents * STRIPE_OFFER_FEE_TAX_RATE / 100)
}

export function readStripeOfferFeeNetCents(price: Record<string, unknown>) {
  const cents = price.stripe_offer_fee_net_cents
  return typeof cents === "number" && Number.isSafeInteger(cents) && cents >= 0 ? cents : null
}

export function readStripeOfferFeeRateBps(price: Record<string, unknown>): StripeFeeRateBps {
  const rate = price.stripe_offer_fee_rate_bps
  return isStripeFeeRateBps(rate) ? rate : DEFAULT_STRIPE_FEE_RATE_BPS
}

export function stripeOfferFeePosition(netCents: number, rateBps: StripeFeeRateBps = DEFAULT_STRIPE_FEE_RATE_BPS): PreisPosition {
  return { pos: stripeOfferFeeLabel(rateBps), menge: 1, einzel: netCents / 100, summe: netCents / 100 }
}

/** Update only the managed fee. Checkout always uses the resulting offer total or an agreed override. */
export function priceWithOfferPayment<T extends OfferTotals & { positionen: PreisPosition[] }>(
  price: T, payment: "manual" | "stripe", rateBps: StripeFeeRateBps = DEFAULT_STRIPE_FEE_RATE_BPS,
): T & { stripe_offer_fee_net_cents?: number; stripe_offer_fee_rate_bps?: StripeFeeRateBps } {
  const previousNet = readStripeOfferFeeNetCents(price) ?? 0
  const { stripe_offer_fee_net_cents: _previous, stripe_offer_fee_rate_bps: _rate, ...original } =
    price as T & { stripe_offer_fee_net_cents?: number; stripe_offer_fee_rate_bps?: StripeFeeRateBps }
  const previousGross = getStripeOfferFeeGrossCents(previousNet)
  const baseNet = Math.round(price.gesamt_netto * 100) - previousNet
  const baseGross = Math.round(price.gesamt_brutto * 100) - previousGross
  const baseTax = Math.round(price.mwst_19 * 100) - (previousGross - previousNet)
  const feeNet = payment === "stripe" ? getStripeOfferFeeNetCents(baseNet / 100, rateBps) : 0
  const feeGross = getStripeOfferFeeGrossCents(feeNet)
  return {
    ...original,
    ...(payment === "stripe" ? { stripe_offer_fee_net_cents: feeNet, stripe_offer_fee_rate_bps: rateBps } : {}),
    positionen: [
      ...price.positionen.filter(({ pos }) => !isStripeOfferFeeLabel(pos)),
      ...(feeNet > 0 ? [stripeOfferFeePosition(feeNet, rateBps)] : []),
    ],
    gesamt_netto: (baseNet + feeNet) / 100,
    mwst_19: (baseTax + feeGross - feeNet) / 100,
    gesamt_brutto: (baseGross + feeGross) / 100,
  } as T & { stripe_offer_fee_net_cents?: number; stripe_offer_fee_rate_bps?: StripeFeeRateBps }
}

export function getOfferDraftPaymentError(price: Record<string, unknown>, payment: "manual" | "stripe", stripeConfigured: boolean) {
  if (price.stripe_offer_fee_needs_sync === true) return "Bitte Zahlungsart und Angebots-PDF erneut übernehmen."
  const fee = readStripeOfferFeeNetCents(price)
  if (payment === "stripe") {
    if (!stripeConfigured) return "Stripe ist derzeit nicht eingerichtet."
    if (fee === null || (fee === 0 && price.stripe_offer_fee_rate_bps !== 0)) {
      return "Bitte zuerst die Stripe-Zahlungsart und den Aufschlag für den Entwurf übernehmen."
    }
  } else if ((fee ?? 0) > 0) {
    return "Bitte zuerst die Zahlungsart Rechnung / Überweisung im Angebotsentwurf übernehmen."
  }
  return null
}

export type LateStripeLink = { rateBps: StripeFeeRateBps; baseGrossCents: number; feeNetCents: number }

export function readLateStripeLink(price: Record<string, unknown>): LateStripeLink | null {
  const stored = price.stripe_link as Partial<LateStripeLink> | null | undefined
  if (!stored || !isStripeFeeRateBps(stored.rateBps) ||
      typeof stored.baseGrossCents !== "number" || !Number.isSafeInteger(stored.baseGrossCents) || stored.baseGrossCents < 50 ||
      typeof stored.feeNetCents !== "number" || !Number.isSafeInteger(stored.feeNetCents) || stored.feeNetCents < 0 ||
      (stored.rateBps === 0 && stored.feeNetCents !== 0)) return null
  return { rateBps: stored.rateBps, baseGrossCents: stored.baseGrossCents, feeNetCents: stored.feeNetCents }
}

export function getLateStripeLinkPreview(price: Record<string, unknown>, rateBps: StripeFeeRateBps) {
  const net = grossCents(price.gesamt_netto)
  const baseGrossCents = getAcceptedGrossCents(price) ?? grossCents(price.gesamt_brutto)
  if (baseGrossCents === null || baseGrossCents < 50 || (rateBps !== 0 && (net === null || net <= 0))) return null
  const feeNetCents = getStripeOfferFeeNetCents((net ?? 0) / 100, rateBps)
  const feeGrossCents = getStripeOfferFeeGrossCents(feeNetCents)
  const total = baseGrossCents + feeGrossCents
  if (total > 99_999_999) return null
  return { baseGrossCents, feeNetCents, feeGrossCents, grossCents: total }
}
