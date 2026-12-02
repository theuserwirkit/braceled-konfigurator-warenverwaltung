import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const n8n = read("../lib/actions/n8n-api.ts")
const booking = read("../lib/actions/quote-booking-internal.ts")
const quotes = read("../lib/quotes-internal.ts")
const bookingHandler = n8n.split("export async function createN8nBooking")[1]

assert.match(n8n, /kanalanzahl\?:\s*number/)
assert.match(bookingHandler, /resolveLagerKanalanzahl\(produkt, input\.kanalanzahl\)/)
assert.match(bookingHandler, /resolveGroupsForProduct\(produkt, kanalanzahl\)/)
assert.match(bookingHandler, /readRentalAvailability\(\{ groupIds \}, ausgabe, rueckgabe, \{ query \}\)/)
assert.match(bookingHandler, /allocateAvailableBands\(rows, menge\)/)

assert.match(booking, /createN8nBooking\(\{[\s\S]*kanalanzahl: resolveLagerKanalanzahl/)
assert.match(booking, /resolveGroupsForProduct\(product, channelCount\)/)
assert.match(booking, /checkQuoteBandCapacity[\s\S]*const groupIds = await compatibleGroups\(config\)/)
assert.match(quotes, /revalidateAvailability[\s\S]*checkQuoteBandCapacity\(quote\.config_json/)
console.log("OK – Kanalanzahl bleibt bei Reservierung, Freigabe und Verkaufsbuchung wirksam")
