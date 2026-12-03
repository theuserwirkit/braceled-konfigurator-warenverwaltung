import type { QuoteConfig } from "@/lib/konfigurator/types"
import { extractPlzFromAddress, normalizePlz } from "@/lib/konfigurator/plz"
import { getBillingCountryLabel, isBillingPostalCode, normalizeBillingCountry, normalizeBillingPostalCode, resolveBillingCountry } from "./billing-country"

export function formatKontaktAdresse(config: QuoteConfig): string {
  const strasse = config.kontaktStrasse?.trim()
  const plz = config.kontaktPlz?.trim()
  const ort = config.kontaktOrt?.trim()
  const plzOrt = [plz, ort].filter(Boolean).join(" ")
  const country = resolveBillingCountry(config.kontaktLand, config.kontaktPlz, config.land)
  return [strasse, plzOrt, country !== "DE" ? getBillingCountryLabel(country) : null].filter(Boolean).join(", ")
}

/** PLZ für Status-Zugang: Kontakt-PLZ, sonst Fallback aus älteren Anfragen */
export function getQuoteAccessPlz(config: QuoteConfig): string | null {
  const plz = config.kontaktPlz?.trim()
  if (plz) {
    const country = resolveBillingCountry(config.kontaktLand, plz, config.land)
    if (country !== "DE" || normalizeBillingCountry(config.kontaktLand)) {
      return isBillingPostalCode(plz, country) ? normalizeBillingPostalCode(plz) : null
    }
    const normalized = normalizePlz(plz)
    return normalized.length === 5 ? normalized : null
  }
  return extractPlzFromAddress(config.technikerAdresse)
}

export function isKontaktAdresseComplete(config: QuoteConfig): boolean {
  return (
    Boolean(config.kontaktStrasse?.trim()) &&
    isBillingPostalCode(config.kontaktPlz || "", resolveBillingCountry(config.kontaktLand, config.kontaktPlz, config.land)) &&
    Boolean(config.kontaktOrt?.trim())
  )
}
