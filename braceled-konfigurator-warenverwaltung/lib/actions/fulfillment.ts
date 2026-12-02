"use server"

import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { requireRole } from "@/lib/auth"
import { getLeadById } from "@/lib/actions/leads-internal"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getEmailTemplateByKey } from "@/lib/konfigurator/email-template-store"
import {
  buildQuoteTemplateVars,
  appendCustomerCommentToEmail,
  renderTemplateText,
} from "@/lib/konfigurator/email-template-render"
import { sendFulfillmentStepEmail } from "@/lib/konfigurator/email"
import {
  fulfillmentTemplateKey,
  getNextFulfillmentStep,
  isFulfillmentComplete,
  canCompleteWithoutReturn,
} from "@/lib/konfigurator/fulfillment-status"
import { isVersandDienstleister } from "@/lib/konfigurator/versand-dienstleister"
import { validateWarehouseForFulfillmentStep } from "@/lib/actions/quote-warehouse"
import { toSafeErrorMessage } from "@/lib/safe-error"
import type { FulfillmentStatus, QuoteFulfillmentEvent, VersandDienstleister } from "@/lib/konfigurator/types"
import { getPrintProof } from "@/lib/konfigurator/order-operations"
import { asIsoString } from "@/lib/utils/date"

function mapEventRow(row: Record<string, unknown>): QuoteFulfillmentEvent {
  return {
    id: row.id as number,
    quote_id: row.quote_id as number,
    from_status: (row.from_status as FulfillmentStatus | null) ?? null,
    to_status: row.to_status as FulfillmentStatus,
    comment: (row.comment as string | null) ?? null,
    internal_note: (row.internal_note as string | null) ?? null,
    tracking_number: (row.tracking_number as string | null) ?? null,
    versand_dienstleister: (row.versand_dienstleister as VersandDienstleister | null) ?? null,
    mail_sent: Boolean(row.mail_sent),
    mail_subject: (row.mail_subject as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    created_at: asIsoString(row.created_at) ?? String(row.created_at ?? ""),
  }
}

export async function listFulfillmentEvents(quoteId: number): Promise<QuoteFulfillmentEvent[]> {
  await requireRole(["ADMIN"])
  const sql = getDb()
  const rows = await sql`
    SELECT * FROM quote_fulfillment_events
    WHERE quote_id = ${quoteId}
    ORDER BY created_at ASC
  `
  return rows.map((row) => mapEventRow(row))
}

export async function advanceFulfillmentStep(
  quoteId: number,
  input: {
    expectedStep?: FulfillmentStatus
    comment?: string
    internalNote?: string
    trackingNumber?: string
    versandDienstleister?: VersandDienstleister
    sendMail?: boolean
    mailSubject?: string
    mailBody?: string
  },
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireRole(["ADMIN"])
  } catch {
    return { success: false, error: "Nicht authentifiziert" }
  }

  try {
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
      if (quote.status !== "paid" || quote.archived_at) {
        return { success: false, error: "Fulfillment nur nach Zahlung möglich" }
      }
      if (quote.config_json.modus === "kauf" && !quote.booking_id) {
        return { success: false, error: "Bitte zuerst die offene Verkaufsbuchung zuordnen." }
      }

      const hasDruck = Boolean(quote.config_json.druck)
      const next = getNextFulfillmentStep(quote.fulfillment_status, hasDruck)
      if (!next) {
        return { success: false, error: "Kein weiterer Schritt verfügbar" }
      }

      if (input.expectedStep && input.expectedStep !== next) {
        return { success: false, error: "Der Auftrag wurde inzwischen geändert. Bitte neu laden." }
      }
      if (next === "verpackt" && !quote.packing_docs_printed_at) {
        return { success: false, error: "Bitte zuerst die Lagerunterlagen drucken und bestätigen." }
      }
      if (next === "bedruckt" && !(await getPrintProof(quoteId, query))?.approvedAt) {
        return { success: false, error: "Die Freigabe für den aktuellen Probedruck fehlt." }
      }
      if (next === "zurueckgepackt" && !quote.return_booking_id) {
        return { success: false, error: "Bitte zuerst die Rückgabe ins Lager buchen." }
      }

      if (next === "versand_beauftragt") {
        if (!input.trackingNumber?.trim()) {
          return { success: false, error: "Tracking-Nummer erforderlich für Versand beauftragt" }
        }
        if (!input.versandDienstleister || !isVersandDienstleister(input.versandDienstleister)) {
          return { success: false, error: "Versand-Dienstleister erforderlich für Versand beauftragt" }
        }
      }

      const warehouseCheck = await validateWarehouseForFulfillmentStep(quoteId, next)
      if (!warehouseCheck.ok) return { success: false, error: warehouseCheck.error }

      const versandDienstleister =
        input.versandDienstleister || quote.versand_dienstleister || null

      const lead = await getLeadById(quote.lead_id)
      if (!lead) return { success: false, error: "Lead nicht gefunden" }

      const templateKey = fulfillmentTemplateKey(next)
      const template = await getEmailTemplateByKey(templateKey)
      const shouldSend = input.sendMail ?? template?.send_by_default ?? false

      const extraVars = {
        tracking_nr: input.trackingNumber?.trim() || quote.tracking_number || "",
        versand_dienstleister: versandDienstleister || "",
      }

      let mailSent = false
      let mailSubject: string | null = null

      if (shouldSend && (template || (input.mailSubject?.trim() && input.mailBody?.trim()))) {
        const vars = buildQuoteTemplateVars(quote, lead.email, extraVars)
        const rendered = await sendFulfillmentStepEmail({
          email: lead.email,
          quote,
          templateKey,
          comment: input.comment,
          trackingNumber: input.trackingNumber,
          versandDienstleister: versandDienstleister || undefined,
          customSubject: input.mailSubject,
          customBody: input.mailBody,
        })
        mailSent = rendered.success
        mailSubject =
          input.mailSubject?.trim() ||
          (template
            ? template.subject.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "")
            : null)
        if (shouldSend && !mailSent) {
          console.error("Fulfillment mail failed for quote", quoteId, next)
        }
      }

      const fromStatus = quote.fulfillment_status
      await query(`
        UPDATE quote_requests SET fulfillment_status = $2,
          tracking_number = COALESCE($3, tracking_number),
          versand_dienstleister = COALESCE($4, versand_dienstleister),
          updated_at = NOW()
        WHERE id = $1
      `, [quoteId, next, input.trackingNumber?.trim() || null, versandDienstleister])
      await query(`
        INSERT INTO quote_fulfillment_events (
          quote_id, from_status, to_status, comment, internal_note, tracking_number, versand_dienstleister,
          mail_sent, mail_subject, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'admin')
      `, [quoteId, fromStatus, next, input.comment?.trim() || null, input.internalNote?.trim() || null,
        input.trackingNumber?.trim() || null, versandDienstleister, mailSent, mailSubject])
      return { success: true }
    })
    if (!result.success) return result
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/auftraege")
    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "advanceFulfillmentStep") }
  }
}

export async function previewFulfillmentEmail(
  quoteId: number,
  toStatus: FulfillmentStatus,
  input?: { comment?: string; trackingNumber?: string; versandDienstleister?: VersandDienstleister },
) {
  await requireRole(["ADMIN"])
  const [quote, template] = await Promise.all([
    getQuoteByIdInternal(quoteId),
    getEmailTemplateByKey(fulfillmentTemplateKey(toStatus)),
  ])
  if (!quote?.lead_email || !template) return null

  const vars = buildQuoteTemplateVars(quote, quote.lead_email, {
    tracking_nr: input?.trackingNumber?.trim() || quote.tracking_number || "",
    versand_dienstleister: input?.versandDienstleister || quote.versand_dienstleister || "",
  })
  return {
    subject: renderTemplateText(template.subject, vars),
    body: appendCustomerCommentToEmail(renderTemplateText(template.body, vars), input?.comment),
    sendByDefault: template.send_by_default,
  }
}

export async function getFulfillmentTemplateDefaults(toStatus: FulfillmentStatus) {
  await requireRole(["ADMIN"])
  const template = await getEmailTemplateByKey(fulfillmentTemplateKey(toStatus))
  return template ? { sendByDefault: template.send_by_default } : { sendByDefault: false }
}

export async function setReturnBookingId(
  quoteId: number,
  returnBookingId: number,
): Promise<void> {
  await requireRole(["ADMIN"])
  const sql = getDb()
  const updated = await sql`
    UPDATE quote_requests AS q SET return_booking_id = b.id, updated_at = NOW()
    FROM bookings AS b
    WHERE q.id = ${quoteId} AND q.status = 'paid' AND q.archived_at IS NULL
      AND q.fulfillment_status IN ('ruecksendung_angekommen', 'zurueckgepackt') AND q.return_booking_id IS NULL
      AND b.id = ${returnBookingId} AND b.booking_type = 'MIETE_RUECKGABE'
      AND b.reference_rental_id = q.booking_id AND b.status IS DISTINCT FROM 'STORNIERT'
    RETURNING q.id
  `
  if (!updated.length) throw new Error("Die Rückgabebuchung konnte diesem Auftrag nicht zugeordnet werden.")
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
}

export async function getFulfillmentProgress(quoteId: number) {
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return null
  const hasDruck = Boolean(quote.config_json.druck)
  const next = getNextFulfillmentStep(quote.fulfillment_status, hasDruck)
  const complete = isFulfillmentComplete(quote.fulfillment_status, hasDruck)
  const events = await listFulfillmentEvents(quoteId)
  return { quote, hasDruck, next, complete, events }
}

/** Vorgang nach Versand (oder mitten in der Rücksendung) ohne Rücksendung abschließen. */
export async function completeFulfillmentWithoutReturn(
  quoteId: number,
  input?: { internalNote?: string },
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireRole(["ADMIN"])
  } catch {
    return { success: false, error: "Nicht authentifiziert" }
  }

  try {
    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
    if (quote.status !== "paid") {
      return { success: false, error: "Fulfillment nur nach Zahlung möglich" }
    }
    if (!canCompleteWithoutReturn(quote.fulfillment_status)) {
      return {
        success: false,
        error: "Ohne Rücksendung erst ab Status „Versandt“ möglich",
      }
    }

    const toStatus: FulfillmentStatus = "zurueckgepackt"
    const fromStatus = quote.fulfillment_status
    const note =
      input?.internalNote?.trim() ||
      "Vorgang ohne Rücksendung abgeschlossen (z. B. Kauf ohne Rückgabe)."

    const sql = getDb()
    await sql`
      UPDATE quote_requests SET
        fulfillment_status = ${toStatus},
        updated_at = NOW()
      WHERE id = ${quoteId}
    `

    await sql`
      INSERT INTO quote_fulfillment_events (
        quote_id, from_status, to_status, comment, internal_note, tracking_number, versand_dienstleister,
        mail_sent, mail_subject, created_by
      ) VALUES (
        ${quoteId},
        ${fromStatus},
        ${toStatus},
        null,
        ${note},
        null,
        null,
        false,
        null,
        'admin'
      )
    `

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/auftraege")
    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: toSafeErrorMessage(error, "completeFulfillmentWithoutReturn"),
    }
  }
}
