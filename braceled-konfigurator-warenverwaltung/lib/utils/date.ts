import { format, parseISO, isBefore } from "date-fns"
import { de } from "date-fns/locale"

const berlinDateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** Kalenderdatum in Europe/Berlin. Reine Datumsstrings bleiben erhalten. */
export function toBerlinDate(value: string | Date): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  return berlinDateFormat.format(typeof value === "string" ? new Date(value) : value)
}

/** Neon/pg liefert timestamptz oft als Date – Client-Props erwarten ISO-Strings. */
export function asIsoString(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value === "string") return value
  return String(value)
}

export function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "-"
  const dateObj = typeof date === "string" ? parseISO(date) : date
  if (Number.isNaN(dateObj.getTime())) return "–"
  return format(dateObj, "dd.MM.yyyy", { locale: de })
}

export function formatDateTime(date: Date | string | null | undefined): string {
  if (!date) return "-"
  const dateObj = typeof date === "string" ? parseISO(date) : date
  if (Number.isNaN(dateObj.getTime())) return "–"
  return format(dateObj, "dd.MM.yyyy HH:mm", { locale: de })
}

export function isOverdue(plannedReturnDate: Date | string | null | undefined): boolean {
  if (!plannedReturnDate) return false
  const dateObj = typeof plannedReturnDate === "string" ? parseISO(plannedReturnDate) : plannedReturnDate
  return isBefore(dateObj, new Date())
}

// Shared helpers for workday/day arithmetic (used by calendar, availability, etc.)
export function addWorkdays(date: Date, days: number): Date {
  const d = new Date(date)
  let remaining = Math.abs(days)
  const dir = days >= 0 ? 1 : -1
  while (remaining > 0) {
    d.setDate(d.getDate() + dir)
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) remaining--
  }
  return d
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

export function subtractWorkdays(date: Date, workdays: number): Date {
  if (workdays <= 0) return new Date(date)
  return addWorkdays(date, -workdays)
}

export function rangesOverlap(a1: Date, a2: Date, b1: Date, b2: Date): boolean {
  return a1.getTime() <= b2.getTime() && a2.getTime() >= b1.getTime()
}

/** Werktage streng nach `from` bis einschließlich `to` (Mo–Fr). Wochenenden zählen nicht. */
export function workdaysUntil(from: Date, to: Date): number {
  const start = new Date(from)
  start.setHours(12, 0, 0, 0)
  const end = new Date(to)
  end.setHours(12, 0, 0, 0)
  if (end.getTime() < start.getTime()) {
    return -workdaysUntil(end, start)
  }
  let count = 0
  const d = new Date(start)
  while (d.getTime() < end.getTime()) {
    d.setDate(d.getDate() + 1)
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}
