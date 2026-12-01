CREATE TABLE IF NOT EXISTS email_offer_intakes (
  external_ref TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  customer_email TEXT,
  extracted_config JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'needs_review', 'ready', 'error')),
  reasons TEXT[] NOT NULL DEFAULT '{}',
  quote_id INTEGER REFERENCES quote_requests(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_quote_requests_forwarded_email_ref
  ON quote_requests (external_ref)
  WHERE source = 'n8n_email' AND external_ref LIKE 'forwarded-email:%';
