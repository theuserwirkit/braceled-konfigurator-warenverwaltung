import "server-only"

import { getDb } from "@/lib/db"
import { hasAngebotAccess } from "./angebot-access"
import { canCustomerEditQuoteStatus } from "./quote-status"
import type { QuoteRequest } from "./types"

type CustomerEditQuote = Pick<QuoteRequest,
  "id" | "lead_id" | "public_token" | "status" | "config_json" | "payment_received_at" | "lead_email"
>

type CustomerEditAccess =
  | { quote: CustomerEditQuote; status?: never; error?: never }
  | { quote?: never; status: 401 | 404 | 409; error: string }

export async function getCustomerEditAccess(token: string): Promise<CustomerEditAccess> {
  if (!(await hasAngebotAccess(token))) {
    return { status: 401, error: "Zugang erforderlich" }
  }
  const [quote] = await getDb()`
    SELECT qr.id, qr.lead_id, qr.public_token, qr.status, qr.config_json, qr.payment_received_at,
      l.email AS lead_email
    FROM quote_requests qr JOIN leads l ON l.id = qr.lead_id
    WHERE qr.public_token = ${token}
  ` as CustomerEditQuote[]
  if (!quote) return { status: 404, error: "Anfrage nicht gefunden" }
  if (quote.payment_received_at || !canCustomerEditQuoteStatus(quote.status)) {
    return { status: 409, error: "Änderung in diesem Status nicht möglich" }
  }
  return { quote }
}
