import "server-only"

import { getDb } from "@/lib/db"
import { mapQuoteRow } from "@/lib/quotes-internal"
import { getOrderPipelinePhase } from "./order-pipeline"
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

const fulfillmentAction = {
  angenommen: "Auftrag übernehmen",
  vorbereitet: "Auftrag vorbereiten",
  material_zuweisen: "Material und Lagerunterlagen vorbereiten",
  unterlagen_drucken: "Lagerunterlagen drucken",
  verpackt: "Auftrag packen",
  bedruckt: "Bedruckung abschließen",
  versand_beauftragt: "Versand beauftragen",
  versandt: "Versand bestätigen",
  ruecksendung_angekommen: "Rücksendung prüfen",
  zurueckgepackt: "Material zurückpacken",
} as const

export async function listOrderTodos(emailIntakes: Promise<OrderEmailIntake[]>, admin: boolean) {
  const sql = getDb()
  const [rows, intakes] = await Promise.all([sql`
    SELECT qr.id, qr.status, qr.source, qr.config_json, qr.fulfillment_status,
      qr.created_at, qr.submitted_at, qr.paid_at, qr.packing_docs_printed_at,
      qr.offer_pdf_filename, qr.sevdesk_order_id, qr.offer_payment_mode, qr.manual_submission_id,
      qr.offer_email_sent_at, qr.sevdesk_sent_at, qr.offer_draft_rejected_at, qr.offer_pdf_changed_at, qr.stripe_payment_link_url, l.email AS lead_email
    FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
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

    if (quote.manual_offer_delivery === "pending") queue.push({ ...base, action: "Angebotsentwurf fertigstellen" })
    if (quote.manual_offer_delivery === "draft_rejected") queue.push({ ...base, action: "Angebot überarbeiten und aus sevdesk importieren" })
    if (quote.manual_offer_delivery === "draft_ready") queue.push({ ...base, action: "Angebot prüfen und freigeben" })
    if (quote.manual_offer_delivery === "email_sent") queue.push({ ...base, action: "Versandstatus mit sevdesk abgleichen" })
    if (admin && !quote.manual_offer_delivery && quote.status === "submitted") {
      queue.push({ ...base, action: "Angebot prüfen und freigeben" })
    }
    if (admin && quote.status === "payment_pending" && !quote.stripe_payment_link_url) {
      queue.push({ ...base, action: "Zahlungseingang prüfen" })
    }
    if (quote.status !== "paid") continue

    const printed = Boolean(quote.packing_docs_printed_at)
    const phase = getOrderPipelinePhase(quote, Boolean(quote.config_json.druck), {
      allocationComplete: printed,
      packingDocsPrinted: printed,
    })
    if (!phase || !(phase in fulfillmentAction)) continue
    const timing = getFulfillmentTiming(quote)
    const rental = quote.config_json.modus === "miete" || quote.config_json.station === "pro" ||
      (quote.config_json.station === "eco" && quote.config_json.stationModus === "miete")
    if (phase === "ruecksendung_angekommen" && rental && (timing.daysUntilDue ?? 0) > 0) continue
    if (phase === "ruecksendung_angekommen" && !rental) {
      queue.push({ ...base, action: "Auftrag abschließen" })
      continue
    }
    queue.push({
      ...base,
      action: fulfillmentAction[phase as keyof typeof fulfillmentAction],
      sortAt: timing.dueDate?.getTime() ?? base.sortAt,
      date: timing.dueDate ? formatDate(timing.dueDate) : undefined,
      urgent: timing.urgency === "overdue" || timing.urgency === "due_today",
    })
  }
  queue.sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || a.sortAt - b.sortAt)
  return queue.map(({ sortAt: _, ...todo }) => todo)
}
