ALTER TABLE quote_requests
  ADD COLUMN IF NOT EXISTS offer_pdf_changed_at TIMESTAMPTZ;
