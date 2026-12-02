CREATE TABLE IF NOT EXISTS quote_sevdesk_invoices (
  quote_id INTEGER PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
  sevdesk_order_id TEXT NOT NULL,
  sevdesk_invoice_id TEXT UNIQUE,
  invoice_number TEXT,
  invoice_gross_cents INTEGER,
  offer_gross_cents INTEGER,
  quote_snapshot_gross_cents INTEGER,
  pdf_filename TEXT,
  pdf_data BYTEA,
  revision UUID,
  creation_started_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  difference_acknowledged BOOLEAN NOT NULL DEFAULT FALSE
);
