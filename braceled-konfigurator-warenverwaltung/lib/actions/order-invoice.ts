"use server"

import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { canAdmin, getUser } from "@/lib/auth"
import { withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { grossCents, requiresInvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import { createSevdeskInvoiceFromOrder, downloadSevdeskInvoicePdf, findSevdeskInvoices, readSevdeskInvoice } from "@/lib/konfigurator/sevdesk-invoice"
import { readSevdeskOfferTotals } from "@/lib/konfigurator/sevdesk-offer"
import { sendTemplatedEmail } from "@/lib/konfigurator/email"
import { isSevdeskConfigured } from "@/lib/konfigurator/sevdesk"

type InvoiceAction = { kind: "create" } | { kind: "fetch"; invoiceNumber?: string } |
  { kind: "send"; revision: string } | { kind: "review"; revision: string; reviewed: boolean; acknowledgeDifference: boolean; offerGrossCents: number; invoiceGrossCents: number }

export async function updateOrderInvoice(quoteId: number, action: InvoiceAction): Promise<{ success: boolean; error?: string; chooseInvoice?: boolean }> {
  const user = await getUser()
  if (!user || !(await canAdmin(user))) return { success: false, error: "Keine Berechtigung." }
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0 || !["create", "fetch", "review", "send"].includes(action?.kind)) {
    return { success: false, error: "Ungültige Rechnungsaktion." }
  }
  if ((action.kind === "create" || action.kind === "fetch") && !isSevdeskConfigured()) return { success: false, error: "Die sevdesk-Anbindung fehlt." }

  try {
    const result = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(quoteId, query)
      const orderId = quote?.sevdesk_order_id
      if (!quote || !orderId || !requiresInvoiceReview(quote) || quote.archived_at || quote.manual_offer_delivery ||
          !["approved", "payment_pending"].includes(quote.status)) {
        return { success: false, error: "Die Rechnung kann nach Versand des Angebots und vor der Zahlungsbestätigung geprüft werden." }
      }

      if (action.kind === "send") {
        const invoice = await getOrderInvoiceReview(quote, query)
        if (invoice?.sentAt && invoice.revision === action.revision) return { success: true }
        if (quote.status !== "payment_pending" || !quote.accepted_at || !quote.lead_email ||
            !invoice?.reviewedAt || !invoice.number || !invoice.revision || invoice.revision !== action.revision) {
          return { success: false, error: "Für den Versand muss das Angebot angenommen und die aktuelle Rechnung geprüft sein." }
        }
        const [file] = await query(
          "SELECT pdf_filename, pdf_data FROM quote_sevdesk_invoices WHERE quote_id = $1 AND revision = $2",
          [quoteId, invoice.revision],
        )
        if (!file?.pdf_data) return { success: false, error: "Das geprüfte Rechnungs-PDF fehlt." }
        const result = await sendTemplatedEmail({
          email: quote.lead_email,
          subject: `Deine BraceLED-Rechnung ${invoice.number}`,
          text: "Hallo,\n\nim Anhang findest du die Rechnung zu deinem BraceLED-Auftrag.\n\nViele Grüße\nDein WIRKUNG-Team",
          attachments: [{ filename: file.pdf_filename || "Rechnung.pdf", content: file.pdf_data }],
          idempotencyKey: `braceled-invoice/${quoteId}/${invoice.revision}`,
        })
        if (!result.success) return { success: false, error: "Der Rechnungsversand konnte nicht bestätigt werden. Bitte versuche denselben Versand erneut." }
        await query("UPDATE quote_sevdesk_invoices SET email_sent_at = NOW() WHERE quote_id = $1 AND revision = $2", [quoteId, invoice.revision])
        return { success: true }
      }

      if (action.kind === "review") {
        const invoice = await getOrderInvoiceReview(quote, query)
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
        SELECT sevdesk_invoice_id, creation_started_at, email_sent_at FROM quote_sevdesk_invoices WHERE quote_id = $1 AND sevdesk_order_id = $2
      `, [quoteId, orderId])
      if (saved?.email_sent_at) return { success: false, error: "Die geprüfte Rechnung wurde bereits versendet." }
      const invoices = await findSevdeskInvoices(orderId)
      const requestedNumber = action.kind === "fetch" && typeof action.invoiceNumber === "string" ? action.invoiceNumber.trim() : ""
      const match = requestedNumber ? invoices.find((invoice) => invoice.invoiceNumber === requestedNumber)
        : invoices.find((invoice) => String(invoice.id) === saved?.sevdesk_invoice_id) ?? (invoices.length === 1 ? invoices[0] : undefined)
      if ((requestedNumber && !match) || (!match && invoices.length > 1)) {
        return { success: false, chooseInvoice: true, error: "Gib die Nummer der Rechnung an, die zu diesem Angebot gehört." }
      }
      let invoiceId = match ? String(match.id) : saved?.sevdesk_invoice_id as string | undefined
      if (action.kind === "create") {
        if (invoiceId && invoiceId === saved?.sevdesk_invoice_id) return { success: true }
        if (!invoiceId && saved?.creation_started_at) {
          return { success: false, error: "Die Erstellung wartet auf Bestätigung. Prüfe das Angebot in sevdesk und rufe die Rechnung danach ab." }
        }
        await query(`
          INSERT INTO quote_sevdesk_invoices (quote_id, sevdesk_order_id, creation_started_at)
          VALUES ($1, $2, NOW())
          ON CONFLICT (quote_id) DO UPDATE SET sevdesk_order_id = EXCLUDED.sevdesk_order_id,
            creation_started_at = NOW(), sevdesk_invoice_id = NULL, invoice_number = NULL,
            offer_gross_cents = NULL, invoice_gross_cents = NULL, pdf_filename = NULL, pdf_data = NULL,
            revision = NULL, reviewed_at = NULL, reviewed_by = NULL, difference_acknowledged = FALSE
        `, [quoteId, orderId])
        if (!invoiceId) {
          try {
            invoiceId = await createSevdeskInvoiceFromOrder(orderId)
          } catch (error) {
            console.error("sevdesk invoice creation failed:", quoteId, error instanceof Error ? error.name : "unknown")
            return { success: false, error: "Die Erstellung ist unbestätigt. Prüfe das Angebot in sevdesk und rufe die Rechnung anschließend ab." }
          }
        }
        await query("UPDATE quote_sevdesk_invoices SET sevdesk_invoice_id = $2 WHERE quote_id = $1", [quoteId, invoiceId])
        return { success: true }
      }

      if (!invoiceId) return { success: false, error: "In sevdesk ist noch keine zugehörige Rechnung vorhanden." }
      const [invoice, offer] = await Promise.all([
        readSevdeskInvoice(invoiceId, orderId),
        readSevdeskOfferTotals(orderId),
      ])
      const invoiceCents = grossCents(invoice.sumGross)
      const offerCents = grossCents(quote.price_snapshot_json.gesamt_brutto)
      if (offerCents !== grossCents(offer.gesamt_brutto)) {
        return { success: false, error: "Die sevDesk-Angebotssumme weicht vom versendeten Angebot ab. Kläre zuerst die Angebotsversion." }
      }
      if (!invoice.invoiceNumber || invoice.currency !== "EUR" || invoiceCents === null || offerCents === null) {
        return { success: false, error: "Rechnungsnummer oder Gesamtsumme in EUR fehlen. Bitte prüfe die Rechnung in sevdesk." }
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
    if (result.success) revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    return result
  } catch (error) {
    console.error("Order invoice action failed:", quoteId, action.kind, error instanceof Error ? error.name : "unknown")
    return { success: false, error: "Die Rechnung konnte nicht verarbeitet werden. Prüfe das verknüpfte Angebot in sevdesk." }
  }
}
