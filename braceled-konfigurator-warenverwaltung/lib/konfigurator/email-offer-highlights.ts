import type { EmailOfferFields } from "./email-offer-intake"

function escaped(value: string) {
  return value.replace(/[.*+?^\$\{\}()|[\]\\]/g, "\\$&")
}

function literal(value?: string | null) {
  return value?.trim().split(/\s+/).map(escaped).join("\\s+")
}

function datePattern(value?: string | null) {
  if (!value) return undefined
  const [year, month, day] = value.split("-")
  return escaped(value) + "|" + "0?" + Number(day) + "\\.\\s*0?" + Number(month) + "\\.\\s*" + year
}

function shortDateRange(start?: string | null, end?: string | null) {
  if (!start || !end || start === end || start.slice(0, 7) !== end.slice(0, 7)) return undefined
  return "0?" + Number(start.slice(8)) + "\\.\\s*[-–—]\\s*0?" + Number(end.slice(8)) +
    "\\.\\s*0?" + Number(end.slice(5, 7)) + "\\.\\s*" + end.slice(0, 4)
}

const productPattern = {
  armband: "LED[\\s-]*(?:Armb[aä]nd(?:er|ern)|Armband|Wristbands?)|Wristbands?|Armb[aä]nd(?:er|ern)|Armband",
  textilband: "(?:LED[\\s-]*)?Textil(?:arm)?b(?:and|[aä]nder)",
}

export type EmailSourceFragment = { text: string; label?: string }

export function highlightEmailSource(source: string, fields: EmailOfferFields, email?: string | null): EmailSourceFragment[] {
  const quantity = fields.menge?.toLocaleString("de-DE").split(".").map(escaped).join("[.\\s]?")
  const candidates = [
    ["Stückzahl", quantity],
    ["Eventzeitraum", shortDateRange(fields.von, fields.bis)],
    ["Eventbeginn", datePattern(fields.von)],
    ["Eventende", datePattern(fields.bis)],
    ["Ansprechpartner", literal(fields.kontaktName)],
    ["Firma", literal(fields.kontaktFirma)],
    ["E-Mail", literal(email)],
    ["Telefon", literal(fields.kontaktTelefon)],
    ["Straße", literal(fields.kontaktStrasse)],
    ["Postleitzahl", literal(fields.kontaktPlz)],
    ["Ort", literal(fields.kontaktOrt)],
    ["Veranstaltungsort", literal(fields.veranstaltungsort)],
    ["Veranstaltung", literal(fields.szenario)],
    ["Produkt", fields.produkt && productPattern[fields.produkt]],
    ["Kauf oder Miete", fields.modus === "kauf" ? "Kauf(?:en|preis)?" : fields.modus === "miete" ? "Miet(?:e|en|preis)?" : undefined],
  ] as const
  const matches = candidates.flatMap(([label, pattern]) => {
    if (!pattern) return []
    const match = new RegExp("(?<![\\p{L}\\p{N}])(?:" + pattern + ")(?![\\p{L}\\p{N}])", "iu").exec(source)
    return match ? [{ label, start: match.index, end: match.index + match[0].length }] : []
  })
  matches.sort((a, b) => a.start - b.start || b.end - a.end)

  const fragments: EmailSourceFragment[] = []
  let offset = 0
  for (const { start, end, label } of matches) {
    if (start < offset) continue
    if (start > offset) fragments.push({ text: source.slice(offset, start) })
    fragments.push({ text: source.slice(start, end), label })
    offset = end
  }
  if (offset < source.length) fragments.push({ text: source.slice(offset) })
  return fragments
}
