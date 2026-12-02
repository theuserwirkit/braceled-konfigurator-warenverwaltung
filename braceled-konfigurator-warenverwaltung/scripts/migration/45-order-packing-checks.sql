ALTER TABLE quote_order_operations
  ADD COLUMN IF NOT EXISTS packing_checks JSONB NOT NULL DEFAULT '{}'::jsonb;
