import "server-only"

import { getDb, type TxQuery } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import { grossCents, type InvoiceReview } from "./invoice-review"
import type { QuoteRequest } from "./types"

export async function getPublishedOrderInvoice(
  quote: Pick<QuoteRequest, "id" | "sevdesk_order_id" | "status" | "accepted_at">,
  includePdf = false,
): Promise<{ number: string | null; grossCents: number | null; filename: string | null; data: Uint8Array | null } | null> {
  if (!quote.sevdesk_order_id || (quote.status !== "paid" &&
      !(quote.status === "payment_pending" && quote.accepted_at))) return null

  const [row] = await getDb().query(`
    SELECT invoice_number, invoice_gross_cents, pdf_filename${includePdf ? ", pdf_data" : ""}
    FROM quote_sevdesk_invoices
    WHERE quote_id = $1 AND sevdesk_order_id = $2 AND sent_at IS NOT NULL AND pdf_data IS NOT NULL
  `, [quote.id, quote.sevdesk_order_id])
  return row ? {
    number: row.invoice_number ?? null,
    grossCents: row.invoice_gross_cents ?? null,
    filename: row.pdf_filename ?? null,
    data: row.pdf_data ?? null,
  } : null
}

export async function getOrderInvoiceReview(
  quote: Pick<QuoteRequest, "id" | "sevdesk_order_id" | "price_snapshot_json">,
  query: TxQuery = getDb().query,
): Promise<InvoiceReview | null> {
  const [row] = await query(`
    SELECT sevdesk_invoice_id, invoice_number, invoice_gross_cents, offer_gross_cents, quote_snapshot_gross_cents,
      CASE WHEN pdf_data IS NOT NULL THEN revision END AS revision, reviewed_at, difference_acknowledged, sent_at, pdf_filename,
      creation_started_at, quote_version_number,
      COALESCE((SELECT MAX(version_number) FROM quote_request_versions WHERE quote_request_id = $1), 0) AS current_version
    FROM quote_sevdesk_invoices WHERE quote_id = $1 AND sevdesk_order_id = $2
  `, [quote.id, quote.sevdesk_order_id])
  if (!row) return null
  const isCurrent = row.quote_version_number === row.current_version &&
    grossCents(quote.price_snapshot_json.gesamt_brutto) === row.quote_snapshot_gross_cents
  const revision = row.sent_at || isCurrent ? row.revision : null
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
