import { z } from "zod"
import { getQuoteByPublicToken } from "@/lib/actions/quotes"
import { angebotRequiresPlzGate, hasAngebotAccess } from "@/lib/konfigurator/angebot-access"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { getPublishedOrderInvoice } from "@/lib/konfigurator/order-invoice"
import { sanitizeFilename } from "@/lib/utils/sanitize-filename"

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!z.uuid().safeParse(token).success) return new Response(null, { status: 404 })

  const quote = await getQuoteByPublicToken(token)
  if (!quote) return new Response(null, { status: 404 })
  if (angebotRequiresPlzGate(getQuoteAccessPlz(quote.config_json)) && !(await hasAngebotAccess(token))) {
    return new Response(null, { status: 403 })
  }

  const invoice = await getPublishedOrderInvoice(quote, true)
  if (!invoice?.data) return new Response(null, { status: 404 })

  return new Response(new Uint8Array(invoice.data), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${sanitizeFilename(invoice.filename ?? "", "rechnung.pdf")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
