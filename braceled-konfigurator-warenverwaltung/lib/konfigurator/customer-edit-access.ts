import "server-only"

import { z } from "zod"
import { getDb } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import { hasCustomerOrderAccess } from "./customer-order-access"
import { canCustomerEditQuote } from "./quote-status"
import type { QuoteRequest } from "./types"

type CustomerEditQuote = Pick<QuoteRequest,
  "id" | "lead_id" | "public_token" | "status" | "config_json" | "accepted_at" | "payment_received_at" | "archived_at" | "lead_email" | "updated_at" | "booking_id"
>

type CustomerEditAccess =
  | { quote: CustomerEditQuote; status?: never; error?: never }
  | { quote?: never; status: 401 | 404 | 409; error: string }

export async function getCustomerEditAccess(token: string): Promise<CustomerEditAccess> {
  if (!z.uuid().safeParse(token).success) {
    return { status: 401, error: "Zugang erforderlich" }
  }
  const [quote] = await getDb()`
    SELECT qr.id, qr.lead_id, qr.public_token, qr.status, qr.config_json,
      qr.accepted_at, qr.payment_received_at, qr.archived_at, qr.updated_at, l.email AS lead_email,
      CASE WHEN b.status = 'ANFRAGE' THEN b.id END AS booking_id,
      b.status = 'BESTAETIGT' AS booking_confirmed
    FROM quote_requests qr JOIN leads l ON l.id = qr.lead_id
    LEFT JOIN bookings b ON b.id = qr.booking_id
    WHERE qr.public_token = ${token}
  ` as Array<CustomerEditQuote & { booking_confirmed: boolean | null }>
  if (!quote) return { status: 404, error: "Anfrage nicht gefunden" }
  if (!(await hasCustomerOrderAccess(quote))) return { status: 401, error: "Zugang erforderlich" }
  if (!canCustomerEditQuote(quote)) {
    return { status: 409, error: "Änderung in diesem Status nicht möglich" }
  }
  const { booking_confirmed, ...editableQuote } = quote
  if (booking_confirmed) {
    return { status: 409, error: "Für diese Anfrage ist bereits eine Lagerbuchung bestätigt. Bitte kontaktiere uns für Änderungen." }
  }
  return { quote: { ...editableQuote, updated_at: asIsoString(quote.updated_at) } }
}
