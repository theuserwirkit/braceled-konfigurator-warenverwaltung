ALTER TABLE email_offer_intakes
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS offer_sent_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION remember_email_intake_offer_sent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sent_at TIMESTAMPTZ := LEAST(NEW.offer_email_sent_at, NEW.sevdesk_sent_at);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.external_ref IS NOT DISTINCT FROM OLD.external_ref THEN
      sent_at := LEAST(sent_at, OLD.offer_email_sent_at, OLD.sevdesk_sent_at);
    END IF;
  END IF;
  IF sent_at IS NOT NULL AND NEW.source IN ('manual', 'n8n_email') AND NEW.external_ref LIKE 'forwarded-email:%' THEN
    UPDATE email_offer_intakes
    SET offer_sent_at = sent_at
    WHERE external_ref = NEW.external_ref AND (offer_sent_at IS NULL OR offer_sent_at > sent_at);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS remember_email_intake_offer_sent ON quote_requests;
CREATE TRIGGER remember_email_intake_offer_sent
AFTER INSERT OR UPDATE OF offer_email_sent_at, sevdesk_sent_at ON quote_requests
FOR EACH ROW EXECUTE FUNCTION remember_email_intake_offer_sent();

CREATE INDEX IF NOT EXISTS idx_quote_requests_sent_forwarded_email
  ON quote_requests (external_ref)
  WHERE source IN ('manual', 'n8n_email') AND (offer_email_sent_at IS NOT NULL OR sevdesk_sent_at IS NOT NULL);
