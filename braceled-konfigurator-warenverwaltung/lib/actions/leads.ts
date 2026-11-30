"use server"

import { timingSafeEqual } from "node:crypto"
import { getDb } from "@/lib/db"
import {
  generateVerificationToken,
  getAppBaseUrl,
  getLeadSession,
  hashVerificationToken,
  setLeadSession,
} from "@/lib/konfigurator/lead-auth"
import { CONSENT_TEXT_VERSION } from "@/lib/konfigurator/consent"
import { EMAIL_TESTMODE_DEFAULT } from "@/lib/contact-emails"
import { sendVerificationEmail } from "@/lib/konfigurator/email"
import type { Lead } from "@/lib/konfigurator/types"
import type { VerificationTarget } from "@/lib/konfigurator/verification-target"

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8")
  const bBuf = Buffer.from(b, "utf8")
  if (aBuf.length !== bBuf.length) return false
  return timingSafeEqual(aBuf, bBuf)
}

const TOKEN_TTL_HOURS = 24
const RATE_LIMIT_PER_HOUR = 5

export async function requestEmailVerification(
  email: string,
  marketingConsent: boolean,
  consentIp?: string,
  contact?: { name?: string; firma?: string; telefon?: string },
  b2bConfirmed?: boolean,
  target: VerificationTarget = "konfigurator",
): Promise<{ success: boolean; error?: string }> {
  const normalized = email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return { success: false, error: "Ungültige E-Mail-Adresse" }
  }

  const contactName = typeof contact?.name === "string" ? contact.name.trim() : ""
  const contactFirma = typeof contact?.firma === "string" ? contact.firma.trim() : ""
  const contactTelefon = typeof contact?.telefon === "string" ? contact.telefon.trim() : ""
  if (!contactName || !contactFirma || !contactTelefon) {
    return { success: false, error: "Bitte Name, Firma und Telefon angeben" }
  }
  if (!b2bConfirmed) {
    return { success: false, error: "Bitte bestätigen Sie die B2B-Erklärung" }
  }

  const sql = getDb()

  const recent = await sql`
    SELECT COUNT(*)::int AS cnt FROM email_verification_tokens evt
    JOIN leads l ON l.id = evt.lead_id
    WHERE l.email = ${normalized}
      AND evt.created_at > NOW() - INTERVAL '1 hour'
  `
  if (recent[0]?.cnt >= RATE_LIMIT_PER_HOUR) {
    return { success: false, error: "Zu viele Anfragen. Bitte später erneut versuchen." }
  }

  const existing = await sql`
    SELECT id, verified_at FROM leads WHERE email = ${normalized} LIMIT 1
  `

  let leadId: number
  if (existing.length > 0) {
    const lead = existing[0]
    leadId = lead.id
    const session = lead.verified_at ? await getLeadSession() : null
    const sameSession = session?.leadId === leadId && session.email === normalized

    if (!lead.verified_at || sameSession) {
      await sql`
        UPDATE leads SET
          name = ${contactName},
          firma = ${contactFirma},
          telefon = ${contactTelefon},
          b2b_confirmed = true,
          consent_text_version = ${CONSENT_TEXT_VERSION},
          consent_ip = ${consentIp || null},
          updated_at = NOW()
        WHERE id = ${leadId}
      `
    }
    if (sameSession) {
      if (marketingConsent) {
        await sql`UPDATE leads SET marketing_consent = true, updated_at = NOW() WHERE id = ${leadId}`
      }
      return { success: true }
    }
  } else {
    const created = await sql`
      INSERT INTO leads (email, name, firma, telefon, marketing_consent, b2b_confirmed, consent_text_version, consent_ip)
      VALUES (${normalized}, ${contactName}, ${contactFirma}, ${contactTelefon}, false, true, ${CONSENT_TEXT_VERSION}, ${consentIp || null})
      RETURNING id
    `
    leadId = created[0].id
  }

  const token = generateVerificationToken()
  const tokenHash = hashVerificationToken(token)
  const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1000)

  await sql`
    INSERT INTO email_verification_tokens (lead_id, token_hash, expires_at, marketing_consent_pending)
    VALUES (${leadId}, ${tokenHash}, ${expiresAt.toISOString()}, ${marketingConsent})
  `

  try {
    await sendVerificationEmail(normalized, token, target)
  } catch (err) {
    console.error("Verification email failed:", err)
    return { success: false, error: "E-Mail konnte nicht gesendet werden" }
  }

  return { success: true }
}

export async function verifyEmailToken(
  token: string,
): Promise<{ success: boolean; error?: string }> {
  if (!token) return { success: false, error: "Token fehlt" }

  const tokenHash = hashVerificationToken(token)
  const sql = getDb()

  const rows = await sql`
    SELECT evt.id AS token_id, evt.lead_id, evt.expires_at, evt.used_at, l.email
    FROM email_verification_tokens evt
    JOIN leads l ON l.id = evt.lead_id
    WHERE evt.token_hash = ${tokenHash}
    LIMIT 1
  `

  if (rows.length === 0) {
    return { success: false, error: "Ungültiger oder abgelaufener Link" }
  }

  const row = rows[0]
  if (new Date(row.expires_at) < new Date()) {
    return { success: false, error: "Link ist abgelaufen" }
  }

  if (!row.used_at) {
    await sql`
      WITH consumed AS (
        UPDATE email_verification_tokens SET used_at = NOW()
        WHERE id = ${row.token_id} AND used_at IS NULL AND expires_at > NOW()
        RETURNING lead_id, marketing_consent_pending
      )
      UPDATE leads
      SET verified_at = COALESCE(leads.verified_at, NOW()),
          marketing_consent = COALESCE(leads.marketing_consent, false) OR COALESCE(consumed.marketing_consent_pending, false),
          updated_at = NOW()
      FROM consumed
      WHERE leads.id = consumed.lead_id
    `
  }

  const leadRows = await sql`
    SELECT verified_at FROM leads WHERE id = ${row.lead_id} LIMIT 1
  `
  if (!leadRows[0]?.verified_at) return { success: false, error: "Bestätigung fehlgeschlagen" }

  await setLeadSession(row.lead_id, row.email)
  return { success: true }
}

const TESTMODE_DEFAULT_EMAIL = EMAIL_TESTMODE_DEFAULT

/**
 * Testmode ist nur außerhalb von Production erlaubt – oder wenn er in Production
 * explizit über KONFIGURATOR_TESTMODE_ENABLED=true freigeschaltet wurde.
 * Fail-closed: In Production standardmäßig blockiert.
 */
function isTestmodeAllowed(): boolean {
  if (process.env.NODE_ENV !== "production") return true
  return process.env.KONFIGURATOR_TESTMODE_ENABLED === "true"
}

/** DOI umgehen – nur für interne Tests (Testmode-Button). */
export async function bypassEmailVerificationForTestmode(
  email?: string,
  options?: { secret?: string },
): Promise<{ success: boolean; error?: string }> {
  if (!isTestmodeAllowed()) {
    return { success: false, error: "Testmode ist deaktiviert" }
  }

  // Production + Testmode: gleiches Secret wie die Route (Defense in Depth).
  if (process.env.NODE_ENV === "production") {
    const expected = process.env.KONFIGURATOR_TESTMODE_SECRET
    const provided = options?.secret
    if (!expected || !provided || !safeEqual(provided, expected)) {
      return { success: false, error: "Forbidden" }
    }
  }

  const normalized = (email?.trim() || TESTMODE_DEFAULT_EMAIL).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return { success: false, error: "Ungültige E-Mail-Adresse" }
  }

  const sql = getDb()
  const existing = await sql`
    SELECT id FROM leads WHERE email = ${normalized} LIMIT 1
  `

  let leadId: number
  if (existing.length > 0) {
    leadId = existing[0].id
    await sql`
      UPDATE leads SET verified_at = NOW(), updated_at = NOW() WHERE id = ${leadId}
    `
  } else {
    const created = await sql`
      INSERT INTO leads (email, marketing_consent, consent_text_version, verified_at)
      VALUES (${normalized}, false, ${CONSENT_TEXT_VERSION}, NOW())
      RETURNING id
    `
    leadId = created[0].id
  }

  await setLeadSession(leadId, normalized)
  return { success: true }
}

export async function getVerifiedLead(): Promise<Lead | null> {
  const session = await getLeadSession()
  if (!session) return null

  const sql = getDb()
  const rows = await sql`
    SELECT id, email, name, firma, telefon, verified_at, marketing_consent, consent_text_version, consent_ip, customer_id, created_at
    FROM leads
    WHERE id = ${session.leadId} AND verified_at IS NOT NULL
    LIMIT 1
  `
  if (rows.length === 0) return null
  return rows[0] as Lead
}

// `getLeadById` und `getOrCreateVerifiedLeadForEmail` leben in
// `lib/actions/leads-internal.ts` (server-only, kein "use server"-Export).
