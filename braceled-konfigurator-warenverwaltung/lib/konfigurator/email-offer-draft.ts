import type { StripeFeeRateBps } from "./stripe-offer-fee"
import type { OfferPaymentMode, QuoteConfig } from "./types"

export const EMAIL_OFFER_MODES = ["miete", "kauf"] as const
export type EmailOfferMode = typeof EMAIL_OFFER_MODES[number]

export const EMAIL_OFFER_MODE_LABELS: Record<EmailOfferMode, string> = {
  miete: "Mietangebot",
  kauf: "Kaufangebot",
}

export type EmailOfferData = {
  email: string
  notes: string
  paymentMode: OfferPaymentMode
  stripeFeeRateBps?: StripeFeeRateBps
  config: QuoteConfig
}

export type AcceptedEmailOfferData = EmailOfferData & {
  revision: string
  acceptedAt: string
  requestIds: Record<EmailOfferMode, string>
}

export function configForEmailOfferMode(config: QuoteConfig, mode: EmailOfferMode): QuoteConfig {
  if (mode === "miete") {
    return {
      ...config, modus: mode, druck: false, druckOptional: Boolean(config.druckOptional && !config.druck),
      druckArt: undefined, probedruckOption: "none", logoId: undefined,
    }
  }
  return { ...config, modus: mode, flexRueckgabe: false }
}
