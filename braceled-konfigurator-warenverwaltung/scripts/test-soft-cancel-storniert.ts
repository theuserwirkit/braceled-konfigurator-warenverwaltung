import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const quoteBooking = read("../lib/actions/quote-booking-internal.ts")
const release = quoteBooking.slice(quoteBooking.indexOf("export async function releaseQuoteBooking"), quoteBooking.indexOf("export async function finalizeQuoteBookingOnPayment"))
assert.match(release, /UPDATE\s+bookings\s+SET\s+status\s*=\s*['"]STORNIERT['"]/i)
assert.doesNotMatch(release, /DELETE\s+FROM\s+bookings/i)

const stock = read("../lib/actions/rental-stock-internal.ts")
const rentals = stock.slice(stock.indexOf("async function readRentals"), stock.indexOf("async function summarizeRows"))
const returns = stock.slice(stock.indexOf("async function summarizeRows"), stock.indexOf("export async function readRentalReturnProgress"))
const balances = stock.slice(stock.indexOf("export async function readRentalAvailability"))
for (const query of [rentals, returns, balances]) assert.match(query, /b\.status IS DISTINCT FROM 'STORNIERT'/)
const ledger = read("../lib/actions/band-lots-internal.ts")
assert.match(ledger, /b\.status IS DISTINCT FROM 'STORNIERT'/)
const calendar = read("../lib/actions/bookings.ts").split("export async function getCalendarData")[1]
assert.match(calendar, /b\.status IS DISTINCT FROM 'STORNIERT'/)
assert.match(calendar, /readRentalReturnProgress/)
console.log("OK – Stornierte Miet-, Rückgabe- und Bestandsbuchungen zählen nicht zum Bestand")
