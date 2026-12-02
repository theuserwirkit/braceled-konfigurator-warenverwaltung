import { NextRequest } from "next/server"
import { z } from "zod"
import { hasLocalDesignerTestSession, LOCAL_TEST_EMAIL } from "@/lib/konfigurator/local-designer-test"
import { getLeadSession } from "@/lib/konfigurator/lead-auth"
import { getVerifiedLead } from "@/lib/actions/leads"
import { checkKonfiguratorSessionRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { checkStationAvailability } from "@/lib/konfigurator/station-availability"
import { checkGroupProgrammingAvailability } from "@/lib/konfigurator/group-allocation"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { MAX_PHYSICAL_GROUPS, resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import { resolveKanalanzahlForConfig } from "@/lib/konfigurator/resolve-kanalanzahl"
import { usesArmbandLager } from "@/lib/konfigurator/product-info"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { getCustomerEditAccess } from "@/lib/konfigurator/customer-edit-access"
import { mergeCustomerEditConfig } from "@/lib/konfigurator/quote-customer-edit"
import type { QuoteConfig } from "@/lib/konfigurator/types"
import { quoteConfigSchema, formatZodError } from "@/lib/api-schemas"

const sessionBodySchema = z.object({
  action: z.string().max(50).optional(),
  editToken: z.uuid().optional(),
  config: quoteConfigSchema,
})

export async function GET(request: NextRequest) {
  if (await hasLocalDesignerTestSession()) {
    return Response.json({ verified: true, email: LOCAL_TEST_EMAIL, localPreview: true })
  }
  const session = await getLeadSession()
  const lead = await getVerifiedLead()

  if (!session || !lead) {
    return Response.json({ verified: false }, { status: 401 })
  }

  return Response.json({
    verified: true,
    email: lead.email,
    name: lead.name,
    firma: lead.firma,
    telefon: lead.telefon,
    marketingConsent: lead.marketing_consent,
  })
}

export async function POST(request: NextRequest) {
  const localPreview = await hasLocalDesignerTestSession()
  // B-08: leichtes Rate-Limit gegen exzessives Polling der Preis-/Verfügbarkeits-Actions.
  const rateLimit = await checkKonfiguratorSessionRateLimit(getClientIp(request))
  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit)
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json({ error: "Ungültiger JSON-Body" }, { status: 400 })
  }

  const parsed = sessionBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      { error: `Ungültige Konfiguration: ${formatZodError(parsed.error)}` },
      { status: 400 },
    )
  }

  const { action, editToken } = parsed.data
  let rawConfig = parsed.data.config as QuoteConfig
  if (editToken) {
    const access = await getCustomerEditAccess(editToken)
    if (!access.quote) return Response.json({ error: access.error }, { status: access.status })
    rawConfig = mergeCustomerEditConfig(access.quote.config_json, rawConfig)
  } else if (!localPreview && !(await getVerifiedLead())) {
    return Response.json({ error: "Nicht verifiziert" }, { status: 401 })
  }

  if (action === "price") {
    const kanalanzahl = resolveLagerKanalanzahl(rawConfig.produkt, rawConfig.kanalanzahl)
    const config: QuoteConfig =
      kanalanzahl != null ? { ...rawConfig, kanalanzahl } : rawConfig
    const price = rechnePreis(config as Parameters<typeof rechnePreis>[0])
    return Response.json({ ...price, kanalanzahl })
  }

  if (localPreview && !editToken) {
    return Response.json({ error: "Lagerprüfung ist im lokalen Testzugang deaktiviert." }, { status: 503 })
  }

  const kanalanzahl = editToken
    ? rawConfig.kanalanzahl
    : usesArmbandLager(rawConfig.produkt)
      ? await resolveKanalanzahlForConfig(rawConfig)
      : undefined
  const config: QuoteConfig =
    kanalanzahl != null ? { ...rawConfig, kanalanzahl } : rawConfig

  if (action === "availability") {
    const result = await checkProductAvailability({
      produkt: config.produkt,
      modus: config.modus,
      menge: config.menge,
      von: config.von,
      bis: config.bis,
      kanalanzahl: config.kanalanzahl,
    })
    // Keine exakten Stückzahlen an den Konfigurator-Client
    const {
      frei: _frei,
      bestand: _bestand,
      belegt: _belegt,
      fehlt: _fehlt,
      ...publicResult
    } = result
    return Response.json({ ...publicResult, kanalanzahl })
  }

  if (action === "station-availability") {
    const result = await checkStationAvailability({
      station: config.station,
      stationModus: config.station === "pro" ? "miete" : config.stationModus,
      kanalanzahl: config.kanalanzahl,
      von: config.von,
      bis: config.bis,
    })
    return Response.json({ ...result, kanalanzahl })
  }

  if (action === "group-availability") {
    if (!config.von || config.gruppen <= 0) {
      return Response.json({
        verfuegbar: true,
        slots: [],
        fehlendeSlots: [],
        inventory: [],
        physischeGruppen: 0,
        maxPhysischeGruppen: MAX_PHYSICAL_GROUPS,
        kanalanzahl,
      })
    }
    const result = await checkGroupProgrammingAvailability({
      von: config.von,
      bis: config.bis,
      kanalanzahl: config.kanalanzahl,
      produkt: config.produkt,
      gruppenGroessen: normalizeGruppenGroessen(config).slice(0, config.gruppen),
    })
    return Response.json({ ...result, kanalanzahl })
  }

  return Response.json({ error: "Unbekannte Aktion" }, { status: 400 })
}
