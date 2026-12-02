import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolveLagerKanalanzahl } from "../lib/konfigurator/kanalanzahl"

assert.equal(resolveLagerKanalanzahl("armband", 40), 40)
assert.equal(resolveLagerKanalanzahl("armband", 80), 80)
assert.equal(resolveLagerKanalanzahl("textilband", 80), 40)

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const n8n = read("../lib/actions/n8n-api.ts")
const booking = read("../lib/actions/quote-booking-internal.ts")
const warehouse = read("../lib/actions/quote-warehouse.ts")
const bookingHandler = n8n.split("export async function createN8nBooking")[1]

assert.match(n8n, /kanalanzahl\?:\s*number/)
assert.match(bookingHandler, /resolveLagerKanalanzahl\(produkt, input\.kanalanzahl\)/)
assert.match(n8n, /resolveGroupsForProduct\(produkt, kanalanzahl/)
assert.match(booking, /createN8nBooking\(\{[\s\S]*kanalanzahl/)
assert.match(booking, /resolveGroupsForProduct\([^,]+,\s*(channelCount|kanalanzahl)/)
assert.match(warehouse, /resolveGroupsForProduct\(produkt, resolveLagerKanalanzahl\(produkt, config\.kanalanzahl\)\)/)
console.log("OK – Kanalanzahl bleibt bei Buchung, Reservierung und manueller Materialzuweisung wirksam")
