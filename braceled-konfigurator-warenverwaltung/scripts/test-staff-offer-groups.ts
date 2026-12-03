import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { configForEmailOfferMode } from "@/lib/konfigurator/email-offer-draft"
import { configurationFromEmail, forwardedEmailSchema } from "@/lib/konfigurator/email-offer-intake"
import { recoverForwardedEmailFields } from "@/lib/konfigurator/forwarded-email-fields"
import { equalSplitToMenge, gruppenVerteilungGueltig, normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { manualSubmissionSchema } from "@/lib/konfigurator/manual-offer"
import { createSevdeskOrderForQuote } from "@/lib/konfigurator/sevdesk-offer"
import { isStripeOfferFeeLabel, priceWithOfferPayment } from "@/lib/konfigurator/stripe-offer-fee"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { rechnePreis } from "@/lib/pricing/preis-engine"

const config: QuoteConfig = {
  produkt: "textilband", modus: "kauf", variante: "standard", menge: 100,
  gruppen: 3, gruppenGroessen: [30, 30, 40], staffFineGroups: true,
  station: "pro", stationModus: "miete",
  druck: false, druckTextilband: true,
  land: "AT", lieferpaket: "regulaer", lieferzeit: "regulaer",
  kontaktName: "QA Angebot", kontaktFirma: "QA GmbH", kontaktStrasse: "Beispielstraße 1",
  kontaktPlz: "60311", kontaktOrt: "Frankfurt",
  szenario: "corporate", von: "2030-07-26", technikerAdresse: "Beispielstraße 2, 1010 Wien",
}
const submission = { requestId: randomUUID(), email: "staff-offer-qa@example.invalid", notes: "", paymentMode: "manual", config }
const parsed = manualSubmissionSchema.parse(submission)

assert.equal(parsed.config.bis, config.von)
assert.equal(parsed.config.eventEndDerived, true)
const explicitEnd = manualSubmissionSchema.parse({ ...submission, config: { ...config, bis: "2030-07-27" } }).config
assert.equal(explicitEnd.bis, "2030-07-27")
assert.equal(explicitEnd.eventEndDerived, undefined)
assert.equal(manualSubmissionSchema.parse({ ...submission, config: { ...config, bis: config.von } }).config.eventEndDerived, undefined)
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, von: undefined } }).success, false)
assert.equal(rechnePreis({ ...config, bis: "2030-07-25" }).gueltig, false)
const forwarded = (period: { von?: string; bis?: string }) => forwardedEmailSchema.parse({
  fingerprint: "a".repeat(64), subject: "QA Zeitraum", config: period,
}).config
assert.equal(forwarded({ von: config.von }).bis, config.von)
assert.equal(forwarded({ von: config.von }).eventEndDerived, true)
assert.equal(forwarded({ von: config.von, bis: "2030-07-27" }).bis, "2030-07-27")
assert.equal(forwarded({ von: config.von, bis: "2030-07-27" }).eventEndDerived, undefined)
assert.equal(forwarded({}).bis, undefined)
const shippingIntake = (land: string, lieferpaket: QuoteConfig["lieferpaket"], bis?: string) =>
  configurationFromEmail(forwardedEmailSchema.parse({
    fingerprint: "a".repeat(64), subject: "QA Versand", email: submission.email,
    config: { produkt: "textilband", modus: "kauf", menge: 100, von: config.von, bis, land, lieferpaket },
  }))
const atRegular = shippingIntake("AT", "regulaer")
assert.ok("config" in atRegular)
const atPrice = rechnePreis(atRegular.config)
assert.ok(atPrice.gueltig)
assert.equal(atPrice.positionen.find(({ pos }) => pos === "Versand AT")?.summe, 199)
for (const [land, lieferpaket] of [["AT", "express"], ["CH", "regulaer"], ["US", "regulaer"]] as const) {
  const review = shippingIntake(land, lieferpaket)
  assert.ok("reasons" in review)
  assert.ok(review.reasons.includes("Lieferung außerhalb Deutschlands manuell kalkulieren."))
}
const reversedIntake = shippingIntake("AT", "regulaer", "2030-07-25")
assert.ok("reasons" in reversedIntake)
assert.ok(reversedIntake.reasons.includes("Eventzeitraum prüfen."))
const recovered = recoverForwardedEmailFields(forwarded({}), null, "Eventdatum: 26.07.2030",
  ["Die Originalnachricht mit Absender ist in der Weiterleitung nicht erkennbar."])
assert.equal(recovered.config.bis, config.von)
assert.equal(recovered.config.eventEndDerived, true)

assert.equal(parsed.config.kontaktLand, "DE")
const austrianBilling = manualSubmissionSchema.parse({ ...submission, config: { ...config, kontaktLand: " at ", kontaktPlz: " 5020 ", kontaktOrt: "Salzburg" } }).config
assert.equal(austrianBilling.kontaktLand, "AT")
assert.equal(austrianBilling.kontaktPlz, "5020")
assert.equal(manualSubmissionSchema.parse({ ...submission, config: { ...config, kontaktPlz: "5020" } }).config.kontaktLand, "AT")
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, kontaktLand: "DE", kontaktPlz: "5020" } }).success, false)
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, kontaktLand: "AT", kontaktPlz: "60311" } }).success, false)
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, kontaktLand: "ZZ", kontaktPlz: "5020" } }).success, false)
assert.equal(manualSubmissionSchema.parse({ ...submission, config: { ...config, kontaktLand: "GB", kontaktPlz: "sw1a  1aa" } }).config.kontaktPlz, "SW1A 1AA")
assert.equal(parsed.config.kontaktTelefon, undefined)
assert.equal(manualSubmissionSchema.parse({ ...submission, config: { ...config, kontaktTelefon: "  " } }).config.kontaktTelefon, undefined)
assert.equal(manualSubmissionSchema.parse({ ...submission, config: { ...config, kontaktTelefon: " 0123 4567 " } }).config.kontaktTelefon, "0123 4567")
assert.equal(manualSubmissionSchema.safeParse({ ...submission, email: "" }).success, false)
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, kontaktStrasse: "" } }).success, false)
assert.equal(manualSubmissionSchema.safeParse({ ...submission, config: { ...config, technikerAdresse: "" } }).success, false)

assert.equal(manualSubmissionSchema.parse({ ...submission, paymentMode: "stripe" }).stripeFeeRateBps, undefined)
for (const stripeFeeRateBps of ["300", 150.01, 50, null]) {
  assert.equal(manualSubmissionSchema.safeParse({ ...submission, paymentMode: "stripe", stripeFeeRateBps }).success, false)
}

assert.equal(gruppenVerteilungGueltig([30, 30, 40], 100), false)
assert.equal(gruppenVerteilungGueltig([30, 30, 40], 100, true), true)
assert.deepEqual(normalizeGruppenGroessen(parsed.config), [30, 30, 40])
assert.deepEqual(equalSplitToMenge(100, 3, true), [34, 33, 33])
assert.deepEqual(equalSplitToMenge(150, 2), [100, 50])
const price = rechnePreis(parsed.config)
assert.ok(price.gueltig)
for (const rateBps of [0, 150, 300] as const) {
  const submittedStripe = manualSubmissionSchema.parse({ ...submission, paymentMode: "stripe", stripeFeeRateBps: rateBps })
  assert.equal(submittedStripe.stripeFeeRateBps, rateBps)
  const withFee = priceWithOfferPayment(price, submittedStripe.paymentMode, submittedStripe.stripeFeeRateBps)
  const feeCents = Math.round(Math.round(price.gesamt_netto * 100) * rateBps / 10_000)
  assert.equal(withFee.stripe_offer_fee_rate_bps, rateBps)
  assert.equal(withFee.stripe_offer_fee_net_cents, feeCents)
  assert.equal(withFee.positionen.filter(({ pos }) => isStripeOfferFeeLabel(pos)).length, rateBps > 0 ? 1 : 0)
}
assert.deepEqual(price.eingabe.gruppenGroessen, [30, 30, 40])
assert.equal(price.positionen.find(({ pos }) => pos === "Gruppenprogrammierung")?.menge, 3)
assert.equal(price.positionen.find(({ pos }) => pos === "Versand AT")?.summe, 199)
assert.equal(rechnePreis({ ...config, staffFineGroups: undefined }).gueltig, false)
assert.equal(rechnePreis({ ...config, gruppenGroessen: [2, 48, 50] }).gueltig, false)
assert.equal(rechnePreis({ ...config, gruppenGroessen: [3, 47, 50] }).gueltig, true)
assert.equal(rechnePreis({ ...config, gruppenGroessen: [30, 40], gruppen: 2 }).gueltig, false)
assert.equal(rechnePreis({ ...config, gruppen: 11, gruppenGroessen: [70, ...Array(10).fill(3)] }).gueltig, false)
assert.equal(rechnePreis({ ...config, menge: 101, gruppenGroessen: [30, 30, 41] }).gueltig, false)
assert.equal(rechnePreis({ ...config, menge: 50, gruppenGroessen: [10, 10, 30] }).gueltig, false)
assert.equal(rechnePreis({ ...config, station: "eco" }).gueltig, false)

const emailConfig = { ...config, druck: true, druckArt: "logo" as const, logoId: "example" }
const rental = configForEmailOfferMode(emailConfig, "miete")
assert.deepEqual(normalizeGruppenGroessen(rental), [30, 30, 40])
assert.equal(rental.druck, false)
assert.equal(rental.druckTextilband, true)
assert.equal(rental.logoId, undefined)
const rentalPrice = rechnePreis(rental)
assert.ok(rentalPrice.gueltig)
assert.ok(rentalPrice.positionen.some(({ pos }) => pos.startsWith("Textilband-Bedruckung")))
assert.ok(price.positionen.some(({ pos }) => pos.startsWith("Textilband-Bedruckung")))
assert.equal(rechnePreis({ ...config, modus: "miete", druck: true }).gueltig, false)

async function checkSevdeskPayload() {
  process.env.SEVDESK_API_TOKEN = "qa-local-only"
  process.env.SEVDESK_BASE_URL = "https://sevdesk.fixture.invalid/api/v1"
  process.env.SEVDESK_CONTACT_PERSON_ID = "13"
  const originalFetch = globalThis.fetch
  const contactWays: string[] = []
  let positions: Array<{ name: string; quantity: number; price: number; text?: string }> = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.origin, "https://sevdesk.fixture.invalid")
    const path = url.pathname.replace("/api/v1/", "")
    const method = init?.method ?? "GET"
    const response = (objects: unknown) => Response.json({ objects })
    if (path === "CommunicationWay" && method === "GET") return response([])
    if (path === "Contact/Factory/getNextCustomerNumber") return response("Q-1")
    if (path === "Contact" && method === "POST") return response({ id: "888" })
    if (path === "CommunicationWay" && method === "POST") {
      contactWays.push(JSON.parse(String(init?.body)).type)
      return response({ id: "889" })
    }
    if (path === "TextTemplate") return response([])
    if (path === "Order/Factory/saveOrder" && method === "POST") {
      positions = JSON.parse(String(init?.body)).orderPosSave
      return response({ order: { id: "899", orderNumber: "QA-1" } })
    }
    assert.fail(`unexpected mock request ${method} ${path}`)
  }
  try {
    const quote = {
      id: 12, lead_email: parsed.email, config_json: { ...config, ...parsed.config },
      price_snapshot_json: price,
    } as QuoteRequest
    assert.deepEqual(await createSevdeskOrderForQuote(quote, "QA-1"), { orderId: "899", orderNumber: "QA-1" })
    assert.deepEqual(contactWays, ["EMAIL"])
    const programming = positions.find(({ name }) => name === "Gruppenprogrammierung")
    assert.equal(programming?.quantity, 3)
    assert.equal(programming?.price, 65)
    assert.match(programming?.text ?? "", /Gruppe 1: 30 Bänder, Gruppe 2: 30 Bänder, Gruppe 3: 40 Bänder/)
    assert.equal(positions.find(({ name }) => name === "Versand AT")?.price, 199)
    assert.ok(positions.some(({ name }) => name.startsWith("Textilband-Bedruckung")))
    assert.ok(positions.every(({ name }) => !name.startsWith("Druck –")))
  } finally {
    globalThis.fetch = originalFetch
  }
}

checkSevdeskPayload().then(() => console.log("Staff-Angebot: exakte Gruppen, optionale Telefonnummer, unabhängiger Druck, Rechnungsländer, AT-Versand, Eventdaten, Stripe-Sätze und sevDesk-Positionen geprüft."), (error) => {
  console.error(error)
  process.exitCode = 1
})
