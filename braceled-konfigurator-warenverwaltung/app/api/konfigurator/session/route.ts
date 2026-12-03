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
import { getConfiguratorPreview, publicProductAvailability } from "@/lib/konfigurator/configurator-preview"
import type { QuoteConfig } from "@/lib/konfigurator/types"
import { publicQuoteConfigSchema, formatZodError } from "@/lib/api-schemas"

const sessionBodySchema = z.object({
  action: z.string().max(50).optional(),
  editToken: z.uuid().optional(),
  includeStock: z.boolean().optional(),
  config: publicQuoteConfigSchema,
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

  const { action, editToken, includeStock = true } = parsed.data
  let rawConfig = parsed.data.config as QuoteConfig
  let excludeBookingId: number | undefined
  if (editToken) {
    const access = await getCustomerEditAccess(editToken)
    if (!access.quote) return Response.json({ error: access.error }, { status: access.status })
    rawConfig = mergeCustomerEditConfig(access.quote.config_json, rawConfig)
    excludeBookingId = access.quote.booking_id ?? undefined
  } else if (!localPreview && !(await getVerifiedLead())) {
    return Response.json({ error: "Nicht verifiziert" }, { status: 401 })
  }

  if (action === "preview") {
    const result = await getConfiguratorPreview(rawConfig, {
      edit: Boolean(editToken), includeStock: includeStock && (!localPreview || Boolean(editToken)), excludeBookingId,
    })
    return Response.json(result)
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

  const stockContext = { excludeBookingId }
  const kanalanzahl = editToken
    ? rawConfig.kanalanzahl
    : usesArmbandLager(rawConfig.produkt)
      ? await resolveKanalanzahlForConfig(rawConfig, stockContext)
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
    }, stockContext)
    // Keine exakten Stückzahlen an den Konfigurator-Client
    return Response.json({ ...publicProductAvailability(result), kanalanzahl })
  }

  if (action === "station-availability") {
    const result = await checkStationAvailability(config, stockContext)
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
      modus: config.modus,
      gruppenGroessen: normalizeGruppenGroessen(config).slice(0, config.gruppen),
    }, stockContext)
    return Response.json({ ...result, kanalanzahl })
  }

  return Response.json({ error: "Unbekannte Aktion" }, { status: 400 })
}
