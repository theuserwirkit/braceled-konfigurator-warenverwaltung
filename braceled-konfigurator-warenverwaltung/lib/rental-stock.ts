import { addDays, addWorkdays } from '@/lib/utils/date'
import { resolveMieteBookingWindow } from '@/lib/utils/booking'

export type RentalStockPosition = {
  groupId: number | null
  batchId: number | null
  baseId: number | null
}

export type RentalStockMovement = RentalStockPosition & {
  bookingId: number
  quantity: number
  damaged?: number
}

export type RentalReturnMovement = RentalStockMovement & {
  returnBookingId: number
  returnedAt: string | null
}

export type RentalReturnPosition = RentalStockPosition & {
  rented: number
  returned: number
  damaged: number
  open: number
}

export type RentalReturnProgress = {
  positions: RentalReturnPosition[]
  returnBookingIds: number[]
  returnedAt: string | null
}

type RentalPeriod = { from: Date; to: Date; quantity: number }
type BookingBuffer = { departureBufferDays: number; returnBufferDays: number }

export function rentalStockKey(position: RentalStockPosition) {
  return position.baseId == null
    ? `band:${position.groupId}:${position.batchId}`
    : `base:${position.baseId}`
}

export function summarizeRentalReturns(
  rentalItems: RentalStockMovement[],
  returns: RentalReturnMovement[],
): Map<number, RentalReturnProgress> {
  const rentals = new Map<number, RentalReturnProgress>()
  const positionsByRental = new Map<number, Map<string, RentalReturnPosition>>()
  for (const { bookingId, quantity, groupId, batchId, baseId } of rentalItems) {
    if (!rentals.has(bookingId)) {
      rentals.set(bookingId, { positions: [], returnBookingIds: [], returnedAt: null })
      positionsByRental.set(bookingId, new Map())
    }
    const positions = positionsByRental.get(bookingId)!
    const key = rentalStockKey({ groupId, batchId, baseId })
    const position = positions.get(key)
    if (position) {
      position.rented += quantity
      position.open += quantity
    } else {
      positions.set(key, { groupId, batchId, baseId, rented: quantity, returned: 0, damaged: 0, open: quantity })
    }
  }
  const returnIdsByRental = new Map<number, Set<number>>()
  for (const movement of returns) {
    const progress = rentals.get(movement.bookingId)
    const position = positionsByRental.get(movement.bookingId)?.get(rentalStockKey(movement))
    if (!progress || !position) continue
    if (!returnIdsByRental.has(movement.bookingId)) returnIdsByRental.set(movement.bookingId, new Set())
    returnIdsByRental.get(movement.bookingId)!.add(movement.returnBookingId)
    position.returned += movement.quantity
    position.damaged += movement.damaged ?? 0
    position.open = Math.max(0, position.rented - position.returned - position.damaged)
    if (movement.returnedAt && (!progress.returnedAt || movement.returnedAt > progress.returnedAt)) {
      progress.returnedAt = movement.returnedAt
    }
  }
  for (const [bookingId, progress] of rentals) {
    progress.positions = [...positionsByRental.get(bookingId)!.values()]
    progress.returnBookingIds = Array.from(returnIdsByRental.get(bookingId) ?? []).sort((a, b) => b - a)
  }
  return rentals
}

export function bufferedRentalPeriod(
  departure: Date,
  plannedReturn: Date | null,
  buffer: BookingBuffer,
  keepOverdueOpen = false,
  today = new Date(),
) {
  const window = resolveMieteBookingWindow({ datumAusgabe: departure, datumRueckgabeGeplant: plannedReturn })
  if (!window.ok || !Number.isFinite(window.ausgabe.getTime()) || !Number.isFinite(window.rueckgabe.getTime()) || window.rueckgabe < window.ausgabe) return null
  const from = addWorkdays(window.ausgabe, -buffer.departureBufferDays)
  const until = addDays(window.rueckgabe, buffer.returnBufferDays)
  const to = keepOverdueOpen && until < today ? new Date("9999-12-31T12:00:00Z") : until
  return { from, to }
}

/** Intervals include both boundary days. Arrivals on the last occupied day share that day's stock. */
export function peakRentalQuantity(periods: RentalPeriod[], from: Date, to: Date): number {
  const events: Array<{ time: number; delta: number }> = []
  for (const period of periods) {
    if (period.quantity <= 0 || period.to < from || period.from > to) continue
    events.push({ time: Math.max(period.from.getTime(), from.getTime()), delta: period.quantity })
    events.push({ time: Math.min(period.to.getTime(), to.getTime()), delta: -period.quantity })
  }
  events.sort((a, b) => a.time - b.time || b.delta - a.delta)
  let occupied = 0
  let peak = 0
  for (const event of events) {
    occupied += event.delta
    peak = Math.max(peak, occupied)
  }
  return peak
}
