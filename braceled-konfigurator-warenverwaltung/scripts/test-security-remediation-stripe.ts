import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { getQuotePaymentAmountCents, matchesStripeCheckoutPayment, readStripeCheckoutPayment } from "../lib/konfigurator/quote-payment"
import { requiresInvoiceReview } from "../lib/konfigurator/invoice-review"
import { isOfferExpired } from "../lib/konfigurator/angebot-annahme"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
function src(rel: string) {
  return readFileSync(join(root, rel), "utf8")
}
function assert(c: unknown, m: string) {
  if (!c) throw new Error(m)
}

const quotes = src("lib/quotes-internal.ts")
const webhook = src("app/api/stripe/webhook/route.ts")

const processPaidMatch = quotes.match(
  /export async function processPaidQuote[\s\S]*?(?=\nexport async function )/,
)
assert(processPaidMatch, "processPaidQuote muss in lib/quotes-internal.ts existieren")
const processPaid = processPaidMatch![0]

// Idempotenz-Check vor Finalize
assert(
  /SELECT[\s\S]*stripe_webhook_events[\s\S]*retryStripeWarehouse/.test(processPaid),
  "processPaidQuote muss event_id prüfen, bevor die Lagerbuchung läuft",
)

// Erfolgreich zugeordnete Zahlung erst nach kompletter Lagerbuchung quittieren.
const finalizeIdx = processPaid.search(/retryStripeWarehouse\s*\(/)
const insertIdx = Array.from(processPaid.matchAll(/INSERT\s+INTO\s+stripe_webhook_events/g)).at(-1)?.index ?? -1
const receivedIdx = processPaid.search(/SET\s+payment_received_at\s*=/)
assert(finalizeIdx >= 0, "processPaidQuote muss retryStripeWarehouse aufrufen")
assert(receivedIdx >= 0 && receivedIdx < finalizeIdx, "Der Zahlungsbeleg wird vor der Lagerbuchung gespeichert")
assert(insertIdx >= 0, "processPaidQuote muss INSERT INTO stripe_webhook_events enthalten")
assert(
  insertIdx > finalizeIdx,
  "INSERT stripe_webhook_events muss nach erfolgreicher Lagerbuchung stehen",
)

assert(
  /if\s*\(\s*!result\.success\s*\)/.test(processPaid) ||
    /if\s*\(\s*!result\.success\s*\)\s*\{[\s\S]*?return\s+result/.test(processPaid),
  "processPaidQuote darf event_id bei finalize-Fehler nicht inserten (early return bei !result.success)",
)

// Webhook: non-2xx bei Fehler, 200 bei Erfolg / alreadyProcessed
assert(
  /success\s*===\s*false/.test(webhook),
  "Webhook-Route muss processPaidQuote success:false prüfen",
)
assert(
  /status:\s*50[03]/.test(webhook),
  "Webhook-Route muss bei Finalize-Fehler HTTP 500/503 zurückgeben (Stripe-Retry)",
)
assert(
  /catch\s*\([^)]*\)\s*\{[\s\S]*?status:\s*50[03]/.test(webhook),
  "Webhook-Route muss bei throw ebenfalls HTTP 5xx zurückgeben",
)
assert(
  /alreadyProcessed/.test(webhook) && /received:\s*true/.test(webhook),
  "Webhook-Route muss alreadyProcessed / Erfolg weiterhin mit 200 beantworten",
)

const session = {
  id: "cs_test_checkout",
  mode: "payment",
  payment_status: "paid",
  payment_intent: "pi_test_payment",
  invoice: null,
  invoice_creation: null,
  amount_total: 13999,
  currency: "eur",
  metadata: { invoice_owner: "sevdesk" },
} as const
const eventCreated = 1760000000
const payment = readStripeCheckoutPayment(session, eventCreated)
const quote = {
  stripe_checkout_session_id: session.id,
  price_snapshot_json: { gesamt_brutto: 119.99, accepted_gross_cents: 13999 },
}
assert(getQuotePaymentAmountCents(quote) === 13999, "Stripe-Checkout verwendet den vereinbarten Bruttobetrag")
assert(getQuotePaymentAmountCents({ price_snapshot_json: { gesamt_brutto: 119.99 } }) === 11999, "Alte Angebote verwenden den gespeicherten Bruttobetrag")
assert(payment?.usesSevdeskInvoice, "Neuer Checkout verwendet sevdesk für die Rechnung")
assert(payment && matchesStripeCheckoutPayment(quote, payment), "Passende Zahlung wird dem Auftrag zugeordnet")
assert(payment && !matchesStripeCheckoutPayment(quote, { ...payment, currency: "usd" }), "Fremdwährung wird abgelehnt")
assert(payment && !matchesStripeCheckoutPayment(quote, { ...payment, amountCents: 11999 }), "Der alte Angebotsbetrag wird abgelehnt")
assert(payment && !matchesStripeCheckoutPayment(quote, { ...payment, sessionId: "cs_test_other" }), "Fremde Session wird abgelehnt")
assert(readStripeCheckoutPayment({ ...session, payment_status: "unpaid" }, eventCreated) === null, "Offene Zahlung bleibt offen")
assert(!readStripeCheckoutPayment({ ...session, metadata: {} }, eventCreated)?.usesSevdeskInvoice, "Ältere Checkouts behalten ihre Rechnungsquelle")
assert(!readStripeCheckoutPayment({ ...session, invoice: "in_test_legacy" }, eventCreated)?.usesSevdeskInvoice, "Stripe-Rechnung darf nicht dupliziert werden")
assert(requiresInvoiceReview({ offer_payment_mode: "manual", sevdesk_order_id: "1" }), "Manuelle Rechnung bleibt prüfpflichtig")
assert(!requiresInvoiceReview({ offer_payment_mode: "stripe", sevdesk_order_id: "1", stripe_uses_sevdesk_invoice: true }),
  "Stripe-Rechnung wartet auf den Zahlungseingang")
assert(requiresInvoiceReview({ offer_payment_mode: "stripe", sevdesk_order_id: "1", stripe_uses_sevdesk_invoice: true,
  payment_received_at: payment?.receivedAt }), "Stripe-Rechnung wird nach Zahlung in sevdesk geprüft")

const pastExpiry = "2000-01-02T00:00:00.000Z"
assert(!isOfferExpired({ status: "payment_pending", offer_payment_mode: "manual", accepted_at: "2000-01-01", expires_at: pastExpiry }),
  "Eine angenommene Rechnung bleibt trotz alter Angebotsfrist offen")
assert(isOfferExpired({ status: "payment_pending", offer_payment_mode: "stripe", accepted_at: "2000-01-01", expires_at: pastExpiry }),
  "Ein angenommenes Stripe-Angebot wird nach Zahlungsfrist abgelaufen angezeigt")

const reservationMigration = src("scripts/migration/48-quote-reservation-and-payments.sql")
assert(/CREATE TABLE IF NOT EXISTS quote_stripe_payment_reviews/.test(reservationMigration),
  "Zahlungen ohne eindeutige Auftragszuordnung benötigen einen dauerhaften Klärungseintrag")
assert(/INSERT INTO quote_stripe_payment_reviews/.test(processPaid),
  "processPaidQuote muss bestätigte, aber nicht zuordenbare Zahlungen speichern")
assert(/payment_received_at IS NULL/.test(src("lib/konfigurator/quote-expiry.ts")),
  "Der Ablaufjob darf vorhandene Zahlungsbelege nicht auflösen")

console.log("OK – security remediation stripe webhook contracts")
