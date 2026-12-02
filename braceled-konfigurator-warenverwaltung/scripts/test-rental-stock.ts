import assert from "node:assert/strict"
import { bufferedRentalPeriod, peakRentalQuantity, summarizeRentalReturns } from "../lib/rental-stock"

const band = { groupId: 7, batchId: 10, baseId: null }
const secondBatch = { ...band, batchId: 11 }
const base = { groupId: null, batchId: null, baseId: 5 }
const rented = [
  { ...band, bookingId: 1, quantity: 120 },
  { ...band, bookingId: 1, quantity: 80 },
  { ...secondBatch, bookingId: 1, quantity: 100 },
  { ...base, bookingId: 1, quantity: 1 },
]
const firstReturn = {
  ...band, bookingId: 1, quantity: 190, damaged: 10, returnBookingId: 4, returnedAt: "2027-01-20T12:00:00Z",
}
const partial = summarizeRentalReturns(rented, [firstReturn]).get(1)!
assert.deepEqual(partial.positions.map(({ open }) => open), [0, 100, 1])
assert.equal(partial.positions[0].returned, 190)
assert.equal(partial.positions[0].damaged, 10)
assert.deepEqual(partial.returnBookingIds, [4])
const closed = summarizeRentalReturns(rented, [firstReturn,
  { ...secondBatch, bookingId: 1, quantity: 100, returnBookingId: 5, returnedAt: "2027-01-21T12:00:00Z" },
  { ...base, bookingId: 1, quantity: 1, returnBookingId: 5, returnedAt: "2027-01-21T12:00:00Z" },
]).get(1)!
assert.ok(closed.positions.every(({ open }) => open === 0))
assert.deepEqual(closed.returnBookingIds, [5, 4])
assert.equal(closed.returnedAt, "2027-01-21T12:00:00Z")

const day = (value: string) => new Date(`${value}T12:00:00Z`)
const from = day("2027-01-10"), to = day("2027-01-22")
const first = { from, to: day("2027-01-13"), quantity: 40 }
const second = { from: day("2027-01-15"), to, quantity: 40 }
assert.equal(peakRentalQuantity([first, second], from, to), 40)
assert.equal(peakRentalQuantity([first, { ...second, from: first.to }], from, to), 80)
const buffer = { departureBufferDays: 2, returnBufferDays: 3 }
const regular = bufferedRentalPeriod(day("2027-01-11"), day("2027-01-12"), buffer)!
assert.equal(regular.from.toISOString(), day("2027-01-07").toISOString())
assert.equal(regular.to.toISOString(), day("2027-01-15").toISOString())
const overdue = bufferedRentalPeriod(day("2027-01-11"), day("2027-01-12"), buffer, true, day("2027-01-16"))!
assert.ok(overdue.to >= day("2027-01-22"))
console.log("OK – Teilrückgaben je Charge und Basis, Spitzenbelegung und Puffer")
