import assert from "node:assert/strict"
import { canActivateOrderPrint, canPrepareOrderShipping, getOrderNextStep, getOrderReopenTarget, getOrderReturnOpenQuantity, getOrderWorkflow, orderHasReturn, orderNeedsProof, ORDER_STEPS, type OrderOperations, type PrintProof } from "../lib/konfigurator/order-workflow"
import { buildPackingSheetData } from "../lib/konfigurator/packing-sheet"
import { getNextFulfillmentStep } from "../lib/konfigurator/fulfillment-status"
import { getAcceptedGrossCents, parseAcceptedGrossPrice } from "../lib/konfigurator/offer-acceptance-price"
import { getQuoteStatusLabel } from "../lib/konfigurator/quote-status"
import type { QuoteRequest } from "../lib/konfigurator/types"

const now = "2026-12-02T10:00:00Z"
const offer = {
  status: "approved",
  offer_payment_mode: "manual",
  approved_at: now,
  submitted_at: now,
  archived_at: null,
  config_json: { modus: "kauf", druck: true },
  fulfillment_status: null,
} as QuoteRequest

const facts = { allocationComplete: false, offerSent: true }
assert.equal(ORDER_STEPS.length, 11)
assert.equal(new Set(ORDER_STEPS.map(([step]) => step)).size, 11)
assert.equal(getOrderWorkflow(offer, facts).angebot, "done")
assert.equal(getOrderWorkflow(offer, facts).annahme, "waiting")
assert.equal(getOrderWorkflow({ ...offer, offer_payment_mode: null }, { allocationComplete: false }).annahme, "waiting")
assert.equal(getOrderWorkflow(offer, facts).rechnung, "blocked")
const accepted = { ...offer, status: "payment_pending", accepted_at: now } as const
assert.equal(getQuoteStatusLabel(accepted), "Angebot angenommen")
assert.equal(getQuoteStatusLabel(accepted, "created"), "Rechnung erstellt")
assert.equal(getQuoteStatusLabel(accepted, "sent"), "Rechnung versendet")
assert.equal(getQuoteStatusLabel({ ...accepted, status: "paid" }, "sent"), "Gebucht")
assert.equal(getQuoteStatusLabel({ ...accepted, status: "cancelled" }, "sent"), "Storniert")
const invoice = getOrderWorkflow(accepted, facts)
assert.equal(invoice.annahme, "done")
assert.equal(invoice.rechnung, "ready")
assert.equal(invoice.geldeingang, "blocked")
assert.equal(getOrderWorkflow(accepted, { ...facts, invoiceSent: true }).geldeingang, "ready")
assert.equal(canPrepareOrderShipping(offer), true)
assert.equal(canPrepareOrderShipping({ ...offer, archived_at: now }), false)
assert.equal(canPrepareOrderShipping({ ...offer, fulfillment_status: "versand_beauftragt" }), false)
assert.equal(getOrderWorkflow({ ...offer, stripe_uses_sevdesk_invoice: true, offer_payment_mode: "stripe" }, facts).rechnung, "blocked")
const received = getOrderWorkflow({ ...accepted, stripe_uses_sevdesk_invoice: true, offer_payment_mode: "stripe", payment_received_at: now }, facts)
assert.equal(received.rechnung, "ready")
assert.deepEqual(getOrderNextStep(received, true), { step: "geldeingang", label: "Bezahlt · Lager klären", status: "ready" })

const prepared = { ...accepted, status: "paid", fulfillment_status: "vorbereitet", packing_docs_printed_at: null } as const
assert.equal(getOrderWorkflow(prepared, { ...facts, allocationComplete: true }).packen, "ready")
assert.equal(getOrderWorkflow(prepared, facts).packen, "blocked")
assert.equal(getOrderReopenTarget("vorbereitet"), "angenommen")
assert.equal(getOrderReopenTarget("verpackt"), "vorbereitet")
assert.equal(getOrderReopenTarget("bedruckt"), null)
assert.equal(getOrderReopenTarget("versandt"), null)

const packed = { ...accepted, status: "paid", fulfillment_status: "verpackt" } as const
const beforeProof = getOrderWorkflow(packed, facts)
assert.equal(beforeProof.probedruck, "ready")
assert.equal(beforeProof.druck, "blocked")
assert.equal(beforeProof.versand, "ready")

const bandOnly = {
  ...packed, config_json: { ...packed.config_json, produkt: "textilband", menge: 100,
    gruppen: 0, station: "keine", druck: false, druckTextilband: true },
} as const
assert.equal(orderNeedsProof(bandOnly.config_json), true)
assert.equal(getOrderWorkflow(bandOnly, facts).probedruck, "ready")
assert.equal(getOrderWorkflow(bandOnly, facts).druck, "blocked")
assert.equal(getNextFulfillmentStep("verpackt", orderNeedsProof(bandOnly.config_json), false), "bedruckt")
assert.equal(getNextFulfillmentStep("bedruckt", orderNeedsProof(bandOnly.config_json), false), "versand_beauftragt")
const bandOnlyPacking = buildPackingSheetData(bandOnly, { primaryBooking: null })
assert.equal(bandOnlyPacking.druckLabel, "Textilband bedruckt")
assert.ok(bandOnlyPacking.checklistAccessories.includes("Textilband bedruckt"))
const both = { ...bandOnly, config_json: { ...bandOnly.config_json, druck: true } }
const bothPacking = buildPackingSheetData(both, { primaryBooking: null })
assert.match(bothPacking.druckLabel, /LED-Element.*Textilband/)
assert.ok(bothPacking.checklistAccessories.includes("LED-Element bedruckt"))
assert.ok(bothPacking.checklistAccessories.includes("Textilband bedruckt"))
assert.equal(getOrderWorkflow(both, facts).probedruck, "ready")
assert.equal(getOrderWorkflow(both, facts).druck, "blocked")

const plain = { ...bandOnly, config_json: { ...bandOnly.config_json, druckTextilband: false } }
const overridden = { ...plain, print_required_at: now }
assert.equal(getOrderWorkflow(plain, facts).probedruck, "skipped")
assert.equal(canActivateOrderPrint(plain), true)
assert.equal(canActivateOrderPrint({ ...plain, fulfillment_status: "versandt" }), false)
assert.equal(canActivateOrderPrint({ ...plain, archived_at: now }), false)
assert.equal(canActivateOrderPrint(overridden), false)
assert.equal(getOrderWorkflow(overridden, facts).probedruck, "ready")
assert.equal(getOrderWorkflow(overridden, facts).druck, "blocked")
assert.equal(buildPackingSheetData(overridden, { primaryBooking: null }).druckLabel, "Druck nachträglich aktiviert")

const proof: PrintProof = { id: "proof", sentAt: now, approvedAt: null, comment: null }
assert.equal(getOrderWorkflow(packed, { ...facts, proof }).probedruck, "waiting")
assert.equal(getOrderWorkflow(packed, { ...facts, proof: { ...proof, comment: "Bitte korrigieren" } }).probedruck, "ready")
const operations: OrderOperations = {
  shippingOrderedAt: now, shippingMailSentAt: now, paymentMailSentAt: now,
  shippingCarrier: null, shippingTracking: null, pickupDate: null, printMailSentAt: null,
}
const draft = { ...operations, shippingOrderedAt: null, shippingMailSentAt: null, shippingCarrier: "DHL", shippingTracking: "TEST" } as const
assert.equal(getOrderWorkflow(prepared, { ...facts, operations: draft }).versand, "blocked")
const parallel = getOrderWorkflow(packed, { ...facts, operations, proof: { ...proof, approvedAt: now } })
assert.equal(parallel.probedruck, "done")
assert.equal(parallel.druck, "ready")
assert.equal(parallel.versand, "ready")
const delivered = getOrderWorkflow({ ...packed, fulfillment_status: "versandt" }, { ...facts, operations })
assert.equal(delivered.versand, "done")
assert.equal(delivered.probedruck, "skipped")
assert.equal(delivered.rueckgabe, "skipped")
const sale = { ...packed.config_json, station: "keine", stationModus: "miete" }
assert.equal(getNextFulfillmentStep("versand_beauftragt", false, orderHasReturn(sale)), "versandt")
assert.equal(getNextFulfillmentStep("versandt", false, orderHasReturn(sale)), null)
assert.equal(getNextFulfillmentStep("ruecksendung_angekommen", false, orderHasReturn(sale)), null)
assert.equal(getNextFulfillmentStep("versandt", false, orderHasReturn({ ...sale, station: "eco" })), "ruecksendung_angekommen")
assert.equal(getNextFulfillmentStep("versandt", false, orderHasReturn({ ...sale, station: "pro" })), "ruecksendung_angekommen")
assert.equal(getNextFulfillmentStep("versandt", false, orderHasReturn({ ...sale, modus: "miete" })), "ruecksendung_angekommen")
const rented = {
  ...packed, fulfillment_status: "zurueckgepackt", return_booking_id: 1,
  config_json: { ...packed.config_json, station: "pro" },
} as const
assert.equal(getOrderReturnOpenQuantity(null), null)
assert.equal(getOrderReturnOpenQuantity({ positions: [] }), null)
assert.equal(getOrderReturnOpenQuantity({ positions: [{ open: 0 }, { open: 2 }] }), 2)
assert.equal(getOrderWorkflow(rented, { ...facts, operations, returnOpenQuantity: 2 }).rueckgabe, "ready")
assert.equal(getOrderWorkflow(rented, { ...facts, operations, returnOpenQuantity: 0 }).rueckgabe, "done")
assert.equal(getOrderWorkflow({ ...packed, archived_at: now }, facts).versand, "blocked")
const declined = getOrderWorkflow({ ...offer, status: "cancelled", rejection_reason: "Termin abgesagt" }, facts)
assert.equal(declined.annahme, "declined")
assert.equal(declined.rechnung, "blocked")
assert.equal(parseAcceptedGrossPrice("1.234,56"), 123456)
assert.equal(parseAcceptedGrossPrice("234.56"), 23456)
assert.equal(parseAcceptedGrossPrice("0,5"), 50)
assert.equal(parseAcceptedGrossPrice("4,456"), null)
assert.equal(parseAcceptedGrossPrice("-100"), null)
assert.equal(getAcceptedGrossCents({ gesamt_brutto: 500, accepted_gross_cents: 48000 }), 48000)
assert.equal(getAcceptedGrossCents({ gesamt_brutto: 500 }), null)
console.log("OK – Auftragsstatus für Annahme, Rechnung, Probedruck und parallelen Versand")
