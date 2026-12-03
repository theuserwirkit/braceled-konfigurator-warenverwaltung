import "server-only"

import { randomUUID } from "node:crypto"
import { getDb, type TxQuery } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import { sanitizeFilename } from "@/lib/utils/sanitize-filename"
import { isOfferExpired } from "./angebot-annahme"
import { getLogoForQuote, readOfferLogo } from "./logo-storage"
import { orderNeedsProof, reachedStatus } from "./order-workflow"
import type { QuoteRequest } from "./types"

export const CUSTOMER_ARTWORK_LIMIT = 4_000_000
export function usesArmbandLogo(quote: Pick<QuoteRequest, "config_json" | "print_required_at">) {
  return quote.config_json.produkt === "armband" && orderNeedsProof(quote.config_json, quote.print_required_at) &&
    quote.config_json.druckArt !== "vollflaechig"
}

export function canUploadArtwork(quote: QuoteRequest) {
  return !quote.archived_at && ["approved", "payment_pending", "paid"].includes(quote.status) &&
    (quote.status === "paid" || Boolean(quote.payment_received_at) || !isOfferExpired(quote)) &&
    orderNeedsProof(quote.config_json, quote.print_required_at) && !reachedStatus(quote.fulfillment_status, "bedruckt")
}

export async function getCustomerArtwork(quote: QuoteRequest, query: TxQuery = getDb().query) {
  const [row] = await query(`
    SELECT l.id AS logo_id, COALESCE(a.filename, l.filename) AS filename,
      COALESCE(a.created_at, l.created_at) AS received_at,
      EXISTS (SELECT 1 FROM quote_print_proofs WHERE quote_id = q.id AND is_current) AS has_proof
    FROM quote_requests q
    LEFT JOIN konfigurator_logos l ON l.id::text = q.config_json->>'logoId' AND l.lead_id = q.lead_id
      AND (l.quote_request_id = q.id OR l.quote_request_id IS NULL)
    LEFT JOIN quote_customer_artwork a ON a.quote_id = q.id
    WHERE q.id = $1`, [quote.id])
  return { logoId: (row?.logo_id as string | undefined) ?? null, filename: (row?.filename as string | undefined) ?? null,
    receivedAt: asIsoString(row?.received_at), hasProof: Boolean(row?.has_proof) }
}

export async function saveCustomerArtwork(quote: QuoteRequest, file: File, query: TxQuery): Promise<{ error?: string }> {
  const existing = await getCustomerArtwork(quote, query)
  if (!canUploadArtwork(quote) || existing.filename || existing.hasProof) return { error: "Für diesen Auftrag ist der Upload geschlossen oder es liegen bereits Druckdaten vor." }
  if (file.size === 0 || file.size > CUSTOMER_ARTWORK_LIMIT) return { error: "Bitte wähle eine Druckdatei bis 4 MB." }
  if (usesArmbandLogo(quote)) {
    const logo = await readOfferLogo(file)
    if ("error" in logo) return logo
    const id = randomUUID()
    await query(`INSERT INTO konfigurator_logos (id, lead_id, quote_request_id, filename, mime_type, file_data)
      VALUES ($1, $2, $3, $4, 'image/png', $5)`, [id, quote.lead_id, quote.id, sanitizeFilename(file.name, "logo.png").slice(0, 250), logo.buffer])
    await query(`UPDATE quote_requests SET config_json = jsonb_set(config_json, '{logoId}', to_jsonb($2::text)), updated_at = NOW()
      WHERE id = $1`, [quote.id, id])
  } else {
    const data = Buffer.from(await file.arrayBuffer())
    const mime = data.subarray(0, 5).toString("ascii") === "%PDF-" ? "application/pdf" :
      data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" :
        data.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "image/jpeg" :
          data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP" ? "image/webp" : null
    if (!mime) return { error: "Bitte ein gültiges PDF, PNG, JPG oder WebP wählen." }
    await query(`INSERT INTO quote_customer_artwork (quote_id, filename, mime_type, file_data) VALUES ($1, $2, $3, $4)`,
      [quote.id, sanitizeFilename(file.name, "Druckdaten").slice(0, 250), mime, data])
  }
  return {}
}

export async function getArtworkFile(quote: QuoteRequest) {
  const [row] = await getDb().query("SELECT filename, mime_type, file_data FROM quote_customer_artwork WHERE quote_id = $1", [quote.id])
  if (row) return { filename: row.filename as string, mimeType: row.mime_type as string, data: row.file_data as Buffer }
  return quote.config_json.logoId ? getLogoForQuote(quote.config_json.logoId, quote) : null
}
