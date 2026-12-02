import { getOrderOperations, getPrintProof } from "@/lib/konfigurator/order-operations"
import { ProbedruckFreigabe } from "@/components/angebot/probedruck-freigabe"
import { notFound } from "next/navigation"
import { getQuoteByPublicToken, getPublicFulfillmentEvents } from "@/lib/actions/quotes"
import {
  angebotRequiresPlzGate,
  hasAngebotAccess,
} from "@/lib/konfigurator/angebot-access"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { listQuoteVersions } from "@/lib/konfigurator/quote-versions"
import { canCustomerEditQuoteStatus } from "@/lib/konfigurator/quote-status"
import { AngebotPlzGate } from "@/components/angebot/plz-gate"
import { AngebotStatusView } from "@/components/angebot/angebot-status-view"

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
    return <AngebotPlzGate token={token} quoteId={quote.id} />
  }

  const [fulfillmentEvents, versions, operations, proof] = await Promise.all([
    getPublicFulfillmentEvents(token),
    listQuoteVersions(quote.id),
    quote.status === "paid" ? getOrderOperations(quote.id) : null,
    quote.status === "paid" && quote.config_json.druck ? getPrintProof(quote.id) : null,
  ])
  const canEdit = !quote.payment_received_at && canCustomerEditQuoteStatus(quote.status)
  const hasOfferPdf = Boolean(quote.offer_pdf_filename)

  return (
    <AngebotStatusView
      quote={quote}
      fulfillmentEvents={fulfillmentEvents}
      versions={versions}
      proofCard={proof?.sentAt && <ProbedruckFreigabe key={proof.id} token={token} proof={proof} />}
      shippingOrdered={Boolean(operations?.shippingOrderedAt)}
      approvedTracking={operations?.shippingMailSentAt ? operations.shippingTracking : null}
      approvedCarrier={operations?.shippingMailSentAt ? operations.shippingCarrier : null}
      canEdit={canEdit}
      hasOfferPdf={hasOfferPdf}
      paid={paid}
      cancelled={cancelled}
      justAccepted={angenommen === "1"}
      paymentError={zahlung === "fehler"}
    />
  )
}
