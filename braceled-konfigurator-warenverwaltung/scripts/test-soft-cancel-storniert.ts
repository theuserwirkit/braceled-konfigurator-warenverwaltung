import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
function src(rel: string) {
  return readFileSync(join(root, rel), "utf8")
}
function assert(c: unknown, m: string) {
  if (!c) throw new Error(m)
}

const quoteBooking = src("lib/actions/quote-booking-internal.ts")
const bookings = src("lib/actions/bookings.ts")
const types = src("lib/types.ts")

// releaseQuoteBooking: Soft-Cancel via UPDATE STORNIERT, nicht hartes DELETE
const releaseFn = quoteBooking.match(
  /export async function releaseQuoteBooking[\s\S]*?(?=\nexport async function |\n$)/,
)?.[0]
assert(releaseFn, "releaseQuoteBooking muss existieren")
assert(
  /UPDATE\s+bookings\s+SET\s+status\s*=\s*['"]STORNIERT['"]/i.test(releaseFn!),
  "releaseQuoteBooking muss bookings.status auf STORNIERT setzen (UPDATE)",
)
assert(
  !/DELETE\s+FROM\s+bookings/i.test(releaseFn!),
  "releaseQuoteBooking darf bookings nicht per DELETE entfernen (Soft-Cancel)",
)
assert(
  /revalidateBookingPaths\s*\(/.test(releaseFn!),
  "releaseQuoteBooking muss revalidateBookingPaths behalten",
)

// Alle Kalenderpfade schließen stornierte Ausgaben, Rückgaben und Bestandsbuchungen aus.
const rentalStock = src("lib/actions/rental-stock-internal.ts")
const bandStock = src("lib/actions/band-stock-internal.ts")
const ignoreCancelled = /status\s+IS\s+DISTINCT\s+FROM\s+['"]STORNIERT['"]/i
const rentalItems = rentalStock.match(/async function readRentalItems[\s\S]*?(?=\nasync function readReturnItems)/)?.[0]
const returnItems = rentalStock.match(/async function readReturnItems[\s\S]*?(?=\nexport async function readRentalReturnProgress)/)?.[0]
const baseBalance = rentalStock.match(/SUM\(CASE WHEN b.booking_type = 'ZUGANG'[\s\S]*?GROUP BY bi.group_id, bi.batch_id, bi.base_id/)?.[0]
assert(rentalItems && ignoreCancelled.test(rentalItems), "Stornierte Mietausgaben müssen aus dem Kalenderbestand entfallen")
assert(returnItems && ignoreCancelled.test(returnItems), "Stornierte Rückgaben dürfen keinen Bestand freigeben")
assert(baseBalance && ignoreCancelled.test(baseBalance), "Stornierte Basis-Bestandsbewegungen müssen entfallen")
assert(ignoreCancelled.test(bandStock), "Stornierte Band-Bestandsbewegungen müssen entfallen")

const calendarFn = bookings.match(/export async function getCalendarData[\s\S]*?(?=\nexport async function )/)?.[0]
assert(calendarFn && ignoreCancelled.test(calendarFn), "Kalender muss stornierte Mietbuchungen ausblenden")
assert(/const bandStock = await sql`[\s\S]*?status\s+IS\s+DISTINCT\s+FROM\s+['"]STORNIERT['"]/i.test(calendarFn!),
  "Kalender muss stornierte Band-Bestandsbewegungen ausschließen")
assert(/const baseStock = await readRentalAvailability/.test(calendarFn!),
  "Kalender muss für Basisbestand den gemeinsamen Bestandsleser nutzen")

// BookingStatus umfasst STORNIERT
assert(
  /export type BookingStatus\s*=\s*"[^"]+"\s*\|\s*"[^"]+"\s*\|\s*"STORNIERT"/.test(types) ||
    /export type BookingStatus\s*=[\s\S]*?STORNIERT/.test(types),
  'BookingStatus muss "STORNIERT" enthalten',
)

// getRentedItemsByGroupInternal: Soft-Cancels zählen nicht als vermietet
const rentedFn = bookings.match(
  /export async function getRentedItemsByGroupInternal[\s\S]*?(?=\nexport async function |\n$)/,
)?.[0]
assert(rentedFn, "getRentedItemsByGroupInternal muss existieren")
assert(
  /status\s+IS\s+DISTINCT\s+FROM\s+['"]STORNIERT['"]/i.test(rentedFn!),
  "getRentedItemsByGroupInternal muss STORNIERT-Buchungen ausschließen",
)

console.log("OK – Soft-Cancel STORNIERT contracts")
