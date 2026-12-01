import "server-only"

import { getDb } from "@/lib/db"

const MAX_LOGO_BYTES = 2 * 1024 * 1024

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
    return { error: "Datei zu groß (max. 2 MB)" }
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
): Promise<{ success: true; logoId: string } | { success: false; error: string }> {
  const logo = await readOfferLogo(file)
  if ("error" in logo) return { success: false, error: logo.error }

  const sql = getDb()

  const rows = await sql`
    INSERT INTO konfigurator_logos (lead_id, filename, mime_type, file_data)
    VALUES (${leadId}, ${file.name || "logo.png"}, ${file.type}, ${logo.buffer})
    RETURNING id
  `

  return { success: true, logoId: String(rows[0].id) }
}
