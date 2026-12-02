import "server-only"

import { getDb } from "@/lib/db"
import { closeStripeCheckoutSession } from "@/lib/konfigurator/stripe"

export async function expireStaleQuotes(): Promise<{ expired: number; stripeErrors: number }> {
  const sql = getDb()
  const staleSessions = await sql`
    SELECT DISTINCT stripe_checkout_session_id
    FROM quote_requests
    WHERE status IN ('approved', 'payment_pending')
      AND expires_at <= NOW()
      AND payment_received_at IS NULL
      AND stripe_checkout_session_id IS NOT NULL
  `

  const closedSessions: string[] = []
  let stripeErrors = 0
  for (const { stripe_checkout_session_id: sessionId } of staleSessions) {
    try {
      if (await closeStripeCheckoutSession(sessionId)) closedSessions.push(sessionId)
    } catch (error) {
      stripeErrors += 1
      console.error("[cron:angebote-ablaufen] Stripe Checkout konnte nicht geprüft werden:", error instanceof Error ? error.name : "UnknownError")
    }
  }

  // Zahlungsverarbeitung sperrt dieselbe Auftragszeile. Laufende Zahlungen
  // überspringen und im nächsten Cron-Lauf erneut prüfen.
  const [result] = await sql`
    WITH stale AS (
      SELECT id, booking_id
      FROM quote_requests
      WHERE status IN ('submitted', 'approved', 'payment_pending') AND expires_at <= NOW()
        AND payment_received_at IS NULL
        AND (stripe_checkout_session_id IS NULL OR stripe_checkout_session_id = ANY(${closedSessions}::text[]))
      FOR UPDATE SKIP LOCKED
    ), expired AS (
      UPDATE quote_requests q
      SET status = 'expired', booking_id = NULL, updated_at = NOW()
      FROM stale
      WHERE q.id = stale.id
      RETURNING stale.booking_id
    ), released AS (
      UPDATE bookings b
      SET status = 'STORNIERT'
      WHERE b.id IN (SELECT booking_id FROM expired) AND b.status IS DISTINCT FROM 'STORNIERT'
    )
    SELECT COUNT(*)::int AS expired FROM expired
  `
  return { expired: Number(result?.expired ?? 0), stripeErrors }
}
