import "server-only"

import { getDb } from "@/lib/db"
import { mapQuoteRow } from "@/lib/quotes-internal"
import { getOrderWorkflow, ORDER_STEPS, reachedStatus } from "./order-workflow"
import { asIsoString } from "@/lib/utils/date"
import { getFulfillmentTiming } from "./fulfillment-timing"
import { formatDate } from "@/lib/utils/date"
import { EMAIL_OFFER_INBOX, getEmailFingerprint } from "./email-offer-reference"
import type { OrderEmailIntake } from "./email-offer-intake"

export type OrderTodo = {
  href: string
  action: string
  target: string
  date?: string
  urgent?: boolean
}

export function getEmailIntakeAction(intake: OrderEmailIntake): string | null {
  if (intake.status === "ready" || intake.status === "preparing") return null
  if (!intake.review_closed_at) {
    return intake.status === "error" ? "E-Mail-Import prüfen" : "Rückfragen klären"
  }
  return intake.has_quote ? null : intake.data_accepted ? "Angebotsentwurf erstellen" : "Daten abgleichen"
}

export async function listOrderTodos(emailIntakes: Promise<OrderEmailIntake[]>, admin: boolean) {
  const sql = getDb()
  const [rows, intakes] = await Promise.all([sql`
    SELECT qr.id, qr.status, qr.source, qr.config_json, qr.fulfillment_status,
      qr.created_at, qr.submitted_at, qr.approved_at, qr.accepted_at, qr.paid_at,
      qr.packing_docs_printed_at, qr.return_booking_id, qr.offer_pdf_filename, qr.sevdesk_order_id,
      qr.offer_payment_mode, qr.manual_submission_id, qr.offer_email_sent_at, qr.sevdesk_sent_at,
      qr.offer_draft_rejected_at, qr.offer_pdf_changed_at, qr.stripe_payment_link_url, l.email AS lead_email,
      invoice.sent_at AS invoice_sent_at, proof.id AS proof_id, proof.sent_at AS proof_sent_at,
      proof.approved_at AS proof_approved_at, proof.customer_comment AS proof_comment,
      operations.shipping_ordered_at, operations.shipping_tracking, operations.shipping_mail_sent_at, operations.print_mail_sent_at,
      operations.payment_mail_sent_at, history.payment_mail, history.print_mail, history.shipping_mail
    FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
    LEFT JOIN quote_sevdesk_invoices invoice ON invoice.quote_id = qr.id AND invoice.sevdesk_order_id = qr.sevdesk_order_id
    LEFT JOIN quote_print_proofs proof ON proof.quote_id = qr.id AND proof.is_current
    LEFT JOIN quote_order_operations operations ON operations.quote_id = qr.id
    LEFT JOIN LATERAL (
      SELECT bool_or(to_status = 'angenommen' AND mail_sent) AS payment_mail,
        bool_or(to_status = 'bedruckt' AND mail_sent) AS print_mail,
        bool_or(to_status IN ('versand_beauftragt', 'versandt') AND mail_sent) AS shipping_mail
      FROM quote_fulfillment_events WHERE quote_id = qr.id
    ) history ON qr.status = 'paid'
    WHERE qr.archived_at IS NULL
      AND qr.status IN ('submitted', 'approved', 'payment_pending', 'paid')
  `, emailIntakes])
  const queue: (OrderTodo & { sortAt: number })[] = intakes.flatMap((intake) => {
    const action = getEmailIntakeAction(intake)
    return action ? [{
      href: `${EMAIL_OFFER_INBOX}/${getEmailFingerprint(intake.external_ref)}`,
      action,
      target: intake.subject || "E-Mail ohne Betreff",
      sortAt: new Date(intake.created_at).getTime(),
    }] : []
  })
  for (const row of rows) {
    const quote = mapQuoteRow(row)
    const target = quote.config_json.kontaktFirma || quote.config_json.kontaktName || quote.lead_email
    const base = {
      href: `/warenverwaltung/auftraege/${quote.id}`,
      target: `#${quote.id}${target ? ` · ${target}` : ""}`,
      sortAt: new Date(quote.submitted_at || quote.created_at).getTime(),
    }

    const state = getOrderWorkflow(quote, {
      allocationComplete: Boolean(quote.packing_docs_printed_at),
      offerSent: Boolean(row.offer_email_sent_at),
      invoiceSent: Boolean(row.invoice_sent_at),
      legacyPaymentMail: Boolean(row.payment_mail),
      legacyPrintMail: Boolean(row.print_mail),
      legacyShippingMail: Boolean(row.shipping_mail),
      proof: row.proof_id ? {
        id: row.proof_id, approvedAt: asIsoString(row.proof_approved_at),
        sentAt: asIsoString(row.proof_sent_at), comment: row.proof_comment,
      } : null,
      operations: {
        shippingOrderedAt: asIsoString(row.shipping_ordered_at), shippingMailSentAt: asIsoString(row.shipping_mail_sent_at),
        printMailSentAt: asIsoString(row.print_mail_sent_at), paymentMailSentAt: asIsoString(row.payment_mail_sent_at),
        shippingCarrier: null, shippingTracking: null, pickupDate: null,
      },
    })
    const timing = getFulfillmentTiming(quote)
    const actions = {
      anfrage: "Anfrage prüfen",
      angebot: quote.manual_offer_delivery === "draft_rejected" ? "Angebot überarbeiten" : "Angebot prüfen und freigeben",
      annahme: "Annahme prüfen",
      rechnung: "Rechnung abrufen oder versenden",
      geldeingang: quote.status === "paid" ? "Zahlungsbestätigung senden" : "Geldeingang erfassen",
      vorbereitung: "Material und Lagerunterlagen vorbereiten",
      packen: "Auftrag packen",
      probedruck: row.proof_comment ? "Kommentar zum Probedruck prüfen" : "Probedruck vorbereiten",
      druck: reachedStatus(quote.fulfillment_status, "bedruckt") ? "Druckinfo senden" : "Seriendruck abschließen",
      versand: row.shipping_ordered_at && !row.shipping_tracking ? "Trackingnummer ergänzen"
        : row.shipping_ordered_at || reachedStatus(quote.fulfillment_status, "versand_beauftragt")
        ? "Versand und Tracking prüfen" : "Versand beauftragen",
      rueckgabe: "Rücksendung prüfen und zurückbuchen",
    }
    for (const [step] of ORDER_STEPS) {
      if (state[step] !== "ready") continue
      if (!admin && step !== "vorbereitung") continue
      if (step === "versand" && row.shipping_ordered_at && row.shipping_mail_sent_at &&
          quote.config_json.druck && !reachedStatus(quote.fulfillment_status, "bedruckt")) continue
      if (step === "rueckgabe" && (timing.daysUntilDue ?? 0) > 0) continue
      if (step === "geldeingang" && quote.status !== "paid" && quote.offer_payment_mode === "stripe") continue
      queue.push({
        ...base,
        href: `${base.href}?schritt=${step}`,
        action: actions[step],
        sortAt: timing.dueDate?.getTime() ?? base.sortAt,
        date: timing.dueDate ? formatDate(timing.dueDate) : undefined,
        urgent: timing.urgency === "overdue" || timing.urgency === "due_today",
      })
    }
  }
  queue.sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || a.sortAt - b.sortAt)
  return queue.map(({ sortAt: _, ...todo }) => todo)
}
