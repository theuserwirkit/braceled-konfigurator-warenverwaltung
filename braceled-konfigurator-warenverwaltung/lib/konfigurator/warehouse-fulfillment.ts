import type { FulfillmentStatus } from "@/lib/konfigurator/types"

export function fulfillmentStepRequiresFullAllocation(step: FulfillmentStatus) {
  return step === "verpackt" || step === "bedruckt" ||
    step === "versand_beauftragt" || step === "versandt"
}

export function getWarehouseStepBlockMessage(
  step: FulfillmentStatus | null,
  state: { hasBooking: boolean; bandComplete: boolean; baseComplete: boolean },
): string | null {
  if (step === "vorbereitet" && !state.hasBooking) {
    return "Bitte zuerst Reservierung/Buchung anlegen (Zahlung oder Miet-Hold)."
  }
  if (step && fulfillmentStepRequiresFullAllocation(step)) {
    if (!state.baseComplete) return "Bitte zuerst Basis-Station im Lager-Panel zuweisen."
    if (!state.bandComplete) return "Bitte zuerst Leuchtgruppe und Charge im Lager-Panel zuweisen."
  }
  return null
}
