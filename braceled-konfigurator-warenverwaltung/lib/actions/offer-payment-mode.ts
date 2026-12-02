"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth"
import { withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { EMAIL_OFFER_INBOX, getEmailFingerprint, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { snapshotOfferPdfOntoLatestVersion } from "@/lib/konfigurator/quote-versions"
import { syncSevdeskOfferPayment } from "@/lib/konfigurator/sevdesk-offer"
import { priceWithOfferPayment } from "@/lib/konfigurator/stripe-offer-fee"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import type { OfferPaymentMode } from "@/lib/konfigurator/types"
import type { PreisPosition } from "@/lib/pricing/types"

export async function saveOfferPaymentMode(quoteId: number, payment: OfferPaymentMode) {
  await requireRole(["ADMIN"])
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 || !["manual", "stripe"].includes(payment)) {
    return { success: false, error: "Bitte die Zahlungsart prüfen." }
  }
  if (payment === "stripe" && !isStripeConfigured()) return { success: false, error: "Stripe ist nicht eingerichtet." }

  try {
    const result = await withInteractiveTransaction(async (query) => {
      const [reference] = await query(
        "SELECT external_ref, manual_submission_id FROM quote_requests WHERE id = $1", [quoteId],
      )
      if (!reference) return { success: false, error: "Auftrag nicht gefunden." }
      const forwarded = isForwardedEmailReference(reference.external_ref)
      const lockKeys = [
        ...(forwarded ? [reference.external_ref] : []),
        ...(reference.manual_submission_id ? [`braceled-manual-offer:${reference.manual_submission_id}`] : []),
        `configurator-offer:${quoteId}`,
      ]
      for (const key of lockKeys) {
        const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [key])
        if (!lock?.acquired) return { success: false, error: "Das Angebot wird gerade bearbeitet. Bitte erneut versuchen." }
      }
      const quote = await getQuoteByIdInternal(quoteId, query)
      const [dispatch] = await query("SELECT email_dispatch_key, offer_email_sent_at FROM quote_requests WHERE id = $1", [quoteId])
      if (!quote || quote.status !== "submitted" || quote.archived_at || dispatch?.email_dispatch_key ||
          dispatch?.offer_email_sent_at || (quote.source === "n8n_email" && !forwarded)) {
        return { success: false, error: "Die Zahlungsart lässt sich nur an einem offenen Angebotsentwurf ändern." }
      }
      if (quote.manual_offer_delivery === "draft_rejected") {
        return { success: false, error: "Bitte zuerst das überarbeitete Angebot aus sevdesk importieren." }
      }

      if (quote.sevdesk_order_id) {
        let saved
        let attemptedRemoteChange = false
        try {
          saved = await syncSevdeskOfferPayment(quote, payment, () => { attemptedRemoteChange = true })
        } catch (error) {
          // A remote save may succeed even if its response or the PDF fails.
          console.error("sevdesk Zahlungsart konnte nicht aktualisiert werden", quoteId, error instanceof Error ? error.name : "UnknownError")
          if (attemptedRemoteChange) {
            await query(`
              UPDATE quote_requests SET price_snapshot_json = price_snapshot_json || '{"stripe_offer_fee_needs_sync":true}'::jsonb,
                updated_at = NOW() WHERE id = $1
            `, [quoteId])
          }
          return { success: false, error: "Zahlungsart und PDF konnten nicht bestätigt werden. Bitte Zahlungsart erneut übernehmen." }
        }
        await query(`
          UPDATE quote_requests SET offer_payment_mode = $2, price_snapshot_json = $3, offer_pdf_filename = $4,
            offer_pdf_data = $5, offer_pdf_mime_type = 'application/pdf', offer_pdf_changed_at = NOW(), updated_at = NOW()
          WHERE id = $1
        `, [quoteId, payment, JSON.stringify(saved.price), saved.pdf.filename, saved.pdf.pdfBuffer])
        await snapshotOfferPdfOntoLatestVersion(quoteId, query)
        await query(`
          UPDATE quote_request_versions SET price_snapshot_json = $2
          WHERE quote_request_id = $1 AND version_number = (
            SELECT MAX(version_number) FROM quote_request_versions WHERE quote_request_id = $1
          )
        `, [quoteId, JSON.stringify(saved.price)])
      } else {
        if (payment === "stripe" && quote.offer_pdf_filename) {
          return { success: false, error: "Bitte zuerst das Angebot in sevdesk erstellen." }
        }
        const snapshot = quote.price_snapshot_json
        const gross = Number(snapshot.gesamt_brutto)
        const net = Number(snapshot.gesamt_netto)
        const tax = Number(snapshot.mwst_19)
        if (!Array.isArray(snapshot.positionen) || ![gross, net, tax].every(Number.isFinite) || net <= 0) {
          return { success: false, error: "Die Preisberechnung fehlt. Bitte zuerst den Angebotsentwurf vorbereiten." }
        }
        const price = priceWithOfferPayment({ ...snapshot, gesamt_brutto: gross, gesamt_netto: net,
          mwst_19: tax, positionen: snapshot.positionen as PreisPosition[] }, payment)
        await query("UPDATE quote_requests SET offer_payment_mode = $2, price_snapshot_json = $3, updated_at = NOW() WHERE id = $1",
          [quoteId, payment, JSON.stringify(price)])
      }
      return { success: true, fingerprint: forwarded ? getEmailFingerprint(reference.external_ref) : null }
    })
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    if (result.success && result.fingerprint) revalidatePath(`${EMAIL_OFFER_INBOX}/${result.fingerprint}`)
    return result
  } catch (error) {
    console.error("Angebots-Zahlungsart konnte nicht aktualisiert werden", quoteId, error)
    return { success: false, error: "Die Zahlungsart konnte nicht gespeichert werden. Bitte erneut versuchen." }
  }
}
