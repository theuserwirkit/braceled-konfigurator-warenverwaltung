ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS manual_submission_id UUID,
  ADD COLUMN IF NOT EXISTS offer_email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sevdesk_sent_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_requests_manual_submission_id
  ON quote_requests (manual_submission_id)
  WHERE manual_submission_id IS NOT NULL;
