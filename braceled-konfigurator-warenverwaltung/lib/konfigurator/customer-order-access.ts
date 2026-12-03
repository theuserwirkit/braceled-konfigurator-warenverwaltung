import "server-only"

import { cache } from "react"
import { z } from "zod"
import { getVerifiedLead } from "@/lib/actions/leads"
import { getDb } from "@/lib/db"
import { getQuoteByTokenInternal } from "@/lib/quotes-internal"
import { asIsoString } from "@/lib/utils/date"
import { hasAngebotAccess } from "./angebot-access"
import { getQuoteAccessPlz } from "./kontakt-adresse"
import type { FulfillmentStatus, QuoteRequest } from "./types"

export const readCustomerOrder = cache(async (token: string) =>
  z.uuid().safeParse(token).success ? getQuoteByTokenInternal(token) : null,
)

export async function hasCustomerOrderAccess(quote: Pick<QuoteRequest, "public_token" | "lead_id" | "config_json">) {
  const plz = getQuoteAccessPlz(quote.config_json)
  if (plz) return hasAngebotAccess(quote.public_token, plz)
  const lead = await getVerifiedLead()
  return lead?.id === quote.lead_id
}

export async function getAccessibleCustomerOrder(token: string) {
  const quote = await readCustomerOrder(token)
  return quote && await hasCustomerOrderAccess(quote) ? quote : null
}

export async function listCustomerFulfillmentEvents(quoteId: number) {
  const rows = await getDb()`
    SELECT to_status, created_at, tracking_number, versand_dienstleister
    FROM quote_fulfillment_events WHERE quote_id = ${quoteId}
    ORDER BY created_at ASC
  `
  return rows.map((row) => ({
    to_status: row.to_status as FulfillmentStatus,
    created_at: asIsoString(row.created_at) ?? "",
    tracking_number: (row.tracking_number as string | null) ?? null,
    versand_dienstleister: (row.versand_dienstleister as string | null) ?? null,
  }))
}

export function isSameOriginOrderDocumentWrite(request: Request) {
  const fetchSite = request.headers.get("sec-fetch-site")
  if (fetchSite === "same-origin") return true
  if (fetchSite === "same-site" || fetchSite === "cross-site") return false
  const origin = request.headers.get("origin")
  if (!origin) return true
  try {
    const source = new URL(origin)
    const target = new URL(request.url)
    const protocol = request.headers.get("x-forwarded-proto") ?? target.protocol.slice(0, -1)
    return source.origin === target.origin || (source.host === request.headers.get("host") && source.protocol === `${protocol}:`)
  } catch {
    return false
  }
}
