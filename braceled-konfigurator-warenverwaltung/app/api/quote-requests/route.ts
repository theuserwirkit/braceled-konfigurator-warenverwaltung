import { NextRequest } from "next/server"
import { unauthorizedResponse, verifyApiKey } from "@/lib/api-auth"
import { createExternalQuoteRequest } from "@/lib/quotes-internal"
import { checkN8nApiRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { externalQuoteInputSchema, formatZodError } from "@/lib/api-schemas"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  if (!verifyApiKey(request)) return unauthorizedResponse()

  const rateLimit = await checkN8nApiRateLimit(getClientIp(request))
  if (!rateLimit.success) return rateLimitResponse(rateLimit)

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object" || !body.config || typeof body.config !== "object") {
    return Response.json({ error: "Pflichtfelder: email, config.produkt, config.modus, config.menge" }, { status: 400 })
  }
  if (typeof body.external_ref === "string" && isForwardedEmailReference(body.external_ref)) {
    return Response.json({ error: "Für weitergeleitete Anfragen gilt /api/quote-requests/email." }, { status: 400 })
  }

  const input = body.config
  const lower = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase() : value
  const produkt = lower(input.produkt)
  const modus = lower(input.modus)
  const parsed = externalQuoteInputSchema.safeParse({
    ...body,
    config: {
      ...input,
      produkt,
      modus,
      station: lower(input.station) || "keine",
      stationModus: lower(input.stationModus) || modus,
      gruppen: input.gruppen ?? 0,
      druck: input.druck ?? false,
      lieferzeit: input.lieferzeit || "standard",
      land: typeof input.land === "string" ? input.land.trim().toUpperCase() : (input.land ?? "DE"),
      probedruckOption: input.probedruckOption || "none",
      lieferpaket: input.lieferpaket || "regulaer",
    },
  })
  if (!parsed.success) {
    return Response.json({ error: `Ungültiger Auftrag: ${formatZodError(parsed.error)}` }, { status: 400 })
  }
  const result = await createExternalQuoteRequest(parsed.data)
  if (!result.success) return Response.json(result, { status: 422 })

  return Response.json({
    success: true,
    quoteId: result.quoteId,
    adminUrl: `${process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || ""}/warenverwaltung/auftraege/${result.quoteId}`,
  }, { status: 201 })
}
