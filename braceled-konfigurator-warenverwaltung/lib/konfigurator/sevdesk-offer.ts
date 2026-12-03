import "server-only"

import { formatEur, rechnePreis } from "@/lib/pricing/preis-engine"
import type { PreisPosition } from "@/lib/pricing/types"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { getLieferpaketLabel, normalizeLieferpaket } from "@/lib/konfigurator/lieferpaket"
import { buildLogisticsTimeline } from "@/lib/konfigurator/logistics-timeline"
import {
  PRODUKT_ANZEIGE,
  SZENARIO_OPTIONS,
  STATION_DETAIL,
  DRUCK_INFO,
  TEXTILBAND_DRUCK_INFO,
  getProbedruckLabel,
  modusAnzeige,
  normalizeDruckArt,
  normalizeProbedruckOption,
} from "@/lib/konfigurator/product-info"
import { formatVersandCarrierPhrase } from "@/lib/konfigurator/versand-dienstleister"
import { isSevdeskConfigured, sevdeskFetch, sevdeskJson } from "@/lib/konfigurator/sevdesk"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import { isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { getBillingCountryLabel, resolveBillingCountry } from "./billing-country"
import {
  getStripeOfferFeeGrossCents, getStripeOfferFeeNetCents, isStripeOfferFeeLabel, readStripeOfferFeeRateBps,
  STRIPE_OFFER_FEE_TAX_RATE, stripeOfferFeeLabel, stripeOfferFeePosition, type StripeFeeRateBps,
} from "./stripe-offer-fee"

const CUSTOMER_CATEGORY_ID = 3
const DEFAULT_UNITY_ID = 1
const DEFAULT_TAX_RATE = 19

type SevdeskRef = { id: number | string; objectName: string }

type OrderPosPayload = {
  objectName: "OrderPos"
  mapAll: true
  name: string
  quantity: number
  price: number
  taxRate: number
  unity: SevdeskRef
  positionNumber: number
  optional?: boolean
  part?: SevdeskRef
  text?: string
}

type SevdeskOrderRef = { id: string; orderNumber: string; customerInternalNote?: string; status?: string | number }
type SavedOrderPosition = {
  id: string
  positionNumber: string | number
  name: string
  quantity: string | number
  price: string | number
  priceNet?: string | number | null
  taxRate?: string | number | null
  discount?: string | number | null
  optional?: boolean | string | number
}

type SaveOrderResponse = {
  objects: {
    order: SevdeskOrderRef
  }
}

type PdfResponse = { filename?: string; content?: string }

export type SevdeskOfferResult = {
  orderId: string
  orderNumber: string
  pdfFilename: string
  pdfBuffer: Buffer
}

function getContactPersonId(): number | null {
  const raw = process.env.SEVDESK_CONTACT_PERSON_ID
  if (!raw) return null
  const id = Number(raw)
  return Number.isFinite(id) ? id : null
}

function getDefaultPartId(): number | null {
  const raw = process.env.SEVDESK_DEFAULT_PART_ID
  if (!raw) return null
  const id = Number(raw)
  return Number.isFinite(id) ? id : null
}

function splitName(fullName: string | undefined): { surename: string; familyname: string } {
  const trimmed = (fullName || "").trim()
  if (!trimmed) return { surename: "Kunde", familyname: "Wristlink" }
  const parts = trimmed.split(/\s+/)
  if (parts.length === 1) return { surename: parts[0], familyname: "-" }
  return { surename: parts[0], familyname: parts.slice(1).join(" ") }
}

function formatDeDate(iso: string, month: "long" | "2-digit" = "long"): string {
  const date = new Date(`${iso}T12:00:00`)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleDateString("de-DE", { day: "2-digit", month, year: "numeric" })
}

function formatDateRange(von?: string, bis?: string, month: "long" | "2-digit" = "long"): string | null {
  if (!von) return null
  const end = bis && bis !== von ? bis : null
  if (end) return `${formatDeDate(von, month)} – ${formatDeDate(end, month)}`
  return formatDeDate(von, month)
}

export function buildOfferHeader(config: Pick<QuoteConfig, "technikerAdresse" | "kontaktOrt" | "von" | "bis" | "menge" | "modus">): string {
  const placeParts = (config.technikerAdresse ?? "").split(/[,\n]/)
    .map((part) => part.trim())
    .filter((part) => part && !/^(DE|AT|CH|Deutschland|Österreich|Schweiz)$/i.test(part))
  const postalCity = placeParts.find((part) => /\b\d{4,5}\s+\p{L}/u.test(part))
  const city = postalCity?.replace(/^.*\b\d{4,5}\s+/, "") || placeParts.at(-1) || config.kontaktOrt?.trim()
  const date = formatDateRange(config.von, config.bis, "2-digit")
  return `Angebot: ${config.menge.toLocaleString("de-DE")} Bänder | ${city || "Ort nach Absprache"} | ${date || "Termin nach Absprache"} | ${modusLabel(config.modus)}`
}

export async function readSevdeskOfferHeader(orderId: string): Promise<string | null> {
  if (!isSevdeskConfigured()) return null
  const { objects } = await sevdeskJson<{
    objects: { id: string; orderType: string; header?: string | null }[] | { id: string; orderType: string; header?: string | null }
  }>(`Order/${encodeURIComponent(orderId)}`, { cache: "no-store", signal: AbortSignal.timeout(2500) })
  const order = Array.isArray(objects) ? objects[0] : objects
  return String(order?.id) === orderId && order?.orderType === "AN" ? order.header?.trim() || null : null
}

function szenarioLabel(value?: string): string | null {
  if (!value) return null
  return SZENARIO_OPTIONS.find((o) => o.value === value)?.label ?? value
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function modusLabel(modus: string): string {
  return modusAnzeige(modus)
}

function buildOrderAddress(quote: QuoteRequest, billingCountry: string): string {
  const config = quote.config_json
  const lines: string[] = []

  const firma = config.kontaktFirma?.trim()
  const name = config.kontaktName?.trim()
  if (firma) lines.push(firma)
  if (name) lines.push(name)
  if (!firma && !name) lines.push("Kunde Wristlink")

  const street = config.kontaktStrasse?.trim()
  const city = [config.kontaktPlz?.trim(), config.kontaktOrt?.trim()].filter(Boolean).join(" ")
  if (street) lines.push(street)
  if (city) lines.push(city)
  if (!street && !city && config.technikerAdresse?.trim() && !isForwardedEmailReference(quote.external_ref)) {
    lines.push(config.technikerAdresse.trim())
  }

  lines.push(getBillingCountryLabel(billingCountry))
  return lines.join("\n")
}

async function getSevdeskBillingCountryId(country: string) {
  if (country === "DE") return 1
  const { objects } = await sevdeskJson<{ objects: Array<{ id: number | string; code?: string }> }>("StaticCountry?limit=1000")
  const id = Number(objects?.find(({ code }) => code?.toUpperCase() === country)?.id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Rechnungsland ${country} ist in sevdesk nicht verfügbar.`)
  return id
}

function htmlParagraph(text: string): string {
  return `<p>${escapeHtml(text)}</p>`
}

function htmlSection(title: string, items: string[]): string {
  if (!items.length) return ""
  const body = items.map((item) => escapeHtml(item)).join("<br/>")
  return `<p><strong>${escapeHtml(title)}</strong><br/>${body}</p>`
}

function buildPositionText(pos: string, config: QuoteConfig): string | undefined {
  const produktBasis = PRODUKT_ANZEIGE[config.produkt] ?? config.produkt
  const zeitraum = formatDateRange(config.von, config.bis)
  const carrierPhrase = formatVersandCarrierPhrase()

  if (pos.startsWith(produktBasis)) {
    const details: string[] = [
      `Hochwertige LED-Armbänder für Events – synchron ansteuerbar, robust und für große Mengen ausgelegt.`,
      `${config.menge.toLocaleString("de-DE")} Stück`,
      `${modusLabel(config.modus)}`,
    ]
    if (config.variante === "premium") details.push("Premium-Variante")
    if (config.kanalanzahl) details.push(`${config.kanalanzahl} Kanäle`)
    if (config.modus === "miete" && zeitraum) details.push(`Mietzeitraum: ${zeitraum}`)
    return details.join(" · ")
  }

  if (pos === "Druck – Setup-/Abwicklungsgebühr") {
    return `${DRUCK_INFO.summary} Einmalige Vorbereitung, Farbabstimmung und Produktionsfreigabe für den Logo-Druck.`
  }
  if (pos === "Druck – pro Stück") {
    const artwork = config.logoId ? "Gemäß hochgeladenem Motiv." : "Motiv und Druckfreigabe nach Absprache."
    const material = config.produkt === "textilband" ? "LED-Element" : "LED-Armband"
    return `Individueller Logo-Druck je ${material} (UV-Direktdruck CMYK + Vanish, Druckfläche 3 × 2 cm einseitig). ${artwork}`
  }
  if (pos === "Vollflächiger Druck – pro Stück") {
    const material = config.produkt === "textilband" ? "LED-Element" : "LED-Armband"
    return `Vollflächige Bedruckung je ${material} – Motiv und Farben werden im Projektablauf mit dir abgestimmt.`
  }
  if (pos === "Textilband-Bedruckung – pro Stück") {
    return TEXTILBAND_DRUCK_INFO.description
  }

  const probedruckOption = normalizeProbedruckOption(config)
  const probedruckLabel = getProbedruckLabel(probedruckOption)
  if (probedruckLabel && pos === probedruckLabel) {
    if (probedruckOption === "kostenfrei") return "Musterdruck zur Freigabe vor der Serienproduktion."
    return probedruckOption === "versand"
      ? "Physisches Muster per Post zur Freigabe vor der Serienproduktion – so siehst du Druckqualität und Farbwirkung vorab."
      : "Musterdruck mit Fotodokumentation zur Freigabe vor der Serienproduktion."
  }

  if (pos.startsWith("Lieferpaket ")) {
    const paket = normalizeLieferpaket(config)
    if (paket === "eil") {
      return `Eilauftrag mit beschleunigter Anlieferung (48 Stunden) per ${carrierPhrase}.`
    }
    if (paket === "express") {
      return `Express-Anlieferung mit verkürzter Vorlaufzeit per ${carrierPhrase}.`
    }
    return `Reguläre Anlieferung gemäß gewähltem Lieferpaket per ${carrierPhrase}.`
  }

  if (pos === "Flex-Rückgabe") {
    return "Verlängertes Rücksendefenster für Miet-Equipment nach dem Event (früherer Anliefertermin, mehr Zeit für den Rückversand)."
  }

  if (pos === "Gruppenprogrammierung") {
    const groessen = normalizeGruppenGroessen(config)
    const gruppenInfo =
      groessen.length > 0
        ? groessen.map((n, i) => `Gruppe ${i + 1}: ${n} Bänder`).join(", ")
        : null
    return gruppenInfo
      ? `Individuelle Lichtprogramme pro Gruppe über die PRO Basis-Station (${gruppenInfo}). Ideal z. B. für VIP, Tribünen oder Backstage.`
      : "Individuelle Lichtprogramme für bis zu 20 Gästegruppen über die PRO Basis-Station – jede Gruppe mit eigenem Lichtprogramm."
  }

  if (pos.startsWith("ECO Handcontroller")) {
    return `${STATION_DETAIL.eco.subtitle} ${STATION_DETAIL.eco.idealFor}`
  }
  if (pos === "PRO Basis-Station (Miete)") {
    return `${STATION_DETAIL.pro.subtitle} ${STATION_DETAIL.pro.idealFor} Lieferumfang inkl. Hand-Fernbedienung und Transportkoffer.`
  }

  if (pos.startsWith("Versand ")) {
    if (pos === "Versand AT") return `Versand nach Österreich per ${carrierPhrase}.`
    return config.land === "DE"
      ? `Versand innerhalb Deutschlands per ${carrierPhrase}.`
      : "Versandkosten und Versandart werden separat abgestimmt."
  }

  if (pos === "Techniker – Reisepauschale") {
    return "An- und Abreise sowie Vor-Ort-Setup am Veranstaltungstag durch WIRKUNG-Techniker."
  }
  if (pos === "Techniker – Einsatztag") {
    const tage = config.technikerTage ?? 1
    return `${tage} Einsatztag${tage === 1 ? "" : "e"} vor Ort${config.technikerAdresse ? ` (${config.technikerAdresse})` : ""} – technische Proben und Show-Betreuung.`
  }
  if (pos === "Techniker – Fahrtkosten") {
    return config.technikerKm
      ? `Fahrtkosten auf Basis der erfassten Entfernung von ${config.technikerKm.toLocaleString("de-DE")} km ab Wehrheim.`
      : "Fahrtkosten gemäß Kilometerangabe (ab Wehrheim)."
  }

  return undefined
}

function mapPricePositions(positionen: PreisPosition[], config: QuoteConfig): OrderPosPayload[] {
  const partId = getDefaultPartId()
  const visible = positionen.filter((p) =>
    p.summe > 0 || p.pos.startsWith("Versand") || p.pos.startsWith("Lieferpaket") || p.pos === getProbedruckLabel("kostenfrei"))
  return visible.map((p, index) => {
    const quantity = p.menge > 0 ? p.menge : 1
    const unitPrice = p.menge > 0 ? p.einzel : p.summe
    const text = buildPositionText(p.pos, config)
    const payload: OrderPosPayload = {
      objectName: "OrderPos",
      mapAll: true,
      name: p.pos,
      quantity,
      price: Math.round(unitPrice * 100) / 100,
      taxRate: DEFAULT_TAX_RATE,
      unity: { id: DEFAULT_UNITY_ID, objectName: "Unity" },
      positionNumber: index,
    }
    if (text) payload.text = text
    if (partId) {
      payload.part = { id: partId, objectName: "Part" }
    }
    return payload
  })
}

function buildHeadText(quote: QuoteRequest, optionalPrintPrice?: number): string {
  const config = quote.config_json
  const email = quote.lead_email?.trim() || ""
  const zeitraum = formatDateRange(config.von, config.bis)
  const produktBasis = PRODUKT_ANZEIGE[config.produkt] ?? config.produkt
  const druckArt = normalizeDruckArt(config)
  const name = config.kontaktName?.trim()

  const blocks: string[] = [
    htmlParagraph(name ? `Hallo ${name},` : "Guten Tag,"),
    htmlParagraph("mit synchron leuchtenden LED-Armbändern wird das Publikum selbst Teil der Lichtshow. Hier finden Sie unser Angebot für Ihre Veranstaltung."),
    htmlParagraph(`Anfrage-Nr.: #${quote.id}`),
  ]

  const kundenangaben: string[] = []
  if (config.kontaktName?.trim()) kundenangaben.push(`Ansprechpartner: ${config.kontaktName.trim()}`)
  if (config.kontaktFirma?.trim()) kundenangaben.push(`Firma: ${config.kontaktFirma.trim()}`)
  if (email) kundenangaben.push(`E-Mail: ${email}`)
  if (config.kontaktTelefon?.trim()) kundenangaben.push(`Telefon: ${config.kontaktTelefon.trim()}`)
  const adresse = formatKontaktAdresse(config)
  if (adresse) kundenangaben.push(`Adresse: ${adresse}`)

  const kundenSection = htmlSection("Kundenangaben", kundenangaben)
  if (kundenSection) blocks.push(kundenSection)

  const veranstaltung: string[] = []
  const szenario = szenarioLabel(config.szenario)
  if (szenario) veranstaltung.push(`Art der Veranstaltung: ${szenario}`)
  if (zeitraum) veranstaltung.push(`Zeitraum: ${zeitraum}`)
  if (config.technikerAdresse?.trim()) {
    veranstaltung.push(`Veranstaltungsort: ${config.technikerAdresse.trim()}`)
  }
  const dates = config.von && Number.isFinite(Date.parse(config.von)) &&
    (!config.bis || Number.isFinite(Date.parse(config.bis))) ? buildLogisticsTimeline(config) : []
  const includesRental = config.modus === "miete" || config.station === "pro" ||
    (config.station === "eco" && (config.stationModus || config.modus) === "miete")
  veranstaltung.push(`Geplante Anlieferung: ${dates.find((date) => date.id === "ankunft")?.dateLabel ?? "Nach Absprache"}`)
  veranstaltung.push(`Rückgabe spätestens bis: ${includesRental
    ? dates.find((date) => date.id === "ruecklieferung")?.dateLabel ?? "Nach Absprache"
    : "Entfällt bei Kauf"}`)

  const eventSection = htmlSection("Veranstaltung", veranstaltung)
  if (eventSection) blocks.push(eventSection)

  const konfiguration: string[] = [
    `Produkt: ${produktBasis} (${modusLabel(config.modus)})`,
    `Menge: ${config.menge.toLocaleString("de-DE")} Stück`,
  ]
  if (config.variante === "premium") konfiguration.push("Variante: Premium")
  if (config.kanalanzahl) konfiguration.push(`Kanalanzahl: ${config.kanalanzahl} CH`)
  if (config.druck && config.modus === "kauf") {
    konfiguration.push(
      druckArt === "vollflaechig" ? "Bedruckung: Vollflächig" : "Bedruckung: Logo-Druck (3 × 2 cm)",
    )
  }
  if (config.produkt === "textilband" && config.druckTextilband) {
    konfiguration.push("Textilband-Bedruckung: ja")
  }
  if (optionalPrintPrice != null) {
    konfiguration.push(`Optionaler Logo-Druck (3 × 2 cm): Aufpreis ${formatEur(optionalPrintPrice)} netto. Motiv und Freigabe nach Absprache.`)
  }
  const probedruckLabel = getProbedruckLabel(normalizeProbedruckOption(config))
  if (probedruckLabel) konfiguration.push(`Probedruck: ${probedruckLabel}`)
  if ((config.gruppen ?? 0) > 1) {
    konfiguration.push(`Gruppenprogrammierung: ${config.gruppen} Gruppe(n)`)
  }
  if (config.station && config.station !== "keine") {
    konfiguration.push(
      `Basis-Station: ${config.station.toUpperCase()} (${modusLabel(config.stationModus || config.modus)})`,
    )
  }
  konfiguration.push(`Lieferpaket: ${getLieferpaketLabel(normalizeLieferpaket(config))}`)
  if (config.flexRueckgabe || config.flex) konfiguration.push("Flex-Rückgabe: ja")

  blocks.push(htmlSection("Konfiguration", konfiguration))
  blocks.push(
    htmlParagraph("Alle Preise verstehen sich netto zzgl. der gesetzlichen Umsatzsteuer."),
  )

  return blocks.join("")
}

async function fetchTextTemplateByName(name: string): Promise<string | null> {
  try {
    const data = await sevdeskJson<{
      objects: Array<{ name?: string; text?: string }>
    }>("TextTemplate?limit=1000")
    const template = data.objects?.find(
      (t) => t.name?.trim().toLowerCase() === name.trim().toLowerCase(),
    )
    return template?.text?.trim() || null
  } catch {
    return null
  }
}

async function buildFootText(): Promise<string> {
  const templateName =
    process.env.SEVDESK_FOOTER_TEMPLATE_NAME?.trim() || "Wristlink-Fusstext"
  const templateText = await fetchTextTemplateByName(templateName)
  if (templateText) return templateText

  return [
    "<p>Bei Rückfragen stehen wir Ihnen gerne zur Verfügung.</p>",
    "<p>Mit freundlichen Grüßen<br/>Ihr WIRKUNG-Team</p>",
  ].join("")
}

async function findContactIdByEmail(email: string): Promise<number | null> {
  const expectedEmail = email.toLowerCase()
  const limit = 100
  let contactId: number | null = null

  // CommunicationWay lists by type. The API does not guarantee a filter by value.
  for (let offset = 0; ; offset += limit) {
    const query = new URLSearchParams({ type: "EMAIL", limit: String(limit), offset: String(offset) })
    const { objects } = await sevdeskJson<{
      objects: Array<{ type?: string; value?: string; contact?: SevdeskRef }>
    }>(`CommunicationWay?${query}`, { cache: "no-store" })

    for (const way of objects) {
      if (way.type !== "EMAIL" || way.value?.trim().toLowerCase() !== expectedEmail) continue

      const id = Number(way.contact?.id)
      if (way.contact?.objectName !== "Contact" || !Number.isSafeInteger(id) || id <= 0) {
        throw new Error("Die passende E-Mail-Adresse hat in sevDesk keinen gültigen Kontakt.")
      }
      if (contactId !== null && contactId !== id) {
        throw new Error("Die E-Mail-Adresse ist mehreren sevDesk-Kontakten zugeordnet. Bitte prüfe die Kundenzuordnung in sevDesk.")
      }
      contactId = id
    }

    if (objects.length < limit) return contactId
  }
}

async function getNextCustomerNumber(): Promise<string> {
  const data = await sevdeskJson<{ objects: string }>("Contact/Factory/getNextCustomerNumber")
  return String(data.objects)
}

async function createContactForQuote(
  email: string,
  config: QuoteConfig,
): Promise<number> {
  const { surename, familyname } = splitName(config.kontaktName)
  const customerNumber = await getNextCustomerNumber()
  const created = await sevdeskJson<{ objects: { id: string } }>("Contact", {
    method: "POST",
    body: JSON.stringify({
      category: { id: CUSTOMER_CATEGORY_ID, objectName: "Category" },
      surename,
      familyname,
      customerNumber,
      name: config.kontaktFirma || `${surename} ${familyname}`.trim(),
      description: "WIRKUNG Wristlink Konfigurator",
      status: 100,
      taxType: "default",
    }),
  })

  const contactId = Number(created.objects.id)
  await sevdeskJson("CommunicationWay", {
    method: "POST",
    body: JSON.stringify({
      contact: { id: contactId, objectName: "Contact" },
      type: "EMAIL",
      value: email,
      key: { id: 1, objectName: "CommunicationWayKey" },
      main: 1,
    }),
  })

  if (config.kontaktTelefon?.trim()) {
    await sevdeskJson("CommunicationWay", {
      method: "POST",
      body: JSON.stringify({
        contact: { id: contactId, objectName: "Contact" },
        type: "PHONE",
        value: config.kontaktTelefon.trim(),
        key: { id: 2, objectName: "CommunicationWayKey" },
        main: 1,
      }),
    }).catch(() => undefined)
  }

  return contactId
}

async function resolveContactId(quote: QuoteRequest): Promise<number> {
  const email = quote.lead_email?.trim()
  if (!email) throw new Error("Keine E-Mail-Adresse für den Kontakt vorhanden")

  const existing = await findContactIdByEmail(email)
  if (existing) return existing

  return createContactForQuote(email, quote.config_json)
}

async function resolveContactPersonId(): Promise<number> {
  const configured = getContactPersonId()
  if (configured) return configured

  const users = await sevdeskJson<{ objects: Array<{ id: string }> }>("SevUser")
  const first = users.objects?.[0]?.id
  if (!first) throw new Error("Kein sevDesk-Benutzer für contactPerson gefunden")
  return Number(first)
}

export async function getNextSevdeskOfferNumber(): Promise<string> {
  const data = await sevdeskJson<{ objects: string }>(
    "Order/Factory/getNextOrderNumber?orderType=AN",
  )
  return String(data.objects)
}

export async function findSevdeskOffer(orderNumber: string, quoteId: number) {
  const query = new URLSearchParams({ orderNumber, orderType: "AN" })
  const data = await sevdeskJson<{ objects: SevdeskOrderRef[] }>(`Order?${query}`)
  const order = data.objects.find((order) => order.customerInternalNote === `Wristlink Auftrag #${quoteId}`)
  return { order, numberTaken: data.objects.length > 0 }
}

export async function downloadSevdeskOfferPdf(orderId: string, preventSendBy = false) {
  const suffix = preventSendBy ? "?preventSendBy=true" : ""
  const data = await sevdeskJson<PdfResponse & { objects?: PdfResponse }>(
    `Order/${orderId}/getPdf${suffix}`,
    { cache: "no-store" },
  )
  const pdf = data.objects ?? data
  if (!pdf?.content) throw new Error("sevDesk PDF konnte nicht geladen werden")
  const pdfBuffer = Buffer.from(pdf.content, "base64")
  if (pdfBuffer.subarray(0, 5).toString() !== "%PDF-") {
    throw new Error("sevDesk hat keine gültige PDF geliefert")
  }
  return {
    filename: pdf.filename || `Angebot-${orderId}.pdf`,
    pdfBuffer,
  }
}

export async function renderSevdeskDraftPdf(orderId: string, quoteId: number) {
  const { objects } = await sevdeskJson<{ objects: SevdeskOrderRef | SevdeskOrderRef[] }>(`Order/${encodeURIComponent(orderId)}`, { cache: "no-store" })
  const draft = Array.isArray(objects) ? objects[0] : objects
  if (!draft || String(draft.id) !== orderId || Number(draft.status) !== 100 ||
      draft.customerInternalNote !== `Wristlink Auftrag #${quoteId}`) {
    throw new Error("Der sevDesk-Entwurf gehört nicht zu diesem Auftrag oder wurde bereits freigegeben.")
  }
  const rendered = await sevdeskJson<{ pdf?: string }>(`Order/${encodeURIComponent(orderId)}/render`, {
    method: "POST",
    body: JSON.stringify({ forceReload: true }),
  })
  if (!rendered.pdf) return downloadSevdeskOfferPdf(orderId, true)
  const pdfBuffer = Buffer.from(rendered.pdf, "base64")
  if (pdfBuffer.subarray(0, 5).toString() !== "%PDF-") {
    throw new Error("sevDesk hat keine gültige PDF geliefert")
  }
  return { filename: `${draft.orderNumber}.pdf`, pdfBuffer }
}

type OrderWithTotals = SevdeskOrderRef & {
  orderType: string
  currency: string
  header?: string
  headText?: string
  sumNet: string
  sumTax: string
  sumGross: string
}

async function readSevdeskOfferDocument(orderId: string): Promise<OrderWithTotals> {
  const { objects } = await sevdeskJson<{ objects: OrderWithTotals | OrderWithTotals[] }>(
    `Order/${encodeURIComponent(orderId)}`, { cache: "no-store" },
  )
  const order = Array.isArray(objects) ? objects[0] : objects
  if (!order || String(order.id) !== orderId || order.orderType !== "AN" ||
      order.currency !== "EUR" || !order.orderNumber) {
    throw new Error("Das verknüpfte sevdesk-Angebot konnte nicht gelesen werden.")
  }
  return order
}

function offerTotals(order: OrderWithTotals) {
  const amounts = [order.sumNet, order.sumTax, order.sumGross]
  if (amounts.some((amount) => amount == null || !String(amount).trim() || !Number.isFinite(Number(amount))) ||
      Number(order.sumGross) < 0) {
    throw new Error("Die Angebotssummen in sevdesk sind unvollständig.")
  }
  return {
    orderNumber: order.orderNumber,
    gesamt_netto: Number(order.sumNet),
    mwst_19: Number(order.sumTax),
    gesamt_brutto: Number(order.sumGross),
  }
}

export async function readSevdeskOfferTotals(orderId: string) {
  return offerTotals(await readSevdeskOfferDocument(orderId))
}

const protectedOfferLabels = /^(Ansprechpartner|Firma|E-Mail|Adresse|Zeitraum|Veranstaltungsort|Geplante Anlieferung|Rückgabe spätestens bis|Produkt|Menge|Variante|Kanalanzahl|Bedruckung|Probedruck|Gruppenprogrammierung|Basis-Station|Lieferpaket|Flex-Rückgabe):/

function offerMaterialLines(html: string) {
  return html.replace(/<\/(?:li|div|p)>|<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:nbsp|#160);/gi, " ")
    .replace(/&(?:ndash|#8211);/gi, "–")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => protectedOfferLabels.test(line))
    .sort()
}

export async function readSevdeskOfferRevision(quote: QuoteRequest) {
  const orderId = quote.sevdesk_order_id
  if (!orderId) throw new Error("Das sevDesk-Angebot fehlt.")
  const [order, actual] = await Promise.all([
    readSevdeskOfferDocument(orderId),
    loadSevdeskOrderPositions(orderId),
  ])
  const config = quote.config_json
  const calculated = rechnePreis(config)
  if (!calculated.gueltig) return { success: false as const, error: "Die aktuelle Auftragskonfiguration ist nicht kalkulierbar." }
  const expected = mapPricePositions(calculated.positionen, config)
  if (config.druckOptional && config.modus === "kauf" && !config.druck) {
    const printConfig: QuoteConfig = { ...config, druck: true, druckArt: "logo", probedruckOption: "none" }
    const printPrice = rechnePreis(printConfig)
    if (!printPrice.gueltig) return { success: false as const, error: "Der optionale Druck konnte nicht kalkuliert werden." }
    const print = printPrice.positionen.filter((position) => position.pos.startsWith("Druck –"))
    expected.push(...mapPricePositions(print, printConfig).map((position) => ({
      ...position, name: `Optional: ${position.name}`, optional: true,
    })))
  }
  const materialKey = (name: string, quantity: number, optional: boolean) => JSON.stringify([name.trim(), quantity, optional])
  const isOptional = (entry: SavedOrderPosition) => entry.optional === true || String(entry.optional) === "1"
  const expectedKeys = expected.map((entry) => materialKey(entry.name, entry.quantity, Boolean(entry.optional))).sort()
  const actualKeys = actual.filter(({ name }) => !isStripeOfferFeeLabel(name))
    .map((entry) => materialKey(entry.name, Number(entry.quantity), isOptional(entry))).sort()
  if (order.customerInternalNote !== `Wristlink Auftrag #${quote.id}` ||
      order.header?.trim() !== buildOfferHeader(config) ||
      JSON.stringify(offerMaterialLines(order.headText ?? "")) !== JSON.stringify(offerMaterialLines(buildHeadText(quote))) ||
      !expected.length || JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
    return { success: false as const, error: "Menge, Produkt, Zeitraum, Kundendaten oder Leistungen weichen vom BraceLED-Auftrag ab. Korrigiere den Auftrag in BraceLED oder gleiche die Angaben im sevDesk-Entwurf an." }
  }
  const totals = offerTotals(order)
  const fees = actual.filter(({ name }) => isStripeOfferFeeLabel(name))
  const [fee] = fees
  const feeNet = fee ? Math.round(Number(fee.priceNet ?? fee.price) * 100) : 0
  if (fees.length > 1 || (fee && (!Number.isSafeInteger(feeNet) || feeNet <= 0 ||
      Number(fee.quantity) !== 1 || isOptional(fee) || Number(fee.taxRate) !== STRIPE_OFFER_FEE_TAX_RATE ||
      Number(fee.discount ?? 0) !== 0))) {
    return { success: false as const, error: "Bitte die Zahlungsabwicklung im sevDesk-Entwurf prüfen." }
  }
  const baseNet = Math.round(totals.gesamt_netto * 100) - feeNet
  if (baseNet <= 0) return { success: false as const, error: "Der Nettobetrag des Angebots muss positiv sein." }
  const rateBps = readStripeOfferFeeRateBps(quote.price_snapshot_json)
  const desiredFee = quote.offer_payment_mode === "stripe" ? getStripeOfferFeeNetCents(baseNet / 100, rateBps) : 0
  const positionen = actual.filter((entry) => !isOptional(entry)).map((entry) => {
    const einzel = Number(entry.priceNet ?? entry.price)
    const menge = Number(entry.quantity)
    if (!Number.isFinite(einzel)) throw new Error("Eine sevDesk-Preisposition ist unvollständig.")
    return { pos: entry.name, menge, einzel, summe: Math.round(einzel * menge * 100) / 100 }
  })
  return {
    success: true as const, ...totals, positionen,
    stripe_offer_fee_net_cents: quote.offer_payment_mode === "stripe" || feeNet > 0 ? feeNet : null,
    stripe_offer_fee_needs_sync: feeNet !== desiredFee || Boolean(fee && fee.name !== stripeOfferFeeLabel(rateBps)),
  }
}

export async function markSevdeskOfferAsEmailed(orderId: string) {
  await sevdeskJson(`Order/${orderId}/sendBy`, {
    method: "PUT",
    body: JSON.stringify({ sendType: "VM", sendDraft: false }),
  })
}

async function loadSevdeskOrderPositions(orderId: string): Promise<SavedOrderPosition[]> {
  const { objects } = await sevdeskJson<{ objects: SavedOrderPosition[] }>(`Order/${encodeURIComponent(orderId)}/getPositions?limit=1000`, { cache: "no-store" })
  return [...(objects ?? [])].sort((a, b) => Number(a.positionNumber) - Number(b.positionNumber))
}

function sevdeskPositionsMatch(expected: OrderPosPayload[], actual: SavedOrderPosition[]) {
  return actual.length === expected.length && expected.every((position, index) => {
    const saved = actual[index]
    const optional = saved.optional === true || String(saved.optional) === "1"
    return Number(saved.positionNumber) === position.positionNumber && saved.name === position.name &&
      Number(saved.quantity) === position.quantity && optional === Boolean(position.optional) &&
      Math.round(Number(saved.priceNet ?? saved.price) * 100) === Math.round(position.price * 100)
  })
}

async function deleteSevdeskPositions(positions: SavedOrderPosition[]) {
  for (const { id } of positions) {
    await sevdeskFetch(`OrderPos/${encodeURIComponent(id)}`, { method: "DELETE" })
  }
}

// Save only the dedicated fee position and retain the other positions as edited in sevdesk.
export async function syncSevdeskOfferPayment(
  quote: QuoteRequest, payment: "manual" | "stripe", beforeRemoteChange?: () => void,
  rateBps: StripeFeeRateBps = readStripeOfferFeeRateBps(quote.price_snapshot_json),
) {
  const orderId = quote.sevdesk_order_id
  if (!orderId) throw new Error("Ein sevdesk-Angebot ist erforderlich.")
  const [detail, positions, before] = await Promise.all([
    sevdeskJson<{ objects: SevdeskOrderRef & Record<string, unknown> | Array<SevdeskOrderRef & Record<string, unknown>> }>(
      `Order/${encodeURIComponent(orderId)}`, { cache: "no-store" },
    ),
    loadSevdeskOrderPositions(orderId),
    readSevdeskOfferTotals(orderId),
  ])
  const draft = Array.isArray(detail.objects) ? detail.objects[0] : detail.objects
  if (String(draft?.id) !== orderId || draft.orderType !== "AN" || Number(draft.status) !== 100 ||
      draft.customerInternalNote !== `Wristlink Auftrag #${quote.id}` || ![true, 1, "1", "true"].includes(draft.showNet as boolean | number | string)) {
    throw new Error("Die Zahlungsart kann nur an einem verknüpften sevdesk-Nettoentwurf geändert werden.")
  }

  const fees = positions.filter(({ name }) => isStripeOfferFeeLabel(name))
  const currentFee = fees[0]
  const currentNet = currentFee ? Math.round(Number(currentFee.priceNet ?? currentFee.price) * 100) : 0
  if (fees.length > 1 || (currentFee && (!Number.isSafeInteger(currentNet) || currentNet < 0 ||
      Number(currentFee.quantity) !== 1 || Number(currentFee.taxRate) !== STRIPE_OFFER_FEE_TAX_RATE ||
      Number(currentFee.discount ?? 0) !== 0 || currentFee.optional === true || String(currentFee.optional) === "1"))) {
    throw new Error("Bitte die Zahlungsabwicklung im sevdesk-Entwurf prüfen.")
  }
  const baseNet = Math.round(before.gesamt_netto * 100) - currentNet
  const desiredNet = payment === "stripe" ? getStripeOfferFeeNetCents(baseNet / 100, rateBps) : 0
  const feeLabel = stripeOfferFeeLabel(rateBps)
  if (baseNet <= 0 || (payment === "stripe" && rateBps > 0 && desiredNet < 1)) {
    throw new Error("Der Angebotsbetrag ist für diese Zahlungsart zu gering.")
  }
  if (desiredNet !== currentNet || (currentFee && desiredNet > 0 && currentFee.name !== feeLabel)) {
    beforeRemoteChange?.()
    if (currentFee) await deleteSevdeskPositions([currentFee])
    if (desiredNet > 0) {
      // The factory accepts an existing order ID and appends the provided positions.
      const fields = ["orderNumber", "orderType", "orderDate", "status", "contact", "contactPerson", "header",
        "headText", "footText", "address", "addressCountry", "version", "taxRate", "taxText", "taxType",
        "taxRule", "currency", "showNet", "customerInternalNote"] as const
      const positionNumber = Math.max(-1, ...positions.map((entry) => Number(entry.positionNumber))) + 1
      const { objects } = await sevdeskJson<SaveOrderResponse>("Order/Factory/saveOrder", {
        method: "POST",
        body: JSON.stringify({
          order: { id: orderId, objectName: "Order", mapAll: true,
            ...Object.fromEntries(fields.map((field) => [field, draft[field]])) },
          orderPosSave: [{
            objectName: "OrderPos", mapAll: true, order: { id: orderId, objectName: "Order" },
            name: feeLabel, price: desiredNet / 100, quantity: 1,
            taxRate: STRIPE_OFFER_FEE_TAX_RATE, unity: { id: DEFAULT_UNITY_ID, objectName: "Unity" },
            positionNumber,
          }],
          orderPosDelete: null,
        }),
      })
      if (String(objects?.order?.id) !== orderId) throw new Error("sevdesk hat eine andere Entwurfsreferenz zurückgegeben.")
    }
  }
  const [totals, saved] = await Promise.all([
    readSevdeskOfferTotals(orderId),
    loadSevdeskOrderPositions(orderId),
  ])
  const savedFees = saved.filter(({ name }) => isStripeOfferFeeLabel(name))
  const original = positions.filter(({ name }) => !isStripeOfferFeeLabel(name))
  const signature = (items: SavedOrderPosition[]) => JSON.stringify(items.map(({ id, name, priceNet, price, quantity, discount, taxRate, optional }) => [
    String(id), name, Number(priceNet ?? price), Number(quantity), Number(discount ?? 0), Number(taxRate), optional === true || String(optional) === "1",
  ]))
  if (signature(original) !== signature(saved.filter(({ name }) => !isStripeOfferFeeLabel(name))) ||
      savedFees.length !== (desiredNet > 0 ? 1 : 0) ||
      (desiredNet > 0 && (savedFees[0].name !== feeLabel ||
        Math.round(Number(savedFees[0].priceNet ?? savedFees[0].price) * 100) !== desiredNet)) ||
      Math.round(totals.gesamt_netto * 100) !== baseNet + desiredNet ||
      Math.round(totals.gesamt_brutto * 100) !== Math.round(before.gesamt_brutto * 100) +
        getStripeOfferFeeGrossCents(desiredNet) - getStripeOfferFeeGrossCents(currentNet)) {
    throw new Error("sevdesk hat die Angebotspositionen oder Summen abweichend gespeichert.")
  }
  const pdf = await renderSevdeskDraftPdf(orderId, quote.id)
  const {
    stripe_offer_fee_net_cents: _oldFee, stripe_offer_fee_rate_bps: _oldRate, stripe_offer_fee_needs_sync: _sync, ...oldPrice
  } = quote.price_snapshot_json
  const calculatedPositions = Array.isArray(oldPrice.positionen)
    ? (oldPrice.positionen as PreisPosition[]).filter(({ pos }) => !isStripeOfferFeeLabel(pos))
    : []
  const calculatedNet = calculatedPositions.reduce((sum, { summe }) => sum + Math.round(summe * 100), 0)
  const basePositions = calculatedNet === baseNet ? calculatedPositions
    : [{ pos: "Leistungen gemäß Angebots-PDF", menge: 1, einzel: baseNet / 100, summe: baseNet / 100 }]
  const { orderNumber, ...amounts } = totals
  const price = {
    ...oldPrice, ...amounts,
    positionen: [
      ...basePositions,
      ...(desiredNet ? [stripeOfferFeePosition(desiredNet, rateBps)] : []),
    ],
    ...(payment === "stripe" ? { stripe_offer_fee_net_cents: desiredNet, stripe_offer_fee_rate_bps: rateBps } : {}),
  }
  return { orderNumber, price, pdf }
}

export async function createSevdeskOrderForQuote(
  quote: QuoteRequest,
  requestedOrderNumber?: string,
  existingOrderId?: string,
  beforeCreate?: (orderNumber: string) => Promise<void>,
): Promise<{ orderId: string; orderNumber: string }> {
  if (!isSevdeskConfigured()) {
    throw new Error("SEVDESK_API_TOKEN nicht gesetzt")
  }

  const price = quote.price_snapshot_json as {
    positionen?: PreisPosition[]
    gesamt_netto?: number
  }
  const positionen = mapPricePositions(price.positionen || [], quote.config_json)
  if (!positionen.length) {
    throw new Error("Keine Preispositionen für das Angebot vorhanden")
  }
  const config = quote.config_json
  let optionalPrintPrice: number | undefined
  if (config.druckOptional && config.modus === "kauf" && !config.druck) {
    const printConfig: QuoteConfig = { ...config, druck: true, druckArt: "logo", probedruckOption: "none" }
    const printPrice = rechnePreis(printConfig)
    if (!printPrice.gueltig) throw new Error("Optionaler Logo-Druck konnte nicht kalkuliert werden")
    const printPositions = printPrice.positionen.filter((position) => position.pos.startsWith("Druck –"))
    optionalPrintPrice = printPositions.reduce((sum, position) => sum + position.summe, 0)
    positionen.push(...mapPricePositions(printPositions, printConfig).map((position) => ({
      ...position,
      name: `Optional: ${position.name}`,
      optional: true,
    })))
  }

  const isDelivery = (name: string) => name.startsWith("Lieferpaket ")
  const isShipping = (name: string) => name.startsWith("Versand ")
  const orderedPositions = [
    ...positionen.filter(({ name }) => !isDelivery(name) && !isShipping(name)),
    ...positionen.filter(({ name }) => isDelivery(name)),
    ...positionen.filter(({ name }) => isShipping(name)),
  ].map((position, positionNumber) => ({ ...position, positionNumber }))

  let previousIds = new Set<string>()
  if (existingOrderId) {
    const [order, positions] = await Promise.all([
      sevdeskJson<{ objects: SevdeskOrderRef[] }>(`Order/${existingOrderId}`),
      loadSevdeskOrderPositions(existingOrderId),
    ])
    const draft = order.objects?.[0]
    if (!draft || String(draft.id) !== existingOrderId || Number(draft.status) !== 100 ||
        draft.customerInternalNote !== `Wristlink Auftrag #${quote.id}` || draft.orderNumber !== requestedOrderNumber) {
      throw new Error("Der sevDesk-Entwurf gehört nicht zu diesem Auftrag oder wurde bereits freigegeben.")
    }
    // Existing order positions can retain their previously stored unit prices.
    previousIds = new Set(positions.map(({ id }) => String(id)))
  }

  const billingCountry = resolveBillingCountry(config.kontaktLand, config.kontaktPlz, config.land)
  const [contactId, contactPersonId, orderNumber, footText, addressCountryId] = await Promise.all([
    resolveContactId(quote),
    resolveContactPersonId(),
    requestedOrderNumber ?? getNextSevdeskOfferNumber(),
    buildFootText(),
    getSevdeskBillingCountryId(billingCountry),
  ])

  const orderDate = new Date().toLocaleDateString("de-DE")
  const header = buildOfferHeader(quote.config_json)
  const address = buildOrderAddress(quote, billingCountry)
  const body = JSON.stringify({
    order: {
      ...(existingOrderId ? { id: existingOrderId } : {}),
      objectName: "Order",
      mapAll: true,
      orderNumber,
      orderType: "AN",
      contact: { id: contactId, objectName: "Contact" },
      orderDate,
      status: 100,
      header,
      headText: buildHeadText(quote, optionalPrintPrice),
      footText,
      address,
      addressCountry: { id: addressCountryId, objectName: "StaticCountry" },
      version: 0,
      contactPerson: { id: contactPersonId, objectName: "SevUser" },
      taxRate: 0,
      taxRule: { id: 1, objectName: "TaxRule" },
      taxText: "Umsatzsteuer",
      taxType: "default",
      currency: "EUR",
      showNet: true,
      customerInternalNote: `Wristlink Auftrag #${quote.id}`,
    },
    orderPosSave: orderedPositions,
  })
  if (!existingOrderId) await beforeCreate?.(orderNumber)
  const saved = await sevdeskJson<SaveOrderResponse>("Order/Factory/saveOrder", { method: "POST", body })

  const orderId = saved.objects?.order?.id
  const savedOrderNumber = saved.objects?.order?.orderNumber || orderNumber
  if (!orderId) throw new Error("sevDesk Angebot wurde nicht gespeichert")
  if (existingOrderId) {
    if (String(orderId) !== existingOrderId || savedOrderNumber !== requestedOrderNumber) {
      throw new Error("sevDesk hat eine andere Entwurfsreferenz zurückgegeben.")
    }
    const stored = await loadSevdeskOrderPositions(existingOrderId)
    const newPositions = stored.filter(({ id }) => !previousIds.has(String(id)))
    const positionError = "sevDesk hat Positionsfolge, Mengen oder Einzelpreise abweichend gespeichert."
    if (!sevdeskPositionsMatch(orderedPositions, newPositions)) {
      await deleteSevdeskPositions(newPositions)
      throw new Error(positionError)
    }
    await deleteSevdeskPositions(stored.filter(({ id }) => previousIds.has(String(id))))
    if (!sevdeskPositionsMatch(orderedPositions, await loadSevdeskOrderPositions(existingOrderId))) {
      throw new Error(positionError)
    }
  }

  return { orderId: String(orderId), orderNumber: savedOrderNumber }
}

export async function createSevdeskOfferForQuote(quote: QuoteRequest): Promise<SevdeskOfferResult> {
  const order = await createSevdeskOrderForQuote(quote)
  const pdf = await downloadSevdeskOfferPdf(order.orderId)
  return {
    ...order,
    pdfFilename: pdf.filename,
    pdfBuffer: pdf.pdfBuffer,
  }
}
