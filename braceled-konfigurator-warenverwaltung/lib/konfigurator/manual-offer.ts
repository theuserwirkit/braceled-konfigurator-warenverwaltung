import "server-only"

import { createHash, randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { reserveQuoteStock } from "@/lib/actions/quote-booking-internal"
import { getOrCreateVerifiedLeadForEmail } from "@/lib/actions/leads-internal"
import { getQuoteOfferPdfForEmail } from "@/lib/actions/quote-offer-pdf-internal"
import { quoteConfigSchema, formatZodError } from "@/lib/api-schemas"
import {
  approveQuoteRequest,
  createQuoteWithHold,
  ensureQuoteReservation,
  getQuoteByIdInternal,
} from "@/lib/quotes-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { computeOfferExpiry } from "./angebot-annahme"
import { getEmailRecipients, renderEmailPreview, sendTemplatedEmail } from "./email"
import { EMAIL_OFFER_INBOX, emailFingerprintPattern, forwardedEmailReference, getEmailFingerprint, isForwardedEmailReference } from "./email-offer-reference"
import { configForEmailOfferMode, EMAIL_OFFER_MODE_LABELS, type AcceptedEmailOfferData, type EmailOfferMode } from "./email-offer-draft"
import { gruppenVerteilungGueltig } from "./gruppen-config"
import { MAX_MENGE, MENGE_STEP, MIN_MENGE, TEXTILBAND_MAX_GRUPPEN } from "./product-info"
import { daysUntilEvent } from "./availability-stress"
import { applyLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, isTechnikerAllowed, workdaysUntilEvent } from "./lieferpaket"
import { getFlexRentalWindow } from "./logistics-timeline"
import { saveLogoForLead } from "./logo-storage"
import { resolveKanalanzahlForConfig } from "./resolve-kanalanzahl"
import { isSevdeskConfigured } from "./sevdesk"
import {
  createSevdeskOrderForQuote,
  downloadSevdeskOfferPdf,
  findSevdeskOffer,
  markSevdeskOfferAsEmailed,
  readSevdeskOfferRevision,
  renderSevdeskDraftPdf,
  syncSevdeskOfferPayment,
} from "./sevdesk-offer"
import { prepareSevdeskDraft, SevdeskCreationPending } from "./sevdesk-draft"
import { isStripeConfigured } from "./stripe"
import {
  getOfferDraftPaymentError, isStripeFeeRateBps, priceWithOfferPayment, type StripeFeeRateBps,
} from "./stripe-offer-fee"
import { ensureInitialQuoteVersion, snapshotOfferPdfOntoLatestVersion } from "./quote-versions"
import type { QuoteConfig, QuoteRequest } from "./types"
import type { OrderEmailMessage } from "./order-email"
import { withDefaultEventEnd } from "./event-period"
import {
  getBillingPostalCodeRules, isBillingPostalCode, MAX_BILLING_POSTAL_CODE_LENGTH, normalizeBillingPostalCode, resolveBillingCountry,
} from "./billing-country"

export const manualSubmissionSchema = z.object({
  requestId: z.uuid(),
  emailFingerprint: z.string().regex(emailFingerprintPattern).optional(),
  email: z.string().trim().toLowerCase().max(255).pipe(z.email()),
  notes: z.string().trim().max(5000),
  paymentMode: z.enum(["stripe", "manual"]),
  stripeFeeRateBps: z.custom<StripeFeeRateBps>(isStripeFeeRateBps, "Bitte den Stripe-Zuschlag prüfen.").optional(),
  config: quoteConfigSchema.strip().extend({
    kontaktName: z.string().trim().min(1).max(200),
    kontaktFirma: z.string().trim().min(1).max(200),
    kontaktTelefon: z.string().trim().max(50).optional().transform((value) => value || undefined),
    kontaktStrasse: z.string().trim().min(1).max(300),
    kontaktPlz: z.string().trim().min(1).max(MAX_BILLING_POSTAL_CODE_LENGTH),
    kontaktOrt: z.string().trim().min(1).max(200),
    szenario: z.string().trim().min(1).max(200),
    technikerAdresse: z.string().trim().min(1).max(500),
    von: z.iso.date(),
    bis: z.iso.date().optional(),
    eventEndDerived: z.literal(true).optional(),
    modus: z.enum(["miete", "kauf"]),
    variante: z.enum(["standard", "premium"]).optional(),
    druckArt: z.enum(["logo", "vollflaechig"]).optional(),
    druckOptional: z.boolean().optional(),
    menge: z.number().int().min(MIN_MENGE).max(MAX_MENGE).multipleOf(MENGE_STEP),
    gruppen: z.number().int().min(0).max(20),
    staffFineGroups: z.literal(true).optional(),
    gruppenGroessen: z.array(z.number().int()).max(20).optional(),
    technikerTage: z.number().int().positive().optional(),
    technikerKm: z.number().int().nonnegative().optional(),
    lieferpaket: z.enum(["regulaer", "express", "eil"]),
  }).omit({ logoId: true, kanalanzahl: true, showDesign: true }).transform((config) => {
    const kontaktLand = resolveBillingCountry(config.kontaktLand, config.kontaktPlz, config.land)
    return withDefaultEventEnd({ ...config, kontaktLand, kontaktPlz: normalizeBillingPostalCode(config.kontaktPlz) })
  }).superRefine((config, context) => {
    if (!isBillingPostalCode(config.kontaktPlz, config.kontaktLand)) {
      context.addIssue({ code: "custom", path: ["kontaktPlz"], message: getBillingPostalCodeRules(config.kontaktLand).error })
    }
  }),
})

export type ManualOfferSubmission = z.infer<typeof manualSubmissionSchema>

type ManualOfferPreview = {
  id: string
  subject: string
  body: string
  recipient: string
  cc: string[]
  attachment: string
  editable?: boolean
}

export type ManualOfferResult = {
  success: boolean
  error?: string
  quoteId?: number
  orderNumber?: string
  preview?: ManualOfferPreview
  retryable?: boolean
}

type ManualOfferJob = {
  id: number
  manual_submission_id: string
  email_dispatch_key?: string | null
  offer_email_sent_at: string | null
  sevdesk_sent_at: string | null
  offer_draft_rejected_at?: string | null
  offer_pdf_changed_at?: string | null
  email_dispatch_message?: OrderEmailMessage | null
}

export function getManualOfferConfigurationError(stage: "prepare" | "send" = "prepare") {
  if (!isSevdeskConfigured()) return "Die sevdesk-Anbindung ist nicht eingerichtet."
  if (stage === "prepare") return null
  if (!process.env.RESEND_API_KEY) return "Der E-Mail-Versand ist nicht eingerichtet."
  if (!process.env.LEAD_SESSION_SECRET && (process.env.NODE_ENV === "production" || !process.env.WRISTLINK_PASSWORD)) {
    return "Der Kundenzugang zum Angebotslink ist nicht eingerichtet."
  }
  return null
}

type StaffOfferConfig = ManualOfferSubmission["config"]

function getGroupConfigurationError(config: StaffOfferConfig) {
  if (config.station !== "pro") {
    return config.gruppen > 0 || config.staffFineGroups ? "Gruppenprogrammierung benötigt eine PRO-Basisstation." : null
  }
  if (config.produkt === "textilband" && config.gruppen > TEXTILBAND_MAX_GRUPPEN) {
    return `Textilband unterstützt höchstens ${TEXTILBAND_MAX_GRUPPEN} Gruppen.`
  }
  if (config.gruppenGroessen?.length === config.gruppen &&
    gruppenVerteilungGueltig(config.gruppenGroessen, config.menge, config.staffFineGroups)) return null
  return config.staffFineGroups
    ? "Kleine Gruppen müssen zusammen genau der Gesamtmenge entsprechen und jeweils mindestens 3 Bänder enthalten."
    : "Die Gruppengrößen müssen in 50er-Schritten zur Gesamtmenge passen."
}

function getConfigurationError(config: StaffOfferConfig) {
  const days = workdaysUntilEvent(config.von)
  if (config.bis && config.bis < config.von) return "Das Eventende liegt vor dem Beginn."
  if (!isLieferpaketAllowed(config.lieferpaket, days)) return "Das Lieferpaket hat zu wenig Vorlauf."
  if (config.flexRueckgabe && !isFlexRueckgabeAllowed(days, config.lieferpaket)) {
    return "Flex-Rückgabe ist für dieses Lieferpaket oder diesen Termin nicht verfügbar."
  }
  const groupError = getGroupConfigurationError(config)
  if (groupError) return groupError
  if (config.techniker && (
    config.station !== "pro" ||
    !isTechnikerAllowed(daysUntilEvent(config.von)) ||
    !config.technikerTage || config.technikerKm == null || !config.technikerSteuerpult
  )) {
    return "Für den Techniker sind PRO-Station, ausreichender Vorlauf, Einsatztage, Entfernung und Steuerpult erforderlich."
  }
  if ((config.vorprogrammiertZusenden || config.repeaterBasisstation) && config.station !== "pro") {
    return "Für die gewählten Zusatzoptionen ist eine PRO-Station erforderlich."
  }
  return null
}

export type ManualOfferAction = "prepare" | "preview" | "send" | "reject" | "reimport" | "sync"
export type EmailOfferPdfAction = "delete_pdf" | "refresh_pdf" | "recreate_offer"

async function importReviewedSevdeskDraft(
  quote: QuoteRequest, query: TxQuery, previousOrderId = quote.sevdesk_order_id,
): Promise<ManualOfferResult> {
  const { id: quoteId, sevdesk_order_id: orderId } = quote
  if (!orderId) return { success: false, quoteId, error: "Der sevDesk-Entwurf fehlt." }

  const revision = await readSevdeskOfferRevision(quote)
  if (!revision.success) return { success: false, quoteId, error: revision.error }
  const pdf = await renderSevdeskDraftPdf(orderId, quoteId)
  const afterRender = await readSevdeskOfferRevision(quote)
  if (!afterRender.success || JSON.stringify(afterRender) !== JSON.stringify(revision)) {
    return { success: false, quoteId, error: "Das Angebot wurde während des PDF-Abrufs geändert. Starte den Import erneut." }
  }

  const {
    orderNumber, success: _success, stripe_offer_fee_net_cents: fee,
    stripe_offer_fee_needs_sync: needsSync, ...price
  } = revision
  const { stripe_offer_fee_needs_sync: _sync, stripe_offer_fee_net_cents: _previousFee, ...previousPrice } = quote.price_snapshot_json
  const priceSnapshot = {
    ...previousPrice, ...price,
    ...(fee != null ? { stripe_offer_fee_net_cents: fee } : {}),
    ...(needsSync ? { stripe_offer_fee_needs_sync: true } : {}),
  }
  await snapshotOfferPdfOntoLatestVersion(quoteId, query)
  const [imported] = await query(`
    WITH revised AS (
      UPDATE quote_requests SET sevdesk_order_number = $2, price_snapshot_json = $3::jsonb,
        sevdesk_order_id = $7,
        offer_pdf_filename = $4, offer_pdf_data = $5, offer_pdf_mime_type = 'application/pdf',
        offer_pdf_changed_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = 'submitted' AND archived_at IS NULL
        AND offer_email_sent_at IS NULL AND email_dispatch_key IS NULL AND sevdesk_order_id = $6
      RETURNING id, config_json, price_snapshot_json, offer_pdf_filename, offer_pdf_data, offer_pdf_mime_type
    )
    INSERT INTO quote_request_versions (
      quote_request_id, version_number, config_json, price_snapshot_json,
      availability_level, availability_label, changed_by, change_summary,
      offer_pdf_filename, offer_pdf_data, offer_pdf_mime_type
    )
    SELECT revised.id, COALESCE(previous.version_number, 0) + 1, revised.config_json, revised.price_snapshot_json,
      COALESCE(previous.availability_level, 'green'), previous.availability_label, 'admin', $8,
      revised.offer_pdf_filename, revised.offer_pdf_data, revised.offer_pdf_mime_type
    FROM revised LEFT JOIN LATERAL (
      SELECT version_number, availability_level, availability_label FROM quote_request_versions
      WHERE quote_request_id = revised.id ORDER BY version_number DESC LIMIT 1
    ) previous ON TRUE
    RETURNING id
  `, [quoteId, orderNumber, JSON.stringify(priceSnapshot), pdf.filename, pdf.pdfBuffer, previousOrderId, orderId,
    previousOrderId === orderId ? "sevDesk-Angebot aktualisiert" : "sevDesk-Angebot neu erstellt"])
  return imported
    ? { success: true, quoteId, orderNumber }
    : { success: false, quoteId, error: "Der Angebotsentwurf hat sich geändert." }
}

async function reviseManualOffer(quoteId: number, action: "reject" | "reimport", query: TxQuery): Promise<ManualOfferResult> {
  const quote = await getQuoteByIdInternal(quoteId, query)
  const requiredStatus = action === "reject" ? "draft_ready" : "draft_rejected"
  if (!quote || quote.status !== "submitted" || quote.archived_at ||
      quote.manual_offer_delivery !== requiredStatus || !quote.sevdesk_order_id) {
    return { success: false, quoteId, error: "Der Angebotsentwurf hat sich geändert. Bitte lade den Auftrag neu." }
  }
  if (action === "reimport") return importReviewedSevdeskDraft(quote, query)

  await snapshotOfferPdfOntoLatestVersion(quoteId, query)
  const [rejected] = await query(`
    UPDATE quote_requests SET offer_draft_rejected_at = NOW(), updated_at = NOW(),
      offer_pdf_filename = NULL, offer_pdf_data = NULL, offer_pdf_mime_type = NULL, offer_pdf_changed_at = NULL
    WHERE id = $1 AND status = 'submitted' AND archived_at IS NULL
      AND offer_email_sent_at IS NULL AND email_dispatch_key IS NULL AND offer_pdf_data IS NOT NULL
    RETURNING id
  `, [quoteId])
  return rejected
    ? { success: true, quoteId }
    : { success: false, quoteId, error: "Der Angebotsentwurf hat sich geändert." }
}

async function renderManualOfferMail(quote: QuoteRequest, recipient: string, job: ManualOfferJob) {
  const paymentMode = quote.offer_payment_mode === "stripe" && (quote.status === "approved" || isStripeConfigured())
    ? "stripe"
    : "manual"
  const expiresAt = quote.status === "approved" ? quote.expires_at : computeOfferExpiry().toISOString()
  const [content, pdf, recipients] = await Promise.all([
    renderEmailPreview({
      templateKey: paymentMode === "stripe" ? "quote_approved_stripe" : "quote_approved_manual",
      quote: { ...quote, status: "approved", offer_payment_mode: paymentMode, expires_at: expiresAt },
      leadEmail: recipient,
    }),
    getQuoteOfferPdfForEmail(quote.id),
    getEmailRecipients(recipient),
  ])
  if (!content || !pdf) return null

  const id = createHash("sha256")
    .update(JSON.stringify([
      quote.id, quote.sevdesk_order_id, job.offer_draft_rejected_at,
      paymentMode, recipients, job.email_dispatch_message ?? content, pdf.filename,
      ...(job.offer_pdf_changed_at ? [job.offer_pdf_changed_at] : []),
    ]))
    .update(pdf.data)
    .digest("hex")
  return {
    preview: { id, ...(job.email_dispatch_message ?? content), recipient, cc: recipients.cc, attachment: pdf.filename, editable: !job.email_dispatch_message },
    pdf, paymentMode, expiresAt,
  }
}

async function ensureManualOfferHold(quote: QuoteRequest) {
  if (quote.status !== "submitted" && quote.status !== "approved") return null
  const hold = await withInteractiveTransaction((query) => ensureQuoteReservation(quote.id, query))
  return hold.success ? null : hold.error || "Die Warenreservierung konnte nicht abgeschlossen werden."
}

async function continueManualOffer(
  job: ManualOfferJob,
  query: TxQuery,
  action: ManualOfferAction,
  previewId?: string,
  message?: OrderEmailMessage,
): Promise<ManualOfferResult> {
  const quoteId = job.id
  const sql = getDb()
  let stage = "Der Auftrag konnte nicht geladen werden."
  try {
    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote || quote.source !== "manual" || quote.archived_at) {
      return { success: false, error: "Auftrag nicht gefunden." }
    }
    if (job.email_dispatch_key && !job.offer_email_sent_at) {
      return { success: false, quoteId, error: "Bitte die Versandfreigabe in der E-Mail-Anfrage fortsetzen." }
    }
    if (action === "reject" || action === "reimport") {
      stage = action === "reject"
        ? "Der Entwurf konnte nicht abgelehnt werden."
        : "Das überarbeitete sevdesk-Angebot konnte nicht importiert werden. Bitte erneut versuchen."
      return await reviseManualOffer(quoteId, action, query)
    }
    if (action === "preview" && job.offer_email_sent_at) {
      return { success: false, quoteId, error: "Das Angebot wurde bereits versendet." }
    }
    if (quote.manual_offer_delivery === "draft_rejected") {
      return { success: false, quoteId, error: "Bitte das überarbeitete Angebot aus sevdesk importieren." }
    }
    if (job.offer_email_sent_at && (job.sevdesk_sent_at || action === "prepare")) {
      return { success: true, quoteId, orderNumber: quote.sevdesk_order_number ?? undefined }
    }
    if (!job.offer_email_sent_at) {
      if (action === "sync") {
        return { success: false, quoteId, error: "Für diesen Auftrag steht die Freigabe noch aus." }
      }
      if (action === "send" && isForwardedEmailReference(quote.external_ref)) {
        const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [quote.external_ref])
        if (!lock?.acquired) return { success: false, quoteId, error: "Die E-Mail-Anfrage wird bereits bearbeitet.", retryable: true }
        if (await emailOfferDraftIsStale(quoteId)) {
          return { success: false, quoteId, error: "Bitte zuerst den PDF-Entwurf mit den akzeptierten Daten aktualisieren." }
        }
      }
      if (action !== "prepare" && quote.manual_offer_delivery !== "draft_ready") {
        return { success: false, quoteId, error: "Bitte zuerst den Angebotsentwurf erstellen und prüfen." }
      }
      if (!quote.offer_payment_mode || !quote.lead_email || !["submitted", "approved"].includes(quote.status)) {
        return { success: false, quoteId, error: "Der Auftrag kann in diesem Status nicht versendet werden." }
      }
      if (quote.status === "submitted" && action !== "prepare") {
        const paymentError = getOfferDraftPaymentError(quote.price_snapshot_json, quote.offer_payment_mode, isStripeConfigured())
        if (paymentError) return { success: false, quoteId, error: paymentError }
      }
      if (quote.status === "approved" && quote.expires_at && Date.parse(quote.expires_at) <= Date.now()) {
        return { success: false, quoteId, error: "Die Angebotsfrist ist abgelaufen." }
      }

      stage = "Die Mailvorschau konnte nicht geladen werden."
      const mail = action === "prepare" ? null : await renderManualOfferMail(quote, quote.lead_email, job)
      if (action === "preview") {
        return mail
          ? { success: true, quoteId, preview: mail.preview }
          : { success: false, quoteId, error: stage }
      }
      if (action === "send" && (!mail || mail.preview.id !== previewId)) {
        return { success: false, quoteId, error: "Das Angebot oder die Mail hat sich geändert. Bitte öffne die Vorschau erneut." }
      }
      const configurationError = getManualOfferConfigurationError(action)
      if (configurationError) return { success: false, quoteId, error: configurationError }

      stage = "Die Warenreservierung konnte nicht abgeschlossen werden."
      const preparePairedPurchase = action === "prepare" && quote.config_json.modus === "kauf" &&
        isForwardedEmailReference(quote.external_ref)
      const holdError = !preparePairedPurchase && (action === "prepare" || quote.status === "approved")
        ? await ensureManualOfferHold(quote) : null
      // An internal intake draft can be reviewed while staff clarifies stock.
      // Both individual and combined dispatch still require a valid rental hold.
      if (holdError && action !== "prepare") {
        return { success: false, quoteId, error: holdError }
      }

      if (action === "prepare") {
        stage = "Das sevdesk-Angebot oder PDF konnte nicht erstellt werden."
        const offer = await prepareSevdeskDraft(quote, query)
        return { success: true, quoteId, orderNumber: offer.orderNumber ?? undefined }
      }
      if (!mail) return { success: false, quoteId, error: "Die Mailvorschau fehlt." }
      const sentMessage = job.email_dispatch_message ?? message
      if (!sentMessage) return { success: false, quoteId, error: "Bitte die Mailvorschau prüfen und den Versand bestätigen." }
      if (quote.status === "submitted") {
        stage = "Der Auftrag konnte nicht zur Angebotsannahme freigegeben werden."
        const approved = await approveQuoteRequest(quoteId, {
          skipStripe: mail.paymentMode === "manual",
          deferCustomerEmail: true,
          offerExpiresAt: mail.expiresAt ?? undefined,
        })
        if (!approved.success) return { success: false, quoteId, error: approved.error || stage }
      }

      stage = "Die Angebotsmail konnte nicht versendet werden."
      const delivered = await withInteractiveTransaction(async (write) => {
        const current = await getQuoteByIdInternal(quoteId, write)
        if (!current || current.status !== "approved" || !current.offer_payment_mode || current.archived_at
          || current.lead_email !== mail.preview.recipient || current.sevdesk_order_id !== quote?.sevdesk_order_id) {
          return { success: false, quoteId, error: "Der Auftragsstatus hat sich geändert." }
        }
        const currentPdf = await getQuoteOfferPdfForEmail(quoteId)
        if (!currentPdf || currentPdf.filename !== mail.pdf.filename || !mail.pdf.data.equals(currentPdf.data)) {
          return { success: false, quoteId, error: "Das Angebots-PDF hat sich geändert. Bitte öffne die Vorschau erneut." }
        }
        if (!job.email_dispatch_message) {
          await write("UPDATE quote_requests SET email_dispatch_message = $2 WHERE id = $1", [quoteId, JSON.stringify(sentMessage)])
        }
        const sent = await sendTemplatedEmail({
          email: mail.preview.recipient,
          reviewedRecipients: { to: mail.preview.recipient, cc: mail.preview.cc },
          subject: sentMessage.subject,
          text: sentMessage.body,
          attachments: [{ filename: mail.pdf.filename, content: mail.pdf.data }],
          idempotencyKey: `braceled-manual-offer/${job.manual_submission_id}/${current.sevdesk_order_id}`,
        })
        if (!sent.success) {
          console.error("Manual offer email failed:", sent.error)
          return { success: false, quoteId, error: stage }
        }
        await write("UPDATE quote_requests SET offer_email_sent_at = NOW(), email_dispatch_message = $2 WHERE id = $1", [quoteId, JSON.stringify(sentMessage)])
        return { success: true }
      })
      if (!delivered.success) return delivered
      if (isForwardedEmailReference(quote.external_ref)) revalidatePath(EMAIL_OFFER_INBOX)
    }

    stage = "Die Kundenmail wurde versendet. Der Versandstatus in sevdesk konnte noch nicht aktualisiert werden."
    if (!quote.sevdesk_order_id) throw new Error("sevdesk-Angebots-ID fehlt")
    await markSevdeskOfferAsEmailed(quote.sevdesk_order_id)
    await sql`UPDATE quote_requests SET sevdesk_sent_at = NOW() WHERE id = ${quoteId}`
    return { success: true, quoteId, orderNumber: quote.sevdesk_order_number ?? undefined }
  } catch (error) {
    console.error("Manual offer failed:", quoteId, stage, error)
    return { success: false, quoteId, error: error instanceof SevdeskCreationPending ? error.message : stage,
      retryable: action === "prepare" || action === "reimport" }
  } finally {
    if (action !== "preview") {
      revalidatePath("/warenverwaltung/auftraege")
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    }
  }
}

async function tryManualOfferLock(query: TxQuery, requestId: string) {
  const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [
    `braceled-manual-offer:${requestId}`,
  ])
  return Boolean(lock?.acquired)
}

async function withManualOfferLock(requestId: string, fn: (query: TxQuery) => Promise<ManualOfferResult>) {
  return withInteractiveTransaction(async (query) => {
    if (!(await tryManualOfferLock(query, requestId))) return { success: false, error: "Der Auftrag wird bereits verarbeitet.", retryable: true }
    return fn(query)
  })
}

export async function emailOfferDraftIsStale(quoteId: number) {
  const sql = getDb()
  const [row] = await sql`
    SELECT intake.accepted_data->'requestIds'->>(qr.config_json->>'modus') AS expected,
      qr.manual_submission_id
    FROM quote_requests AS qr JOIN email_offer_intakes AS intake ON intake.external_ref = qr.external_ref
    WHERE qr.id = ${quoteId} AND qr.source = 'manual' AND intake.accepted_data IS NOT NULL
  `
  return Boolean(row?.expected && row.expected !== row.manual_submission_id)
}

async function reviseEmailOfferDraft(
  quoteId: number, previousRequestId: string, requestId: string, email: string, config: QuoteConfig,
  price: ReturnType<typeof rechnePreis>, notes: string, paymentMode: QuoteRequest["offer_payment_mode"], query: TxQuery,
): Promise<ManualOfferResult> {
  const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [
    `braceled-manual-offer:${previousRequestId}`,
  ])
  if (!lock?.acquired) return { success: false, quoteId, error: "Der Entwurf wird bereits bearbeitet.", retryable: true }
  const quote = await getQuoteByIdInternal(quoteId, query)
  if (!quote || quote.status !== "submitted" || quote.archived_at || quote.lead_email?.toLowerCase() !== email) {
    return { success: false, quoteId, error: "Dieser Entwurf kann nur mit gleichem Empfänger aktualisiert werden." }
  }
  if (!quote.sevdesk_order_id || !quote.sevdesk_order_number) {
    return { success: false, quoteId, error: "Der bestehende sevDesk-Entwurf muss zuerst fertiggestellt werden." }
  }

  const stockFields = ["modus", "produkt", "menge", "kanalanzahl", "von", "bis", "station", "stationModus", "repeaterBasisstation"] as const
  const previousWindow = getFlexRentalWindow(quote.config_json)
  const nextWindow = getFlexRentalWindow(config)
  const release = stockFields.some((field) => quote.config_json[field] !== config[field]) ||
    previousWindow?.from.getTime() !== nextWindow?.from.getTime() || previousWindow?.to.getTime() !== nextWindow?.to.getTime()
  try {
    await snapshotOfferPdfOntoLatestVersion(quoteId, query)
    await createSevdeskOrderForQuote({ ...quote, config_json: config, price_snapshot_json: price, notes }, quote.sevdesk_order_number, quote.sevdesk_order_id)
    const pdf = await renderSevdeskDraftPdf(quote.sevdesk_order_id, quoteId)
    const updated = await query(`
      WITH revised AS (
        UPDATE quote_requests
        SET config_json = $2::jsonb, price_snapshot_json = $3::jsonb, notes = $4,
          offer_payment_mode = $5, manual_submission_id = $6, offer_pdf_filename = $7,
          offer_pdf_data = $8, offer_pdf_mime_type = 'application/pdf',
          booking_id = CASE WHEN $9::boolean THEN NULL ELSE booking_id END,
          reservation_expires_at = CASE WHEN $9::boolean THEN NULL ELSE reservation_expires_at END,
          expires_at = CASE WHEN $9::boolean THEN NULL ELSE expires_at END, updated_at = NOW()
        WHERE id = $1 AND status = 'submitted' AND archived_at IS NULL AND booking_id IS NOT DISTINCT FROM $10::integer
          AND offer_email_sent_at IS NULL AND email_dispatch_key IS NULL AND manual_submission_id = $11
        RETURNING id, config_json, price_snapshot_json, offer_pdf_filename, offer_pdf_data, offer_pdf_mime_type
      ), released AS (
        UPDATE bookings SET status = 'STORNIERT'
        WHERE $9::boolean AND id = $10::integer AND status = 'ANFRAGE' AND EXISTS (SELECT 1 FROM revised)
      )
      INSERT INTO quote_request_versions (
        quote_request_id, version_number, config_json, price_snapshot_json, availability_level, changed_by,
        change_summary, offer_pdf_filename, offer_pdf_data, offer_pdf_mime_type
      )
      SELECT id, (SELECT COALESCE(MAX(version_number), 0) + 1 FROM quote_request_versions WHERE quote_request_id = revised.id),
        config_json, price_snapshot_json, CASE WHEN config_json->>'modus' = 'miete' THEN 'red' ELSE 'green' END,
        'admin', 'Entwurf nach Datenabgleich aktualisiert', offer_pdf_filename, offer_pdf_data, offer_pdf_mime_type
      FROM revised RETURNING id
    `, [quoteId, JSON.stringify(config), JSON.stringify(price), notes, paymentMode, requestId, pdf.filename,
      pdf.pdfBuffer, release, quote.booking_id, previousRequestId])
    if (!updated.length) return { success: false, quoteId, error: "Der Auftragsstatus hat sich geändert." }
    if (config.modus === "miete" && (release || !quote.booking_id)) await reserveQuoteStock(quoteId, undefined, query)
    return { success: true, quoteId, orderNumber: quote.sevdesk_order_number }
  } catch (error) {
    console.error("Email draft update failed:", quoteId, error)
    return { success: false, quoteId, error: "Der sevDesk-Entwurf oder sein PDF konnte nicht aktualisiert werden.", retryable: true }
  } finally {
    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  }
}

export async function createManualOfferDraft(input: unknown, logo: File | null, savedLogoId?: string, acceptedRevision?: string): Promise<ManualOfferResult> {
  const parsed = manualSubmissionSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: formatZodError(parsed.error) }
  const { requestId, emailFingerprint, email, notes, paymentMode, stripeFeeRateBps, config: raw } = parsed.data
  const externalRef = emailFingerprint ? forwardedEmailReference(emailFingerprint) : undefined
  return withManualOfferLock(requestId, async (query) => {
    const sql = getDb()
    const [existing] = await sql`
      SELECT id, manual_submission_id, email_dispatch_key, offer_email_sent_at, sevdesk_sent_at
      FROM quote_requests WHERE manual_submission_id = ${requestId}
    `
    if (existing) return continueManualOffer(existing as ManualOfferJob, query, "prepare")
    let revisable: { id: number; requestId: string } | undefined
    if (externalRef) {
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [externalRef])
      const [intake] = await sql`
        SELECT CASE WHEN status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes'
          AND NOT EXISTS (SELECT 1 FROM offer_preparation_jobs
            WHERE dedupe_key = 'email_import:' || ${externalRef} AND status IN ('queued', 'running'))
          THEN 'error' ELSE status END AS status, accepted_data->>'revision' AS accepted_revision
        FROM email_offer_intakes WHERE external_ref = ${externalRef}
      `
      if (!intake) return { success: false, error: "E-Mail-Anfrage nicht gefunden." }
      if (acceptedRevision && intake.accepted_revision !== acceptedRevision) {
        return { success: false, error: "Die akzeptierten Daten wurden inzwischen geändert." }
      }
      const [linkedOffer] = await sql`
        SELECT id, sevdesk_order_number, offer_pdf_filename, manual_submission_id,
          (source = 'manual' AND status = 'submitted' AND
            offer_email_sent_at IS NULL AND email_dispatch_key IS NULL AND manual_submission_id IS NOT NULL) AS revisable
        FROM quote_requests
        WHERE external_ref = ${externalRef} AND source IN ('manual', 'n8n_email')
          AND config_json->>'modus' = ${raw.modus} AND archived_at IS NULL
          AND status NOT IN ('cancelled', 'expired')
        ORDER BY id LIMIT 1
      `
      if (linkedOffer?.revisable && acceptedRevision) {
        revisable = { id: linkedOffer.id, requestId: String(linkedOffer.manual_submission_id) }
      } else if (linkedOffer) {
        return linkedOffer.offer_pdf_filename
          ? { success: true, quoteId: linkedOffer.id, orderNumber: linkedOffer.sevdesk_order_number ?? undefined }
          : { success: false, quoteId: linkedOffer.id, error: "Ein Angebotsentwurf ist bereits vorhanden. Bitte öffne ihn und prüfe den PDF-Status." }
      }
      if (intake.status === "preparing") {
        return { success: false, error: "Bitte prüfe den Import- oder Angebotsstatus der E-Mail-Anfrage." }
      }
    }
    const configurationError = getManualOfferConfigurationError()
    if (configurationError) return { success: false, error: configurationError }
    if (paymentMode === "stripe" && !isStripeConfigured()) {
      return { success: false, error: "Stripe ist nicht eingerichtet. Bitte Rechnung wählen." }
    }
    const configError = getConfigurationError(raw)
    if (configError) return { success: false, error: configError }
    if (!acceptedRevision && raw.druck && raw.druckArt !== "vollflaechig" && !logo && !savedLogoId) {
      return { success: false, error: "Bitte die PNG-Datei für den Logo-Druck hochladen." }
    }
    const config: QuoteConfig = {
      ...raw, logoId: savedLogoId,
      druckOptional: Boolean(externalRef && !raw.druck && raw.druckOptional),
      ...applyLieferpaket(raw.lieferpaket, raw.flexRueckgabe ?? false),
    }
    const basePrice = rechnePreis(config)
    if (!basePrice.gueltig) return { success: false, error: basePrice.fehler.join(" · ") }
    const price = priceWithOfferPayment(basePrice, paymentMode, stripeFeeRateBps)
    config.kanalanzahl = await resolveKanalanzahlForConfig(config)
    if (revisable) {
      const result = await reviseEmailOfferDraft(revisable.id, revisable.requestId, requestId, email, config, price, notes, paymentMode, query)
      revalidatePath(`${EMAIL_OFFER_INBOX}/${emailFingerprint}`)
      return result
    }
    const lead = await getOrCreateVerifiedLeadForEmail(email)
    if (logo && config.druck && config.druckArt !== "vollflaechig") {
      const saved = await saveLogoForLead(logo, lead.id)
      if (!saved.success) return { success: false, error: saved.error }
      config.logoId = saved.logoId
    }
    let quoteId: number | undefined
    try {
      const result = await createQuoteWithHold({
        leadId: lead.id, config, price, source: "manual", notes, externalRef, skipNotifications: true,
        manualSubmission: { id: requestId, paymentMode },
      })
      quoteId = result.quoteId
    } catch (error) {
      const [saved] = await sql`SELECT id FROM quote_requests WHERE manual_submission_id = ${requestId}`
      quoteId = saved?.id
      console.error("Manual order creation failed:", quoteId, error)
      return { success: false, quoteId, error: "Die Auftragserfassung konnte nicht abgeschlossen werden." }
    }
    if (quoteId == null) return { success: false, error: "Der Auftrag konnte nicht angelegt werden." }
    if (emailFingerprint) {
      revalidatePath(EMAIL_OFFER_INBOX)
      revalidatePath(`${EMAIL_OFFER_INBOX}/${emailFingerprint}`)
    }
    return continueManualOffer({
      id: quoteId, manual_submission_id: requestId, offer_email_sent_at: null, sevdesk_sent_at: null,
    }, query, "prepare")
  })
}

const emailOfferDataSchema = manualSubmissionSchema.omit({ requestId: true, emailFingerprint: true })

export async function acceptEmailOfferData(fingerprint: string, input: unknown, logo: File | null) {
  const validated = emailOfferDataSchema.safeParse(input)
  if (!validated.success) return { success: false, error: formatZodError(validated.error) }

  const reference = forwardedEmailReference(fingerprint)
  return withInteractiveTransaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [reference])
    const [intake] = await query("SELECT accepted_data, status, review_closed_at FROM email_offer_intakes WHERE external_ref = $1", [reference])
    if (!intake) return { success: false, error: "E-Mail-Anfrage nicht gefunden." }
    if (!intake.review_closed_at && intake.status !== "ready") {
      return { success: false, error: "Bitte klicke zuerst auf „Rückfragen erledigt“. Danach kannst du die Daten bestätigen." }
    }

    const data = validated.data
    const previous = intake.accepted_data as AcceptedEmailOfferData | null
    if (data.config.bis && data.config.bis < data.config.von) {
      return { success: false, error: "Das Eventende liegt vor dem Beginn." }
    }
    const groupError = getGroupConfigurationError(data.config)
    if (groupError) return { success: false, error: groupError }

    let logoId: string | undefined
    if (data.config.druck && data.config.druckArt !== "vollflaechig") {
      logoId = previous?.email === data.email ? previous.config.logoId : undefined
      if (logo) {
        const lead = await getOrCreateVerifiedLeadForEmail(data.email)
        const saved = await saveLogoForLead(logo, lead.id)
        if (!saved.success) return { success: false, error: saved.error }
        logoId = saved.logoId
      }
    }
    const accepted: AcceptedEmailOfferData = {
      ...data,
      config: { ...data.config, logoId },
      revision: randomUUID(),
      acceptedAt: new Date().toISOString(),
      requestIds: { miete: randomUUID(), kauf: randomUUID() },
    }
    await query("UPDATE email_offer_intakes SET accepted_data = $2::jsonb WHERE external_ref = $1", [
      reference, JSON.stringify(accepted),
    ])
    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
    return { success: true, revision: accepted.revision }
  })
}

export async function createAcceptedEmailOfferDrafts(fingerprint: string, revision: string, modes: EmailOfferMode[]) {
  const sql = getDb()
  const reference = forwardedEmailReference(fingerprint)
  const [row] = await sql`SELECT accepted_data FROM email_offer_intakes WHERE external_ref = ${reference}`
  const accepted = row?.accepted_data as AcceptedEmailOfferData | null
  if (!accepted || accepted.revision !== revision) {
    return { success: false, error: "Die akzeptierten Daten wurden geändert. Bitte die Anfrage neu laden." }
  }

  const results: (ManualOfferResult & { mode: EmailOfferMode })[] = []
  for (const mode of modes) {
    const config = configForEmailOfferMode(accepted.config, mode)
    const result = await createManualOfferDraft({
      requestId: accepted.requestIds[mode], emailFingerprint: fingerprint, email: accepted.email,
      notes: accepted.notes, paymentMode: accepted.paymentMode, stripeFeeRateBps: accepted.stripeFeeRateBps, config,
    }, null, config.logoId, revision)
    results.push({ ...result, mode })
  }
  const failures = results.filter((result) => !result.success)
  const error = failures.length ? failures.map((result) => ([
    EMAIL_OFFER_MODE_LABELS[result.mode], result.error || "Entwurf konnte nicht vorbereitet werden.",
  ]).join(": ")).join(" · ") : undefined
  return { success: failures.length === 0, results, error }
}

export async function processManualOffer(quoteId: number, action: ManualOfferAction, previewId?: string, message?: OrderEmailMessage): Promise<ManualOfferResult> {
  const sql = getDb()
  const [job] = await sql`
    SELECT manual_submission_id FROM quote_requests
    WHERE id = ${quoteId} AND source = 'manual' AND archived_at IS NULL
  `
  if (!job?.manual_submission_id) return { success: false, error: "Auftrag nicht gefunden." }
  return withManualOfferLock(String(job.manual_submission_id), async (query) => {
    const [current] = await sql`
      SELECT id, manual_submission_id, email_dispatch_key, offer_email_sent_at, sevdesk_sent_at, offer_draft_rejected_at, offer_pdf_changed_at, email_dispatch_message
      FROM quote_requests WHERE id = ${quoteId}
    `
    if (!current) return { success: false, error: "Auftrag nicht gefunden." }
    return continueManualOffer(current as ManualOfferJob, query, action, previewId, message)
  })
}

type SevdeskRecreation = {
  expectedOrderId: string
  reservedOrderNumber?: string
  reserveOrderNumber: (number: string) => Promise<void>
}

async function recreateSevdeskDraft(
  quote: QuoteRequest, replacement: SevdeskRecreation, query: TxQuery,
): Promise<ManualOfferResult> {
  const { expectedOrderId, reservedOrderNumber, reserveOrderNumber } = replacement
  if (quote.sevdesk_order_id !== expectedOrderId) {
    if (reservedOrderNumber && quote.sevdesk_order_number === reservedOrderNumber && quote.offer_pdf_filename) {
      return { success: true, quoteId: quote.id, orderNumber: reservedOrderNumber }
    }
    return { success: false, quoteId: quote.id, error: "Der verknüpfte Entwurf wurde inzwischen geändert. Bitte lade die Seite neu." }
  }
  if (quote.sevdesk_order_number) {
    const previous = await findSevdeskOffer(quote.sevdesk_order_number, quote.id)
    if (previous.order && (String(previous.order.id) !== expectedOrderId || Number(previous.order.status) !== 100)) {
      return { success: false, quoteId: quote.id, error: "Das bisherige sevDesk-Angebot ist kein verfügbarer Entwurf mehr." }
    }
  }

  await query("SELECT pg_advisory_xact_lock(hashtextextended('braceled-sevdesk-offer-number', 0))")
  const order = reservedOrderNumber
    ? (await findSevdeskOffer(reservedOrderNumber, quote.id)).order
    : await createSevdeskOrderForQuote(quote, undefined, undefined, async (number) => {
        if (!number || number === quote.sevdesk_order_number) throw new Error("Keine neue sevDesk-Angebotsnummer verfügbar.")
        await reserveOrderNumber(number)
      }).then(({ orderId, orderNumber }) => ({ id: orderId, orderNumber }))
  if (!order) throw new SevdeskCreationPending()
  if (String(order.id) === expectedOrderId || order.orderNumber === quote.sevdesk_order_number) {
    throw new Error("sevDesk hat keinen neuen Angebotsentwurf zurückgegeben.")
  }

  await ensureInitialQuoteVersion({ quoteRequestId: quote.id, config: quote.config_json, price: quote.price_snapshot_json }, query)
  return importReviewedSevdeskDraft({ ...quote, sevdesk_order_id: String(order.id) }, query, expectedOrderId)
}

export async function processEmailOfferPdf(
  quoteId: number, action: EmailOfferPdfAction, replacement?: SevdeskRecreation,
): Promise<ManualOfferResult> {
  const [target] = await getDb()`SELECT external_ref FROM quote_requests WHERE id = ${quoteId}`
  const reference = target?.external_ref as string | undefined
  if (!reference || !isForwardedEmailReference(reference)) {
    return { success: false, quoteId, error: "Der Auftrag ist mit keiner E-Mail-Anfrage verknüpft." }
  }

  try {
    const result = await withInteractiveTransaction(async (query) => {
      const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [reference])
      if (!lock?.acquired) return { success: false, quoteId, error: "Die E-Mail-Anfrage wird bereits bearbeitet." }

      const [draft] = await query(`
        SELECT sevdesk_order_id, sevdesk_order_number, sevdesk_sent_at, manual_submission_id,
          (offer_pdf_filename IS NOT NULL OR offer_pdf_data IS NOT NULL OR offer_pdf_mime_type IS NOT NULL) AS has_pdf_fields
        FROM quote_requests
        WHERE id = $1 AND external_ref = $2 AND source IN ('manual', 'n8n_email')
          AND status = 'submitted' AND archived_at IS NULL AND sevdesk_order_id IS NOT NULL
          AND offer_email_sent_at IS NULL AND email_dispatch_key IS NULL
          AND (offer_draft_rejected_at IS NULL OR offer_pdf_changed_at IS NOT NULL
            OR (offer_pdf_filename IS NOT NULL AND offer_pdf_data IS NOT NULL))
        FOR UPDATE
      `, [quoteId, reference])
      if (!draft) return { success: false, quoteId, error: "Die PDF-Aktion ist nur für offene sevdesk-Entwürfe möglich." }
      if (draft.manual_submission_id && !(await tryManualOfferLock(query, String(draft.manual_submission_id)))) {
        return { success: false, quoteId, error: "Der Auftrag wird bereits verarbeitet." }
      }

      if (action !== "delete_pdf" && await emailOfferDraftIsStale(quoteId)) {
        return { success: false, quoteId, error: "Bitte zuerst die akzeptierten Daten in den Entwurf übernehmen." }
      }
      if (action === "recreate_offer") {
        if (!replacement || draft.sevdesk_sent_at) {
          return { success: false, quoteId, error: "Nur ein offener, unversendeter Entwurf kann neu erstellt werden." }
        }
        const quote = await getQuoteByIdInternal(quoteId, query)
        if (!quote || quote.accepted_at || quote.payment_received_at) {
          return { success: false, quoteId, error: "Der Auftrag ist nicht mehr zur Neuerstellung offen." }
        }
        return recreateSevdeskDraft(quote, replacement, query)
      }
      if (action === "refresh_pdf") {
        const quote = await getQuoteByIdInternal(quoteId, query)
        if (!quote) return { success: false, quoteId, error: "Auftrag nicht gefunden." }
        if (quote.offer_payment_mode === "stripe") {
          const checked = await readSevdeskOfferRevision(quote)
          if (!checked.success) return { success: false, quoteId, error: checked.error }
          await syncSevdeskOfferPayment(quote, "stripe")
        }
        return importReviewedSevdeskDraft(quote, query)
      }
      if (draft.has_pdf_fields) {
        await snapshotOfferPdfOntoLatestVersion(quoteId, query)
        await query(`
          UPDATE quote_requests SET offer_pdf_filename = NULL, offer_pdf_data = NULL, offer_pdf_mime_type = NULL,
            offer_pdf_changed_at = NOW(), updated_at = NOW()
          WHERE id = $1
        `, [quoteId])
      }
      return { success: true, quoteId, orderNumber: draft.sevdesk_order_number ?? undefined }
    })
    if (result.success) {
      revalidatePath("/warenverwaltung/auftraege")
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath(`${EMAIL_OFFER_INBOX}/${getEmailFingerprint(reference)}`)
    }
    return result
  } catch (error) {
    console.error("Email offer PDF action failed:", quoteId, action, error)
    return { success: false, quoteId, error: error instanceof SevdeskCreationPending ? error.message : {
      delete_pdf: "Das PDF konnte nicht aus dem Angebot gelöscht werden.",
      refresh_pdf: "Das PDF konnte nicht aus sevdesk abgerufen werden.",
      recreate_offer: "Der neue sevDesk-Entwurf oder sein PDF konnte nicht übernommen werden. Bitte erneut versuchen.",
    }[action] }
  }
}
