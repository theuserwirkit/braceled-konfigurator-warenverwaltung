ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS payment_received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_booking_error TEXT,
  ADD COLUMN IF NOT EXISTS stripe_payment_amount_cents INTEGER,
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS stripe_invoice_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS stripe_uses_sevdesk_invoice BOOLEAN;

CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_requests_stripe_payment_intent
  ON quote_requests (stripe_payment_intent_id)
  WHERE stripe_payment_intent_id IS NOT NULL;
