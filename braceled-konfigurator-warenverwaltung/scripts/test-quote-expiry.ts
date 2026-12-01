import assert from "node:assert/strict"
import { canPayOnline, isOfferAwaitingAcceptance, isOfferExpired } from "@/lib/konfigurator/angebot-annahme"
import { getWarehouseStepBlockMessage } from "@/lib/konfigurator/warehouse-fulfillment"

const now = Date.now()
const past = new Date(now - 60_000).toISOString()
const future = new Date(now + 60_000).toISOString()
const approved = { status: "approved", offer_payment_mode: "manual", accepted_at: null } as const
const stripe = { status: "payment_pending", offer_payment_mode: "stripe", accepted_at: past } as const

assert.equal(isOfferExpired({ expires_at: null }), false)
assert.equal(isOfferExpired({ expires_at: past }), true)
assert.equal(isOfferAwaitingAcceptance({ ...approved, expires_at: past }), false)
assert.equal(isOfferAwaitingAcceptance({ ...approved, expires_at: future }), true)
assert.equal(canPayOnline({ ...stripe, expires_at: past }), false)
assert.equal(canPayOnline({ ...stripe, expires_at: future }), true)
assert.equal(canPayOnline({ ...stripe, expires_at: null }), true)
assert.equal(canPayOnline({ ...stripe, offer_payment_mode: "manual", expires_at: null }), false)

const emptyWarehouse = { hasBooking: false, bandComplete: false, baseComplete: false }
assert.match(getWarehouseStepBlockMessage("vorbereitet", emptyWarehouse) ?? "", /Reservierung/)
assert.equal(getWarehouseStepBlockMessage("vorbereitet", { ...emptyWarehouse, hasBooking: true }), null)
assert.match(getWarehouseStepBlockMessage("verpackt", emptyWarehouse) ?? "", /Basis-Station/)
assert.match(getWarehouseStepBlockMessage("verpackt", { ...emptyWarehouse, baseComplete: true }) ?? "", /Leuchtgruppe/)
assert.equal(
  getWarehouseStepBlockMessage("versandt", { hasBooking: true, baseComplete: true, bandComplete: true }),
  null,
)

console.log("OK – Angebotsfrist und Lagerfreigabe")
