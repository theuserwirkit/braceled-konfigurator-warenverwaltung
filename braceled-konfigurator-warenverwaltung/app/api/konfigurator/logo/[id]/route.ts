import { getKonfiguratorLogoById, getKonfiguratorLogoForLead } from "@/lib/actions/konfigurator-logos"
import { getDb } from "@/lib/db"
import { getCustomerEditAccess } from "@/lib/konfigurator/customer-edit-access"
import { getLogoForQuote, isLogoId } from "@/lib/konfigurator/logo-storage"
import type { QuoteRequest } from "@/lib/konfigurator/types"
import { requireRole } from "@/lib/auth"
import { sanitizeFilename } from "@/lib/utils/sanitize-filename"

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const query = new URL(request.url).searchParams
  const download = query.get("download") === "1"
  const editToken = query.get("edit")
  const quoteId = query.get("auftrag")
  if (!isLogoId(id)) return new Response("Nicht gefunden", { status: 404 })

  let logo: Awaited<ReturnType<typeof getLogoForQuote>> = null
  if (editToken !== null) {
    const access = await getCustomerEditAccess(editToken)
    if (access.quote) logo = await getLogoForQuote(id, access.quote, true)
  } else if (quoteId !== null) {
    try {
      await requireRole(["ADMIN", "EDITOR"])
    } catch {
      return new Response("Nicht gefunden", { status: 404 })
    }
    const numericId = Number(quoteId)
    if (!Number.isSafeInteger(numericId) || numericId <= 0 || numericId > 2147483647) {
      return new Response("Nicht gefunden", { status: 404 })
    }
    const [quote] = await getDb()`
      SELECT id, lead_id, config_json FROM quote_requests WHERE id = ${numericId}
    ` as Pick<QuoteRequest, "id" | "lead_id" | "config_json">[]
    if (quote) logo = await getLogoForQuote(id, quote)
  } else {
    logo = await getKonfiguratorLogoForLead(id)
    if (!logo) {
      try {
        logo = await getKonfiguratorLogoById(id)
      } catch {
        return new Response("Nicht gefunden", { status: 404 })
      }
    }
  }

  if (!logo) return new Response("Nicht gefunden", { status: 404 })

  const disposition = download ? "attachment" : "inline"

  return new Response(new Uint8Array(logo.data), {
    headers: {
      "Content-Type": logo.mimeType,
      "Content-Disposition": `${disposition}; filename="${sanitizeFilename(logo.filename, "logo")}"`,
      "Cache-Control": "private, no-store",
    },
  })
}
