import { canEdit, getUser } from "@/lib/auth"
import { getDb } from "@/lib/db"
import type { BookingFormOptions } from "@/lib/types"

const headers = { "Cache-Control": "private, no-store" }

export async function GET(request: Request) {
  const user = await getUser()
  if (!user) return Response.json({ error: "Nicht authentifiziert" }, { status: 401, headers })
  if (!(await canEdit(user))) return Response.json({ error: "Kein Zugriff" }, { status: 403, headers })

  const bookingType = new URL(request.url).searchParams.get("bookingType")
  const includeCustomers = bookingType !== "ZUGANG"
  const [options] = await getDb()`
    WITH group_options AS (
      SELECT id, name FROM groups
    ), batch_options AS (
      SELECT id, code, funktionsumfang, lieferdatum FROM batches
    ), base_options AS (
      SELECT id, bezeichnung, hersteller, kanalanzahl FROM bases ORDER BY bezeichnung ASC LIMIT 500
    ), customer_options AS (
      SELECT name FROM customers WHERE ${includeCustomers} ORDER BY name ASC LIMIT 500
    )
    SELECT
      COALESCE((SELECT jsonb_agg(g ORDER BY g.name) FROM group_options g), '[]'::jsonb) AS groups,
      COALESCE((SELECT jsonb_agg(b ORDER BY b.lieferdatum DESC) FROM batch_options b), '[]'::jsonb) AS batches,
      COALESCE((SELECT jsonb_agg(b ORDER BY b.bezeichnung) FROM base_options b), '[]'::jsonb) AS bases,
      COALESCE((SELECT jsonb_agg(c ORDER BY c.name) FROM customer_options c), '[]'::jsonb) AS customers
  `
  return Response.json(options as BookingFormOptions, { headers })
}
