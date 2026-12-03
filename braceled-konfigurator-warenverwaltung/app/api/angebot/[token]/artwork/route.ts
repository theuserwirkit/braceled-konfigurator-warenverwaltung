import { revalidatePath } from "next/cache"
import { withInteractiveTransaction } from "@/lib/db"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getAccessibleCustomerOrder, isSameOriginOrderDocumentWrite } from "@/lib/konfigurator/customer-order-access"
import { CUSTOMER_ARTWORK_LIMIT, saveCustomerArtwork, usesArmbandLogo } from "@/lib/konfigurator/customer-artwork"
import { getLogoForQuote } from "@/lib/konfigurator/logo-storage"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"

type Context = { params: Promise<{ token: string }> }

export async function GET(_request: Request, { params }: Context) {
  const { token } = await params
  const quote = await getAccessibleCustomerOrder(token)
  if (!quote || !usesArmbandLogo(quote) || !quote.config_json.logoId) return new Response(null, { status: 404 })
  const file = await getLogoForQuote(quote.config_json.logoId, quote)
  if (!file) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(file.data), { headers: {
    "Content-Type": "image/png", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } })
}

export async function POST(request: Request, { params }: Context) {
  const { token } = await params
  if (!isSameOriginOrderDocumentWrite(request)) return new Response(null, { status: 403 })
  const limit = await checkRateLimit(`angebot:artwork:${getClientIp(request)}:${token}`, 12, 15 * 60 * 1000)
  if (!limit.success) return rateLimitResponse(limit)
  const quote = await getAccessibleCustomerOrder(token)
  if (!quote) return new Response(null, { status: 404 })
  if (Number(request.headers.get("content-length")) > CUSTOMER_ARTWORK_LIMIT + 32768) return new Response(null, { status: 413 })
  const file = await request.formData().then((form) => form.get("file")).catch(() => null)
  if (!(file instanceof File)) return Response.json({ error: "Bitte wähle eine Datei." }, { status: 400 })
  const result = await withInteractiveTransaction(async (query) => {
    const locked = await getQuoteByIdInternal(quote.id, query)
    return locked ? saveCustomerArtwork(locked, file, query) : { error: "Auftrag nicht gefunden." }
  })
  if (result.error) return Response.json(result, { status: 409 })
  revalidatePath(`/angebot/${token}`)
  revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
  return Response.json({ success: true })
}
