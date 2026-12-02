import "server-only"

import { getDb } from "@/lib/db"
import { closeStripeCheckoutSession } from "@/lib/konfigurator/stripe"

export async function expireStaleQuotes(): Promise<{ expired: number; releasedHolds: number; stripeErrors: number }> {
  const sql = getDb()
  const staleSessions = await sql`
    SELECT DISTINCT stripe_checkout_session_id
    FROM quote_requests
    WHERE status IN ('approved', 'payment_pending') AND expires_at <= NOW()
      AND archived_at IS NULL AND payment_received_at IS NULL AND stripe_checkout_session_id IS NOT NULL
      AND NOT (status = 'payment_pending' AND offer_payment_mode IS NOT DISTINCT FROM 'manual' AND accepted_at IS NOT NULL)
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

  const [result] = await sql`
    WITH stale AS (
      SELECT id, booking_id, status
      FROM quote_requests
      WHERE archived_at IS NULL AND payment_received_at IS NULL AND (
        (status = 'submitted' AND booking_id IS NOT NULL AND reservation_expires_at <= NOW()
          AND EXISTS (SELECT 1 FROM bookings WHERE id = quote_requests.booking_id AND status = 'ANFRAGE'))
        OR (
          status IN ('approved', 'payment_pending') AND expires_at <= NOW()
          AND NOT (status = 'payment_pending' AND offer_payment_mode IS NOT DISTINCT FROM 'manual' AND accepted_at IS NOT NULL)
          AND (stripe_checkout_session_id IS NULL OR stripe_checkout_session_id = ANY(${closedSessions}::text[]))
          AND NOT EXISTS (SELECT 1 FROM bookings WHERE id = quote_requests.booking_id AND status = 'BESTAETIGT')
        )
      )
      ORDER BY id FOR UPDATE SKIP LOCKED
    ), expired AS (
      UPDATE quote_requests q
      SET status = CASE WHEN stale.status = 'submitted' THEN 'submitted' ELSE 'expired' END,
        booking_id = NULL, reservation_expires_at = NULL, updated_at = NOW()
      FROM stale WHERE q.id = stale.id
      RETURNING stale.booking_id, stale.status
    ), released AS (
      UPDATE bookings b SET status = 'STORNIERT'
      WHERE b.id IN (SELECT booking_id FROM expired) AND b.status = 'ANFRAGE'
    )
    SELECT COUNT(*) FILTER (WHERE status <> 'submitted')::int AS expired,
      COUNT(*) FILTER (WHERE status = 'submitted')::int AS released_holds FROM expired
  `
  return {
    expired: Number(result?.expired ?? 0),
    releasedHolds: Number(result?.released_holds ?? 0),
    stripeErrors,
  }
}
