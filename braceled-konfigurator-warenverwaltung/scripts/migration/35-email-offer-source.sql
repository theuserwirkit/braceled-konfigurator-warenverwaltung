ALTER TABLE email_offer_intakes
  ADD COLUMN IF NOT EXISTS source_text TEXT;
