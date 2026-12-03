import assert from "node:assert/strict"
import { bufferedRentalPeriod, peakRentalQuantity, summarizeRentalReturns } from "../lib/rental-stock"
import { getFlexRentalWindow } from "../lib/konfigurator/logistics-timeline"

const day = (date: string) => new Date(date + "T12:00:00Z")
const bandA = { groupId: 7, batchId: 101, baseId: null }
const bandB = { groupId: 7, batchId: 102, baseId: null }
const controller = { groupId: null, batchId: null, baseId: 53 }
const rentalItems = [
  { ...bandA, itemId: 21, bookingId: 10, quantity: 40 },
  { ...bandB, itemId: 22, bookingId: 10, quantity: 60 },
  { ...controller, itemId: 23, bookingId: 10, quantity: 1 },
  { ...bandA, itemId: 25, bookingId: 11, quantity: 5 },
]
const firstReturn = {
  ...bandA, bookingId: 10, returnBookingId: 30, rentalItemId: 21, quantity: 20, damaged: 5,
  returnedAt: "2026-12-11T12:00:00.000Z",
}
const baseReturn = {
  ...controller, bookingId: 10, returnBookingId: 31, rentalItemId: 23, quantity: 0, damaged: 1,
  returnedAt: "2026-12-13T12:00:00.000Z",
}
const wrongCharge = { ...firstReturn, ...bandB, returnBookingId: 32 }
const wrongRental = { ...firstReturn, bookingId: 11, returnBookingId: 33 }
const unclearLegacy = { ...firstReturn, rentalItemId: null, returnBookingId: 34 }
const reviewed = summarizeRentalReturns(rentalItems, [firstReturn, baseReturn, wrongCharge, wrongRental, unclearLegacy])
const order = reviewed.get(10)!
assert.deepEqual(order.positions.map(({ open }) => open), [15, 60, 0])
assert.deepEqual(order.positions.map(({ damaged }) => damaged), [5, 0, 1])
assert.equal(order.unresolvedReturns, 2)
assert.equal(order.returnedAt, baseReturn.returnedAt)
assert.equal(reviewed.get(11)?.positions[0].open, 5)
assert.equal(reviewed.get(11)?.unresolvedReturns, 1)

const reliableLegacy = { ...firstReturn, bookingId: 11, rentalItemId: null, quantity: 3, damaged: 1 }
assert.equal(summarizeRentalReturns(rentalItems, [reliableLegacy]).get(11)?.positions[0].open, 1)
assert.equal(summarizeRentalReturns(rentalItems, [
  firstReturn,
  { ...firstReturn, quantity: 16, damaged: 0, returnBookingId: 35 },
]).get(10)?.positions[0].open, 15)

const from = day("2026-12-10")
const to = day("2026-12-11")
const buffer = { departureBufferDays: 6, returnBufferDays: 5 }
const expected = { from: day("2026-12-02"), to: day("2026-12-16") }
assert.deepEqual(bufferedRentalPeriod(from, to, buffer), expected)
assert.equal(bufferedRentalPeriod(to, from, buffer), null)
assert.equal(bufferedRentalPeriod(new Date("invalid"), to, buffer), null)
assert.equal(bufferedRentalPeriod(from, to, buffer, true, day("2026-12-17"))?.to.getUTCFullYear(), 9999)
assert.deepEqual(bufferedRentalPeriod(from, to, buffer, false, day("2026-12-17")), expected)
assert.deepEqual(bufferedRentalPeriod(from, to, { departureBufferDays: 0, returnBufferDays: 0 }), { from, to })

const event = day("2027-01-15")
const flex = getFlexRentalWindow({ von: "2027-01-15", lieferart: "flex" })!
const flexPeriod = bufferedRentalPeriod(event, event, buffer, false, day("2026-12-03"), flex)!
assert.equal(flexPeriod.from.getDate(), 6)
assert.equal(flexPeriod.to.getDate(), 27)
assert.equal(peakRentalQuantity([{ ...flexPeriod, quantity: 50 }], day("2027-01-27"), day("2027-01-27")), 50)
assert.equal(bufferedRentalPeriod(event, event, { departureBufferDays: 10, returnBufferDays: 15 }, false, day("2026-12-03"), flex)?.from.getDate(), 1)
assert.equal(getFlexRentalWindow({ von: "2027-01-15", lieferpaket: "eil", flexRueckgabe: true }), undefined)

const periods = [
  { from, to, quantity: 80 },
  { from: day("2026-12-12"), to: day("2026-12-13"), quantity: 80 },
]
assert.equal(peakRentalQuantity(periods, from, day("2026-12-13")), 80)
assert.equal(peakRentalQuantity([...periods, { from: to, to, quantity: 10 }], from, day("2026-12-13")), 90)
assert.equal(peakRentalQuantity(periods, day("2026-12-14"), day("2026-12-15")), 0)
console.log("OK – Rückgabe je Ausgabeposition, Altbestand, Überfälligkeit und reale Spitzenauslastung")
