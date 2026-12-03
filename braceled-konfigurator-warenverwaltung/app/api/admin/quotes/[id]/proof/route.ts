import { z } from "zod"
import { isSameOriginOrderDocumentWrite } from "@/lib/konfigurator/customer-order-access"
import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import sharp from "sharp"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { orderNeedsProof, reachedStatus } from "@/lib/konfigurator/order-workflow"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"

type Context = { params: Promise<{ id: string }> }

export async function GET(request: Request, { params }: Context) {
  if (!(await canEdit(await getUser()))) return new Response(null, { status: 403 })
  const { id } = await params
  const quoteId = Number(id)
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0) return new Response(null, { status: 404 })
  const revision = new URL(request.url).searchParams.get("v")
  const [proof] = await getDb()`
    SELECT image_data FROM quote_print_proofs WHERE quote_id = ${quoteId}
      AND CASE WHEN ${revision}::text IS NULL THEN is_current ELSE id::text = ${revision} END
  `
  if (!proof) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(proof.image_data), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  })
}

export async function POST(request: Request, { params }: Context) {
  if (!(await canAdmin(await getUser())) || request.headers.get("x-braceled-staff") !== "1" || !isSameOriginOrderDocumentWrite(request)) {
    return Response.json({ error: "Keine Berechtigung." }, { status: 403 })
  }
  const { id } = await params
  const quoteId = Number(id)
  if (!Number.isSafeInteger(quoteId) || quoteId <= 0) return new Response(null, { status: 404 })
  const maxBytes = 3_900_000
  if (Number(request.headers.get("content-length")) > maxBytes + 100_000) {
    return Response.json({ error: "Das Foto darf höchstens 3,9 MB groß sein." }, { status: 413 })
  }

  let image: Buffer
  try {
    const file = (await request.formData()).get("image")
    if (!(file instanceof File) || !file.size || file.size > maxBytes || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      return Response.json({ error: "Bitte ein JPG-, PNG- oder WebP-Foto bis 3,9 MB wählen." }, { status: 400 })
    }
    const input = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 24_000_000 })
    const { format } = await input.metadata()
    if (!format || !["jpeg", "png", "webp"].includes(format)) return new Response(null, { status: 400 })
    image = await input.rotate().resize(1800, 1800, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 87 }).toBuffer()
  } catch {
    return Response.json({ error: "Das Foto konnte nicht gelesen werden." }, { status: 400 })
  }

  const saved = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.status !== "paid" || quote.archived_at || !orderNeedsProof(quote.config_json, quote.print_required_at) ||
        !reachedStatus(quote.fulfillment_status, "verpackt") || reachedStatus(quote.fulfillment_status, "bedruckt")) return false
    await query("UPDATE quote_print_proofs SET is_current = FALSE WHERE quote_id = $1 AND is_current", [quoteId])
    await query("INSERT INTO quote_print_proofs (id, quote_id, image_data) VALUES ($1, $2, $3)", [randomUUID(), quoteId, image])
    return true
  })
  if (!saved) return Response.json({ error: "Der Probedruck ist nach dem Packen und vor dem Seriendruck verfügbar." }, { status: 409 })
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return Response.json({ success: true })
}

export async function PATCH(request: Request, { params }: Context) {
  if (!(await canAdmin(await getUser())) || request.headers.get("x-braceled-staff") !== "1" || !isSameOriginOrderDocumentWrite(request)) {
    return new Response(null, { status: 403 })
  }
  const quoteId = Number((await params).id)
  const body = z.object({ proofId: z.uuid() }).safeParse(await request.json().catch(() => null))
  if (!Number.isInteger(quoteId) || quoteId <= 0 || quoteId > 2147483647 || !body.success) return new Response(null, { status: 400 })
  const token = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.status !== "paid" || quote.archived_at || !orderNeedsProof(quote.config_json, quote.print_required_at) ||
        !reachedStatus(quote.fulfillment_status, "verpackt") || reachedStatus(quote.fulfillment_status, "bedruckt")) return null
    const [proof] = await query(`UPDATE quote_print_proofs SET published_at = COALESCE(published_at, NOW())
      WHERE quote_id = $1 AND id = $2 AND is_current RETURNING id`, [quoteId, body.data.proofId])
    return proof ? quote.public_token : null
  })
  if (!token) return Response.json({ error: "Das Foto ist für diesen Auftrag nicht mehr aktuell." }, { status: 409 })
  revalidatePath(`/angebot/${token}`)
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return Response.json({ success: true })
}
