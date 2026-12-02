import "server-only"

import { getDb } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import { hasAngebotAccess } from "./angebot-access"
import { canCustomerEditQuote } from "./quote-status"
import type { QuoteRequest } from "./types"

type CustomerEditQuote = Pick<QuoteRequest,
  "id" | "lead_id" | "public_token" | "status" | "config_json" | "accepted_at" | "payment_received_at" | "archived_at" | "lead_email" | "updated_at"
>

type CustomerEditAccess =
  | { quote: CustomerEditQuote; status?: never; error?: never }
  | { quote?: never; status: 401 | 404 | 409; error: string }

export async function getCustomerEditAccess(token: string): Promise<CustomerEditAccess> {
  if (!(await hasAngebotAccess(token))) {
    return { status: 401, error: "Zugang erforderlich" }
  }
  const [quote] = await getDb()`
    SELECT qr.id, qr.lead_id, qr.public_token, qr.status, qr.config_json,
      qr.accepted_at, qr.payment_received_at, qr.archived_at, qr.updated_at, l.email AS lead_email
    FROM quote_requests qr JOIN leads l ON l.id = qr.lead_id
    WHERE qr.public_token = ${token}
  ` as CustomerEditQuote[]
  if (!quote) return { status: 404, error: "Anfrage nicht gefunden" }
  if (!canCustomerEditQuote(quote)) {
    return { status: 409, error: "Änderung in diesem Status nicht möglich" }
  }
  return { quote: { ...quote, updated_at: asIsoString(quote.updated_at) } }
}
