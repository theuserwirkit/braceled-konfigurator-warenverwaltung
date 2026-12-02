import assert from "node:assert/strict"
import { getOrderWorkflow, ORDER_STEPS, type OrderOperations, type PrintProof } from "../lib/konfigurator/order-workflow"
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
assert.equal(getOrderWorkflow(offer, facts).rechnung, "blocked")
const accepted = { ...offer, status: "payment_pending", accepted_at: now } as const
const invoice = getOrderWorkflow(accepted, facts)
assert.equal(invoice.annahme, "done")
assert.equal(invoice.rechnung, "ready")
assert.equal(invoice.geldeingang, "blocked")
assert.equal(getOrderWorkflow(accepted, { ...facts, invoiceSent: true }).geldeingang, "ready")

const packed = { ...accepted, status: "paid", fulfillment_status: "verpackt" } as const
const beforeProof = getOrderWorkflow(packed, facts)
assert.equal(beforeProof.probedruck, "ready")
assert.equal(beforeProof.druck, "blocked")
assert.equal(beforeProof.versand, "ready")

const proof: PrintProof = { id: "proof", sentAt: now, approvedAt: null, comment: null }
assert.equal(getOrderWorkflow(packed, { ...facts, proof }).probedruck, "waiting")
assert.equal(getOrderWorkflow(packed, { ...facts, proof: { ...proof, comment: "Bitte korrigieren" } }).probedruck, "ready")
const operations: OrderOperations = {
  shippingOrderedAt: now, shippingMailSentAt: now, paymentMailSentAt: now,
  shippingCarrier: null, shippingTracking: null, pickupDate: null, printMailSentAt: null,
}
const parallel = getOrderWorkflow(packed, { ...facts, operations, proof: { ...proof, approvedAt: now } })
assert.equal(parallel.probedruck, "done")
assert.equal(parallel.druck, "ready")
assert.equal(parallel.versand, "ready")
const delivered = getOrderWorkflow({ ...packed, fulfillment_status: "versandt" }, { ...facts, operations })
assert.equal(delivered.versand, "done")
assert.equal(delivered.probedruck, "skipped")
assert.equal(delivered.rueckgabe, "skipped")
assert.equal(getOrderWorkflow({ ...packed, archived_at: now }, facts).versand, "blocked")
console.log("OK – Auftragsstatus für Annahme, Rechnung, Probedruck und parallelen Versand")
