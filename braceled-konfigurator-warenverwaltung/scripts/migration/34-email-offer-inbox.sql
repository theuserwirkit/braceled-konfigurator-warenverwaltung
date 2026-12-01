ALTER TABLE email_offer_intakes
  ADD COLUMN IF NOT EXISTS review_closed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_requests_manual_email_mode
  ON quote_requests (external_ref, (config_json->>'modus'))
  WHERE source = 'manual' AND external_ref LIKE 'forwarded-email:%'
    AND archived_at IS NULL AND status NOT IN ('cancelled', 'expired');
