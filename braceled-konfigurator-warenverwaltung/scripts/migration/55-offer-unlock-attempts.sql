CREATE TABLE IF NOT EXISTS quote_offer_unlock_attempts (
  quote_id INTEGER PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
  window_started_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);
