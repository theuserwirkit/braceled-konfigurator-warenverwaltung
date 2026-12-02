import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const quotes = read("../lib/quotes-internal.ts")
const webhook = read("../app/api/stripe/webhook/route.ts")
const expiry = read("../lib/konfigurator/quote-expiry.ts")
const migration = read("../scripts/migration/43-quote-reservation-and-payments.sql")
const processPaid = quotes.split("export async function processPaidQuote")[1]?.split("export async function finalizeQuoteAsPaid")[0] ?? ""

assert.match(webhook, /constructStripeEvent\(payload, signature\)/)
assert.match(webhook, /checkout\.session\.async_payment_succeeded/)
assert.match(webhook, /session\.payment_status !== "paid"/)
assert.match(webhook, /session\.amount_total/)
assert.match(webhook, /session\.currency/)
assert.match(webhook, /status: 500/)

assert.match(processPaid, /getQuoteByIdInternal\(quoteId, query\)/)
assert.match(processPaid, /stripe_checkout_session_id !== payment\.sessionId/)
assert.match(processPaid, /payment\.amountCents !== getQuoteStripeAmountCents\(quote\)/)
assert.match(processPaid, /payment\.currency !== "eur"/)
assert.match(processPaid, /INSERT INTO quote_stripe_payment_reviews/)
assert.match(processPaid, /payment_received_at = NOW\(\)[\s\S]*INSERT INTO stripe_webhook_events[\s\S]*await finalizeQuoteAsPaid/)
assert.match(processPaid, /quote\?\.payment_received_at && quote\.status !== "paid" && samePayment/)
assert.match(migration, /CREATE UNIQUE INDEX[^\n]*stripe_paid_session/i)
assert.match(migration, /CREATE UNIQUE INDEX[^\n]*stripe_payment_intent/i)
assert.match(expiry, /payment_received_at IS NULL/)
assert.match(quotes, /status = 'payment_pending' AND payment_received_at IS NULL/)
console.log("OK – Stripe-Zahlungsbeleg, erneute Lagerverarbeitung und Ablauf")
