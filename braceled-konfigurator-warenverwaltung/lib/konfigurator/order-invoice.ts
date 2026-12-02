import "server-only"

import { getDb, type TxQuery } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import { grossCents, type InvoiceReview } from "./invoice-review"
import type { QuoteRequest } from "./types"

export async function getOrderInvoiceReview(
  quote: Pick<QuoteRequest, "id" | "sevdesk_order_id" | "price_snapshot_json">,
  query: TxQuery = getDb().query,
): Promise<InvoiceReview | null> {
  const [row] = await query(`
    SELECT sevdesk_invoice_id, invoice_number, invoice_gross_cents, offer_gross_cents, quote_snapshot_gross_cents,
      CASE WHEN pdf_data IS NOT NULL THEN revision END AS revision, reviewed_at, difference_acknowledged, sent_at, pdf_filename,
      creation_started_at
    FROM quote_sevdesk_invoices WHERE quote_id = $1 AND sevdesk_order_id = $2
  `, [quote.id, quote.sevdesk_order_id])
  if (!row) return null
  const revision = grossCents(quote.price_snapshot_json.gesamt_brutto) === row.quote_snapshot_gross_cents ? row.revision : null
  const validReview = revision && (row.invoice_gross_cents === row.offer_gross_cents || row.difference_acknowledged)
  return {
    created: Boolean(row.sevdesk_invoice_id), number: row.invoice_number,
    invoiceGrossCents: row.invoice_gross_cents, offerGrossCents: row.offer_gross_cents,
    revision, reviewedAt: validReview ? asIsoString(row.reviewed_at) : null,
    sentAt: asIsoString(row.sent_at), filename: row.pdf_filename ?? null,
    differenceAcknowledged: Boolean(validReview && row.difference_acknowledged),
    creationStartedAt: asIsoString(row.creation_started_at),
  }
}
