import type { FulfillmentStatus } from "@/lib/konfigurator/types"

export const FULFILLMENT_STATUS_LABELS: Record<FulfillmentStatus, string> = {
  angenommen: "Angenommen",
  vorbereitet: "Vorbereitet",
  verpackt: "Zusammengepackt",
  bedruckt: "Bedruckt",
  versand_beauftragt: "Versand beauftragt",
  versandt: "Versandt",
  ruecksendung_angekommen: "Rücksendung angekommen",
  zurueckgepackt: "Zurückgepackt",
}

/** Mit Druck: erst zusammengepackt, dann bedrucken. */
export const FULFILLMENT_STEPS: FulfillmentStatus[] = [
  "angenommen",
  "vorbereitet",
  "verpackt",
  "bedruckt",
  "versand_beauftragt",
  "versandt",
  "ruecksendung_angekommen",
  "zurueckgepackt",
]

export function fulfillmentTemplateKey(status: FulfillmentStatus): string {
  return `fulfillment_${status}`
}

export function getActiveFulfillmentSteps(hasDruck: boolean): FulfillmentStatus[] {
  if (hasDruck) return [...FULFILLMENT_STEPS]
  return FULFILLMENT_STEPS.filter((s) => s !== "bedruckt")
}

export function getNextFulfillmentStep(
  current: FulfillmentStatus | null | undefined,
  hasDruck: boolean,
  returnRequired = true,
): FulfillmentStatus | null {
  const steps = getActiveFulfillmentSteps(hasDruck)
  if (!current) return steps[0] ?? null
  const idx = steps.indexOf(current)
  if (idx < 0 || idx >= steps.length - 1) return null
  const next = steps[idx + 1]
  if (!returnRequired && (next === "ruecksendung_angekommen" || next === "zurueckgepackt")) return null
  return next
}

export function isFulfillmentComplete(
  current: FulfillmentStatus | null | undefined,
  hasDruck: boolean,
): boolean {
  const steps = getActiveFulfillmentSteps(hasDruck)
  if (!current) return false
  return current === steps[steps.length - 1]
}

/** Ab „versandt“ (oder mitten in der Rücksendung) ohne Rücksendung abschließbar. */
export function canCompleteWithoutReturn(
  current: FulfillmentStatus | null | undefined,
): boolean {
  return current === "versandt" || current === "ruecksendung_angekommen"
}
