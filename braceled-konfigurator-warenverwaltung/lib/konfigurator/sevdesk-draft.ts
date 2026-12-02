import "server-only"

import { getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import { createSevdeskOrderForQuote, downloadSevdeskOfferPdf, findSevdeskOffer, syncSevdeskOfferPayment } from "./sevdesk-offer"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getNextVersionNumber } from "./quote-versions"
import { isSevdeskConfigured } from "./sevdesk"
import type { QuoteRequest } from "./types"

export class SevdeskCreationPending extends Error {
  constructor() {
    super("sevDesk hat die Erstellung noch nicht bestätigt. Bitte prüfe die gespeicherte Angebotsnummer in sevDesk.")
  }
}

// The caller holds the lock for this intake or manual submission. The number lock
// also protects the shared sevDesk number range across different submissions.
export async function prepareSevdeskDraft(quote: QuoteRequest, query: TxQuery) {
  const sql = getDb()
  let orderId = quote.sevdesk_order_id
  let orderNumber = quote.sevdesk_order_number
  if (!orderId) {
    await query("SELECT pg_advisory_xact_lock(hashtextextended('braceled-sevdesk-offer-number', 0))")
    const [persisted] = await sql`
      SELECT sevdesk_order_number, sevdesk_create_started_at FROM quote_requests WHERE id = ${quote.id}
    `
    orderNumber = persisted?.sevdesk_order_number
    const match = orderNumber ? await findSevdeskOffer(orderNumber, quote.id) : null
    if (match?.order) {
      orderId = String(match.order.id)
      orderNumber = match.order.orderNumber
    } else {
      // A transport failure can occur after sevDesk has accepted the POST. Keep
      // reconciling by number and local quote identity instead of posting again.
      if (persisted?.sevdesk_create_started_at) throw new SevdeskCreationPending()
      if (match?.numberTaken) orderNumber = null
      const order = await createSevdeskOrderForQuote(quote, orderNumber ?? undefined, undefined, async (nextNumber) => {
        await sql`
          UPDATE quote_requests SET sevdesk_order_number = ${nextNumber}, sevdesk_create_started_at = NOW()
          WHERE id = ${quote.id}
        `
      })
      orderId = order.orderId
      orderNumber = order.orderNumber
    }
    await sql`
      UPDATE quote_requests SET sevdesk_order_id = ${orderId}, sevdesk_order_number = ${orderNumber}
      WHERE id = ${quote.id}
    `
  }
  if (!quote.offer_pdf_filename) {
    const refreshed = quote.offer_payment_mode === "stripe"
      ? await syncSevdeskOfferPayment({ ...quote, sevdesk_order_id: orderId }, "stripe")
      : null
    const pdf = refreshed?.pdf ?? await downloadSevdeskOfferPdf(orderId, true)
    await sql`
      UPDATE quote_requests SET offer_pdf_filename = ${pdf.filename}, offer_pdf_data = ${pdf.pdfBuffer},
        offer_pdf_mime_type = 'application/pdf',
        price_snapshot_json = COALESCE(${refreshed ? JSON.stringify(refreshed.price) : null}::jsonb, price_snapshot_json),
        updated_at = NOW()
      WHERE id = ${quote.id}
    `
  }
  return { orderId, orderNumber }
}


export async function prepareConfiguratorQuoteDraft(quoteId: number, version?: number) {
  if (!isSevdeskConfigured()) return { success: false, error: "Die sevdesk-Anbindung fehlt." } as const
  return withInteractiveTransaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`configurator-offer:${quoteId}`])
    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote || quote.archived_at || quote.source !== "konfigurator" || quote.status !== "submitted" ||
        (version !== undefined && await getNextVersionNumber(quoteId) !== version + 1)) {
      return { success: false, error: "Die Anfrage hat sich geändert." } as const
    }
    const result = await prepareSevdeskDraft(quote, query)
    return { success: true, quoteId, orderNumber: result.orderNumber ?? undefined } as const
  })
}
