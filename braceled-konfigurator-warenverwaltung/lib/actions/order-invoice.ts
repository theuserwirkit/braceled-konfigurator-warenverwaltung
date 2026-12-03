"use server"

import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { canAdmin, getUser } from "@/lib/auth"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { canPrepareStripeInvoice, grossCents, requiresInvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getAcceptedGrossCents } from "@/lib/konfigurator/offer-acceptance-price"
import { getQuotePaymentAmountCents } from "@/lib/konfigurator/quote-payment"
import { readLateStripeLink } from "@/lib/konfigurator/stripe-offer-fee"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import { createSevdeskInvoiceFromOrder, downloadSevdeskInvoicePdf, findSevdeskInvoices, readSevdeskInvoice } from "@/lib/konfigurator/sevdesk-invoice"
import { readSevdeskOfferTotals } from "@/lib/konfigurator/sevdesk-offer"
import { isSevdeskConfigured } from "@/lib/konfigurator/sevdesk"
import { sendTemplatedEmail } from "@/lib/konfigurator/email"
import { orderEmailMessageSchema, type EmailRecipients, type OrderEmailMessage } from "@/lib/konfigurator/order-email"

type InvoiceAction = { kind: "prepare" } | { kind: "fetch"; invoiceNumber?: string } | { kind: "send"; revision: string; message: OrderEmailMessage; reviewedRecipients: EmailRecipients } |
  { kind: "review"; revision: string; reviewed: boolean; acknowledgeDifference: boolean; offerGrossCents: number; invoiceGrossCents: number }

async function prepareStripeInvoice(quoteId: number) {
  const quote = await getQuoteByIdInternal(quoteId)
  const orderId = quote?.sevdesk_order_id
  if (!quote || quote.archived_at || !canPrepareStripeInvoice(quote) || !orderId || !/^\d+$/.test(orderId) ||
      !Number.isSafeInteger(Number(orderId))) {
    return { success: false, error: "Für diesen Auftrag ist keine Stripe-Zahlung mit sevdesk-Angebot erfasst." }
  }
  if ((await findSevdeskInvoices(orderId)).length > 0) return { success: true }

  const [[receipt], offer] = await Promise.all([
    getDb().query("SELECT stripe_payment_amount_cents FROM quote_requests WHERE id = $1", [quoteId]),
    readSevdeskOfferTotals(orderId),
  ])
  if (!receipt || offer.orderNumber !== quote.sevdesk_order_number ||
      grossCents(offer.gesamt_brutto) !== receipt.stripe_payment_amount_cents) {
    return { success: false, error: "Die sevdesk-Angebotssumme weicht von der Stripe-Zahlung ab. Bitte erstelle die korrekte Rechnung in sevdesk und rufe sie hier ab." }
  }

  const claimed = await withInteractiveTransaction(async (query) => {
    const current = await getQuoteByIdInternal(quoteId, query)
    if (!current || current.archived_at || current.sevdesk_order_id !== orderId || !canPrepareStripeInvoice(current)) return false
    const [started] = await query(`
      INSERT INTO quote_sevdesk_invoices (quote_id, sevdesk_order_id, creation_started_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (quote_id) DO UPDATE SET creation_started_at = NOW()
      WHERE quote_sevdesk_invoices.sevdesk_order_id = $2 AND quote_sevdesk_invoices.sent_at IS NULL
        AND quote_sevdesk_invoices.creation_started_at IS NULL AND quote_sevdesk_invoices.sevdesk_invoice_id IS NULL
      RETURNING quote_id
    `, [quoteId, orderId])
    return Boolean(started)
  })
  if (!claimed) return { success: false, error: "Für dieses Angebot wurde die Rechnungsanlage bereits angestoßen. Bitte rufe den Beleg aus sevdesk ab." }

  // Ein Netzwerkfehler kann nach erfolgreicher Anlage auftreten. Der vorbereitende
  // Eintrag bleibt erhalten und weitere Versuche lesen ausschließlich den Beleg.
  await createSevdeskInvoiceFromOrder(orderId)
  return { success: true }
}

export async function updateOrderInvoice(quoteId: number, action: InvoiceAction): Promise<{ success: boolean; error?: string; chooseInvoice?: boolean }> {
  const user = await getUser()
  if (!user || !(await canAdmin(user))) return { success: false, error: "Keine Berechtigung." }
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 || !["prepare", "fetch", "review", "send"].includes(action?.kind)) {
    return { success: false, error: "Ungültige Rechnungsaktion." }
  }
  const preparing = action.kind === "prepare"
  if ((preparing || action.kind === "fetch") && !isSevdeskConfigured()) return { success: false, error: "Die sevdesk-Anbindung fehlt." }

  try {
    if (action.kind === "prepare") {
      const prepared = await prepareStripeInvoice(quoteId)
      if (!prepared.success) return prepared
      action = { kind: "fetch" }
    }
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      const orderId = quote?.sevdesk_order_id
      if (!quote || !orderId || !requiresInvoiceReview(quote) || quote.archived_at ||
          !["payment_pending", "paid"].includes(quote.status) || (!quote.accepted_at && quote.status !== "paid")) {
        return { success: false, error: "Der Kunde muss das zugehörige Angebot zuerst annehmen." }
      }

      const current = await getOrderInvoiceReview(quote, query)
      if (current?.sentAt) {
        return action.kind === "send" && current.revision === action.revision
          ? { success: true }
          : { success: false, error: "Die Rechnung wurde bereits versendet." }
      }

      if (action.kind === "send") {
        const message = orderEmailMessageSchema.safeParse(action.message)
        if (!message.success || !current?.reviewedAt || current.revision !== action.revision || !quote.lead_email) {
          return { success: false, error: "Bitte die aktuelle Rechnung und Mail prüfen." }
        }
        const [attachment] = await query(
          "SELECT pdf_filename, pdf_data FROM quote_sevdesk_invoices WHERE quote_id = $1 AND revision = $2",
          [quoteId, action.revision],
        )
        if (!attachment?.pdf_data) return { success: false, error: "Rechnungs-PDF fehlt." }
        const result = await sendTemplatedEmail({
          email: quote.lead_email,
          reviewedRecipients: action.reviewedRecipients,
          subject: message.data.subject,
          text: message.data.body,
          attachments: [{ filename: attachment.pdf_filename, content: Buffer.from(attachment.pdf_data) }],
          idempotencyKey: `braceled-invoice/${quoteId}/${action.revision}`,
        })
        if (!result.success) return { success: false, error: "Versand fehlgeschlagen. Bitte die Empfänger prüfen und erneut versuchen." }
        await query("UPDATE quote_sevdesk_invoices SET sent_at = NOW() WHERE quote_id = $1 AND revision = $2", [quoteId, action.revision])
        return { success: true, publishedToken: quote.public_token }
      }

      if (action.kind === "review") {
        const invoice = current
        if (action.reviewed !== true || !invoice?.revision || invoice.revision !== action.revision ||
            invoice.invoiceGrossCents === null || invoice.offerGrossCents === null) {
          return { success: false, error: "Bitte rufe die Rechnung ab und bestätige die PDF-Prüfung." }
        }
        if (invoice.offerGrossCents !== action.offerGrossCents || invoice.invoiceGrossCents !== action.invoiceGrossCents) {
          return { success: false, error: "Die Gesamtsummen haben sich geändert. Bitte lade den Auftrag neu und prüfe sie erneut." }
        }
        const difference = invoice.invoiceGrossCents !== invoice.offerGrossCents
        if (difference && action.acknowledgeDifference !== true) {
          return { success: false, error: "Bitte bestätige die unterschiedlichen Gesamtsummen." }
        }
        await query(`
          UPDATE quote_sevdesk_invoices SET reviewed_at = NOW(), reviewed_by = $2,
            difference_acknowledged = $3, offer_gross_cents = $4
          WHERE quote_id = $1
        `, [quoteId, user.id, difference, invoice.offerGrossCents])
        return { success: true }
      }

      const [saved] = await query(`
        SELECT sevdesk_invoice_id FROM quote_sevdesk_invoices WHERE quote_id = $1 AND sevdesk_order_id = $2
      `, [quoteId, orderId])
      const invoices = await findSevdeskInvoices(orderId)
      const requestedNumber = action.kind === "fetch" && typeof action.invoiceNumber === "string" ? action.invoiceNumber.trim() : ""
      const match = requestedNumber ? invoices.find((invoice) => invoice.invoiceNumber === requestedNumber)
        : invoices.find((invoice) => String(invoice.id) === saved?.sevdesk_invoice_id) ?? (invoices.length === 1 ? invoices[0] : undefined)
      if ((requestedNumber && !match) || (!match && invoices.length > 1)) {
        return { success: false, chooseInvoice: true, error: "Gib die Nummer der Rechnung an, die zu diesem Angebot gehört." }
      }
      const invoiceId = match ? String(match.id) : saved?.sevdesk_invoice_id as string | undefined
      if (!invoiceId) return { success: false, error: "In sevdesk ist noch keine zugehörige Rechnung vorhanden." }
      const lateStripeReceipt = quote.payment_method === "stripe" && quote.payment_received_at && readLateStripeLink(quote.price_snapshot_json)
      const acceptedGross = lateStripeReceipt ? getQuotePaymentAmountCents(quote) : getAcceptedGrossCents(quote.price_snapshot_json)
      const [invoice, offerCents] = await Promise.all([
        readSevdeskInvoice(invoiceId, orderId),
        acceptedGross ?? readSevdeskOfferTotals(orderId).then((offer) => grossCents(offer.gesamt_brutto)),
      ])
      const invoiceCents = grossCents(invoice.sumGross)
      if (!invoice.invoiceNumber || invoice.currency !== "EUR" || invoiceCents === null || offerCents === null) {
        return { success: false, error: "Rechnungsnummer oder Gesamtsumme in EUR fehlen. Bitte prüfe die Rechnung in sevdesk." }
      }
      if (canPrepareStripeInvoice(quote)) {
        const [receipt] = await query("SELECT stripe_payment_amount_cents FROM quote_requests WHERE id = $1", [quoteId])
        if (receipt?.stripe_payment_amount_cents !== invoiceCents) {
          return { success: false, error: "Die Rechnungssumme weicht von der erfassten Stripe-Zahlung ab." }
        }
      }
      const pdf = await downloadSevdeskInvoicePdf(invoiceId)
      await query(`
        INSERT INTO quote_sevdesk_invoices (quote_id, sevdesk_order_id, sevdesk_invoice_id, invoice_number,
          offer_gross_cents, invoice_gross_cents, quote_snapshot_gross_cents, pdf_filename, pdf_data, revision, quote_version_number)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          COALESCE((SELECT MAX(version_number) FROM quote_request_versions WHERE quote_request_id = $1), 0))
        ON CONFLICT (quote_id) DO UPDATE SET sevdesk_order_id = EXCLUDED.sevdesk_order_id,
          sevdesk_invoice_id = EXCLUDED.sevdesk_invoice_id, invoice_number = EXCLUDED.invoice_number,
          offer_gross_cents = EXCLUDED.offer_gross_cents, invoice_gross_cents = EXCLUDED.invoice_gross_cents,
          quote_snapshot_gross_cents = EXCLUDED.quote_snapshot_gross_cents,
          pdf_filename = EXCLUDED.pdf_filename, pdf_data = EXCLUDED.pdf_data, revision = EXCLUDED.revision,
          quote_version_number = EXCLUDED.quote_version_number,
          reviewed_at = NULL, reviewed_by = NULL, difference_acknowledged = FALSE
      `, [quoteId, orderId, invoiceId, invoice.invoiceNumber, offerCents, invoiceCents, grossCents(quote.price_snapshot_json.gesamt_brutto),
        pdf.filename || `${invoice.invoiceNumber}.pdf`, pdf.data, randomUUID()])
      return { success: true }
    })
    if (result.success) {
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      revalidatePath("/warenverwaltung/auftraege")
      if (result.publishedToken) revalidatePath(`/angebot/${result.publishedToken}`)
    }
    const { publishedToken: _publishedToken, ...response } = result
    return response
  } catch (error) {
    console.error("Order invoice action failed:", quoteId, action.kind, error instanceof Error ? error.name : "unknown")
    return { success: false, error: "Die Rechnung konnte nicht verarbeitet werden. Prüfe das verknüpfte Angebot in sevdesk." }
  } finally {
    if (preparing) revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  }
}
