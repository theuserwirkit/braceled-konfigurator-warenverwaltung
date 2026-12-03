export const MAX_ACCEPTED_GROSS_CENTS = 99_999_999

export type StaffOfferAcceptance = {
  grossCents: number
  offerGrossCents: number | null
  offerVersion: number
  offerUpdatedAt: string | null
  confirmedOfferGross: boolean
}

export function isAcceptedGrossCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_ACCEPTED_GROSS_CENTS
}

export function parseAcceptedGrossPrice(value: string) {
  const cleaned = value.trim().replace(/\s/g, "")
  const normalized = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)
    ? cleaned.replaceAll(".", "").replace(",", ".")
    : cleaned.replace(",", ".")
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(normalized)) return null
  const [whole, fraction = ""] = normalized.split(".")
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"))
  return isAcceptedGrossCents(amount) ? amount : null
}

export function getAcceptedGrossCents(price: Record<string, unknown>) {
  return isAcceptedGrossCents(price.accepted_gross_cents) ? price.accepted_gross_cents : null
}
