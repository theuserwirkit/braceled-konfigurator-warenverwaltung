import { NextRequest } from "next/server"
import { z } from "zod"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { updateQuoteByPublicToken } from "@/lib/quotes-internal"
import { getCustomerEditAccess } from "@/lib/konfigurator/customer-edit-access"
import { isLogoAvailableForQuote } from "@/lib/konfigurator/logo-storage"
import { mergeCustomerEditConfig } from "@/lib/konfigurator/quote-customer-edit"
import type { AvailabilityStressLevel } from "@/lib/konfigurator/availability-stress"
import type { QuoteConfig } from "@/lib/konfigurator/types"
import { showStationProblem } from "@/lib/konfigurator/show-design"
import { checkSubmitRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { publicQuoteConfigSchema, formatZodError } from "@/lib/api-schemas"

const updateBodySchema = z.object({ config: publicQuoteConfigSchema })

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params

  const rateLimit = await checkSubmitRateLimit(getClientIp(request))
  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit)
  }

  const access = await getCustomerEditAccess(token)
  if (!access.quote) return Response.json({ error: access.error }, { status: access.status })
  const { quote } = access

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json({ error: "Ungültiger JSON-Body" }, { status: 400 })
  }

  const parsed = updateBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      { error: `Ungültige Konfiguration: ${formatZodError(parsed.error)}` },
      { status: 400 },
    )
  }

  const config = parsed.data.config as QuoteConfig
  const merged = mergeCustomerEditConfig(quote.config_json, config)
  if (merged.logoId && !(await isLogoAvailableForQuote(merged.logoId, quote))) {
    return Response.json({ error: "Das Logo gehört nicht zu diesem Auftrag. Bitte lade es erneut hoch." }, { status: 400 })
  }
  const stationProblem = showStationProblem(merged.showDesign, merged.station, merged.gruppen)
  if (stationProblem) return Response.json({ error: stationProblem }, { status: 400 })

  // Availability-Ampel darf die Kundenänderung nicht blockieren (Spec): schlägt die
  // Prüfung fehl, wird konservativ mit "yellow" ohne Label weitergemacht.
  let availabilityLevel: AvailabilityStressLevel = "yellow"
  let availabilityLabel: string | null = null
  try {
    const availability = await checkProductAvailability({
      produkt: merged.produkt,
      modus: merged.modus,
      menge: merged.menge,
      von: merged.von,
      bis: merged.bis || merged.von,
      kanalanzahl: merged.kanalanzahl,
    }, { excludeBookingId: quote.booking_id ?? undefined })
    availabilityLevel = availability.stressLevel
    availabilityLabel = availability.stressLabel ?? null
  } catch {
    availabilityLevel = "yellow"
    availabilityLabel = null
  }

  const result = await updateQuoteByPublicToken({
    publicToken: token,
    incomingConfig: config,
    expectedUpdatedAt: quote.updated_at ?? null,
    availabilityLevel,
    availabilityLabel,
  })

  if (!result.success) {
    const error = result.error || "Änderung fehlgeschlagen"
    const status = /status|inzwischen geändert|bereits verarbeitet/i.test(error)
      ? 409
      : error.includes("nicht gefunden")
        ? 404
        : 400
    return Response.json({ error }, { status })
  }

  return Response.json({ success: true, publicToken: token })
}
