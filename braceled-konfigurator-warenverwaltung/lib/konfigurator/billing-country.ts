const COUNTRY_CODES = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ
VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/)
const countryCodes = new Set(COUNTRY_CODES)
const displayNames = new Intl.DisplayNames("de", { type: "region" })
const featuredCountries = ["DE", "AT", "CH"]
const priority = (code: string) => featuredCountries.includes(code) ? featuredCountries.indexOf(code) : featuredCountries.length

export const BILLING_COUNTRY_OPTIONS = COUNTRY_CODES.map((value) => ({ value, label: displayNames.of(value) ?? value }))
  .sort((a, b) => priority(a.value) - priority(b.value) || a.label.localeCompare(b.label, "de"))

export function normalizeBillingCountry(value: unknown): string | undefined {
  const code = typeof value === "string" ? value.trim().toUpperCase() : ""
  return countryCodes.has(code) ? code : undefined
}

export function resolveBillingCountry(value: unknown, postcode?: string | null, deliveryCountry?: string | null): string {
  const country = normalizeBillingCountry(value)
  if (country) return country
  const delivery = normalizeBillingCountry(deliveryCountry)
  return delivery && ["AT", "CH", "LI"].includes(delivery) && /^\d{4}$/.test(postcode?.trim() ?? "") ? delivery : "DE"
}

export function getBillingCountryLabel(country: string) {
  return displayNames.of(country) ?? country
}

export const MAX_BILLING_POSTAL_CODE_LENGTH = 12

export function getBillingPostalCodeRules(country: string) {
  const digits = country === "DE" ? 5 : ["AT", "CH", "LI"].includes(country) ? 4 : null
  if (digits) return {
    pattern: `[0-9]{${digits}}`, maxLength: digits, inputMode: "numeric" as const,
    example: country === "DE" ? "10115" : country === "AT" ? "5020" : country === "LI" ? "9490" : "8001",
    error: `Die Firmen-PLZ muss aus ${digits} Ziffern bestehen.`,
  }
  return {
    pattern: "[A-Za-z0-9][A-Za-z0-9 \\-]{0,10}[A-Za-z0-9]", maxLength: MAX_BILLING_POSTAL_CODE_LENGTH,
    inputMode: "text" as const, example: country === "GB" ? "SW1A 1AA" : undefined,
    error: "Bitte die Postleitzahl der Firmenadresse prüfen.",
  }
}

export function isBillingPostalCode(postcode: string, country: string): boolean {
  return new RegExp(`^${getBillingPostalCodeRules(country).pattern}$`).test(postcode.trim())
}

export function normalizeBillingPostalCode(postcode: string) {
  return postcode.trim().toUpperCase().replace(/ +/g, " ")
}
