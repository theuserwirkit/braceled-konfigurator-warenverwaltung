import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const writer = readFileSync(new URL("../lib/actions/bookings-internal.ts", import.meta.url), "utf8")
const outgoing = writer.slice(writer.indexOf("async function writeOutgoingBooking"), writer.indexOf("export async function createBookingInternal"))
assert.match(outgoing, /resolveMieteBookingWindow/)
assert.match(outgoing, /readRentalAvailability\(\{ groupIds \}, from, to, options\)/)
assert.match(outgoing, /readBandBalances\(groupIds, \{ query \}\)/)
assert.match(outgoing, /readRentalAvailability\(\{ baseIds:.*from, to, options\)/)
assert.match(outgoing, /const options = \{ query, permanent: sale \}/)
assert.ok(outgoing.indexOf("await acquireResourceLocks") < outgoing.indexOf("await Promise.all"))
assert.match(writer, /isolationLevel: "ReadCommitted"/)
console.log("OK – Miet- und Verkaufsprüfung nutzen die gesperrte DB-Transaktion")
