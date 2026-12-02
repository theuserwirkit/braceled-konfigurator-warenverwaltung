ALTER TABLE booking_items
  ADD COLUMN IF NOT EXISTS reference_rental_item_id INTEGER REFERENCES booking_items(id),
  ADD COLUMN IF NOT EXISTS movement_mode VARCHAR(5) CHECK (movement_mode IN ('miete', 'kauf'));

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS return_request_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_return_request_id
  ON bookings (return_request_id) WHERE return_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_items_return_position
  ON booking_items (reference_rental_item_id) WHERE reference_rental_item_id IS NOT NULL;

-- Repair the derived total quantity per lot. Rentals never deduct from this
-- total at dispatch, so working units must not be added again when returned.
UPDATE inventory_lots il
SET menge = balance.menge
FROM (
  SELECT target.id,
    COALESCE(SUM(CASE WHEN b.status IS DISTINCT FROM 'STORNIERT' THEN
      CASE b.booking_type
        WHEN 'ZUGANG' THEN bi.anzahl
        WHEN 'VERKAUF' THEN CASE WHEN b.status = 'ANFRAGE' THEN 0 ELSE -bi.anzahl END
        WHEN 'MIETE_RUECKGABE' THEN -COALESCE(bi.anzahl_fehlt, 0)
        ELSE 0
      END ELSE 0 END), 0)::int AS menge
  FROM inventory_lots target
  JOIN skus s ON s.id = target.sku_id
  LEFT JOIN booking_items bi ON bi.group_id = s.group_id AND bi.batch_id = target.batch_id
    AND bi.base_id IS NULL
  LEFT JOIN bookings b ON b.id = bi.booking_id
  WHERE s.item_type = 'LED_BAND'
  GROUP BY target.id
  HAVING COUNT(*) FILTER (WHERE b.booking_type = 'ZUGANG' AND b.status IS DISTINCT FROM 'STORNIERT') > 0
) balance
WHERE il.id = balance.id AND il.menge IS DISTINCT FROM balance.menge;
