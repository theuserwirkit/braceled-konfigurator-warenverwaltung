ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS reservation_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_follow_up_at TIMESTAMPTZ;

UPDATE quote_requests
SET reservation_expires_at = LEAST(COALESCE(expires_at, NOW() + INTERVAL '48 hours'), NOW() + INTERVAL '48 hours'),
    expires_at = NULL
WHERE status = 'submitted' AND booking_id IS NOT NULL AND reservation_expires_at IS NULL
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM bookings WHERE id = quote_requests.booking_id AND status = 'ANFRAGE');

UPDATE quote_requests
SET payment_follow_up_at = accepted_at + INTERVAL '14 days'
WHERE status = 'payment_pending' AND offer_payment_mode = 'manual'
  AND accepted_at IS NOT NULL AND payment_follow_up_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_quote_requests_reservation_expiry
  ON quote_requests(reservation_expires_at)
  WHERE status = 'submitted' AND booking_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS quote_stripe_payment_reviews (
  event_id TEXT PRIMARY KEY,
  quote_id INTEGER REFERENCES quote_requests(id) ON DELETE SET NULL,
  session_id TEXT NOT NULL,
  amount_cents INTEGER,
  currency TEXT,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
