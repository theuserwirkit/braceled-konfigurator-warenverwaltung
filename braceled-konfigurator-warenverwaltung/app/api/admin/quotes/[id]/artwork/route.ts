import { canEdit, getUser } from "@/lib/auth"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"
import { getArtworkFile } from "@/lib/konfigurator/customer-artwork"
import { sanitizeFilename } from "@/lib/utils/sanitize-filename"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await canEdit(await getUser()))) return new Response(null, { status: 403 })
  const id = Number((await params).id)
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return new Response(null, { status: 404 })
  const quote = await getQuoteByIdInternal(id)
  const file = quote ? await getArtworkFile(quote) : null
  if (!file) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(file.data), { headers: {
    "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${sanitizeFilename(file.filename, "Druckdaten")}"`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } })
}
