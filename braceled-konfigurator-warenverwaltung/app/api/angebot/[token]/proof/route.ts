import { NextRequest } from "next/server"
import { revalidatePath } from "next/cache"
import { getQuoteByPublicToken } from "@/lib/actions/quotes"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { angebotRequiresPlzGate, hasAngebotAccess } from "@/lib/konfigurator/angebot-access"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { orderNeedsProof, reachedStatus } from "@/lib/konfigurator/order-workflow"

type Context = { params: Promise<{ token: string }> }

async function getAccess(token: string) {
  const quote = await getQuoteByPublicToken(token)
  if (!quote || quote.status !== "paid" || !orderNeedsProof(quote.config_json, quote.print_required_at)) return null
  if (angebotRequiresPlzGate(getQuoteAccessPlz(quote.config_json)) && !(await hasAngebotAccess(token))) return null
  return quote
}

export async function GET(request: NextRequest, { params }: Context) {
  const { token } = await params
  const quote = await getAccess(token)
  if (!quote) return new Response(null, { status: 404 })
  const version = request.nextUrl.searchParams.get("v")
  const [proof] = await getDb()`
    SELECT image_data FROM quote_print_proofs
    WHERE quote_id = ${quote.id} AND is_current AND sent_at IS NOT NULL AND id::text = ${version}
  `
  if (!proof) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(proof.image_data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  })
}

export async function POST(request: NextRequest, { params }: Context) {
  const { token } = await params
  const limit = await checkRateLimit(`angebot:proof:${getClientIp(request)}:${token}`, 15, 15 * 60 * 1000)
  if (!limit.success) return rateLimitResponse(limit)
  const quote = await getAccess(token)
  if (!quote) return new Response(null, { status: 404 })
  let body: { version?: unknown; approve?: unknown; comment?: unknown }
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Ungültige Eingabe." }, { status: 400 })
  }
  const comment = typeof body?.comment === "string" ? body.comment.trim() : ""
  if (typeof body?.version !== "string" || comment.length > 2000 || (body.approve !== true && !comment)) {
    return Response.json({ error: "Bitte gib das Foto frei oder schreib einen Kommentar." }, { status: 400 })
  }

  const saved = await withInteractiveTransaction(async (query) => {
    const locked = await getQuoteByIdInternal(quote.id, query)
    if (!locked || locked.status !== "paid" || locked.archived_at || !orderNeedsProof(locked.config_json, locked.print_required_at) ||
        !reachedStatus(locked.fulfillment_status, "verpackt") || reachedStatus(locked.fulfillment_status, "bedruckt")) return false
    const [row] = await query(`
      UPDATE quote_print_proofs SET approved_at = CASE WHEN $3 THEN NOW() ELSE approved_at END,
        customer_comment = COALESCE(NULLIF($4, ''), customer_comment),
        commented_at = CASE WHEN $4 <> '' THEN NOW() ELSE commented_at END
      WHERE quote_id = $1 AND id::text = $2 AND is_current AND sent_at IS NOT NULL AND approved_at IS NULL
      RETURNING id
    `, [quote.id, body.version, body.approve === true, comment])
    return Boolean(row)
  })
  if (!saved) return Response.json({ error: "Die Freigabe wurde bereits erteilt oder die Bildversion hat sich geändert. Bitte lade die Seite neu." }, { status: 409 })
  revalidatePath(`/angebot/${token}`)
  revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
  return Response.json({ success: true })
}
