import assert from "node:assert/strict"
import { getQuotePaymentAmountCents } from "../lib/konfigurator/quote-payment"
import { canPayOnline } from "../lib/konfigurator/angebot-annahme"
import { syncSevdeskOfferPayment } from "../lib/konfigurator/sevdesk-offer"
import {
  getLateStripeLinkPreview, getOfferDraftPaymentError, priceWithOfferPayment, readLateStripeLink, STRIPE_OFFER_FEE_LABEL,
  stripeOfferFeeLabel,
} from "../lib/konfigurator/stripe-offer-fee"
import type { QuoteRequest } from "../lib/konfigurator/types"

async function main() {
  const base = {
    gesamt_netto: 100, mwst_19: 19, gesamt_brutto: 119,
    positionen: [{ pos: "LED-Armbänder", menge: 100, einzel: 1, summe: 100 }],
  }
  const offer = priceWithOfferPayment(base, "stripe")
  assert.equal(offer.stripe_offer_fee_net_cents, 150)
  assert.equal(offer.gesamt_brutto, 120.79)
  assert.equal(getQuotePaymentAmountCents({ price_snapshot_json: offer }), 12079)
  assert.equal(getQuotePaymentAmountCents({ price_snapshot_json: { ...offer, accepted_gross_cents: 11800 } }), 11800)
  assert.equal(getQuotePaymentAmountCents({ price_snapshot_json: base }), 11900)
  assert.deepEqual(priceWithOfferPayment(offer, "stripe"), offer)
  assert.deepEqual(priceWithOfferPayment(offer, "manual"), base)
  assert.ok(getOfferDraftPaymentError(base, "stripe", true))
  assert.ok(getOfferDraftPaymentError(offer, "manual", true))
  assert.ok(getOfferDraftPaymentError(offer, "stripe", false))
  assert.equal(getOfferDraftPaymentError(offer, "stripe", true), null)
  const withThreePercent = priceWithOfferPayment(offer, "stripe", 300)
  assert.equal(withThreePercent.gesamt_brutto, 122.57)
  assert.deepEqual(withThreePercent.positionen.map(({ pos }) => pos), ["LED-Armbänder", stripeOfferFeeLabel(300)])
  const withoutFee = priceWithOfferPayment(withThreePercent, "stripe", 0)
  assert.equal(withoutFee.stripe_offer_fee_rate_bps, 0)
  assert.equal(withoutFee.gesamt_brutto, 119)
  assert.equal(getOfferDraftPaymentError(withoutFee, "stripe", true), null)
  assert.deepEqual(priceWithOfferPayment(withoutFee, "manual"), base)

  const accepted = { ...base, accepted_gross_cents: 11800 }
  const late = getLateStripeLinkPreview(accepted, 300)
  assert.deepEqual(late, { baseGrossCents: 11800, feeNetCents: 300, feeGrossCents: 357, grossCents: 12157 })
  assert.equal(getLateStripeLinkPreview(accepted, 150)?.grossCents, 11979)
  assert.equal(getLateStripeLinkPreview(accepted, 0)?.grossCents, 11800)
  const priceWithLink = { ...accepted, stripe_link: { rateBps: 300, ...late } }
  assert.equal(getQuotePaymentAmountCents({ price_snapshot_json: priceWithLink }), 12157)
  assert.equal(readLateStripeLink({ stripe_link: { rateBps: 500, ...late } }), null)
  assert.equal(canPayOnline({
    status: "payment_pending", accepted_at: "2026-01-01", offer_payment_mode: "manual", price_snapshot_json: priceWithLink,
  }), true)

  type OrderPosition = { id: string; name: string; positionNumber: number; quantity: number; price: number; taxRate: number }
  const original = { id: "p1", name: "Von Hand angepasste LED-Position", positionNumber: 0, quantity: 100, price: 1, taxRate: 19 }
  let positions: OrderPosition[] = [original]
  let saves = 0
  let status = "100"
  process.env.SEVDESK_API_TOKEN = "test"
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const path = url.pathname
    if (path.endsWith("/Order/42")) {
      const net = positions.reduce((sum, p) => sum + p.quantity * p.price, 0)
      const vat = positions.reduce((sum, p) => sum + Math.round(p.quantity * p.price * p.taxRate) / 100, 0)
      return Response.json({ objects: [{
        id: "42", status, orderType: "AN", orderNumber: "AN-2026-42", currency: "EUR", showNet: "1",
        customerInternalNote: "Wristlink Auftrag #12", headText: "Manuell ergänzt",
        sumNet: net.toFixed(2), sumTax: vat.toFixed(2), sumGross: (net + vat).toFixed(2),
      }] })
    }
    if (path.endsWith("/Order/42/getPositions")) return Response.json({ objects: positions })
    if (path.endsWith("/Order/Factory/saveOrder")) {
      assert.equal(init?.method, "POST")
      const data = JSON.parse(String(init.body))
      assert.equal(data.order.id, "42")
      assert.equal(data.order.headText, "Manuell ergänzt")
      assert.equal(data.orderPosSave.length, 1)
      assert.ok([STRIPE_OFFER_FEE_LABEL, stripeOfferFeeLabel(300)].includes(data.orderPosSave[0].name))
      positions.push({ ...data.orderPosSave[0], id: "pf" })
      saves++
      return Response.json({ objects: { order: { id: "42" } } })
    }
    if (path.endsWith("/Order/42/render")) {
      assert.equal(init?.method, "POST")
      return Response.json({ pdf: Buffer.from("%PDF-Test").toString("base64") })
    }
    if (path.endsWith("/OrderPos/pf")) {
      assert.equal(init?.method, "DELETE")
      positions = positions.filter(({ id }) => id !== "pf")
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected fixture endpoint: ${init?.method ?? "GET"} ${path}`)
  }
  try {
    const quote = { id: 12, sevdesk_order_id: "42", price_snapshot_json: base } as QuoteRequest
    const stripe = await syncSevdeskOfferPayment(quote, "stripe")
    assert.equal(stripe.price.gesamt_brutto, 120.79)
    assert.equal(stripe.price.stripe_offer_fee_net_cents, 150)
    assert.equal(stripe.pdf.filename, "AN-2026-42.pdf")
    await syncSevdeskOfferPayment({ ...quote, price_snapshot_json: stripe.price }, "stripe")
    assert.equal(saves, 1)
    assert.deepEqual(positions[0], original)
    const higher = await syncSevdeskOfferPayment({ ...quote, price_snapshot_json: stripe.price }, "stripe", undefined, 300)
    assert.equal(higher.price.gesamt_brutto, 122.57)
    assert.equal(positions[1].name, stripeOfferFeeLabel(300))
    const zero = await syncSevdeskOfferPayment({ ...quote, price_snapshot_json: higher.price }, "stripe", undefined, 0)
    assert.equal(zero.price.gesamt_brutto, 119)
    assert.equal(zero.price.stripe_offer_fee_rate_bps, 0)
    const manual = await syncSevdeskOfferPayment({ ...quote, price_snapshot_json: zero.price }, "manual")
    assert.equal(manual.price.gesamt_brutto, 119)
    assert.equal(manual.price.stripe_offer_fee_net_cents, undefined)
    assert.deepEqual(positions, [original])
    status = "200"
    await assert.rejects(() => syncSevdeskOfferPayment(quote, "stripe"), /verknüpften sevdesk-Nettoentwurf/)
    assert.equal(saves, 2)
  } finally {
    globalThis.fetch = realFetch
  }
  console.log("OK – Stripe-Zuschlag im Entwurf, unveränderte sevdesk-Positionen, Wiederholung, Entfernung und Ledger-Betrag")
}

void main()
