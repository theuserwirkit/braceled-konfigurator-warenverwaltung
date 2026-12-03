import "server-only"

import { createHash } from "node:crypto"
import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { releaseQuoteBooking } from "@/lib/actions/quote-booking-internal"
import { getQuoteOfferPdfForEmail } from "@/lib/actions/quote-offer-pdf-internal"
import { ensureQuoteReservation, mapQuoteRow } from "@/lib/quotes-internal"
import { asIsoString } from "@/lib/utils/date"
import { computeOfferExpiry } from "./angebot-annahme"
import { getEmailRecipients, renderEmailPreview, sendTemplatedEmail } from "./email"
import { EMAIL_OFFER_INBOX, forwardedEmailReference } from "./email-offer-reference"
import { getAppBaseUrl } from "./lead-auth"
import { emailOfferDraftIsStale, getManualOfferConfigurationError } from "./manual-offer"
import { markSevdeskOfferAsEmailed } from "./sevdesk-offer"
import { isStripeConfigured } from "./stripe"
import { getOfferDraftPaymentError } from "./stripe-offer-fee"
import type { OfferPaymentMode, QuoteRequest } from "./types"
import { orderEmailMessageSchema } from "./order-email"
import { withBraceledEmailFooter } from "./email-footer"

export const MAX_DISPATCH_BODY_LENGTH = 20000

export type DispatchPreview = {
  id: string
  recipient: string
  cc: string[]
  subject: string
  body: string
  editable: boolean
  attachments: { quoteId: number; filename: string }[]
}

type DispatchResult = {
  success: boolean
  error?: string
  syncPending?: boolean
  dispatchPreview?: DispatchPreview
  previewChanged?: boolean
}
type DispatchRequest = { kind: "preview" } | { kind: "send"; previewId?: string; body?: string; subject?: string }
type DispatchMessage = Pick<DispatchPreview, "subject" | "body">

type DispatchOffer = {
  quote: QuoteRequest
  orderId: string
  paymentMode: OfferPaymentMode
  emailSent: boolean
  sevdeskSynced: boolean
}

async function renderDispatchMessage(offers: DispatchOffer[], recipient: string): Promise<DispatchMessage | null> {
  if (offers.length === 1) {
    const { quote, paymentMode } = offers[0]
    return renderEmailPreview({
      quote,
      templateKey: paymentMode === "stripe" ? "quote_approved_stripe" : "quote_approved_manual",
      leadEmail: recipient,
    })
  }

  const links = offers.map(({ quote }) => {
    const title = quote.config_json.modus === "miete" ? "Mietangebot" : "Kaufangebot"
    const number = quote.sevdesk_order_number ? ` (${quote.sevdesk_order_number})` : ""
    return `${title}${number}\n${new URL(`/angebot/${quote.public_token}`, getAppBaseUrl())}`
  })
  return {
    subject: "Deine BraceLED-Angebote für Miete und Kauf",
    body: withBraceledEmailFooter(`Hallo,\n\nvielen Dank für deine Anfrage. Im Anhang findest du zwei getrennte Angebote für deine LED-Armbänder: zur Miete und zum Kauf. Die PDFs enthalten den Preis und die Leistungen der jeweiligen Variante.\n\nBitte bestätige nur das Angebot, das du beauftragen möchtest. Für den Zugang brauchst du die Postleitzahl deiner Firmenadresse.\n\n${links.join("\n\n")}`),
  }
}

class OfferDispatchConflict extends Error {}

async function processDispatch(reference: string, ids: number[], query: TxQuery, request: DispatchRequest): Promise<DispatchResult> {
  const sql = getDb()
  const key = `braceled-email-offers/${ids.join("-")}`
  const rows = await sql`
    SELECT qr.id, qr.public_token, qr.config_json, qr.price_snapshot_json, qr.status, qr.source, qr.booking_id,
      qr.sevdesk_order_id, qr.sevdesk_order_number, qr.offer_pdf_filename, qr.offer_payment_mode, qr.expires_at,
      qr.manual_submission_id, qr.email_dispatch_key, qr.email_dispatch_started_at, qr.email_dispatch_message, qr.offer_pdf_changed_at,
      qr.offer_email_sent_at, qr.sevdesk_sent_at, l.email AS lead_email
    FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
    WHERE qr.external_ref = ${reference} AND qr.id = ANY(${ids}::int[]) AND qr.archived_at IS NULL
      AND qr.source IN ('manual', 'n8n_email')
    ORDER BY qr.id
  `
  if (rows.length !== ids.length) return { success: false, error: "Bitte Angebote aus derselben E-Mail-Anfrage auswählen." }

  const modes = new Set(rows.map((row) => row.config_json?.modus))
  if (modes.size !== ids.length || [...modes].some((mode) => mode !== "miete" && mode !== "kauf")) {
    return { success: false, error: "Bitte jeweils höchstens ein Miet- und ein Kaufangebot auswählen." }
  }
  const recipient = String(rows[0].lead_email || "").trim().toLowerCase()
  if (!recipient || rows.some((row) => String(row.lead_email || "").trim().toLowerCase() !== recipient)) {
    return { success: false, error: "Für den gemeinsamen Versand müssen alle ausgewählten Angebote dieselbe Empfängeradresse haben." }
  }

  const reserved = rows.every((row) => row.email_dispatch_key === key)
  if (!reserved && rows.some((row) => row.email_dispatch_key || row.offer_email_sent_at || row.status !== "submitted")) {
    return { success: false, error: "Die Auswahl enthält bereits freigegebene Angebote. Einen begonnenen Versand findest du in der E-Mail-Anfrage." }
  }
  const offers: DispatchOffer[] = rows.map((row) => ({
    quote: mapQuoteRow(row),
    orderId: String(row.sevdesk_order_id || ""),
    paymentMode: row.offer_payment_mode || "manual",
    emailSent: Boolean(row.offer_email_sent_at),
    sevdeskSynced: Boolean(row.sevdesk_sent_at),
  }))
  if (request.kind === "preview" && offers.every((offer) => offer.emailSent)) {
    return { success: false, error: "Diese Angebotsmail wurde bereits versendet." }
  }

  // Coordinate with the existing individual staff send and preparation controls.
  for (const row of rows) {
    if (!row.manual_submission_id) continue
    const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [
      `braceled-manual-offer:${row.manual_submission_id}`,
    ])
    if (!lock?.acquired) return { success: false, error: "Ein Angebot wird gerade bearbeitet. Bitte erneut versuchen." }
  }

  if (offers.some((offer) => !offer.emailSent)) {
    if (!reserved) {
      for (const { quote, paymentMode } of offers) {
        const paymentError = getOfferDraftPaymentError(quote.price_snapshot_json, paymentMode, isStripeConfigured())
        if (paymentError) return { success: false, error: `Auftrag #${quote.id}: ${paymentError}` }
      }
    }
    if (!reserved && (await Promise.all(ids.map(emailOfferDraftIsStale))).some(Boolean)) {
      return { success: false, error: "Bitte zuerst die Entwurfs-PDFs mit den akzeptierten Daten aktualisieren." }
    }
    if (offers.some((offer) => offer.emailSent)) {
      return { success: false, error: "Der Versandstatus der Auswahl ist uneinheitlich. Bitte den E-Mail-Versand prüfen." }
    }
    const started = asIsoString(rows[0].email_dispatch_started_at)
    if (reserved && (!started || Date.now() - Date.parse(started) >= 24 * 60 * 60 * 1000)) {
      return { success: false, error: "Bitte zuerst im Versandprotokoll prüfen, ob diese Mail bereits rausgegangen ist." }
    }
    if (reserved && offers.some(({ quote }) => quote.status !== "approved" || !quote.expires_at || Date.parse(quote.expires_at) <= Date.now())) {
      return { success: false, error: "Ein Angebot wurde zwischenzeitlich geändert oder ist abgelaufen. Bitte den Versandstatus prüfen." }
    }
    if (offers.some(({ orderId, quote }) => !orderId || !quote.offer_pdf_filename)) {
      return { success: false, error: "Bitte zuerst alle ausgewählten Angebots-PDFs fertigstellen." }
    }
    const files = await Promise.all(ids.map(getQuoteOfferPdfForEmail))
    if (files.some((file) => !file)) return { success: false, error: "Mindestens ein Angebots-PDF fehlt." }
    const attachments = offers.flatMap(({ quote }, index) => {
      const file = files[index]
      if (!file) return []
      const prefix = quote.config_json.modus === "miete" ? "Mietangebot" : "Kaufangebot"
      return [{ quoteId: quote.id, filename: offers.length === 2 ? `${prefix}-${file.filename}` : file.filename, content: file.data }]
    })

    const expiresAt = computeOfferExpiry().toISOString()
    const storedMessage = reserved ? rows[0].email_dispatch_message as DispatchMessage | null : null
    const message = storedMessage ?? await renderDispatchMessage(
      reserved ? offers : offers.map((offer) => ({
        ...offer,
        quote: { ...offer.quote, status: "approved", offer_payment_mode: offer.paymentMode, expires_at: expiresAt },
      })),
      recipient,
    )
    if (!message) return { success: false, error: "Die Mailvorlage konnte nicht geladen werden." }
    const recipients = await getEmailRecipients(recipient)
    const previewAttachments = attachments.map(({ quoteId, filename }) => ({ quoteId, filename }))
    const hash = createHash("sha256").update(JSON.stringify([
      reference, ids, recipients, message, reserved, previewAttachments,
      offers.map(({ orderId, paymentMode }) => ({ orderId, paymentMode })),
    ]))
    if (rows.some(({ offer_pdf_changed_at }) => Boolean(offer_pdf_changed_at))) {
      hash.update(JSON.stringify(rows.map(({ offer_pdf_changed_at }) => asIsoString(offer_pdf_changed_at))))
    }
    for (const { content } of attachments) hash.update(createHash("sha256").update(content).digest())
    const id = hash.digest("hex")
    if (request.kind === "preview") {
      return {
        success: true,
        dispatchPreview: { id, recipient, cc: recipients.cc, ...message, editable: !reserved, attachments: previewAttachments },
      }
    }

    if (request.previewId !== id) {
      return {
        success: false, previewChanged: true,
        error: "Das Angebot oder die Mailvorschau hat sich geändert. Bitte öffne die Vorschau erneut.",
      }
    }
    const edited = orderEmailMessageSchema.safeParse(reserved ? message : { subject: request.subject ?? message.subject, body: request.body })
    if (!edited.success) return { success: false, error: "Bitte prüfe Betreff und Mailtext." }
    const { subject, body } = edited.data
    const configurationError = getManualOfferConfigurationError("send")
    if (configurationError) return { success: false, error: configurationError }

    if (!reserved) {
      try {
        await withInteractiveTransaction(async (write) => {
          const candidates = await write(`
            SELECT id, booking_id FROM quote_requests
            WHERE id = ANY($1::int[]) AND external_ref = $2
              AND status = 'submitted' AND archived_at IS NULL
              AND email_dispatch_key IS NULL AND offer_email_sent_at IS NULL
              AND sevdesk_order_id IS NOT NULL AND offer_pdf_data IS NOT NULL AND offer_pdf_filename IS NOT NULL
            ORDER BY id FOR UPDATE
          `, [ids, reference])
          if (candidates.length !== ids.length) {
            throw new OfferDispatchConflict("Mindestens ein Angebotsstatus hat sich geändert. Bitte neu laden und prüfen.")
          }
          const rental = offers.find(({ quote }) => quote.config_json.modus === "miete")
          const purchase = offers.find(({ quote }) => quote.config_json.modus === "kauf")
          const purchaseBooking = purchase && candidates.find(({ id }) => Number(id) === purchase.quote.id)?.booking_id
          if (rental && purchase && purchaseBooking) {
            await releaseQuoteBooking(Number(purchaseBooking), write)
            await write("UPDATE quote_requests SET booking_id = NULL, reservation_expires_at = NULL WHERE id = $1", [purchase.quote.id])
          }
          const rentalHold = rental ? await ensureQuoteReservation(rental.quote.id, write) : null
          if (rentalHold && !rentalHold.success) {
            throw new OfferDispatchConflict(`Auftrag #${rental?.quote.id}: ${rentalHold.error || "Bestand kann nicht reserviert werden."}`)
          }
          if (purchase) {
            const check = await ensureQuoteReservation(purchase.quote.id, write, {
              alternativeBookingId: rentalHold?.bookingId,
            })
            if (!check.success) {
              throw new OfferDispatchConflict(`Auftrag #${purchase.quote.id}: ${check.error || "Bestand kann nicht reserviert werden."}`)
            }
          }
          await write(`
            UPDATE quote_requests
            SET status = 'approved', approved_at = NOW(), expires_at = $2, reservation_expires_at = NULL,
              offer_payment_mode = COALESCE(offer_payment_mode, 'manual'),
              accepted_at = NULL, accepted_ip = NULL, stripe_checkout_session_id = NULL, stripe_payment_link_url = NULL,
              email_dispatch_key = $3, email_dispatch_started_at = NOW(), email_dispatch_message = $4::jsonb,
              updated_at = NOW()
            WHERE id = ANY($1::int[])
          `, [ids, expiresAt, key, JSON.stringify({ subject, body })])
        })
      } catch (error) {
        if (error instanceof OfferDispatchConflict) return { success: false, error: error.message }
        throw error
      }
    }

    const delivered = await withInteractiveTransaction(async (write) => {
      const current = await write(`
        SELECT qr.id, qr.offer_pdf_filename, qr.offer_pdf_data, l.email AS recipient
        FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
        WHERE qr.id = ANY($1::int[]) AND qr.email_dispatch_key = $2 AND qr.status = 'approved'
          AND qr.archived_at IS NULL AND qr.offer_email_sent_at IS NULL AND qr.expires_at > NOW()
        ORDER BY qr.id FOR UPDATE OF qr
      `, [ids, key])
      if (current.length !== ids.length || current.some((row, index) => {
        const file = files[index]
        return !file || String(row.recipient).trim().toLowerCase() !== recipient ||
          row.offer_pdf_filename !== file.filename || !row.offer_pdf_data || !file.data.equals(row.offer_pdf_data)
      })) {
        return { success: false, previewChanged: true, error: "Auftrag, Empfänger oder Angebots-PDF wurden geändert. Bitte neu laden und prüfen." }
      }
      const result = await sendTemplatedEmail({
        email: recipient,
        reviewedRecipients: recipients,
        subject,
        text: body,
        attachments,
        idempotencyKey: key,
      })
      if (!result.success) return { success: false, error: "Der Versand konnte nicht bestätigt werden. Bitte denselben Versand erneut versuchen." }
      await write("UPDATE quote_requests SET offer_email_sent_at = NOW(), updated_at = NOW() WHERE id = ANY($1::int[]) AND email_dispatch_key = $2", [ids, key])
      return { success: true }
    })
    if (!delivered.success) return delivered

  }

  const synced = await Promise.allSettled(offers.filter((offer) => !offer.sevdeskSynced).map(async (offer) => {
    await markSevdeskOfferAsEmailed(offer.orderId)
    await sql`UPDATE quote_requests SET sevdesk_sent_at = NOW() WHERE id = ${offer.quote.id}`
  }))
  return { success: true, syncPending: synced.some((result) => result.status === "rejected") }
}

export async function dispatchEmailOffers(fingerprint: string, quoteIds: number[], request: DispatchRequest): Promise<DispatchResult> {
  const ids = [...new Set(quoteIds)].sort((a, b) => a - b)
  if (!ids.length || ids.length > 2 || ids.length !== quoteIds.length) {
    return { success: false, error: "Bitte ein Mietangebot, ein Kaufangebot oder beide auswählen." }
  }
  const reference = forwardedEmailReference(fingerprint)
  try {
    return await withInteractiveTransaction(async (query) => {
      const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [reference])
      if (!lock?.acquired) return { success: false, error: "Die E-Mail-Anfrage wird bereits verarbeitet." }
      return processDispatch(reference, ids, query, request)
    })
  } finally {
    if (request.kind === "send") {
      revalidatePath("/warenverwaltung/auftraege")
      revalidatePath(EMAIL_OFFER_INBOX)
      revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
      for (const id of ids) revalidatePath(`/warenverwaltung/auftraege/${id}`)
    }
  }
}
