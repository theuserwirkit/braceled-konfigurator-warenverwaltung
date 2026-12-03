"use server"

import { requireRole } from "@/lib/auth"
import { isAcceptedGrossCents, type StaffOfferAcceptance } from "@/lib/konfigurator/offer-acceptance-price"
import { recordStaffOfferAcceptance, recordStaffOfferDecline } from "@/lib/quotes-internal"

type Decision = ({ kind: "accept" } & StaffOfferAcceptance) | { kind: "decline"; reason: string }

export async function saveOfferDecision(quoteId: number, decision: Decision) {
  await requireRole(["ADMIN"])
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0) return { success: false, error: "Ungültiger Auftrag." }
  if (decision?.kind === "accept" && isAcceptedGrossCents(decision.grossCents)) {
    return recordStaffOfferAcceptance(quoteId, decision)
  }
  if (decision?.kind === "decline" && typeof decision.reason === "string") {
    const reason = decision.reason.trim()
    if (reason && reason.length <= 1000) return recordStaffOfferDecline(quoteId, reason)
    return { success: false, error: "Bitte gib einen Absagegrund an." }
  }
  return { success: false, error: "Bitte prüfe den Gesamtpreis." }
}
