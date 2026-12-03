import { addDays, addWorkdays } from '@/lib/utils/date'
import { resolveMieteBookingWindow } from '@/lib/utils/booking'

export type StockPosition = {
  groupId: number | null
  batchId: number | null
  baseId: number | null
}

type RentalItem = StockPosition & {
  itemId: number
  bookingId: number
  quantity: number
}

type ReturnItem = StockPosition & {
  bookingId: number
  returnBookingId: number
  rentalItemId: number | null
  quantity: number
  damaged: number
  returnedAt: string | null
}

export type RentalReturnPosition = RentalItem & {
  returned: number
  damaged: number
  open: number
}

export type RentalReturnProgress = {
  positions: RentalReturnPosition[]
  returnBookingIds: number[]
  returnedAt: string | null
  unresolvedReturns: number
}

type RentalPeriod = { from: Date; to: Date; quantity: number }
type BookingBuffer = { departureBufferDays: number; returnBufferDays: number }
export type RentalWindow = { from: Date; to: Date }

export function stockPositionKey({ groupId, batchId, baseId }: StockPosition) {
  return baseId == null ? `band:${groupId}:${batchId}` : `base:${baseId}`
}

export function summarizeRentalReturns(
  items: RentalItem[],
  returns: ReturnItem[],
): Map<number, RentalReturnProgress> {
  const summaries = new Map<number, RentalReturnProgress>()
  for (const item of items) {
    const summary = summaries.get(item.bookingId) ?? {
      positions: [], returnBookingIds: [], returnedAt: null, unresolvedReturns: 0,
    }
    summary.positions.push({ ...item, returned: 0, damaged: 0, open: item.quantity })
    summaries.set(item.bookingId, summary)
  }
  // An old dialog used the first charge for every line. A historical movement
  // can only be credited if there was exactly one original position for that
  // group/device and the stored charge agrees with it.
  const sorted = [...returns].sort((a, b) => Number(a.rentalItemId == null) - Number(b.rentalItemId == null))
  for (const movement of sorted) {
    const summary = summaries.get(movement.bookingId)
    if (!summary) continue
    if (!summary.returnBookingIds.includes(movement.returnBookingId)) summary.returnBookingIds.push(movement.returnBookingId)
    const candidates = summary.positions.filter((position) => {
      if (movement.rentalItemId != null) return position.itemId === movement.rentalItemId
      return movement.baseId == null
        ? position.baseId == null && movement.groupId === position.groupId
        : movement.baseId === position.baseId
    })
    const [position] = candidates
    const quantity = movement.quantity + movement.damaged
    if (quantity === 0) continue
    if (candidates.length !== 1 || stockPositionKey(position) !== stockPositionKey(movement) ||
      quantity > position.open || movement.quantity < 0 || movement.damaged < 0) {
      summary.unresolvedReturns++
      continue
    }
    position.open -= quantity
    position.returned += movement.quantity
    position.damaged += movement.damaged
    if (movement.returnedAt && (!summary.returnedAt || movement.returnedAt > summary.returnedAt)) {
      summary.returnedAt = movement.returnedAt
    }
  }
  return summaries
}

export function bufferedRentalPeriod(
  departure: Date,
  plannedReturn: Date | null,
  buffer: BookingBuffer,
  keepOverdueOpen = false,
  now = new Date(),
  minimum?: RentalWindow,
) {
  const window = resolveMieteBookingWindow({ datumAusgabe: departure, datumRueckgabeGeplant: plannedReturn })
  if (!window.ok) return null
  const bufferedFrom = addWorkdays(window.ausgabe, -buffer.departureBufferDays)
  const bufferedUntil = addDays(window.rueckgabe, buffer.returnBufferDays)
  const from = minimum && minimum.from < bufferedFrom ? minimum.from : bufferedFrom
  const until = minimum && minimum.to > bufferedUntil ? minimum.to : bufferedUntil
  const to = keepOverdueOpen && until < now ? new Date('9999-12-31T23:59:59Z') : until
  return { from, to }
}

export function peakRentalQuantity(periods: RentalPeriod[], from: Date, to: Date) {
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
