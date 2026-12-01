import "server-only"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { createQuoteHoldBooking, linkQuoteToBooking } from "@/lib/actions/quote-booking-internal"
import { getOrCreateVerifiedLeadForEmail } from "@/lib/actions/leads-internal"
import { quoteConfigSchema, formatZodError } from "@/lib/api-schemas"
import {
  approveQuoteRequest,
  createQuoteWithHold,
  getQuoteByIdInternal,
  sendApprovalCustomerEmail,
} from "@/lib/quotes-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { EMAIL_OFFER_INBOX, emailFingerprintPattern, forwardedEmailReference } from "./email-offer-reference"
import { gruppenVerteilungGueltig } from "./gruppen-config"
import { daysUntilEvent } from "./availability-stress"
import { applyLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, isTechnikerAllowed, workdaysUntilEvent } from "./lieferpaket"
import { saveLogoForLead } from "./logo-storage"
import { resolveKanalanzahlForConfig } from "./resolve-kanalanzahl"
import { isSevdeskConfigured } from "./sevdesk"
import {
  createSevdeskOrderForQuote,
  downloadSevdeskOfferPdf,
  findSevdeskOffer,
  getNextSevdeskOfferNumber,
  markSevdeskOfferAsEmailed,
} from "./sevdesk-offer"
import { isStripeConfigured } from "./stripe"
import { ensureInitialQuoteVersion } from "./quote-versions"
import type { QuoteConfig, QuoteRequest } from "./types"

const manualSubmissionSchema = z.object({
  requestId: z.uuid(),
  emailFingerprint: z.string().regex(emailFingerprintPattern).optional(),
  email: z.string().trim().toLowerCase().max(255).pipe(z.email()),
  notes: z.string().trim().max(5000),
  paymentMode: z.enum(["stripe", "manual"]),
  config: quoteConfigSchema.strip().extend({
    kontaktName: z.string().trim().min(1).max(200),
    kontaktFirma: z.string().trim().min(1).max(200),
    kontaktTelefon: z.string().trim().min(1).max(50),
    kontaktStrasse: z.string().trim().min(1).max(300),
    kontaktPlz: z.string().trim().regex(/^\d{5}$/),
    kontaktOrt: z.string().trim().min(1).max(200),
    szenario: z.string().trim().min(1).max(200),
    technikerAdresse: z.string().trim().min(1).max(500),
    von: z.iso.date(),
    bis: z.iso.date().optional(),
    modus: z.enum(["miete", "kauf"]),
    variante: z.enum(["standard", "premium"]).optional(),
    druckArt: z.enum(["logo", "vollflaechig"]).optional(),
    gruppen: z.number().int().min(0).max(20),
    gruppenGroessen: z.array(z.number().int()).max(20).optional(),
    technikerTage: z.number().int().positive().optional(),
    technikerKm: z.number().int().nonnegative().optional(),
    lieferpaket: z.enum(["regulaer", "express", "eil"]),
  }).omit({ logoId: true, kanalanzahl: true, showDesign: true }),
})

type ManualOfferResult = { success: boolean; error?: string; quoteId?: number; orderNumber?: string }
type ManualOfferJob = {
  id: number
  manual_submission_id: string
  offer_email_sent_at: string | null
  sevdesk_sent_at: string | null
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

function getConfigurationError(config: z.infer<typeof manualSubmissionSchema>["config"], logo: File | null) {
  const days = workdaysUntilEvent(config.von)
  if (config.bis && config.bis < config.von) return "Das Eventende liegt vor dem Beginn."
  if (!isLieferpaketAllowed(config.lieferpaket, days)) return "Das Lieferpaket hat zu wenig Vorlauf."
  if (config.flexRueckgabe && !isFlexRueckgabeAllowed(days, config.lieferpaket)) {
    return "Flex-Rückgabe ist für dieses Lieferpaket oder diesen Termin nicht verfügbar."
  }
  if (config.gruppen > 0 && (
    config.gruppenGroessen?.length !== config.gruppen ||
    !gruppenVerteilungGueltig(config.gruppenGroessen, config.menge)
  )) {
    return "Die Gruppengrößen müssen in 50er-Schritten zur Gesamtmenge passen."
  }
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
  if (config.druck && config.druckArt !== "vollflaechig" && !logo) {
    return "Bitte die PNG-Datei für den Logo-Druck hochladen."
  }
  return null
}

async function prepareSevdeskOffer(quote: QuoteRequest, query: TxQuery) {
  const sql = getDb()
  let orderId = quote.sevdesk_order_id
  let orderNumber = quote.sevdesk_order_number

  if (!orderId) {
    // Den Nummernkreis zwischen parallelen Mitarbeiteraufträgen serialisieren.
    await query("SELECT pg_advisory_xact_lock(hashtextextended('braceled-sevdesk-offer-number', 0))")
    const match = orderNumber ? await findSevdeskOffer(orderNumber, quote.id) : null
    if (match?.order) {
      orderId = String(match.order.id)
      orderNumber = match.order.orderNumber
    } else {
      if (match?.numberTaken) orderNumber = null
      orderNumber ??= await getNextSevdeskOfferNumber()
      await sql`UPDATE quote_requests SET sevdesk_order_number = ${orderNumber} WHERE id = ${quote.id}`
      const order = await createSevdeskOrderForQuote(quote, orderNumber)
      orderId = order.orderId
      orderNumber = order.orderNumber
    }
    await sql`
      UPDATE quote_requests SET sevdesk_order_id = ${orderId}, sevdesk_order_number = ${orderNumber}
      WHERE id = ${quote.id}
    `
  }
  if (!quote.offer_pdf_filename) {
    const pdf = await downloadSevdeskOfferPdf(orderId, true)
    await sql`
      UPDATE quote_requests SET offer_pdf_filename = ${pdf.filename},
        offer_pdf_data = ${pdf.pdfBuffer}, offer_pdf_mime_type = 'application/pdf', updated_at = NOW()
      WHERE id = ${quote.id}
    `
  }
  return { orderId, orderNumber }
}

export type ManualOfferAction = "prepare" | "send" | "sync"

async function continueManualOffer(
  job: ManualOfferJob,
  query: TxQuery,
  action: ManualOfferAction,
): Promise<ManualOfferResult> {
  const quoteId = job.id
  const sql = getDb()
  let stage = "Der Auftrag konnte nicht geladen werden."
  try {
    let quote = await getQuoteByIdInternal(quoteId)
    if (!quote || quote.source !== "manual" || quote.archived_at) {
      return { success: false, error: "Auftrag nicht gefunden." }
    }
    if (job.offer_email_sent_at && (job.sevdesk_sent_at || action === "prepare")) {
      return { success: true, quoteId, orderNumber: quote.sevdesk_order_number ?? undefined }
    }
    if (!job.offer_email_sent_at) {
      if (action === "sync") {
        return { success: false, quoteId, error: "Für diesen Auftrag steht die Freigabe noch aus." }
      }
      const configurationError = getManualOfferConfigurationError(action)
      if (configurationError) return { success: false, quoteId, error: configurationError }
      if (action === "send" && (!quote.sevdesk_order_id || !quote.offer_pdf_filename)) {
        return { success: false, quoteId, error: "Bitte zuerst den Angebotsentwurf erstellen und prüfen." }
      }
      if (!quote.offer_payment_mode || !quote.lead_email || !["submitted", "approved"].includes(quote.status)) {
        return { success: false, quoteId, error: "Der Auftrag kann in diesem Status nicht versendet werden." }
      }
      if (quote.status === "approved" && quote.expires_at && Date.parse(quote.expires_at) <= Date.now()) {
        return { success: false, quoteId, error: "Die Angebotsfrist ist abgelaufen." }
      }

      stage = "Die Warenreservierung konnte nicht abgeschlossen werden."
      await ensureInitialQuoteVersion({
        quoteRequestId: quoteId, config: quote.config_json, price: quote.price_snapshot_json, changedBy: "admin",
      })
      if (quote.status === "submitted" && quote.config_json.modus === "miete" && !quote.booking_id) {
        const [existing] = await sql`
          SELECT id FROM bookings WHERE bemerkung = ${`n8n: Auftrag #${quoteId}`}
            AND status = 'ANFRAGE' AND booking_type = 'MIETE_AUSGABE'
          LIMIT 1
        `
        const hold = existing
          ? { success: true, bookingId: Number(existing.id) }
          : await createQuoteHoldBooking(quoteId, quote.config_json, quote.lead_email)
        if (!hold.success || !hold.bookingId) return { success: false, quoteId, error: hold.error || stage }
        await linkQuoteToBooking(quoteId, hold.bookingId)
      }

      if (action === "prepare") {
        stage = "Das sevdesk-Angebot oder PDF konnte nicht erstellt werden."
        const offer = await prepareSevdeskOffer(quote, query)
        return { success: true, quoteId, orderNumber: offer.orderNumber ?? undefined }
      }
      if (quote.status === "submitted") {
        stage = "Der Auftrag konnte nicht zur Angebotsannahme freigegeben werden."
        const approved = await approveQuoteRequest(quoteId, {
          skipStripe: quote.offer_payment_mode === "manual",
          deferCustomerEmail: true,
        })
        if (!approved.success) return { success: false, quoteId, error: approved.error || stage }
      }

      stage = "Die Angebotsmail konnte nicht versendet werden."
      quote = await getQuoteByIdInternal(quoteId)
      if (!quote || quote.status !== "approved" || !quote.offer_payment_mode || !quote.lead_email) {
        return { success: false, quoteId, error: "Der Auftragsstatus hat sich geändert." }
      }
      const mail = await sendApprovalCustomerEmail({
        quoteId, email: quote.lead_email, quote, paymentMode: quote.offer_payment_mode,
        idempotencyKey: `braceled-manual-offer/${job.manual_submission_id}/${quote.sevdesk_order_id}`,
      })
      if (!mail.success) {
        console.error("Manual offer email failed:", mail.error)
        return { success: false, quoteId, error: stage }
      }
      await sql`UPDATE quote_requests SET offer_email_sent_at = NOW() WHERE id = ${quoteId}`
    }

    stage = "Die Kundenmail wurde versendet. Der Versandstatus in sevdesk konnte noch nicht aktualisiert werden."
    if (!quote.sevdesk_order_id) throw new Error("sevdesk-Angebots-ID fehlt")
    await markSevdeskOfferAsEmailed(quote.sevdesk_order_id)
    await sql`UPDATE quote_requests SET sevdesk_sent_at = NOW() WHERE id = ${quoteId}`
    return { success: true, quoteId, orderNumber: quote.sevdesk_order_number ?? undefined }
  } catch (error) {
    console.error("Manual offer failed:", quoteId, stage, error)
    return { success: false, quoteId, error: stage }
  } finally {
    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  }
}

async function withManualOfferLock(requestId: string, fn: (query: TxQuery) => Promise<ManualOfferResult>) {
  return withInteractiveTransaction(async (query) => {
    const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [
      `braceled-manual-offer:${requestId}`,
    ])
    if (!lock?.acquired) return { success: false, error: "Der Auftrag wird bereits verarbeitet." }
    return fn(query)
  })
}

export async function createManualOfferDraft(input: unknown, logo: File | null): Promise<ManualOfferResult> {
  const parsed = manualSubmissionSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: formatZodError(parsed.error) }
  const { requestId, emailFingerprint, email, notes, paymentMode, config: raw } = parsed.data
  const externalRef = emailFingerprint ? forwardedEmailReference(emailFingerprint) : undefined
  return withManualOfferLock(requestId, async (query) => {
    const sql = getDb()
    const [existing] = await sql`
      SELECT id, manual_submission_id, offer_email_sent_at, sevdesk_sent_at
      FROM quote_requests WHERE manual_submission_id = ${requestId}
    `
    if (existing) return continueManualOffer(existing as ManualOfferJob, query, "prepare")
    if (externalRef) {
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [externalRef])
      const [intake] = await sql`
        SELECT review_closed_at, CASE WHEN status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes'
          THEN 'error' ELSE status END AS status
        FROM email_offer_intakes WHERE external_ref = ${externalRef}
      `
      if (!intake) return { success: false, error: "E-Mail-Anfrage nicht gefunden." }
      const [linkedOffer] = await sql`
        SELECT id, sevdesk_order_number, offer_pdf_filename FROM quote_requests
        WHERE external_ref = ${externalRef} AND source IN ('manual', 'n8n_email')
          AND config_json->>'modus' = ${raw.modus} AND archived_at IS NULL
          AND status NOT IN ('cancelled', 'expired')
        ORDER BY id LIMIT 1
      `
      if (linkedOffer) {
        return linkedOffer.offer_pdf_filename
          ? { success: true, quoteId: linkedOffer.id, orderNumber: linkedOffer.sevdesk_order_number ?? undefined }
          : { success: false, quoteId: linkedOffer.id, error: "Ein Angebotsentwurf ist bereits vorhanden. Bitte öffne ihn und prüfe den PDF-Status." }
      }
      if (intake.review_closed_at || intake.status === "ready" || intake.status === "preparing") {
        return { success: false, error: "Die E-Mail-Anfrage muss zur Bearbeitung offen sein. Bitte prüfe ihren Status im Posteingang." }
      }
    }
    const configurationError = getManualOfferConfigurationError()
    if (configurationError) return { success: false, error: configurationError }
    if (paymentMode === "stripe" && !isStripeConfigured()) {
      return { success: false, error: "Stripe ist nicht eingerichtet. Bitte Rechnung wählen." }
    }
    const configError = getConfigurationError(raw, logo)
    if (configError) return { success: false, error: configError }
    const config: QuoteConfig = { ...raw, ...applyLieferpaket(raw.lieferpaket, raw.flexRueckgabe ?? false) }
    const price = rechnePreis(config)
    if (!price.gueltig) return { success: false, error: price.fehler.join(" · ") }
    config.kanalanzahl = await resolveKanalanzahlForConfig(config)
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

export async function processManualOffer(quoteId: number, action: ManualOfferAction): Promise<ManualOfferResult> {
  const sql = getDb()
  const [job] = await sql`
    SELECT manual_submission_id FROM quote_requests
    WHERE id = ${quoteId} AND source = 'manual' AND archived_at IS NULL
  `
  if (!job?.manual_submission_id) return { success: false, error: "Auftrag nicht gefunden." }
  return withManualOfferLock(String(job.manual_submission_id), async (query) => {
    const [current] = await sql`
      SELECT id, manual_submission_id, offer_email_sent_at, sevdesk_sent_at FROM quote_requests WHERE id = ${quoteId}
    `
    if (!current) return { success: false, error: "Auftrag nicht gefunden." }
    return continueManualOffer(current as ManualOfferJob, query, action)
  })
}
