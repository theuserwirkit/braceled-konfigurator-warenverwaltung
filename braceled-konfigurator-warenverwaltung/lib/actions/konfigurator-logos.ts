"use server"

import { getDb } from "@/lib/db"
import { getVerifiedLead } from "@/lib/actions/leads"
import { requireRole } from "@/lib/auth"
import { isLogoId, saveLogoForLead } from "@/lib/konfigurator/logo-storage"

export async function saveKonfiguratorLogo(
  file: File,
): Promise<{ success: true; logoId: string } | { success: false; error: string }> {
  const lead = await getVerifiedLead()
  if (!lead) {
    return { success: false, error: "Nicht verifiziert" }
  }
  return saveLogoForLead(file, lead.id)
}

export async function getKonfiguratorLogoForLead(
  logoId: string,
): Promise<{ data: Buffer; mimeType: string; filename: string } | null> {
  if (!isLogoId(logoId)) return null
  const lead = await getVerifiedLead()
  if (!lead) return null

  const sql = getDb()
  const rows = await sql`
    SELECT file_data, mime_type, filename
    FROM konfigurator_logos
    WHERE id = ${logoId}::uuid AND lead_id = ${lead.id} AND quote_request_id IS NULL
    LIMIT 1
  `

  if (!rows.length) return null

  return {
    data: rows[0].file_data as Buffer,
    mimeType: String(rows[0].mime_type),
    filename: String(rows[0].filename),
  }
}

/**
 * C-18: Admin-Fallback-Pfad (Logo-Route erlaubt Admins Zugriff auf Logos beliebiger
 * Leads). Bisher schützte nur die aufrufende Route (`requireRole` vor dem Aufruf) –
 * Defense-in-Depth: der Check ist jetzt auch direkt in der Funktion selbst, damit ein
 * fehlender/vergessener Auth-Check an einer zukünftigen Aufrufstelle nicht zu einem
 * ungeschützten Datenzugriff führt.
 */
export async function getKonfiguratorLogoById(
  logoId: string,
): Promise<{ data: Buffer; mimeType: string; filename: string } | null> {
  await requireRole(["ADMIN"])
  if (!isLogoId(logoId)) return null
  const sql = getDb()
  const rows = await sql`
    SELECT file_data, mime_type, filename
    FROM konfigurator_logos
    WHERE id = ${logoId}::uuid
    LIMIT 1
  `

  if (!rows.length) return null

  return {
    data: rows[0].file_data as Buffer,
    mimeType: String(rows[0].mime_type),
    filename: String(rows[0].filename),
  }
}
