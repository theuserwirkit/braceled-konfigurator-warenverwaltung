ALTER TABLE quote_sevdesk_invoices
  ADD COLUMN IF NOT EXISTS quote_version_number INTEGER,
  ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ;

-- Preserve reviewed invoices whose review followed the current version.
UPDATE quote_sevdesk_invoices i
SET quote_version_number = COALESCE((
  SELECT MAX(v.version_number) FROM quote_request_versions v WHERE v.quote_request_id = i.quote_id
), 0)
WHERE i.quote_version_number IS NULL AND i.reviewed_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM quote_request_versions v WHERE v.quote_request_id = i.quote_id AND v.created_at > i.reviewed_at
  );
