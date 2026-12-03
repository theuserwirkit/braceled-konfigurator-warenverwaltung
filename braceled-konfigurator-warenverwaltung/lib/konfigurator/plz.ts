import { timingSafeEqual } from "crypto"
import { normalizeBillingPostalCode } from "./billing-country"

/** Deutsche PLZ (5 Ziffern) aus Freitext-Adresse extrahieren */
export function extractPlzFromAddress(address: string | undefined | null): string | null {
  if (!address?.trim()) return null
  const match = address.match(/\b(\d{5})\b/)
  return match?.[1] ?? null
}

export function normalizePlz(plz: string): string {
  return plz.replace(/\D/g, "").slice(0, 5)
}

export function verifyPlzInput(input: string, expected: string): boolean {
  const comparisonCode = (value: string) => normalizeBillingPostalCode(value).replace(/[ -]/g, "")
  const actual = Buffer.from(comparisonCode(input))
  const stored = Buffer.from(comparisonCode(expected))
  return stored.length >= 2 && actual.length === stored.length && timingSafeEqual(actual, stored)
}
