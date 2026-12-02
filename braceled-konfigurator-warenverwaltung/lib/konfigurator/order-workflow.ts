import { canRecordStaffOfferDecision } from "./angebot-annahme"
import { FULFILLMENT_STEPS } from "./fulfillment-status"
import type { FulfillmentStatus, QuoteRequest, VersandDienstleister } from "./types"

export const ORDER_STEPS = [
  ["anfrage", "Anfrage"],
  ["angebot", "Angebot"],
  ["annahme", "Annahme"],
  ["rechnung", "Rechnung"],
  ["geldeingang", "Geldeingang"],
  ["vorbereitung", "Vorbereitung"],
  ["packen", "Packen"],
  ["probedruck", "Probedruck"],
  ["druck", "Druck"],
  ["versand", "Versand"],
  ["rueckgabe", "Rückgabe"],
] as const

export type OrderStep = typeof ORDER_STEPS[number][0]
export type OrderStepStatus = "done" | "declined" | "ready" | "waiting" | "blocked" | "skipped"
export type OrderWorkflowState = Record<OrderStep, OrderStepStatus>

export type PrintProof = {
  id: string
  sentAt: string | null
  approvedAt: string | null
  comment: string | null
}

export type OrderOperations = {
  shippingCarrier: VersandDienstleister | null
  shippingTracking: string | null
  pickupDate: string | null
  shippingOrderedAt: string | null
  shippingMailSentAt: string | null
  printMailSentAt: string | null
  paymentMailSentAt: string | null
}

export function reachedStatus(current: FulfillmentStatus | null, target: FulfillmentStatus) {
  return current !== null && FULFILLMENT_STEPS.indexOf(current) >= FULFILLMENT_STEPS.indexOf(target)
}

export function orderHasReturn(config: QuoteRequest["config_json"]) {
  return config.modus === "miete" || config.station === "pro" ||
    (config.station === "eco" && config.stationModus === "miete")
}

export function orderNeedsProof(config: QuoteRequest["config_json"]) {
  return Boolean(config.druck)
}

export function getOrderWorkflow(
  quote: Omit<QuoteRequest, "public_token">,
  { allocationComplete, invoiceSent, proof, operations, offerSent, legacyPaymentMail, legacyPrintMail, legacyShippingMail }: {
    allocationComplete: boolean
    invoiceSent?: boolean
    proof?: PrintProof | null
    operations?: OrderOperations | null
    offerSent?: boolean
    legacyPaymentMail?: boolean
    legacyPrintMail?: boolean
    legacyShippingMail?: boolean
  },
): OrderWorkflowState {
  const submitted = Boolean(quote.submitted_at) || quote.status !== "draft"
  const closed = Boolean(quote.archived_at) || ["rejected", "expired", "cancelled"].includes(quote.status)
  const sent = Boolean(offerSent || quote.accepted_at || quote.paid_at)
  const accepted = Boolean(quote.accepted_at)
  const declined = quote.status === "cancelled" && Boolean(quote.approved_at && quote.rejection_reason) && !accepted
  const awaitsDecision = canRecordStaffOfferDecision(quote)
  const legacyWithoutAcceptance = !quote.offer_payment_mode && Boolean(quote.approved_at)
  const paid = quote.status === "paid"
  const needsInvoice = quote.offer_payment_mode === "manual"
  const needsProof = orderNeedsProof(quote.config_json)
  const reached = (status: FulfillmentStatus) => reachedStatus(quote.fulfillment_status, status)
  const prepared = reached("vorbereitet") && allocationComplete && Boolean(quote.packing_docs_printed_at)
  const packed = reached("verpackt")
  const printed = needsProof && reached("bedruckt")
  const handedOver = reached("versandt")
  const proofAlreadyPassed = needsProof && printed && !proof
  const result: OrderWorkflowState = {
    anfrage: submitted ? "done" : "ready",
    angebot: sent || awaitsDecision ? "done" : submitted ? "ready" : "blocked",
    annahme: accepted ? "done" : declined ? "declined" : awaitsDecision ? "waiting" : legacyWithoutAcceptance ? "skipped" : sent ? "waiting" : "blocked",
    rechnung: invoiceSent ? "done" : (sent || accepted) && !needsInvoice ? "skipped"
      : accepted || (paid && needsInvoice) ? "ready" : "blocked",
    geldeingang: paid ? (operations?.paymentMailSentAt || legacyPaymentMail ? "done" : "ready")
      : sent && (legacyWithoutAcceptance || accepted) && (!needsInvoice || invoiceSent) ? "ready" : "blocked",
    vorbereitung: prepared || packed ? "done" : paid ? "ready" : "blocked",
    packen: packed ? "done" : paid && prepared ? "ready" : "blocked",
    probedruck: !needsProof || proofAlreadyPassed ? "skipped" : proof?.approvedAt ? "done"
      : !packed ? "blocked" : proof?.sentAt && !proof.comment ? "waiting" : "ready",
    druck: !needsProof ? "skipped" : printed && (operations?.printMailSentAt || legacyPrintMail) ? "done"
      : printed || (packed && proof?.approvedAt) ? "ready" : "blocked",
    versand: handedOver && (operations?.shippingMailSentAt || legacyShippingMail) ? "done"
      : packed || operations?.shippingOrderedAt || reached("versand_beauftragt") ? "ready" : "blocked",
    rueckgabe: !orderHasReturn(quote.config_json) ? "skipped" : reached("zurueckgepackt") && quote.return_booking_id
      ? "done" : handedOver ? "ready" : "blocked",
  }
  if (closed) {
    for (const [step] of ORDER_STEPS) {
      if (result[step] === "ready" || result[step] === "waiting") result[step] = "blocked"
    }
  }
  return result
}
