-- Extend the production proof workflow; keep existing photos, approvals and email dates.
ALTER TABLE quote_print_proofs
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS quote_print_proof_feedback (
  proof_id UUID NOT NULL REFERENCES quote_print_proofs(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('comment', 'approve', 'reject')),
  message VARCHAR(2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (proof_id, request_id),
  CHECK (action <> 'comment' OR NULLIF(BTRIM(message), '') IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS quote_customer_artwork (
  quote_id INTEGER PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
