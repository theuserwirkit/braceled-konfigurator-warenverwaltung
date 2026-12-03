"use server"

import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth"
import { withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { EMAIL_OFFER_INBOX, getEmailFingerprint, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { snapshotOfferPdfOntoLatestVersion } from "@/lib/konfigurator/quote-versions"
import { syncSevdeskOfferPayment } from "@/lib/konfigurator/sevdesk-offer"
import {
  getLateStripeLinkPreview, isStripeFeeRateBps, priceWithOfferPayment, readLateStripeLink, readStripeOfferFeeRateBps,
  type StripeFeeRateBps,
} from "@/lib/konfigurator/stripe-offer-fee"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import { buildBezahlenUrl, isOfferExpired } from "@/lib/konfigurator/angebot-annahme"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import type { OfferPaymentMode } from "@/lib/konfigurator/types"
import type { PreisPosition } from "@/lib/pricing/types"

export async function saveOfferPaymentMode(quoteId: number, payment: OfferPaymentMode, feeRateBps?: StripeFeeRateBps) {
  await requireRole(["ADMIN"])
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 || !["manual", "stripe"].includes(payment) ||
      (feeRateBps !== undefined && !isStripeFeeRateBps(feeRateBps))) {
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
      const rateBps = feeRateBps ?? readStripeOfferFeeRateBps(quote.price_snapshot_json)

      if (quote.sevdesk_order_id) {
        let saved
        let attemptedRemoteChange = false
        try {
          saved = await syncSevdeskOfferPayment(quote, payment, () => { attemptedRemoteChange = true }, rateBps)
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
          mwst_19: tax, positionen: snapshot.positionen as PreisPosition[] }, payment, rateBps)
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

export async function releaseAcceptedQuoteStripeLink(
  quoteId: number, feeRateBps: StripeFeeRateBps, expectedUpdatedAt: string | null,
): Promise<{ success: true; url: string } | { success: false; error: string }> {
  await requireRole(["ADMIN"])
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 || !isStripeFeeRateBps(feeRateBps)) {
    return { success: false, error: "Bitte die Zahlungsart und den Aufschlag prüfen." }
  }
  if (!isStripeConfigured()) return { success: false, error: "Stripe ist nicht eingerichtet." }

  try {
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.status !== "payment_pending" || !quote.accepted_at || quote.archived_at ||
          quote.payment_received_at || isOfferExpired(quote)) {
        return { success: false, error: "Der Auftrag muss angenommen sein und auf Zahlung warten." } as const
      }
      const existing = readLateStripeLink(quote.price_snapshot_json)
      if (existing?.rateBps === feeRateBps) return { success: true, token: quote.public_token } as const
      if (existing || quote.offer_payment_mode === "stripe" || quote.stripe_checkout_session_id) {
        return { success: false, error: "Für diesen Auftrag ist bereits ein Stripe-Zahlungslink freigeschaltet." } as const
      }
      if ((quote.updated_at ?? null) !== expectedUpdatedAt) {
        return { success: false, error: "Der Auftrag wurde geändert. Bitte lade die Seite neu und prüfe den Betrag." } as const
      }
      const preview = getLateStripeLinkPreview(quote.price_snapshot_json, feeRateBps)
      if (!preview) return { success: false, error: "Für den Stripe-Zahlungslink fehlt ein gültiger Zahlungsbetrag." } as const

      const invoice = quote.sevdesk_order_id ? await getOrderInvoiceReview(quote, query) : null
      const hasInvoice = Boolean(invoice?.created || invoice?.creationStartedAt || invoice?.sentAt)
      if (hasInvoice && (feeRateBps !== 0 || invoice?.invoiceGrossCents !== preview.baseGrossCents)) {
        return { success: false, error: "Die Rechnung ist bereits angelegt. Der Stripe-Link kann für den vorhandenen Rechnungsbetrag ohne Aufschlag freigeschaltet werden." } as const
      }
      const link = { rateBps: feeRateBps, baseGrossCents: preview.baseGrossCents, feeNetCents: preview.feeNetCents }
      // Bei einem ausgestellten Beleg bleibt der Rechnungsprozess erhalten. Ohne Beleg
      // übernimmt nach Stripe-Zahlung die reguläre Stripe-Rechnungsprüfung.
      await query(`UPDATE quote_requests SET
        price_snapshot_json = price_snapshot_json || jsonb_build_object('stripe_link', $2::jsonb),
        offer_payment_mode = CASE WHEN $3 THEN offer_payment_mode ELSE 'stripe' END,
        expires_at = NULL,
        updated_at = NOW()
        WHERE id = $1`, [quoteId, JSON.stringify(link), hasInvoice])
      return { success: true, token: quote.public_token } as const
    })
    if (result.success) {
      const statusPath = `/angebot/${result.token}`
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath(statusPath)
      return { success: true, url: buildBezahlenUrl(new URL(statusPath, getAppBaseUrl()).href) }
    }
    return result
  } catch (error) {
    console.error("Stripe-Zahlungslink konnte nicht freigeschaltet werden", quoteId, error)
    return { success: false, error: "Der Stripe-Zahlungslink konnte nicht freigeschaltet werden. Bitte erneut versuchen." }
  }
}
