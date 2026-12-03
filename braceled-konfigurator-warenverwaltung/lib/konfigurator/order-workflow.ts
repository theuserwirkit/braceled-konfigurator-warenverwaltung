import { canRecordStaffOfferDecision, isOfferExpired } from "./angebot-annahme"
import { FULFILLMENT_STEPS } from "./fulfillment-status"
import { warehouseStationMode } from "./warehouse-material"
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
export const PACKING_PRINT_SKIPPED_NOTE = "Auftrag mit digitaler Packliste ohne Ausdruck gepackt."

export function getOrderNextStep(state: OrderWorkflowState, paymentBlocked = false) {
  if (paymentBlocked && state.geldeingang === "ready") {
    return { step: "geldeingang" as const, label: "Bezahlt · Lager klären", status: state.geldeingang }
  }
  const next = ORDER_STEPS.find(([step]) => state[step] === "ready" || state[step] === "waiting")
  return next ? { step: next[0], label: next[1], status: state[next[0]] } : null
}

export function getOrderReturnOpenQuantity(progress: { positions: { open: number }[]; unresolvedReturns?: number } | null) {
  return progress?.positions.length && !progress.unresolvedReturns
    ? progress.positions.reduce((total, position) => total + position.open, 0)
    : null
}

export type PrintProofFeedback = {
  id: string
  action: "comment" | "approve" | "reject"
  message: string | null
  createdAt: string
}

export type PrintProof = {
  id: string
  sentAt: string | null
  approvedAt: string | null
  comment: string | null
  publishedAt?: string | null
  rejectedAt?: string | null
  version?: number
  feedback?: PrintProofFeedback[]
}

export type OrderOperations = {
  shippingCarrier: VersandDienstleister | null
  shippingTracking: string | null
  pickupDate: string | null
  shippingOrderedAt: string | null
  shippingMailSentAt: string | null
  printMailSentAt: string | null
  paymentMailSentAt: string | null
  packingChecks?: Record<string, true>
}

export function reachedStatus(current: FulfillmentStatus | null, target: FulfillmentStatus) {
  return current !== null && FULFILLMENT_STEPS.indexOf(current) >= FULFILLMENT_STEPS.indexOf(target)
}

export function orderHasReturn(config: QuoteRequest["config_json"]) {
  const station = config.station?.toLowerCase()
  return config.modus === "miete" || Boolean(station && station !== "keine" && warehouseStationMode(config) === "miete")
}

export function orderNeedsProof(config: QuoteRequest["config_json"], printRequiredAt?: string | null) {
  return Boolean(printRequiredAt || config.druck || (config.produkt === "textilband" && config.druckTextilband))
}

export function canActivateOrderPrint(quote: Pick<QuoteRequest, "config_json" | "status" | "archived_at" | "expires_at" | "fulfillment_status" | "print_required_at">) {
  return !quote.archived_at && ["approved", "payment_pending", "paid"].includes(quote.status) &&
    (quote.status !== "approved" || !isOfferExpired(quote)) &&
    !reachedStatus(quote.fulfillment_status, "bedruckt") && !orderNeedsProof(quote.config_json, quote.print_required_at)
}

export function canPrepareOrderShipping(quote: Pick<QuoteRequest, "status" | "archived_at" | "fulfillment_status">) {
  return !quote.archived_at && ["approved", "payment_pending", "paid"].includes(quote.status) &&
    !reachedStatus(quote.fulfillment_status, "versand_beauftragt")
}

export function getOrderReopenTarget(status: FulfillmentStatus | null) {
  if (status === "vorbereitet") return "angenommen"
  if (status === "verpackt") return "vorbereitet"
  return null
}

export function getOrderWorkflow(
  quote: Omit<QuoteRequest, "public_token">,
  { allocationComplete, invoiceSent, proof, operations, offerSent, legacyPaymentMail, legacyPrintMail, legacyShippingMail, returnOpenQuantity }: {
    allocationComplete: boolean
    invoiceSent?: boolean
    proof?: PrintProof | null
    operations?: OrderOperations | null
    offerSent?: boolean
    legacyPaymentMail?: boolean
    legacyPrintMail?: boolean
    legacyShippingMail?: boolean
    returnOpenQuantity?: number | null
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
  const paymentReceived = Boolean(quote.payment_received_at)
  const needsInvoice = quote.offer_payment_mode === "manual"
  const needsStripeInvoice = quote.stripe_uses_sevdesk_invoice === true
  const needsProof = orderNeedsProof(quote.config_json, quote.print_required_at)
  const reached = (status: FulfillmentStatus) => reachedStatus(quote.fulfillment_status, status)
  const prepared = reached("vorbereitet") && allocationComplete
  const packed = reached("verpackt")
  const printed = needsProof && reached("bedruckt")
  const handedOver = reached("versandt")
  const proofAlreadyPassed = needsProof && printed && !proof
  const result: OrderWorkflowState = {
    anfrage: submitted ? "done" : "ready",
    angebot: sent || awaitsDecision ? "done" : submitted ? "ready" : "blocked",
    annahme: accepted ? "done" : declined ? "declined" : awaitsDecision ? "waiting" : legacyWithoutAcceptance ? "skipped" : sent ? "waiting" : "blocked",
    rechnung: invoiceSent ? "done" : needsStripeInvoice && !needsInvoice ? (paymentReceived ? "ready" : "blocked")
      : (sent || accepted) && !needsInvoice ? "skipped" : accepted || (paid && needsInvoice) ? "ready" : "blocked",
    geldeingang: paid ? (operations?.paymentMailSentAt || legacyPaymentMail ? "done" : "ready")
      : paymentReceived || (sent && (legacyWithoutAcceptance || accepted) && (!needsInvoice || invoiceSent)) ? "ready" : "blocked",
    vorbereitung: prepared || packed ? "done" : paid ? "ready" : "blocked",
    packen: packed ? "done" : paid && prepared ? "ready" : "blocked",
    probedruck: !needsProof || proofAlreadyPassed ? "skipped" : proof?.approvedAt ? "done"
      : !packed ? "blocked" : (proof?.sentAt || proof?.publishedAt) && !proof.comment && !proof.rejectedAt ? "waiting" : "ready",
    druck: !needsProof ? "skipped" : printed && (operations?.printMailSentAt || legacyPrintMail) ? "done"
      : printed || (packed && proof?.approvedAt) ? "ready" : "blocked",
    versand: handedOver && (operations?.shippingMailSentAt || legacyShippingMail) ? "done"
      : packed || operations?.shippingOrderedAt || reached("versand_beauftragt") ? "ready" : "blocked",
    rueckgabe: !orderHasReturn(quote.config_json) ? "skipped" : reached("zurueckgepackt") &&
      (returnOpenQuantity === undefined ? Boolean(quote.return_booking_id) : returnOpenQuantity === 0)
      ? "done" : handedOver ? "ready" : "blocked",
  }
  if (closed) {
    for (const [step] of ORDER_STEPS) {
      if (result[step] === "ready" || result[step] === "waiting") result[step] = "blocked"
    }
  }
  return result
}
