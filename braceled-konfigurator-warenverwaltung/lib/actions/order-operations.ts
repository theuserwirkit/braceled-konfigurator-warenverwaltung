"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth"
import { withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getOrderOperations, getPrintProof } from "@/lib/konfigurator/order-operations"
import { sendTemplatedEmail } from "@/lib/konfigurator/email"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { orderEmailMessageSchema, type EmailRecipients, type OrderEmailMessage } from "@/lib/konfigurator/order-email"
import { canActivateOrderPrint, canPrepareOrderShipping, orderHasReturn, orderNeedsProof, reachedStatus } from "@/lib/konfigurator/order-workflow"
import { isVersandDienstleister } from "@/lib/konfigurator/versand-dienstleister"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import type { QuoteRequest } from "@/lib/konfigurator/types"

type OperationMail = "proof_mail" | "print_mail" | "shipping_mail" | "payment_mail"
type ShippingData = { carrier: string; tracking: string; pickupDate: string }
type OperationAction =
  | ({ kind: "shipping" } & ShippingData)
  | ({ kind: "shipping_prepare" } & ShippingData)
  | { kind: "handover" }
  | { kind: "activate_print" }
  | { kind: OperationMail; message: OrderEmailMessage; reviewedRecipients: EmailRecipients; proofId?: string }

const MAIL_COLUMNS = {
  print_mail: "print_mail_sent_at",
  shipping_mail: "shipping_mail_sent_at",
  payment_mail: "payment_mail_sent_at",
} as const

function proofLink(quote: QuoteRequest) {
  return `${getAppBaseUrl()}/angebot/${quote.public_token}#probedruck`
}

export async function previewOrderProofMail(quoteId: number, proofId: string): Promise<OrderEmailMessage | null> {
  await requireRole(["ADMIN"])
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote || quote.status !== "paid" || quote.archived_at || !orderNeedsProof(quote.config_json, quote.print_required_at) || !quote.lead_email ||
      !reachedStatus(quote.fulfillment_status, "verpackt") || reachedStatus(quote.fulfillment_status, "bedruckt")) return null
  const proof = await getPrintProof(quoteId)
  if (!proof || proof.id !== proofId || proof.sentAt || proof.approvedAt || proof.rejectedAt) return null
  const number = formatAuftragsNr(quote)
  const name = quote.config_json.kontaktName?.trim()
  return {
    subject: `Bitte prüfe deinen Probedruck · Auftrag ${number}`,
    body: `Hallo${name ? ` ${name}` : ""},\n\nim Anhang findest du das Foto des Probedrucks für deinen Auftrag ${number}. Bitte prüfe das Motiv, seine Position und die Lesbarkeit auf dem Armband.\n\nÖffne den Probedruck in deiner Auftragsübersicht. Dort kannst du das Foto freigeben oder uns mitteilen, was wir ändern sollen.\n${proofLink(quote)}\n\nSobald deine Freigabe vorliegt, starten wir den Seriendruck.`,
  }
}

export async function saveOrderPackingCheck(quoteId: number, item: string, checked: boolean) {
  const error = "Der Packlistenpunkt konnte nicht gespeichert werden."
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 ||
      typeof item !== "string" || !item || item.length > 20000 || typeof checked !== "boolean") {
    return { success: false, error }
  }
  try {
    await requireRole(["ADMIN"])
    const saved = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.status !== "paid" || quote.archived_at ||
          quote.fulfillment_status !== "vorbereitet") return false

      await query(`
        INSERT INTO quote_order_operations (quote_id, packing_checks)
        VALUES ($1, CASE WHEN $3::boolean THEN jsonb_build_object($2::text, true) ELSE '{}'::jsonb END)
        ON CONFLICT (quote_id) DO UPDATE SET packing_checks = CASE WHEN $3::boolean
          THEN quote_order_operations.packing_checks || EXCLUDED.packing_checks
          ELSE quote_order_operations.packing_checks - $2::text
        END
      `, [quoteId, item, checked])
      return true
    })
    if (!saved) return { success: false, error: "Die Packliste ist nicht mehr bearbeitbar. Bitte lade den Auftrag neu." }
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    return { success: true }
  } catch (cause) {
    console.error("Packlistenpunkt konnte nicht gespeichert werden", quoteId, cause instanceof Error ? cause.name : "unknown")
    return { success: false, error }
  }
}

export async function updateOrderOperations(quoteId: number, action: OperationAction): Promise<{ success: boolean; error?: string }> {
  try {
    await requireRole(["ADMIN"])
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (action.kind === "activate_print") {
        if (!quote || !canActivateOrderPrint(quote)) {
          return { success: false, error: "Der Druck kann für diesen Auftrag nicht mehr aktiviert werden." }
        }
        await query(`INSERT INTO quote_order_operations (quote_id, print_required_at) VALUES ($1, NOW())
          ON CONFLICT (quote_id) DO UPDATE SET print_required_at = EXCLUDED.print_required_at`, [quoteId])
        return { success: true, offerPath: `/angebot/${quote.public_token}` }
      }
      const preparing = action.kind === "shipping_prepare"
      if (!quote || (preparing ? !canPrepareOrderShipping(quote) : quote.status !== "paid" || quote.archived_at)) {
        return { success: false, error: "Der Auftrag muss bezahlt und aktiv sein." }
      }
      const packed = reachedStatus(quote.fulfillment_status, "verpackt")
      const printed = reachedStatus(quote.fulfillment_status, "bedruckt")
      const needsPrint = orderNeedsProof(quote.config_json, quote.print_required_at)
      const handedOver = reachedStatus(quote.fulfillment_status, "versandt")
      const operations = await getOrderOperations(quote.id, query)

      if (action.kind === "shipping" || action.kind === "shipping_prepare") {
        if (preparing ? Boolean(operations?.shippingOrderedAt || operations?.shippingMailSentAt)
          : !packed || handedOver || operations?.shippingMailSentAt) {
          if (preparing) return { success: false, error: "Der Versand ist bereits beauftragt. Bitte Versanddaten dort bearbeiten." }
          return { success: false, error: "Versanddaten können nach dem Packen und vor der Kundenmail bearbeitet werden." }
        }
        const tracking = typeof action.tracking === "string" ? action.tracking.trim() : ""
        const pickup = typeof action.pickupDate === "string" ? action.pickupDate : ""
        const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(pickup) ? new Date(pickup) : null
        if (!isVersandDienstleister(action.carrier) || tracking.length > 200 ||
            (pickup && (!parsedDate || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== pickup))) {
          return { success: false, error: "Bitte Dienstleister, Trackingnummer und Abholdatum prüfen." }
        }
        await query(`
          INSERT INTO quote_order_operations (quote_id, shipping_carrier, shipping_tracking, pickup_date, shipping_ordered_at)
          VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, '')::date, CASE WHEN $5::boolean THEN NULL ELSE NOW() END)
          ON CONFLICT (quote_id) DO UPDATE SET shipping_carrier = EXCLUDED.shipping_carrier,
            shipping_tracking = EXCLUDED.shipping_tracking, pickup_date = EXCLUDED.pickup_date,
            shipping_ordered_at = COALESCE(quote_order_operations.shipping_ordered_at, EXCLUDED.shipping_ordered_at)
        `, [quoteId, action.carrier, tracking, pickup, preparing])
        return { success: true }
      }

      if (action.kind === "handover") {
        if (handedOver) return { success: true }
        const carrier = operations?.shippingCarrier ?? quote.versand_dienstleister
        const tracking = operations?.shippingTracking ?? quote.tracking_number
        if (!packed || (needsPrint && !printed) || !carrier || !tracking ||
            (!operations?.shippingOrderedAt && quote.fulfillment_status !== "versand_beauftragt")) {
          return { success: false, error: "Für die Übergabe müssen Packen, erforderlicher Druck und Versandbeauftragung abgeschlossen sein." }
        }
        const closed = !orderHasReturn(quote.config_json) && Boolean(operations?.shippingMailSentAt)
        await query(`
          UPDATE quote_requests SET fulfillment_status = $4, tracking_number = $2,
            versand_dienstleister = $3, updated_at = NOW() WHERE id = $1
        `, [quoteId, tracking, carrier, closed ? "zurueckgepackt" : "versandt"])
        await query(`
          INSERT INTO quote_fulfillment_events (quote_id, from_status, to_status, tracking_number, versand_dienstleister, created_by)
          VALUES ($1, $2, 'versandt', $3, $4, 'admin')
        `, [quoteId, quote.fulfillment_status, tracking, carrier])
        return { success: true }
      }

      const message = orderEmailMessageSchema.safeParse(action.message)
      if (!message.success || !quote.lead_email) return { success: false, error: "Bitte Empfänger, Betreff und Mailtext prüfen." }

      if (action.kind === "proof_mail") {
        if (!packed || printed || !needsPrint || !message.data.body.includes(proofLink(quote)) ||
            typeof action.proofId !== "string") {
          return { success: false, error: "Bitte Probedruck und Link zur Freigabe prüfen." }
        }
        const [proof] = await query(`
          SELECT id, image_data, sent_at, approved_at, rejected_at FROM quote_print_proofs
          WHERE quote_id = $1 AND is_current AND id::text = $2
        `, [quoteId, action.proofId])
        if (!proof) return { success: false, error: "Das aktuelle Probedruckfoto fehlt." }
        if (proof.sent_at) return { success: true, offerPath: `/angebot/${quote.public_token}` }
        if (proof.approved_at || proof.rejected_at) {
          return { success: false, error: "Der Kunde hat diesen Probedruck bereits entschieden." }
        }
        const sent = await sendTemplatedEmail({
          email: quote.lead_email,
          reviewedRecipients: action.reviewedRecipients,
          subject: message.data.subject,
          text: message.data.body,
          attachments: [{ filename: "BraceLED-Probedruck.jpg", content: Buffer.from(proof.image_data) }],
          idempotencyKey: `braceled-proof/${proof.id}`,
        })
        if (!sent.success) return { success: false, error: "Die Probedruck-Mail konnte nicht gesendet werden." }
        await query("UPDATE quote_print_proofs SET sent_at = NOW() WHERE id = $1", [proof.id])
        return { success: true, offerPath: `/angebot/${quote.public_token}` }
      }

      const column = MAIL_COLUMNS[action.kind]
      if (!column ||
          (action.kind === "print_mail" && (!needsPrint || !printed)) ||
          (action.kind === "shipping_mail" && ((!operations?.shippingOrderedAt && !reachedStatus(quote.fulfillment_status, "versand_beauftragt")) ||
            !(operations?.shippingTracking ?? quote.tracking_number) ||
            !message.data.body.includes((operations?.shippingTracking ?? quote.tracking_number)!)))) {
        return { success: false, error: "Die Voraussetzungen für diese Kundenmail fehlen." }
      }
      await query("INSERT INTO quote_order_operations (quote_id) VALUES ($1) ON CONFLICT DO NOTHING", [quoteId])
      const [delivery] = await query(`SELECT ${column} AS sent_at FROM quote_order_operations WHERE quote_id = $1`, [quoteId])
      if (delivery?.sent_at) return { success: true }
      const result = await sendTemplatedEmail({
        email: quote.lead_email,
        reviewedRecipients: action.reviewedRecipients,
        subject: message.data.subject,
        text: message.data.body,
        idempotencyKey: `braceled-order/${quoteId}/${action.kind}`,
      })
      if (!result.success) return { success: false, error: "Die Kundenmail konnte nicht gesendet werden. Bitte erneut versuchen." }
      await query(`UPDATE quote_order_operations SET ${column} = NOW() WHERE quote_id = $1`, [quoteId])
      if (action.kind === "shipping_mail" && handedOver && !orderHasReturn(quote.config_json)) {
        await query("UPDATE quote_requests SET fulfillment_status = 'zurueckgepackt', updated_at = NOW() WHERE id = $1", [quoteId])
      }
      return { success: true }
    })
    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/auftraege")
      if (result.offerPath) revalidatePath(result.offerPath)
    }
    return { success: result.success, error: result.error }
  } catch (error) {
    console.error("Auftragsaktion fehlgeschlagen", quoteId, action?.kind, error instanceof Error ? error.name : "unknown")
    return { success: false, error: "Die Auftragsaktion ist fehlgeschlagen. Bitte erneut versuchen." }
  }
}
