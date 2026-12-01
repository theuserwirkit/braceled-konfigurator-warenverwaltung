ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS email_dispatch_key TEXT,
  ADD COLUMN IF NOT EXISTS email_dispatch_started_at TIMESTAMPTZ;

ALTER TABLE email_offer_intakes
  ADD COLUMN IF NOT EXISTS accepted_data JSONB;
