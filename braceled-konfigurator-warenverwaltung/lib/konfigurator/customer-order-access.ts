import "server-only"

import { z } from "zod"
import { getQuoteByPublicToken } from "@/lib/actions/quotes"
import { angebotRequiresPlzGate, hasAngebotAccess } from "./angebot-access"
import { getQuoteAccessPlz } from "./kontakt-adresse"

export async function getAccessibleCustomerOrder(token: string) {
  if (!z.uuid().safeParse(token).success) return null
  const quote = await getQuoteByPublicToken(token)
  if (!quote || (angebotRequiresPlzGate(getQuoteAccessPlz(quote.config_json)) && !(await hasAngebotAccess(token)))) return null
  return quote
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
