import "server-only"

import { getDb, type TxQuery } from "@/lib/db"

export async function readBandBalances(
  groupIds: number[],
  options: { batchId?: number; query?: TxQuery } = {},
) {
  if (!groupIds.length) return []

  const query = options.query ?? getDb().query
  const rows = await query(
    `SELECT bi.group_id, bi.batch_id,
       COALESCE(SUM(bi.anzahl) FILTER (WHERE b.booking_type = 'ZUGANG'), 0) AS intake,
       COALESCE(SUM(bi.anzahl) FILTER (WHERE b.booking_type = 'VERKAUF'), 0) AS sold,
       COALESCE(SUM(bi.anzahl) FILTER (WHERE b.booking_type = 'MIETE_AUSGABE'), 0) AS issued,
       COALESCE(SUM(bi.anzahl) FILTER (WHERE b.booking_type = 'MIETE_RUECKGABE'), 0) AS returned,
       COALESCE(SUM(bi.anzahl_fehlt) FILTER (WHERE b.booking_type = 'MIETE_RUECKGABE'), 0) AS damaged
     FROM booking_items bi
     JOIN bookings b ON b.id = bi.booking_id
     WHERE bi.group_id = ANY($1::int[])
       AND ($2::int IS NULL OR bi.batch_id = $2)
       AND b.status IS DISTINCT FROM 'STORNIERT'
     GROUP BY bi.group_id, bi.batch_id
     ORDER BY bi.group_id, bi.batch_id`,
    [groupIds, options.batchId ?? null],
  )

  return rows.map((row) => {
    const total = Number(row.intake) - Number(row.sold) - Number(row.damaged)
    const rented = Number(row.issued) - Number(row.returned) - Number(row.damaged)
    return {
      groupId: Number(row.group_id),
      batchId: row.batch_id == null ? null : Number(row.batch_id),
      verfuegbar: total - rented,
      inVermietung: rented,
      gesamtsumme: total,
    }
  })
}
