import { daysUntilEvent } from "@/lib/konfigurator/availability-stress"
import { isFulfillmentComplete } from "@/lib/konfigurator/fulfillment-status"
import {
  VERSAND_WERKTAGE_EIL,
  VERSAND_WERKTAGE_STANDARD,
  getPlannedArrival,
  minWerktageForPaket,
  normalizeFlexRueckgabe,
  normalizeLieferpaket,
  werktageToCalendarDays,
} from "@/lib/konfigurator/lieferpaket"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { getFlexRentalWindow } from "@/lib/konfigurator/logistics-timeline"
import { addDays, addWorkdays, subtractWorkdays } from "@/lib/utils/date"

export type PackingDeliveryMode = "standard" | "flex" | "kurier"

export type FulfillmentTimingUrgency = "overdue" | "due_today" | "due_soon" | "ok" | "unknown"

export type FulfillmentTiming = {
  dueDate: Date | null
  daysUntilDue: number | null
  urgency: FulfillmentTimingUrgency
  label: string
  detail: string | null
}

type TimingQuote = Pick<QuoteRequest, "config_json" | "paid_at" | "submitted_at" | "fulfillment_status">

/** Akzeptiert ISO-Strings und Date-Objekte (Neon liefert timestamptz oft als Date). */
function parseDateOnly(iso: string | Date): Date {
  const raw =
    iso instanceof Date
      ? iso.toISOString()
      : typeof iso === "string"
        ? iso
        : String(iso)
  return new Date(`${raw.slice(0, 10)}T12:00:00`)
}

function addCalendarDays(date: Date, days: number): Date {
  return addDays(date, days)
}

/** Mindest-Werktage ab Zahlung/Anfrage, wenn kein Eventdatum gesetzt ist. */
function minWerktageForConfig(config: QuoteConfig): number {
  const paket = normalizeLieferpaket(config)
  const flexRueckgabe = normalizeFlexRueckgabe(config)
  return minWerktageForPaket(paket, flexRueckgabe)
}

export function isKurierfahrt(config: QuoteConfig): boolean {
  return normalizeLieferpaket(config) === "eil"
}

export function resolvePackingDeliveryMode(config: QuoteConfig): PackingDeliveryMode {
  if (isKurierfahrt(config)) return "kurier"
  if (normalizeFlexRueckgabe(config)) return "flex"
  return "standard"
}

function getEilDueDate(quote: TimingQuote): Date | null {
  const anchor = quote.paid_at || quote.submitted_at
  return anchor ? addCalendarDays(parseDateOnly(anchor), 2) : null
}

export function getFulfillmentDueDate(quote: TimingQuote): Date | null {
  const config = quote.config_json
  const fulfillmentStatus = quote.fulfillment_status

  if (config.von && fulfillmentStatus && ["versandt", "ruecksendung_angekommen"].includes(fulfillmentStatus)) {
    const eventEnd = config.bis || config.von
    const flexReturn = getFlexRentalWindow(config)?.to
    if (flexReturn) {
      flexReturn.setHours(12, 0, 0, 0)
      return flexReturn
    }
    return addCalendarDays(parseDateOnly(eventEnd), werktageToCalendarDays(3))
  }

  if (isKurierfahrt(config)) return getEilDueDate(quote)

  return getAnlieferungDeadlineForPacking(quote)
}

export function getFulfillmentTiming(quote: TimingQuote, from = new Date()): FulfillmentTiming {
  const dueDate = getFulfillmentDueDate(quote)
  if (!dueDate) {
    return {
      dueDate: null,
      daysUntilDue: null,
      urgency: "unknown",
      label: "Kein Termin",
      detail: null,
    }
  }

  const fromNorm = parseDateOnly(from.toISOString())
  const daysUntilDue = Math.ceil((dueDate.getTime() - fromNorm.getTime()) / (1000 * 60 * 60 * 24))

  let urgency: FulfillmentTimingUrgency
  let label: string

  if (daysUntilDue < 0) {
    urgency = "overdue"
    const overdueDays = Math.abs(daysUntilDue)
    label =
      overdueDays === 1
        ? "Überfällig seit 1 Tag"
        : `Überfällig seit ${overdueDays} Tagen`
  } else if (daysUntilDue === 0) {
    urgency = "due_today"
    label = "Heute fällig"
  } else if (daysUntilDue <= 3) {
    urgency = "due_soon"
    label = daysUntilDue === 1 ? "Fällig morgen" : `Fällig in ${daysUntilDue} Tagen`
  } else {
    urgency = "ok"
    label = `Fällig in ${daysUntilDue} Tagen`
  }

  const config = quote.config_json
  const paket = normalizeLieferpaket(config)
  let detail: string | null = null

  if (config.von) {
    const eventLabel = new Intl.DateTimeFormat("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(parseDateOnly(config.von))

    if (quote.fulfillment_status && ["versandt", "ruecksendung_angekommen"].includes(quote.fulfillment_status)) {
      detail = `Rücksendung bis ${formatDeDate(dueDate)} (Eventende ${eventLabel})`
    } else if (paket === "eil") {
      detail = `Eilauftrag · Event ${eventLabel}`
    } else {
      detail = `Anlieferung bis ${formatDeDate(dueDate)} (Event ${eventLabel})`
    }
  } else {
    detail = `Zieltermin ${formatDeDate(dueDate)}`
  }

  return { dueDate, daysUntilDue, urgency, label, detail }
}

function formatDeDate(date: Date): string {
  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date)
}

/** Spätestes Anlieferdatum beim Kunden, gerechnet in Werktagen vor dem Event. */
export function getAnlieferungDeadlineForPacking(quote: TimingQuote): Date | null {
  const config = quote.config_json
  const paket = normalizeLieferpaket(config)

  if (config.von) {
    return getPlannedArrival(parseDateOnly(config.von), paket, normalizeFlexRueckgabe(config))
  }

  if (paket === "eil") return getEilDueDate(quote)

  const anchorIso = quote.paid_at || quote.submitted_at
  if (!anchorIso) return null

  return addWorkdays(parseDateOnly(anchorIso), minWerktageForConfig(config))
}

/** Spätestes Versanddatum aus dem Lager (Werktage Transit vor Anlieferung). */
export function getVersandDeadlineForPacking(quote: TimingQuote): Date | null {
  const anlieferung = getAnlieferungDeadlineForPacking(quote)
  if (!anlieferung) return null

  const mode = resolvePackingDeliveryMode(quote.config_json)
  return subtractWorkdays(anlieferung, mode === "kurier" ? VERSAND_WERKTAGE_EIL : VERSAND_WERKTAGE_STANDARD)
}

export function formatPackingDeadline(date: Date | null): string | null {
  return date ? formatDeDate(date) : null
}

export function isFulfillmentWorkOpen(
  quote: Pick<QuoteRequest, "status" | "fulfillment_status" | "config_json">,
): boolean {
  if (quote.status !== "paid") return false
  const hasDruck = Boolean(quote.config_json.druck)
  return !isFulfillmentComplete(quote.fulfillment_status, hasDruck)
}

export function compareFulfillmentUrgency(
  a: TimingQuote,
  b: TimingQuote,
  from = new Date(),
): number {
  const timingA = getFulfillmentTiming(a, from)
  const timingB = getFulfillmentTiming(b, from)

  const daysA = timingA.daysUntilDue ?? Number.POSITIVE_INFINITY
  const daysB = timingB.daysUntilDue ?? Number.POSITIVE_INFINITY
  if (daysA !== daysB) return daysA - daysB

  const eventA = a.config_json.von ? daysUntilEvent(a.config_json.von, from) : Number.POSITIVE_INFINITY
  const eventB = b.config_json.von ? daysUntilEvent(b.config_json.von, from) : Number.POSITIVE_INFINITY
  if (eventA !== eventB) return eventA - eventB

  const paidA = a.paid_at ? new Date(a.paid_at).getTime() : Number.POSITIVE_INFINITY
  const paidB = b.paid_at ? new Date(b.paid_at).getTime() : Number.POSITIVE_INFINITY
  return paidA - paidB
}
