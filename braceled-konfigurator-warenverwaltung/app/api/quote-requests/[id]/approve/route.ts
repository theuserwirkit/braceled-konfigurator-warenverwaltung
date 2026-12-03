import { NextRequest } from "next/server"
import { unauthorizedResponse, verifyApiKeyApprove } from "@/lib/api-auth"
import { getQuoteByIdInternal } from "@/lib/quotes-internal"

export const dynamic = "force-dynamic"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!verifyApiKeyApprove(request)) return unauthorizedResponse()

  const { id } = await params
  const quoteId = Number(id)
  if (!Number.isFinite(quoteId)) {
    return Response.json({ error: "Ungültige ID" }, { status: 400 })
  }

  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) {
    return Response.json({ error: "Anfrage nicht gefunden" }, { status: 404 })
  }

  return Response.json({
    success: false,
    error: "Bitte die Angebotsmail am Auftrag prüfen und den Versand bestätigen.",
    reviewPath: `/warenverwaltung/auftraege/${quoteId}`,
  }, { status: 409 })
}
