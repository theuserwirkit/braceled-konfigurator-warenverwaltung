#!/usr/bin/env npx tsx
/**
 * Prüft URL-Handling in allen typischen Kunden-Mail-Szenarien.
 */
import { readFileSync } from "fs"
import { join } from "path"
import { buildEmailBodies, normalizeBrokenUrls } from "../lib/konfigurator/email-html"
import { BRACELED_EMAIL_FOOTER, withBraceledEmailFooter } from "../lib/konfigurator/email-footer"
import { buildQuoteTemplateVars, renderTemplateText } from "../lib/konfigurator/email-template-render"
import type { QuoteRequest } from "../lib/konfigurator/types"

const STRIPE_URL = "https://checkout.stripe.com/c/pay/cs_test_abc123"

const sampleQuote = {
  id: 7,
  public_token: "ff466ac2-2483-4ba6-a130-437c20e36a7f",
  stripe_payment_link_url: STRIPE_URL,
  price_snapshot_json: { gesamt_netto: 3169, gesamt_brutto: 3771.11 },
  config_json: {
    kontaktName: "Max",
    menge: 500,
    von: "2026-07-20",
    bis: "2026-07-21",
    technikerAdresse: "Berlin, Messehalle 3",
    produkt: "armband",
    modus: "miete",
    druck: false,
    gruppen: 1,
    station: "eco",
    stationModus: "miete",
    lieferzeit: "regulaer",
    land: "DE",
  },
} as unknown as QuoteRequest

const TEMPLATE_KEYS_WITH_STATUS = [
  "quote_accepted_stripe",
  "quote_accepted_manual",
  "quote_paid",
  "fulfillment_vorbereitet",
  "fulfillment_bedruckt",
  "fulfillment_verpackt",
  "fulfillment_versand_beauftragt",
  "fulfillment_versandt",
  "fulfillment_ruecksendung_angekommen",
  "fulfillment_zurueckgepackt",
]

const copySql = readFileSync(join(__dirname, "migration", "46-customer-email-copy.sql"), "utf8")
const templateBodies = new Map(
  [...copySql.matchAll(/\('([a-z_]+)', '[0-9a-f]{32}', \$copy\$[^\n]*?\$copy\$, \$copy\$([\s\S]*?)\$copy\$\)/g)]
    .map(([, key, body]) => [key, body]),
)

function loadTemplateBody(templateKey: string): string {
  const body = templateBodies.get(templateKey)
  if (!body) throw new Error(`Template ${templateKey} nicht gefunden`)
  return body
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message)
}

function checkBodies(label: string, text: string, statusUrl: string) {
  const broken = `Status:\n${statusUrl.split("/angebot")[0]}\n/angebot/${sampleQuote.public_token}`
  const normalized = normalizeBrokenUrls(broken)
  assert(normalized.includes(statusUrl), `${label}: normalizeBrokenUrls schlägt fehl`)

  const { text: plain, html } = buildEmailBodies(text)
  assert(
    plain.includes(`<${statusUrl}>`) || plain.includes(statusUrl),
    `${label}: Status-URL fehlt im Plain-Text`,
  )
  assert(html.includes(`href="${statusUrl}"`), `${label}: Status-URL fehlt im HTML-href`)
  assert(html.includes("Angebot und Status öffnen"), `${label}: HTML-Linktext für Status fehlt`)
  if (text.includes(STRIPE_URL)) {
    assert(html.includes("Jetzt online bezahlen"), `${label}: Stripe-Linktext fehlt`)
  }
}

let failed = 0
const vars = buildQuoteTemplateVars(sampleQuote, "kunde@example.com")

for (const key of TEMPLATE_KEYS_WITH_STATUS) {
  try {
    const body = renderTemplateText(loadTemplateBody(key), vars)
    checkBodies(key, body, vars.status_url)
    console.log(`OK  ${key}`)
  } catch (error) {
    failed++
    console.error(`FAIL ${key}:`, error instanceof Error ? error.message : error)
  }
}

try {
  const submitted = `Status und Angebot:\n${vars.status_url}`
  checkBodies("customer_submitted", submitted, vars.status_url)
  console.log("OK  customer_submitted")
} catch (error) {
  failed++
  console.error("FAIL customer_submitted:", error instanceof Error ? error.message : error)
}

for (const key of ["quote_approved_stripe", "quote_approved_manual"]) {
  try {
    const body = renderTemplateText(loadTemplateBody(key), { ...vars, gueltig_bis: "02.12.2026" })
    const { text: plain, html } = buildEmailBodies(body)
    assert(!/freigegeben/i.test(body), `${key}: enthält noch „freigegeben“`)
    assert(body.includes("Im Anhang") && body.includes("500 Stück"), `${key}: Angebotsdetails fehlen`)
    assert(body.includes("02.12.2026"), `${key}: Reservierungsdatum fehlt`)
    assert(!body.includes(STRIPE_URL), `${key}: Zahlungslink darf vor Annahme nicht enthalten sein`)
    assert(plain.includes(vars.annahme_url), `${key}: Annahme-Link fehlt im Plain-Text`)
    assert(html.includes("Angebot ansehen &amp; annehmen"), `${key}: Annahme-Button fehlt`)
    assert(html.includes("3.771,11"), `${key}: formatierter Betrag fehlt`)
    console.log(`OK  ${key}`)
  } catch (error) {
    failed++
    console.error(`FAIL ${key}:`, error instanceof Error ? error.message : error)
  }
}

try {
  const agreed = buildQuoteTemplateVars({
    ...sampleQuote,
    accepted_at: "2026-07-01T10:00:00Z",
    price_snapshot_json: { ...sampleQuote.price_snapshot_json, accepted_gross_cents: 320000 },
  }, "kunde@example.com", { gueltig_bis: "08.07.2026" })
  const body = renderTemplateText(loadTemplateBody("quote_accepted_stripe"), agreed)
  const { html } = buildEmailBodies(body)
  assert(html.includes(`href="${vars.bezahlen_url}"`), "Bezahl-Link fehlt")
  assert(html.includes("Jetzt online bezahlen"), "Bezahl-Button-Text fehlt")
  assert(html.includes("3.200,00") && !html.includes("3.771,11"), "Die Mail muss die bestätigte Summe angeben")
  console.log("OK  quote_accepted_stripe Bezahl-Button")
} catch (error) {
  failed++
  console.error("FAIL quote_accepted_stripe Bezahl-Button:", error instanceof Error ? error.message : error)
}

try {
  const proofUrl = `${vars.status_url}#probedruck`
  const customizedBody = `Persönlicher Hinweis <zur Freigabe>\n\n${proofUrl}`
  const legacy = `${customizedBody}\n\nBitte nicht auf diese E-Mail antworten. Fragen bitte an tech@wirkung-digital.de\n\nViele Grüße\nDein WIRKUNG-Team`
  const preview = withBraceledEmailFooter(legacy)
  const existingSignature = BRACELED_EMAIL_FOOTER.replace(
    "Bitte nicht auf diese E-Mail antworten.",
    "Bitte nicht auf diese E-Mail antworten. Fragen bitte an tech@wirkung-digital.de",
  )
  assert(withBraceledEmailFooter(`${customizedBody}\n\n${existingSignature}`) === preview, "Der vorhandene vollständige Footer würde doppelt angehängt")
  const { text, html } = buildEmailBodies(preview)
  assert(preview === `${customizedBody}\n\n${BRACELED_EMAIL_FOOTER}`, "Signatur in Vorschau fehlt oder verändert den Mailtext")
  assert(text.endsWith(BRACELED_EMAIL_FOOTER) && text.split("Bitte nicht auf diese E-Mail").length === 2, "Text enthält keine eindeutige Signatur")
  assert(html.split("Wirkung Digital GmbH").length === 2, "HTML enthält kein eindeutiges Impressum")
  assert(html.includes("&lt;zur Freigabe&gt;") && html.includes('href="mailto:info@wirkung-digital.de"'), "Mailtext oder Impressum-Link fehlerhaft")
  for (const domain of ["www.braceled-led-armband.com", "www.led-leuchtarmbaender.com"]) {
    assert(html.includes(`href="https://${domain}/"`), `Impressum-Link fehlt für ${domain}`)
  }
  assert(html.includes('href="tel:+498009475864"'), "Impressum-Telefonlink fehlt")
  assert(html.includes(`href="${proofUrl}"`) && html.includes("Probedruck ansehen und freigeben"), "Probedruck-Link fehlt")
  console.log("OK  Signatur und Impressum in Vorschau, Text und HTML")
} catch (error) {
  failed++
  console.error("FAIL Signatur und Impressum:", error instanceof Error ? error.message : error)
}

if (failed > 0) {
  console.error(`\n${failed} Prüfung(en) fehlgeschlagen`)
  process.exit(1)
}

console.log("\nAlle E-Mail-URL-Prüfungen bestanden.")
