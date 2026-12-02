import 'server-only'

import type { TxQuery } from '@/lib/db'

export async function reconcileBandLots(query: TxQuery, positions: Array<{ groupId: number; batchId: number | null }>) {
  const withBatch = positions.filter((position): position is { groupId: number; batchId: number } => position.batchId != null)
  if (!withBatch.length) return
  await query(`
    UPDATE inventory_lots il SET menge = balance.menge
    FROM (
      SELECT target.id, COALESCE(SUM(CASE WHEN b.status IS DISTINCT FROM 'STORNIERT' THEN
        CASE b.booking_type
          WHEN 'ZUGANG' THEN bi.anzahl
          WHEN 'VERKAUF' THEN CASE WHEN b.status = 'ANFRAGE' THEN 0 ELSE -bi.anzahl END
          WHEN 'MIETE_RUECKGABE' THEN -COALESCE(bi.anzahl_fehlt, 0)
          ELSE 0
        END ELSE 0 END), 0)::int AS menge
      FROM inventory_lots target JOIN skus s ON s.id = target.sku_id
      LEFT JOIN booking_items bi ON bi.group_id = s.group_id AND bi.batch_id = target.batch_id
        AND bi.base_id IS NULL
      LEFT JOIN bookings b ON b.id = bi.booking_id
      WHERE s.item_type = 'LED_BAND'
        AND (s.group_id, target.batch_id) IN (SELECT * FROM unnest($1::int[], $2::int[]))
      GROUP BY target.id
      HAVING COUNT(*) FILTER (WHERE b.booking_type = 'ZUGANG' AND b.status IS DISTINCT FROM 'STORNIERT') > 0
    ) balance
    WHERE il.id = balance.id AND il.menge IS DISTINCT FROM balance.menge
  `, [withBatch.map(({ groupId }) => groupId), withBatch.map(({ batchId }) => batchId)])
}
