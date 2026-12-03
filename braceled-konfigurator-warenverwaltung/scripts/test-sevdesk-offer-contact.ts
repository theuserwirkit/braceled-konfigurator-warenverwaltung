import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { createSevdeskOrderForQuote, readSevdeskOfferRevision } from "@/lib/konfigurator/sevdesk-offer"
import { configForEmailOfferMode, EMAIL_OFFER_MODES } from "@/lib/konfigurator/email-offer-draft"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import type { QuoteRequest } from "@/lib/konfigurator/types"

const email = "kunde@example.test"
const offerNumber = "AN-TEST"
const quote = {
  id: 123,
  lead_email: ` ${email} `,
  external_ref: null,
  notes: null,
  config_json: {
    produkt: "armband",
    modus: "kauf",
    menge: 100,
    druck: false,
    gruppen: 0,
    station: "keine",
    stationModus: "kauf",
    lieferzeit: "standard",
    land: "DE",
    kontaktFirma: "Angebotskunde GmbH",
  },
  price_snapshot_json: { positionen: [{ pos: "LED-Armbänder", menge: 100, einzel: 2, summe: 200 }] },
} satisfies Pick<QuoteRequest, "id" | "lead_email" | "external_ref" | "notes" | "config_json" | "price_snapshot_json">

process.env.SEVDESK_API_TOKEN = "test-token"
process.env.SEVDESK_BASE_URL = "https://sevdesk.example.test"
process.env.SEVDESK_CONTACT_PERSON_ID = "1"

function way(value: string, id: number, type = "EMAIL") {
  return { type, value, contact: { id: String(id), objectName: "Contact" } }
}

function mockSevdesk(t: TestContext, pages: Record<number, ReturnType<typeof way>[]>) {
  const writes: { path: string; body: Record<string, unknown> }[] = []
  const offsets: number[] = []
  const saved = { omitTextilbandPosition: false, omitTextilbandSummary: false, loseOptionalFlag: false }

  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (init?.method === "POST") {
      writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
    }

    switch (`${init?.method ?? "GET"} ${url.pathname}`) {
      case "GET /CommunicationWay": {
        assert.equal(url.searchParams.get("type"), "EMAIL")
        assert.equal(url.searchParams.get("limit"), "100")
        const offset = Number(url.searchParams.get("offset"))
        offsets.push(offset)
        const page = pages[offset]
        assert.ok(page, `missing test page for offset ${offset}`)
        return Response.json({ objects: page })
      }
      case "GET /TextTemplate":
        return Response.json({ objects: [] })
      case "GET /Contact/Factory/getNextCustomerNumber":
        return Response.json({ objects: "K-123" })
      case "POST /Contact":
        return Response.json({ objects: { id: "99" } })
      case "POST /CommunicationWay":
        return Response.json({ objects: {} })
      case "POST /Order/Factory/saveOrder":
        return Response.json({ objects: { order: { id: "123", orderNumber: offerNumber } } })
      case "GET /Order/123": {
        const draft = writes.find(({ path }) => path === "/Order/Factory/saveOrder")?.body as unknown as DraftOrder
        const summary = saved.omitTextilbandSummary
          ? draft.order.headText.replace(/<br\/>Textilband-Bedruckung: ja/, "") : draft.order.headText
        const sumNet = draft.orderPosSave.reduce((sum, { quantity, price, optional }) => optional ? sum : sum + quantity * price, 0)
        const sumTax = Math.round(sumNet * 19) / 100
        return Response.json({ objects: { ...draft.order, headText: summary, id: "123", sumNet, sumTax, sumGross: sumNet + sumTax } })
      }
      case "GET /Order/123/getPositions": {
        const draft = writes.find(({ path }) => path === "/Order/Factory/saveOrder")?.body as unknown as DraftOrder
        return Response.json({ objects: draft.orderPosSave
          .filter(({ name }) => !saved.omitTextilbandPosition || !name.startsWith("Textilband-Bedruckung"))
          .map((position, index) => ({ ...position, id: String(index + 1), optional: !saved.loseOptionalFlag && position.optional })) })
      }
      default:
        assert.fail(`unexpected sevdesk request to ${url.pathname}`)
    }
  })

  return { writes, offsets, saved }
}

type DraftOrder = {
  order: { headText: string }
  orderPosSave: { name: string; quantity: number; price: number; text?: string; optional?: boolean }[]
}

function createOffer() {
  return createSevdeskOrderForQuote(quote as QuoteRequest, offerNumber)
}

test("uses the exact email contact on a later page and keeps the address separate", async (t) => {
  const { writes, offsets } = mockSevdesk(t, {
    0: Array.from({ length: 100 }, (_, i) => way(`unrelated-${i}@example.test`, 10)),
    100: [way(" KUNDE@Example.Test ", 42), way(email, 42)],
  })

  await createOffer()

  assert.deepEqual(offsets, [0, 100])
  assert.deepEqual(writes.map(({ path }) => path), ["/Order/Factory/saveOrder"])
  const { contact, address } = writes[0].body.order as { contact: unknown; address: string }
  assert.deepEqual(contact, { id: 42, objectName: "Contact" })
  assert.match(address, /^Angebotskunde GmbH/)
})

test("creates and uses the new customer when existing results do not match", async (t) => {
  const { writes } = mockSevdesk(t, {
    0: [way("momanda@example.test", 10), way("kunde+alias@example.test", 20), way(email, 21, "WEB")],
  })

  await createOffer()

  assert.deepEqual(writes.map(({ path }) => path), ["/Contact", "/CommunicationWay", "/Order/Factory/saveOrder"])
  assert.equal(writes[0].body.name, quote.config_json.kontaktFirma)
  assert.equal(writes[1].body.value, email)
  const contact = { id: 99, objectName: "Contact" }
  assert.deepEqual(writes[1].body.contact, contact)
  assert.deepEqual((writes[2].body.order as { contact: unknown }).contact, contact)
})

test("halts the offer when the same email belongs to different contacts", async (t) => {
  const { writes } = mockSevdesk(t, {
    0: [way(email, 42), ...Array.from({ length: 99 }, () => way("other@example.test", 10))],
    100: [way(email, 43)],
  })

  await assert.rejects(createOffer(), /mehreren sevDesk-Kontakten zugeordnet/)
  assert.deepEqual(writes, [])
})

test("halts the offer when the matching email has no valid contact ID", async (t) => {
  const { writes } = mockSevdesk(t, { 0: [way(email, 0)] })

  await assert.rejects(createOffer(), /keinen gültigen Kontakt/)
  assert.deepEqual(writes, [])
})

test("keeps independent LED and textile print positions and the Austrian shipping amount on import", async (t) => {
  const { writes, saved } = mockSevdesk(t, { 0: [way(email, 42)] })
  const config = { ...quote.config_json, produkt: "textilband", druck: true, druckArt: "logo",
    druckTextilband: true, land: "AT", lieferpaket: "regulaer" } as const
  const price = rechnePreis(config)
  assert.ok(price.gueltig)
  const order = { ...quote, config_json: config, price_snapshot_json: price, sevdesk_order_id: "123" } as QuoteRequest
  await createSevdeskOrderForQuote(order, offerNumber)
  const draft = writes[0].body as unknown as DraftOrder
  const led = draft.orderPosSave.find(({ name }) => name === "Druck – pro Stück")
  const band = draft.orderPosSave.find(({ name }) => name === "Textilband-Bedruckung – pro Stück")
  const shipping = draft.orderPosSave.find(({ name }) => name === "Versand AT")
  assert.equal(led?.quantity, 100)
  assert.match(led?.text ?? "", /LED-Element/)
  assert.equal(band?.quantity, 100)
  assert.match(band?.text ?? "", /Bedruckung des Textilbands/)
  assert.match(draft.order.headText, /Textilband-Bedruckung: ja/)
  assert.equal(shipping?.quantity, 1)
  assert.equal(shipping?.price, 199)
  assert.match(shipping?.text ?? "", /Versand nach Österreich/)

  const revision = await readSevdeskOfferRevision(order)
  assert.ok(revision.success)
  assert.deepEqual(revision.positionen.find(({ pos }) => pos === "Versand AT"),
    { pos: "Versand AT", menge: 1, einzel: 199, summe: 199 })
  assert.ok(revision.positionen.some(({ pos }) => pos === "Druck – pro Stück"))
  assert.ok(revision.positionen.some(({ pos }) => pos === "Textilband-Bedruckung – pro Stück"))
  saved.omitTextilbandSummary = true
  assert.equal((await readSevdeskOfferRevision(order)).success, true)
  saved.omitTextilbandPosition = true
  assert.equal((await readSevdeskOfferRevision(order)).success, false)
})

for (const mode of EMAIL_OFFER_MODES) {
  test(`saves optional logo printing outside the base total on a ${mode} draft`, async (t) => {
    const { writes, saved } = mockSevdesk(t, { 0: [way(email, 42)] })
    const config = configForEmailOfferMode({ ...quote.config_json, menge: 600, druckOptional: true }, mode)
    const price = rechnePreis(config)
    assert.ok(price.gueltig)
    assert.equal(config.druck, false)
    const order = { ...quote, config_json: config, price_snapshot_json: price, sevdesk_order_id: "123" } as QuoteRequest
    await createSevdeskOrderForQuote(order, offerNumber)

    const draft = writes[0].body as unknown as DraftOrder
    assert.deepEqual(draft.orderPosSave.filter(({ optional }) => optional)
      .map(({ name, quantity, price }) => ({ name, quantity, price })), [
      { name: "Optional: Druck – Setup-/Abwicklungsgebühr", quantity: 1, price: 120 },
      { name: "Optional: Druck – pro Stück", quantity: 600, price: 0.97 },
    ])
    assert.match(draft.order.headText, /Optionaler Logo-Druck.*702,00/)
    const revision = await readSevdeskOfferRevision(order)
    assert.ok(revision.success)
    assert.equal(revision.gesamt_netto, price.gesamt_netto)
    assert.ok(revision.positionen.every(({ pos }) => !pos.startsWith("Optional: ")))

    saved.loseOptionalFlag = true
    assert.equal((await readSevdeskOfferRevision(order)).success, false)
  })
}
