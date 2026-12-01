ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS offer_draft_rejected_at TIMESTAMPTZ;
