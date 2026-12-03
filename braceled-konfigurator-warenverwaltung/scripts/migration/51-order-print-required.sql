ALTER TABLE quote_order_operations
  ADD COLUMN IF NOT EXISTS print_required_at TIMESTAMPTZ;
