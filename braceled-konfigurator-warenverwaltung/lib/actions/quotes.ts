"use server"

import { cache } from "react"
import { revalidatePath } from "next/cache"
import { getDb } from "@/lib/db"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { formatZodError, publicQuoteConfigSchema } from "@/lib/api-schemas"
import { getVerifiedLead } from "@/lib/actions/leads"
import { getLeadById } from "@/lib/actions/leads-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { isLogoAvailableForNewQuote } from "@/lib/konfigurator/logo-storage"
import { showStationProblem } from "@/lib/konfigurator/show-design"
import { requiredStationCount, warehouseStationMode } from "@/lib/konfigurator/warehouse-material"
import { getEmailRecipients } from "@/lib/konfigurator/email"
import { orderEmailMessageSchema, type OrderEmailMessage } from "@/lib/konfigurator/order-email"
import type { OfferPaymentMode, PaymentMethod, QuoteConfig, QuoteRequest, QuoteSource, QuoteStatus, FulfillmentStatus } from "@/lib/konfigurator/types"
import { getRejectionMessage, getRejectionReasonById, type RejectionReasonId } from "@/lib/konfigurator/rejection-reasons"
import { isAuthenticated, requireRole } from "@/lib/auth"
import {
  approveQuoteRequest,
  cancelQuoteRequest,
  createQuoteWithHold,
  finalizeQuoteAsPaid,
  retryStripeWarehouse,
  finalizeOutstandingSaleBooking,
  getQuoteByIdInternal,
  getQuoteByTokenInternal,
  mapQuoteRow,
  rejectQuoteRequest,
  prepareApprovalMail,
  prepareQuoteClosureMail,
  QUOTE_CANCELLABLE_STATUSES,
  DEFAULT_QUOTE_CANCEL_REASON,
  type ExternalQuoteInput,
} from "@/lib/quotes-internal"
import {
  angebotRequiresPlzGate,
  hasAngebotAccess,
} from "@/lib/konfigurator/angebot-access"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { computeOfferExpiry } from "@/lib/konfigurator/angebot-annahme"
import type { QuoteInvoiceStatus } from "@/lib/konfigurator/quote-status"

export type { ExternalQuoteInput }

export type QuoteListFilters = {
  status?: QuoteStatus | "active" | "fulfillment_open"
  source?: QuoteSource
  search?: string
  /** true = nur archivierte; false/undefined = nur aktive (nicht archiviert) */
  archived?: boolean
}

export type QuoteListOptions = {
  tableView?: boolean
  limit?: number
  offset?: number
}

export type QuoteListItem = QuoteRequest & {
  invoiceStatus: QuoteInvoiceStatus | null
  fulfillmentOpen: boolean
}

const ACTIVE_QUOTE_STATUSES: QuoteStatus[] = ["submitted", "payment_pending", "approved"]

function fulfillmentOpenCondition(sql: ReturnType<typeof getDb>) {
  // Match orderHasReturn and the workflow's handling of older shipping notifications.
  return sql`(
    qr.status = 'paid'
    AND qr.fulfillment_status IS DISTINCT FROM 'zurueckgepackt'
    AND NOT (
      COALESCE(qr.fulfillment_status IN ('versandt', 'ruecksendung_angekommen'), false)
      AND NOT COALESCE(
        qr.config_json->>'modus' = 'miete'
        OR LOWER(qr.config_json->>'station') = 'pro'
        OR (NULLIF(LOWER(qr.config_json->>'station'), '') <> 'keine'
          AND LOWER(COALESCE(NULLIF(qr.config_json->>'stationModus', ''), qr.config_json->>'modus', 'miete')) <> 'kauf'),
        false
      )
      AND (
        EXISTS (
          SELECT 1 FROM quote_order_operations operations
          WHERE operations.quote_id = qr.id AND operations.shipping_mail_sent_at IS NOT NULL
        )
        OR EXISTS (
          SELECT 1 FROM quote_fulfillment_events event
          WHERE event.quote_id = qr.id AND event.mail_sent
            AND event.to_status IN ('versand_beauftragt', 'versandt')
        )
      )
    )
  )`
}

export async function submitQuoteRequest(
  input: QuoteConfig,
  options?: { skipAvailabilityCheck?: boolean },
): Promise<{ success: boolean; error?: string; publicToken?: string }> {
  const lead = await getVerifiedLead()
  if (!lead) {
    return { success: false, error: "Bitte bestätigen Sie zuerst Ihre E-Mail" }
  }

  const parsed = publicQuoteConfigSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: `Ungültige Konfiguration: ${formatZodError(parsed.error)}` }
  }
  const config = parsed.data as QuoteConfig
  const price = rechnePreis(config)
  if (!price.gueltig) {
    return { success: false, error: price.fehler.join("; ") }
  }

  const stationProblem = showStationProblem(config.showDesign, config.station, config.gruppen)
  if (stationProblem) return { success: false, error: stationProblem }

  const hasRental = config.modus === "miete" ||
    (requiredStationCount(config) > 0 && warehouseStationMode(config) === "miete")
  if (hasRental && !config.von) {
    return { success: false, error: "Für Miete ist ein Eventbeginn erforderlich" }
  }
  if (config.logoId && !(await isLogoAvailableForNewQuote(config.logoId, lead.id))) {
    return { success: false, error: "Das Logo gehört nicht zu diesem Entwurf. Bitte lade es erneut hoch." }
  }

  // Soft-Submit: bei skipAvailabilityCheck (Konfigurator) Anfrage trotz knapper
  // Verfügbarkeit anlegen – Ampel/Hold bleiben Hinweis, blockieren aber nicht.
  if (config.von && !options?.skipAvailabilityCheck) {
    const availability = await checkProductAvailability({
      produkt: config.produkt,
      modus: config.modus,
      menge: config.menge,
      von: config.von,
      bis: config.bis || config.von,
      lieferzeit: config.lieferzeit,
    })
    if (!availability.verfuegbar) {
      return {
        success: false,
        error: `Nicht verfügbar im gewählten Zeitraum. Frei: ${availability.frei ?? 0}, benötigt: ${config.menge}`,
      }
    }
  }

  const result = await createQuoteWithHold({
    leadId: lead.id,
    config,
    price,
    source: "konfigurator",
  })

  return {
    success: result.success,
    error: result.error,
    publicToken: result.publicToken,
  }
}

const readPublicQuote = cache(getQuoteByTokenInternal)

export async function getQuoteByPublicToken(token: string): Promise<QuoteRequest | null> {
  return readPublicQuote(token)
}

export async function getPublicFulfillmentEvents(publicToken: string) {
  const quote = await getQuoteByPublicToken(publicToken)
  if (!quote) return []

  const expectedPlz = getQuoteAccessPlz(quote.config_json)
  if (angebotRequiresPlzGate(expectedPlz) && !(await hasAngebotAccess(publicToken))) {
    return []
  }

  const sql = getDb()
  const rows = await sql`
    SELECT to_status, created_at, tracking_number, versand_dienstleister
    FROM quote_fulfillment_events
    WHERE quote_id = ${quote.id}
    ORDER BY created_at ASC
  `
  return rows.map((row) => ({
    to_status: row.to_status as FulfillmentStatus,
    created_at: row.created_at as string,
    tracking_number: (row.tracking_number as string | null) ?? null,
    versand_dienstleister: (row.versand_dienstleister as string | null) ?? null,
  }))
}

// Auth-geschützte Variante für Client-/Server-Component-Zugriffe.
// Gibt bei fehlender Admin-Session null zurück (statt zu werfen), damit
// vorhandene Aufrufer mit optionalem Null-Handling nicht brechen.
export async function getQuoteById(id: number): Promise<QuoteRequest | null> {
  if (!(await isAuthenticated())) return null
  return getQuoteByIdInternal(id)
}

export async function listQuoteRequests(
  filters?: QuoteListFilters,
  options?: QuoteListOptions,
): Promise<QuoteListItem[]> {
  await requireRole(["ADMIN", "EDITOR"])

  const sql = getDb()
  const fulfillmentOpenOnly = filters?.status === "fulfillment_open"
  const fulfillmentOpen = fulfillmentOpenCondition(sql)
  const archivedOnly = filters?.archived === true
  const statusFilter =
    filters?.status === "active"
      ? ACTIVE_QUOTE_STATUSES
      : fulfillmentOpenOnly
        ? ["paid"]
        : filters?.status
          ? [filters.status]
          : null
  const safeLimit = Math.min(Math.max(Math.floor(options?.limit ?? 100), 1), 500)

  const offset = Number.isSafeInteger(options?.offset) ? Math.max(0, options?.offset ?? 0) : 0
  const search = filters?.search?.trim().slice(0, 120).replace(/^#(?=\d+$)/, "") || null

  const rows = options?.tableView
    ? await sql`
      SELECT
        qr.id,
        qr.lead_id,
        jsonb_build_object(
          'produkt', qr.config_json->>'produkt',
          'modus', qr.config_json->>'modus',
          'station', qr.config_json->>'station',
          'stationModus', qr.config_json->>'stationModus',
          'druck', COALESCE((qr.config_json->>'druck')::boolean, false),
          'kontaktFirma', qr.config_json->>'kontaktFirma',
          'kontaktName', qr.config_json->>'kontaktName'
        ) AS config_json,
        jsonb_build_object(
          'gesamt_netto', COALESCE((qr.price_snapshot_json->>'gesamt_netto')::numeric, 0)
        ) AS price_snapshot_json,
        qr.status,
        qr.source,
        qr.offer_payment_mode,
        qr.manual_submission_id,
        qr.offer_email_sent_at,
        qr.sevdesk_sent_at,
        qr.offer_draft_rejected_at, qr.offer_pdf_changed_at,
        qr.sevdesk_order_id, qr.sevdesk_order_number,
        qr.offer_pdf_filename,
        qr.booking_id,
        qr.rejection_reason,
        qr.external_ref,
        qr.notes,
        qr.submitted_at,
        qr.approved_at,
        qr.paid_at,
        qr.payment_received_at,
        qr.stripe_uses_sevdesk_invoice,
        qr.expires_at,
        qr.cancelled_at,
        qr.fulfillment_status,
        qr.archived_at,
        qr.created_at,
        qr.updated_at,
        l.email AS lead_email,
        ${fulfillmentOpen} AS fulfillment_open,
        invoice.sevdesk_invoice_id IS NOT NULL AS invoice_created,
        invoice.sent_at IS NOT NULL AS invoice_sent
      FROM quote_requests qr
      JOIN leads l ON l.id = qr.lead_id
      LEFT JOIN quote_sevdesk_invoices invoice
        ON qr.status = 'payment_pending' AND invoice.quote_id = qr.id AND invoice.sevdesk_order_id = qr.sevdesk_order_id
      WHERE qr.status != 'draft'
        AND (${statusFilter}::text[] IS NULL OR qr.status = ANY(${statusFilter}::text[]))
        AND (${!fulfillmentOpenOnly}::boolean OR ${fulfillmentOpen})
        AND (${filters?.source ?? null}::text IS NULL OR
          (CASE WHEN qr.source = 'manual' AND qr.external_ref LIKE 'forwarded-email:%'
            THEN 'n8n_email' ELSE qr.source END) = ${filters?.source ?? null}
        )
        AND (
          (${archivedOnly}::boolean AND qr.archived_at IS NOT NULL)
          OR (NOT ${archivedOnly}::boolean AND qr.archived_at IS NULL)
        )
        AND (${search}::text IS NULL OR strpos(lower(concat_ws(' ', qr.id, qr.booking_id, qr.sevdesk_order_number,
          l.email, l.name, l.firma, qr.config_json->>'kontaktFirma', qr.config_json->>'kontaktName',
          qr.config_json->>'produkt', qr.config_json->>'modus', replace(qr.price_snapshot_json->>'gesamt_netto', '.', ',')
        )), lower(${search})) > 0)
      ORDER BY qr.submitted_at DESC NULLS LAST, qr.created_at DESC, qr.id DESC
      LIMIT ${safeLimit} OFFSET ${offset}
    `
    : await sql`
      SELECT qr.*, l.email AS lead_email, ${fulfillmentOpen} AS fulfillment_open
      FROM quote_requests qr
      JOIN leads l ON l.id = qr.lead_id
      WHERE qr.status != 'draft'
        AND (${statusFilter}::text[] IS NULL OR qr.status = ANY(${statusFilter}::text[]))
        AND (${!fulfillmentOpenOnly}::boolean OR ${fulfillmentOpen})
        AND (${filters?.source ?? null}::text IS NULL OR qr.source = ${filters?.source ?? null})
        AND (
          (${archivedOnly}::boolean AND qr.archived_at IS NOT NULL)
          OR (NOT ${archivedOnly}::boolean AND qr.archived_at IS NULL)
        )
        AND (${search}::text IS NULL OR strpos(lower(concat_ws(' ', qr.id, qr.booking_id, qr.sevdesk_order_number,
          l.email, l.name, l.firma, qr.config_json->>'kontaktFirma', qr.config_json->>'kontaktName',
          qr.config_json->>'produkt', qr.config_json->>'modus', replace(qr.price_snapshot_json->>'gesamt_netto', '.', ',')
        )), lower(${search})) > 0)
      ORDER BY qr.submitted_at DESC NULLS LAST, qr.created_at DESC, qr.id DESC
      LIMIT ${safeLimit} OFFSET ${offset}
    `

  return rows.map(({ invoice_created, invoice_sent, fulfillment_open, ...row }) => ({
    ...mapQuoteRow(row),
    invoiceStatus: invoice_sent ? "sent" : invoice_created ? "created" : null,
    fulfillmentOpen: fulfillment_open === true,
  }))
}

export async function getQuoteRequestStats(options?: {
  archived?: boolean
}): Promise<Record<string, number>> {
  await requireRole(["ADMIN", "EDITOR"])
  const sql = getDb()
  const archivedOnly = options?.archived === true
  const statusRows = await sql`
    SELECT qr.status, COUNT(*)::int AS cnt,
      COUNT(*) FILTER (WHERE ${fulfillmentOpenCondition(sql)})::int AS fulfillment_open
    FROM quote_requests qr
    WHERE qr.status != 'draft'
      AND (qr.archived_at IS NOT NULL) = ${archivedOnly}
    GROUP BY qr.status
  `
  const stats: Record<string, number> = { fulfillment_open: 0 }
  for (const row of statusRows) {
    stats[row.status as string] = row.cnt as number
    if (!archivedOnly && row.status === "paid") stats.fulfillment_open = Number(row.fulfillment_open)
  }
  return stats
}

type QuoteClosure = { kind: "reject"; reasonId: RejectionReasonId } | { kind: "cancel" }
const MAIL_PREVIEW_ID = /^[a-f0-9]{64}$/

export async function previewQuoteApprovalEmail(quoteId: number, paymentMode: OfferPaymentMode) {
  await requireRole(["ADMIN"])
  if (!["manual", "stripe"].includes(paymentMode)) return null
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return null
  const draft = await prepareApprovalMail(quote, paymentMode, computeOfferExpiry().toISOString())
  if (!draft) return null
  const { pdf, ...preview } = draft
  return { ...preview, attachment: pdf?.filename }
}

export async function adminApproveQuote(quoteId: number, options?: { skipStripe?: boolean; message?: OrderEmailMessage; previewId?: string }) {
  await requireRole(["ADMIN"])
  const message = orderEmailMessageSchema.safeParse(options?.message)
  if (!message.success || typeof options?.previewId !== "string" || !MAIL_PREVIEW_ID.test(options.previewId)) {
    return { success: false, error: "Bitte die aktuelle Angebotsmail prüfen und den Versand bestätigen." }
  }
  return approveQuoteRequest(quoteId, { skipStripe: options.skipStripe, message: message.data, previewId: options.previewId })
}

export async function previewQuoteClosureEmail(quoteId: number, action: QuoteClosure) {
  await requireRole(["ADMIN"])
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return null
  if (action.kind === "cancel") return prepareQuoteClosureMail(quote, "cancelled", DEFAULT_QUOTE_CANCEL_REASON)
  if (action.kind !== "reject" || !getRejectionReasonById(action.reasonId)) return null
  return prepareQuoteClosureMail(quote, "rejected", getRejectionMessage(action.reasonId))
}

export async function adminCloseQuote(quoteId: number, action: QuoteClosure, confirmation?: { previewId: string }) {
  await requireRole(["ADMIN"])
  const previewId = confirmation?.previewId
  if (confirmation !== undefined && (typeof previewId !== "string" || !MAIL_PREVIEW_ID.test(previewId))) {
    return { success: false, error: "Bitte die Mailvorschau öffnen und den Versand bestätigen." }
  }
  if (action.kind === "cancel") return cancelQuoteRequest(quoteId, DEFAULT_QUOTE_CANCEL_REASON, previewId)
  if (action.kind !== "reject" || !getRejectionReasonById(action.reasonId)) {
    return { success: false, error: "Ungültiger Ablehnungsgrund." }
  }
  return rejectQuoteRequest(quoteId, action.reasonId, previewId)
}

export async function previewOrderMailRecipients(quoteId: number) {
  await requireRole(["ADMIN"])
  const quote = await getQuoteByIdInternal(quoteId)
  return quote?.lead_email && !quote.archived_at ? getEmailRecipients(quote.lead_email) : null
}

export async function adminMarkQuotePaid(
  quoteId: number,
  input?: { paymentMethod?: PaymentMethod; paymentNote?: string; allowMissingSaleStock?: boolean },
) {
  await requireRole(["ADMIN"])
  if (input?.paymentMethod && !["manual", "bank_transfer"].includes(input.paymentMethod)) {
    return { success: false, error: "Ungültige Zahlungsart." }
  }
  return finalizeQuoteAsPaid(quoteId, {
    paymentMethod: input?.paymentMethod || "bank_transfer",
    paymentNote: input?.paymentNote,
    allowMissingSaleStock: input?.allowMissingSaleStock === true,
    requireReviewedInvoice: true,
  })
}

export async function adminFinalizeOutstandingSaleBooking(quoteId: number) {
  await requireRole(["ADMIN"])
  return finalizeOutstandingSaleBooking(quoteId)
}

export async function adminRetryStripeWarehouse(quoteId: number) {
  await requireRole(["ADMIN"])
  return retryStripeWarehouse(quoteId)
}

/** Aktive Aufträge archivieren und ihre Reservierung freigeben. */
export async function archiveQuote(
  quoteId: number,
): Promise<{ success: boolean; error?: string }> {
  await requireRole(["ADMIN", "EDITOR"])

  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return { success: false, error: "Auftrag nicht gefunden" }

  if (QUOTE_CANCELLABLE_STATUSES.includes(quote.status)) {
    const cancelled = await cancelQuoteRequest(quoteId, "Archiviert")
    if (!cancelled.success) return cancelled
  }

  const sql = getDb()
  const rows = await sql`
    UPDATE quote_requests
    SET archived_at = COALESCE(archived_at, NOW()), updated_at = NOW()
    WHERE id = ${quoteId}
    RETURNING id
  `
  if (!rows.length) return { success: false, error: "Auftrag nicht gefunden" }
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return { success: true }
}

export async function unarchiveQuote(
  quoteId: number,
): Promise<{ success: boolean; error?: string }> {
  await requireRole(["ADMIN", "EDITOR"])
  const sql = getDb()
  const rows = await sql`
    UPDATE quote_requests
    SET archived_at = NULL, updated_at = NOW()
    WHERE id = ${quoteId}
    RETURNING id
  `
  if (!rows.length) return { success: false, error: "Auftrag nicht gefunden" }
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return { success: true }
}
