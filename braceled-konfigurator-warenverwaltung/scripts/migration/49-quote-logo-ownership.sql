ALTER TABLE konfigurator_logos
  ADD COLUMN IF NOT EXISTS quote_request_id INTEGER REFERENCES quote_requests(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_konfigurator_logos_quote_request
  ON konfigurator_logos(quote_request_id) WHERE quote_request_id IS NOT NULL;
