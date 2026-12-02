import { NextRequest } from "next/server"
import { constructStripeEvent } from "@/lib/konfigurator/stripe"
import { readStripeCheckoutPayment } from "@/lib/konfigurator/quote-payment"
import { processPaidQuote } from "@/lib/quotes-internal"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  const payload = await request.text()
  const signature = request.headers.get("stripe-signature")

  if (!signature) {
    return Response.json({ error: "Missing signature" }, { status: 400 })
  }

  let event
  try {
    event = constructStripeEvent(payload, signature)
  } catch (err) {
    console.error("Stripe webhook signature failed:", err)
    return Response.json({ error: "Invalid signature" }, { status: 400 })
  }

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object
    const quoteId = session.metadata?.quote_request_id

    if (quoteId && /^\d+$/.test(quoteId) && Number.isSafeInteger(Number(quoteId)) && Number(quoteId) > 0) {
      try {
        const payment = readStripeCheckoutPayment(session, event.created)
        if (!payment) return Response.json({ received: true })
        const result = await processPaidQuote(Number(quoteId), event.id, payment)
        if (result.alreadyProcessed) {
          return Response.json({ received: true })
        }
        if (result.success === false) {
          // Bei einem Lagerfehler bleibt der Zahlungseingang gespeichert und Stripe kann erneut zustellen.
          console.error(`Stripe webhook: processPaidQuote failed for quote #${quoteId}:`, result.error)
          return Response.json({ error: "Processing failed" }, { status: 500 })
        }
      } catch (err) {
        console.error(`Stripe webhook: processPaidQuote threw for quote #${quoteId}:`, err)
        return Response.json({ error: "Processing failed" }, { status: 500 })
      }
    }
  }

  return Response.json({ received: true })
}
