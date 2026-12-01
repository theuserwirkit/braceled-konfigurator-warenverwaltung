ALTER TABLE quote_requests ADD COLUMN IF NOT EXISTS sevdesk_create_started_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS offer_preparation_jobs (
  id UUID PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  admin_only BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  result JSONB,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_token UUID,
  lease_until TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_offer_preparation_jobs_due
  ON offer_preparation_jobs (available_at, id) WHERE status IN ('queued', 'running');
