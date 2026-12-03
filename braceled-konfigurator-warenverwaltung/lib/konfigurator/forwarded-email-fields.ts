import { z } from "zod"
import { normalizeBillingCountry } from "./billing-country"
import { withDefaultEventEnd } from "./event-period"
import type { EmailOfferFields } from "./email-offer-intake"

const MISSING_ORIGINAL = new Set([
  "Die Originalnachricht mit Absender ist in der Weiterleitung nicht erkennbar.",
  "Die ursprüngliche Kundenadresse oder der vollständige Originalkopf fehlt.",
])
const MISSING_ADDRESS = "Die ursprüngliche Kundenadresse fehlt."
const emailSchema = z.email().max(255)

function oneMatch<T>(lines: string[], read: (line: string) => T | undefined): T | undefined {
  const values = [...new Set(lines.map(read).filter((value): value is T => value !== undefined))]
  return values.length === 1 ? values[0] : undefined
}

function eventDate(line: string) {
  const date = line.match(/^(?:(?:event(?:datum|termin)?|termin|datum):\s*)?(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/i)
  if (!date) return
  const [, day, month, year] = date
  const iso = [year.length === 2 ? "20" + year : year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")
  return z.iso.date().safeParse(iso).success ? iso : undefined
}

function contactLine(line: string) {
  const address = line.replace(/^(?:(?:e-?mail|kontakt(?:-?e-?mail)?):\s*)/i, "").toLowerCase()
  return emailSchema.safeParse(address).success ? address : undefined
}

export function recoverForwardedEmailFields(
  config: EmailOfferFields,
  email: string | null | undefined,
  source: string | null | undefined,
  reasons: string[],
) {
  const normalized = { ...config, kontaktLand: normalizeBillingCountry(config.kontaktLand) }
  if (email || !source || !reasons.some((reason) => MISSING_ORIGINAL.has(reason))) {
    return { config: withDefaultEventEnd(normalized), suggestedEmail: undefined, reasons }
  }

  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const suggestedEmail = oneMatch(lines, contactLine)
  const orderLines = suggestedEmail ? lines.slice(0, lines.findIndex((line) => contactLine(line) === suggestedEmail)) : lines
  const bandLine = /^([1-9]\d{0,6})\s*(?:st(?:ück|\.)?\s+|[x×]\s*)?led[ -]*(textil[ -]*(?:arm)?b(?:and|änder)|(?:arm)?b(?:and|änder))$/i
  const lineItem = oneMatch(orderLines, (line) => bandLine.test(line) ? line.toLowerCase() : undefined)?.match(bandLine)
  const product = lineItem && (/^textil/i.test(lineItem[2]) ? "textilband" : "armband")
  const modus = oneMatch(orderLines, (line) =>
    /^(?:kauf|kaufen)$/i.test(line) ? "kauf" as const : /^(?:miete|mieten)$/i.test(line) ? "miete" as const : undefined)
  const druck = oneMatch(orderLines, (line) =>
    /^(?:bedruckt|mit (?:logo|druck))$/i.test(line) ? true : /^(?:unbedruckt|ohne (?:logo|druck))$/i.test(line) ? false : undefined)
  const dmx = orderLines.some((line) => /^(?:dmx[ -]+basis(?:station|-station)?|(?:pro[ -]+)?basis(?:station|-station)\s*\(dmx\))$/i.test(line))
  const postcodeLines = lines.flatMap((line, index) => {
    const postcode = line.match(/^(\d{5})\s+([\p{L}][\p{L} .()/-]{0,198})$/u)
    if (!postcode || !/^[\p{L}][\p{L}0-9 ./'’-]{0,290}\s+\d{1,5}[\p{L}]?$/u.test(lines[index - 1] ?? "")) return []
    return [{ postcode, index }]
  })
  const address = postcodeLines.length === 1 ? postcodeLines[0] : undefined
  const contactLines = address ? lines.slice(Math.max(0, address.index - 3), address.index - 1) : []
  const company = oneMatch(contactLines, (line) =>
    line.length <= 200 && /\b(?:gmbh|ug|ag|kg|gbr|e\.?\s*k\.?|ltd\.?)$/i.test(line) ? line : undefined)
  const contact = company ? oneMatch(contactLines, (line) =>
    line !== company && /^(?:[\p{Lu}][\p{L}'’-]+\s+){1,4}[\p{Lu}][\p{L}'’-]+$/u.test(line) ? line : undefined) : undefined

  const resolved = {
    ...normalized,
    produkt: config.produkt ?? product,
    menge: config.menge ?? (lineItem ? Number(lineItem[1]) : undefined),
    modus: config.modus ?? modus,
    druck: config.druck ?? druck,
    station: config.station ?? (dmx ? "pro" : undefined),
    stationModus: config.stationModus ?? (dmx && (config.station == null || config.station === "pro") ? "miete" : undefined),
    von: config.von ?? oneMatch(orderLines, eventDate),
    kontaktFirma: config.kontaktFirma || company,
    kontaktName: config.kontaktName || contact,
    kontaktStrasse: config.kontaktStrasse || (company && address ? lines[address.index - 1] : undefined),
    kontaktPlz: config.kontaktPlz || (company ? address?.postcode[1] : undefined),
    kontaktOrt: config.kontaktOrt || (company ? address?.postcode[2] : undefined),
  }
  const questions = reasons.filter((reason) => !(
    (resolved.produkt && reason === "Das gewünschte LED-Armband ist unklar.") ||
    (resolved.modus && reason === "Kauf oder Miete klären.") ||
    (resolved.menge && reason === "Stückzahl klären.") ||
    (suggestedEmail && reason === MISSING_ADDRESS)
  ))
  if (suggestedEmail) questions.push("Bitte die aus dem Mailtext übernommene E-Mail-Adresse für den Angebotsversand prüfen.")
  return { config: withDefaultEventEnd(resolved), suggestedEmail, reasons: [...new Set(questions)].slice(0, 12) }
}
