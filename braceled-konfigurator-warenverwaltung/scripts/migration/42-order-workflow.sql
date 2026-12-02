ALTER TABLE quote_sevdesk_invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS quote_order_operations (
  quote_id INTEGER PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
  shipping_carrier TEXT,
  shipping_tracking TEXT,
  pickup_date DATE,
  shipping_ordered_at TIMESTAMPTZ,
  shipping_mail_sent_at TIMESTAMPTZ,
  print_mail_sent_at TIMESTAMPTZ,
  payment_mail_sent_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS quote_print_proofs (
  id UUID PRIMARY KEY,
  quote_id INTEGER NOT NULL REFERENCES quote_requests(id) ON DELETE CASCADE,
  image_data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  customer_comment TEXT,
  commented_at TIMESTAMPTZ,
  is_current BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS quote_print_proofs_current
  ON quote_print_proofs(quote_id) WHERE is_current;
