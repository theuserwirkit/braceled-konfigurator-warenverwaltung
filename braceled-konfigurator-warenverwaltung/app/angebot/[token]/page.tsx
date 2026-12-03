import { getOrderOperations, getPrintProof } from "@/lib/konfigurator/order-operations"
import { getCustomerArtwork, canUploadArtwork, usesArmbandLogo } from "@/lib/konfigurator/customer-artwork"
import Link from "next/link"
import { notFound } from "next/navigation"
import { hasCustomerOrderAccess, listCustomerFulfillmentEvents, readCustomerOrder } from "@/lib/konfigurator/customer-order-access"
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
  const quote = await readCustomerOrder(token)

  if (!quote) notFound()

  if (!(await hasCustomerOrderAccess(quote))) {
    if (!getQuoteAccessPlz(quote.config_json)) {
      return (
        <main className="mx-auto max-w-md space-y-4 px-4 py-12">
          <h1 className="text-xl font-bold">Zugang zu deinem Auftrag</h1>
          <p>Bestätige die E-Mail-Adresse, die du für diesen Auftrag verwendet hast, und öffne danach deinen Auftragslink erneut.</p>
          <Link href="/konfigurator" className="underline">E-Mail im Konfigurator bestätigen</Link>
          <p className="text-sm text-muted-foreground">Wenn du bereits mit einer anderen Adresse angemeldet bist, öffne den Konfigurator und den Auftragslink in einem privaten Browserfenster.</p>
        </main>
      )
    }
    const { kontaktLand, kontaktPlz, land } = quote.config_json
    return <AngebotPlzGate token={token} quoteId={quote.id} billingCountry={resolveBillingCountry(kontaktLand, kontaktPlz, land)} />
  }

  const [fulfillmentEvents, versions, operations, proof, invoice, artwork] = await Promise.all([
    listCustomerFulfillmentEvents(quote.id),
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
      invoice={invoice ? { number: invoice.number, grossCents: invoice.grossCents } : null}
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
