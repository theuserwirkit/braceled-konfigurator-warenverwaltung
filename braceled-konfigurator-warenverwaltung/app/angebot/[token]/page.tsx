import { getOrderOperations, getPrintProof } from "@/lib/konfigurator/order-operations"
import { getCustomerArtwork, canUploadArtwork, usesArmbandLogo } from "@/lib/konfigurator/customer-artwork"
import { notFound } from "next/navigation"
import { getQuoteByPublicToken, getPublicFulfillmentEvents } from "@/lib/actions/quotes"
import {
  angebotRequiresPlzGate,
  hasAngebotAccess,
} from "@/lib/konfigurator/angebot-access"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { resolveBillingCountry } from "@/lib/konfigurator/billing-country"
import { listQuoteVersions } from "@/lib/konfigurator/quote-versions"
import { canCustomerEditQuote } from "@/lib/konfigurator/quote-status"
import { getPublishedOrderInvoice } from "@/lib/konfigurator/order-invoice"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { AngebotPlzGate } from "@/components/angebot/plz-gate"
import { AngebotStatusView } from "@/components/angebot/angebot-status-view"
import { orderNeedsProof } from "@/lib/konfigurator/order-workflow"

export const dynamic = "force-dynamic"

export default async function AngebotPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ paid?: string; cancelled?: string; angenommen?: string; zahlung?: string }>
}) {
  const { token } = await params
  const { paid, cancelled, angenommen, zahlung } = await searchParams
  const quote = await getQuoteByPublicToken(token)

  if (!quote) notFound()

  const expectedPlz = getQuoteAccessPlz(quote.config_json)
  const needsGate = angebotRequiresPlzGate(expectedPlz)
  const unlocked = !needsGate || (await hasAngebotAccess(token))

  if (!unlocked) {
    const { kontaktLand, kontaktPlz, land } = quote.config_json
    return <AngebotPlzGate token={token} quoteId={quote.id} billingCountry={resolveBillingCountry(kontaktLand, kontaktPlz, land)} />
  }

  const [fulfillmentEvents, versions, operations, proof, invoice, artwork] = await Promise.all([
    getPublicFulfillmentEvents(token),
    listQuoteVersions(quote.id),
    quote.status === "paid" ? getOrderOperations(quote.id) : null,
    quote.status === "paid" && orderNeedsProof(quote.config_json, quote.print_required_at) ? getPrintProof(quote.id) : null,
    getPublishedOrderInvoice(quote),
    getCustomerArtwork(quote),
  ])

  return (
    <AngebotStatusView
      quote={quote}
      fulfillmentEvents={fulfillmentEvents}
      versions={versions}
      proof={proof?.publishedAt || proof?.sentAt ? proof : null}
      invoice={invoice ? { number: invoice.number } : null}
      artwork={artwork}
      uploadAllowed={canUploadArtwork(quote)}
      logoPrint={usesArmbandLogo(quote)}
      stripeConfigured={isStripeConfigured()}
      shippingOrdered={Boolean(operations?.shippingOrderedAt)}
      approvedTracking={operations?.shippingMailSentAt ? operations.shippingTracking : null}
      approvedCarrier={operations?.shippingMailSentAt ? operations.shippingCarrier : null}
      canEdit={canCustomerEditQuote(quote)}
      hasOfferPdf={Boolean(quote.offer_pdf_filename)}
      paid={paid}
      cancelled={cancelled}
      justAccepted={angenommen === "1"}
      paymentError={zahlung === "fehler"}
    />
  )
}
