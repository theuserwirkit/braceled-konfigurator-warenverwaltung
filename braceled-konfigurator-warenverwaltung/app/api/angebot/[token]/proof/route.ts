import { randomUUID } from "node:crypto"
import { z } from "zod"
import { getAccessibleCustomerOrder, isSameOriginOrderDocumentWrite } from "@/lib/konfigurator/customer-order-access"
import { NextRequest } from "next/server"
import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { orderNeedsProof, reachedStatus } from "@/lib/konfigurator/order-workflow"

type Context = { params: Promise<{ token: string }> }

async function getAccess(token: string) {
  const quote = await getAccessibleCustomerOrder(token)
  if (!quote || quote.status !== "paid" || !orderNeedsProof(quote.config_json, quote.print_required_at)) return null
  return quote
}

export async function GET(request: NextRequest, { params }: Context) {
  const { token } = await params
  const quote = await getAccess(token)
  if (!quote) return new Response(null, { status: 404 })
  const version = request.nextUrl.searchParams.get("v")
  const [proof] = await getDb()`
    SELECT image_data FROM quote_print_proofs
    WHERE quote_id = ${quote.id} AND is_current AND COALESCE(published_at, sent_at) IS NOT NULL AND id::text = ${version}
  `
  if (!proof) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(proof.image_data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  })
}

export async function POST(request: NextRequest, { params }: Context) {
  const { token } = await params
  if (!isSameOriginOrderDocumentWrite(request)) return new Response(null, { status: 403 })
  const limit = await checkRateLimit(`angebot:proof:${getClientIp(request)}:${token}`, 15, 15 * 60 * 1000)
  if (!limit.success) return rateLimitResponse(limit)
  const quote = await getAccess(token)
  if (!quote) return new Response(null, { status: 404 })
  const feedback = z.object({
    version: z.uuid(), requestId: z.uuid().optional(), action: z.enum(["comment", "approve", "reject"]).optional(),
    approve: z.boolean().optional(), comment: z.string().trim().max(2000).optional(),
  }).safeParse(await request.json().catch(() => null))
  if (!feedback.success) return Response.json({ error: "Ungültige Eingabe." }, { status: 400 })
  const { version, comment = "", requestId = randomUUID() } = feedback.data
  const action = feedback.data.action ?? (feedback.data.approve ? "approve" : "comment")
  if (action === "comment" && !comment) return Response.json({ error: "Bitte schreib einen Kommentar." }, { status: 400 })

  const saved = await withInteractiveTransaction(async (query) => {
    const locked = await getQuoteByIdInternal(quote.id, query)
    if (!locked || locked.status !== "paid" || locked.archived_at || !orderNeedsProof(locked.config_json, locked.print_required_at)) return false
    const [existing] = await query(`SELECT 1 FROM quote_print_proof_feedback f JOIN quote_print_proofs p ON p.id = f.proof_id
      WHERE p.quote_id = $1 AND f.proof_id = $2 AND f.request_id = $3 AND f.action = $4
        AND f.message IS NOT DISTINCT FROM NULLIF($5, '')`, [quote.id, version, requestId, action, comment])
    if (existing) return true
    if (!reachedStatus(locked.fulfillment_status, "verpackt") || reachedStatus(locked.fulfillment_status, "bedruckt")) return false
    const [row] = await query(`
      WITH response AS (
        INSERT INTO quote_print_proof_feedback (proof_id, request_id, action, message)
        SELECT id, $3::uuid, $4::text, NULLIF($5::text, '') FROM quote_print_proofs
        WHERE quote_id = $1 AND id = $2::uuid AND is_current AND COALESCE(published_at, sent_at) IS NOT NULL
          AND approved_at IS NULL AND rejected_at IS NULL
        ON CONFLICT DO NOTHING RETURNING proof_id
      )
      UPDATE quote_print_proofs p SET
        approved_at = CASE WHEN $4 = 'approve' THEN NOW() ELSE p.approved_at END,
        rejected_at = CASE WHEN $4 = 'reject' THEN NOW() ELSE p.rejected_at END,
        customer_comment = COALESCE(NULLIF($5, ''), p.customer_comment),
        commented_at = CASE WHEN $5 <> '' THEN NOW() ELSE p.commented_at END
      FROM response WHERE p.id = response.proof_id RETURNING p.id
    `, [quote.id, version, requestId, action, comment])
    return Boolean(row)
  })
  if (!saved) return Response.json({ error: "Diese Version kann nicht mehr bearbeitet werden. Bitte lade die Seite neu." }, { status: 409 })
  revalidatePath(`/angebot/${token}`)
  revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
  return Response.json({ success: true })
}
