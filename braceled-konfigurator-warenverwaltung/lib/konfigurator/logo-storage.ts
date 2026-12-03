import "server-only"

import { z } from "zod"
import { getDb } from "@/lib/db"
import { MAX_LOGO_BYTES, MAX_LOGO_SIZE_MB } from "./logo-upload"
import type { QuoteRequest } from "./types"

const logoIdSchema = z.uuid()

export function isLogoId(value: string) {
  return logoIdSchema.safeParse(value).success
}

// B-07: PNG-Signatur (8-Byte-Magic-Number laut PNG-Spezifikation). Der bisherige
// Check verließ sich ausschließlich auf den vom Client gesendeten `file.type`
// (MIME-Type), der beliebig fälschbar ist (z. B. eine umbenannte .html/.svg-Datei
// mit `Content-Type: image/png`). Diese zusätzliche Inhaltsprüfung verhindert, dass
// Nicht-PNG-Inhalte unter dem PNG-Content-Type in der DB landen und später (Logo-
// Route, E-Mail-Anhänge) mit falschem Content-Type ausgeliefert werden.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function hasPngSignature(buffer: Buffer): boolean {
  return buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
}

export async function readOfferLogo(file: File): Promise<{ buffer: Buffer } | { error: string }> {
  if (file.type !== "image/png") {
    return { error: "Nur PNG-Dateien mit transparentem Hintergrund erlaubt" }
  }

  if (file.size > MAX_LOGO_BYTES) {
    return { error: `Datei zu groß (max. ${MAX_LOGO_SIZE_MB} MB)` }
  }

  const buffer = Buffer.from(await file.arrayBuffer())
  if (!hasPngSignature(buffer)) {
    return { error: "Datei ist kein gültiges PNG" }
  }

  return { buffer }
}

export async function saveLogoForLead(
  file: File,
  leadId: number,
  quoteRequestId?: number,
): Promise<{ success: true; logoId: string } | { success: false; error: string }> {
  const logo = await readOfferLogo(file)
  if ("error" in logo) return { success: false, error: logo.error }

  const sql = getDb()

  const rows = await sql`
    INSERT INTO konfigurator_logos (lead_id, quote_request_id, filename, mime_type, file_data)
    VALUES (${leadId}, ${quoteRequestId ?? null}, ${file.name || "logo.png"}, ${file.type}, ${logo.buffer})
    RETURNING id
  `

  return { success: true, logoId: String(rows[0].id) }
}

export async function isLogoAvailableForNewQuote(logoId: string, leadId: number): Promise<boolean> {
  if (!isLogoId(logoId)) return false
  const rows = await getDb()`
    SELECT id FROM konfigurator_logos
    WHERE id = ${logoId}::uuid AND lead_id = ${leadId} AND quote_request_id IS NULL
  `
  return rows.length === 1
}

async function findLogoForQuote(
  logoId: string,
  quote: Pick<QuoteRequest, "id" | "lead_id" | "config_json">,
  includePendingUpload: boolean,
  includeFile: boolean,
) {
  if (!isLogoId(logoId)) return null
  const linkedLogo = quote.config_json.logoId === logoId
  if (!linkedLogo && !includePendingUpload) return null
  const rows = await getDb().query(`
    SELECT ${includeFile ? "file_data, mime_type, filename" : "id"}
    FROM konfigurator_logos
    WHERE id = $1::uuid AND lead_id = $2
      AND (quote_request_id = $3 OR ($4 AND quote_request_id IS NULL))
  `, [logoId, quote.lead_id, quote.id, linkedLogo])
  return rows[0] ?? null
}

export async function isLogoAvailableForQuote(
  logoId: string,
  quote: Pick<QuoteRequest, "id" | "lead_id" | "config_json">,
): Promise<boolean> {
  return Boolean(await findLogoForQuote(logoId, quote, true, false))
}

export async function getLogoForQuote(
  logoId: string,
  quote: Pick<QuoteRequest, "id" | "lead_id" | "config_json">,
  includePendingUpload = false,
): Promise<{ data: Buffer; mimeType: string; filename: string } | null> {
  const row = await findLogoForQuote(logoId, quote, includePendingUpload, true)
  return row ? {
    data: row.file_data as Buffer,
    mimeType: String(row.mime_type),
    filename: String(row.filename),
  } : null
}
