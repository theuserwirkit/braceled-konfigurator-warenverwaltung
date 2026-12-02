import { NextRequest } from "next/server"
import { constructStripeEvent } from "@/lib/konfigurator/stripe"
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
    if (session.mode !== "payment" || session.payment_status !== "paid") {
      return Response.json({ received: true })
    }
    const rawQuoteId = session.metadata?.quote_request_id
    if (!rawQuoteId) return Response.json({ received: true })
    const candidateId = Number(rawQuoteId)
    const quoteId = Number.isSafeInteger(candidateId) && candidateId > 0 && candidateId <= 2147483647 ? candidateId : null
    const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null
    try {
      await processPaidQuote(quoteId, event.id, {
        sessionId: session.id,
        paymentIntentId,
        amountCents: session.amount_total,
        currency: session.currency,
      })
    } catch (error) {
      console.error("Stripe webhook processing failed:", error instanceof Error ? error.name : "UnknownError")
      return Response.json({ error: "Processing failed" }, { status: 500 })
    }
  }

  return Response.json({ received: true })
}
