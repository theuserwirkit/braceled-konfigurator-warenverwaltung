import { canEdit, getUser } from "@/lib/auth"
import { getDb } from "@/lib/db"
import { sanitizeFilename } from "@/lib/utils/sanitize-filename"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUser()
  if (!user || !(await canEdit(user))) return new Response(null, { status: 403 })
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return new Response(null, { status: 400 })

  const [invoice] = await getDb()`
    SELECT invoice.pdf_data, invoice.pdf_filename FROM quote_sevdesk_invoices AS invoice
    JOIN quote_requests AS quote ON quote.id = invoice.quote_id AND quote.sevdesk_order_id = invoice.sevdesk_order_id
    WHERE invoice.quote_id = ${id} AND invoice.pdf_data IS NOT NULL
  `
  if (!invoice) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(invoice.pdf_data as Buffer), { headers: {
    "Content-Type": "application/pdf",
    "Content-Disposition": `inline; filename="${sanitizeFilename(invoice.pdf_filename, "rechnung.pdf")}"`,
    "Cache-Control": "private, no-store",
  } })
}
