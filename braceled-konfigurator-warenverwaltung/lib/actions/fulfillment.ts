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
  hasReturnObligation,
} from "@/lib/konfigurator/fulfillment-status"
import { isVersandDienstleister } from "@/lib/konfigurator/versand-dienstleister"
import { validateWarehouseForFulfillmentStep } from "@/lib/actions/quote-warehouse"
import { toSafeErrorMessage } from "@/lib/safe-error"
import type { FulfillmentStatus, QuoteFulfillmentEvent, VersandDienstleister } from "@/lib/konfigurator/types"
import { readRentalReturnProgress } from "@/lib/actions/rental-stock-internal"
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
    targetStep: FulfillmentStatus
    comment?: string
    internalNote?: string
    trackingNumber?: string
    versandDienstleister?: VersandDienstleister
    sendMail?: boolean
    mailSubject?: string
    mailBody?: string
  },
): Promise<{ success: boolean; error?: string; mailSent?: boolean }> {
  try {
    await requireRole(["ADMIN"])
    const transition = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.status !== "paid") return { error: "Fulfillment nur nach Zahlung möglich." }
      if (!quote.booking_id) return { error: "Bitte zuerst die Bestandsbuchung zuordnen." }
      const next = getNextFulfillmentStep(quote.fulfillment_status, Boolean(quote.config_json.druck))
      if (!next || next !== input.targetStep) return { error: "Der Schritt hat sich geändert. Bitte neu laden." }

      if (next === "ruecksendung_angekommen" || next === "zurueckgepackt") {
        if (!hasReturnObligation(quote.config_json)) return { error: "Der Auftrag kann ohne Rücksendung abgeschlossen werden." }
        if (next === "zurueckgepackt") {
          const progress = (await readRentalReturnProgress([quote.booking_id], query)).get(quote.booking_id)
          if (!progress?.positions.length || progress.positions.some(({ open }) => open > 0)) {
            return { error: "Bitte alle offenen Rückgabepositionen erfassen." }
          }
        }
      }
      const trackingNumber = input.trackingNumber?.trim() || null
      const carrier = input.versandDienstleister || null
      if (next === "versand_beauftragt" && (!trackingNumber || !carrier || !isVersandDienstleister(carrier))) {
        return { error: "Trackingnummer und Versanddienstleister sind erforderlich." }
      }

      const warehouse = await validateWarehouseForFulfillmentStep(quoteId, next)
      if (!warehouse.ok) return { error: warehouse.error }

      await query(`UPDATE quote_requests SET fulfillment_status = $2, tracking_number = COALESCE($3, tracking_number),
        versand_dienstleister = COALESCE($4, versand_dienstleister), updated_at = NOW() WHERE id = $1`,
      [quoteId, next, trackingNumber, carrier])
      const [event] = await query(`
        INSERT INTO quote_fulfillment_events (quote_id, from_status, to_status, comment, internal_note, tracking_number,
          versand_dienstleister, mail_sent, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, false, 'admin') RETURNING id
      `, [quoteId, quote.fulfillment_status, next, input.comment?.trim() || null, input.internalNote?.trim() || null, trackingNumber, carrier])
      return { quote, eventId: event.id, next, trackingNumber, carrier }
    }, { isolationLevel: "ReadCommitted" })
    if (!transition.quote) return { success: false, error: transition.error }

    const { quote, eventId, next, trackingNumber, carrier } = transition
    let mailSent = false
    if (input.sendMail !== false) {
      try {
        const templateKey = fulfillmentTemplateKey(next)
        const template = await getEmailTemplateByKey(templateKey)
        const shouldSend = input.sendMail ?? template?.send_by_default ?? false
        const lead = shouldSend ? await getLeadById(quote.lead_id) : null
        if (lead && (template || (input.mailSubject?.trim() && input.mailBody?.trim()))) {
          const rendered = await sendFulfillmentStepEmail({
            email: lead.email, quote, templateKey, comment: input.comment,
            trackingNumber: trackingNumber ?? undefined, versandDienstleister: carrier ?? undefined,
            customSubject: input.mailSubject, customBody: input.mailBody,
          })
          mailSent = rendered.success
          const vars = buildQuoteTemplateVars(quote, lead.email, {
            tracking_nr: trackingNumber || quote.tracking_number || "",
            versand_dienstleister: carrier || quote.versand_dienstleister || "",
          })
          const subject = input.mailSubject?.trim() || (template ? renderTemplateText(template.subject, vars) : null)
          await getDb()`UPDATE quote_fulfillment_events SET mail_sent = ${mailSent}, mail_subject = ${subject} WHERE id = ${eventId}`
        }
      } catch {
        console.error("Fulfillment mail failed for quote", quoteId, next)
      }
    }

    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath("/warenverwaltung/auftraege")
    return { success: true, mailSent }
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

export async function getFulfillmentProgress(quoteId: number) {
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return null
  const hasDruck = Boolean(quote.config_json.druck)
  const next = getNextFulfillmentStep(quote.fulfillment_status, hasDruck)
  const complete = isFulfillmentComplete(quote.fulfillment_status, hasDruck)
  const events = await listFulfillmentEvents(quoteId)
  return { quote, hasDruck, next, complete, events }
}

export async function completeFulfillmentWithoutReturn(
  quoteId: number,
  input?: { internalNote?: string },
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireRole(["ADMIN"])
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.status !== "paid" || !canCompleteWithoutReturn(quote.fulfillment_status, quote.config_json)) {
        return { success: false, error: "Nur ein versandter Kauf ohne Mietpositionen kann hier abgeschlossen werden." }
      }
      if (quote.booking_id && (await readRentalReturnProgress([quote.booking_id], query)).get(quote.booking_id)?.positions.length) {
        return { success: false, error: "Für diesen Auftrag müssen Mietpositionen zurückgebucht werden." }
      }
      await query("UPDATE quote_requests SET fulfillment_status = 'zurueckgepackt', updated_at = NOW() WHERE id = $1", [quoteId])
      await query(`
        INSERT INTO quote_fulfillment_events (quote_id, from_status, to_status, internal_note, mail_sent, created_by)
        VALUES ($1, $2, 'zurueckgepackt', $3, false, 'admin')
      `, [quoteId, quote.fulfillment_status, input?.internalNote?.trim() || "Kauf ohne Rücksendung abgeschlossen."])
      return { success: true }
    }, { isolationLevel: "ReadCommitted" })
    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/auftraege")
    }
    return result
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "completeFulfillmentWithoutReturn") }
  }
}
