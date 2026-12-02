import Link from "next/link"
import { Suspense } from "react"
import { notFound, redirect } from "next/navigation"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getQuoteById, getQuoteRequestStats } from "@/lib/actions/quotes"
import { listFulfillmentEvents } from "@/lib/actions/fulfillment"
import { getQuoteAllocationReadiness, getQuoteWarehouseSummary } from "@/lib/konfigurator/warehouse-summary"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { isSevdeskConfigured } from "@/lib/konfigurator/sevdesk"
import { buildOfferHeader, readSevdeskOfferHeader } from "@/lib/konfigurator/sevdesk-offer"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Mail } from "lucide-react"
import { AuftragDetailView } from "@/components/admin/auftrag-detail-view"
import { AuftragInfoTab } from "@/components/admin/auftrag-info-tab"
import { getQuoteStatusLabel, SOURCE_LABELS, statusBadgeVariant } from "@/lib/konfigurator/quote-status"
import { FULFILLMENT_STATUS_LABELS, getNextFulfillmentStep } from "@/lib/konfigurator/fulfillment-status"
import { getWarehouseStepBlockMessage } from "@/lib/konfigurator/warehouse-fulfillment"
import { formatAuftragHeading } from "@/lib/konfigurator/auftrag-heading"
import { listQuoteVersions } from "@/lib/konfigurator/quote-versions"
import { EMAIL_OFFER_INBOX, getEmailFingerprint, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { getEmailOfferIntake } from "@/lib/konfigurator/email-offer-intake"
import { ManualOfferReview } from "@/components/admin/manual-quote-form"
import { QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { requiresInvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import { getDb } from "@/lib/db"
import { formatDateTime } from "@/lib/utils/date"

export const dynamic = "force-dynamic"

async function SevdeskOfferTitle({ orderId, fallback }: { orderId: string; fallback: string }) {
  const title = await readSevdeskOfferHeader(orderId).catch(() => null)
  return title ?? fallback
}

function offerTitle(orderId: string | null | undefined, fallback: string) {
  return orderId ? (
    <Suspense fallback={fallback}>
      <SevdeskOfferTitle orderId={orderId} fallback={fallback} />
    </Suspense>
  ) : fallback
}

export default async function AuftragDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")
  const userCanAdmin = await canAdmin(user)

  const { id } = await params
  const quoteId = Number(id)
  if (!Number.isFinite(quoteId)) notFound()

  const [quote, quoteStats] = await Promise.all([getQuoteById(quoteId), getQuoteRequestStats()])
  if (!quote) notFound()

  const emailFingerprint = userCanAdmin && quote.external_ref && isForwardedEmailReference(quote.external_ref)
    ? getEmailFingerprint(quote.external_ref) : null

  const config = quote.config_json ?? ({} as NonNullable<typeof quote.config_json>)

  const [events, warehouseData, versions, emailIntake, invoiceReview, approvalMail] = await Promise.all([
    userCanAdmin && ["paid", "approved", "payment_pending", "submitted"].includes(quote.status)
      ? listFulfillmentEvents(quoteId).catch(() => [])
      : [],
    getQuoteWarehouseSummary(quote),
    listQuoteVersions(quote.id),
    emailFingerprint ? getEmailOfferIntake(emailFingerprint) : null,
    requiresInvoiceReview(quote) ? getOrderInvoiceReview(quote) : null,
    userCanAdmin && quote.approved_at ? getDb()`SELECT offer_email_sent_at, email_dispatch_message FROM quote_requests WHERE id = ${quote.id}`.then(([row]) => row) : null,
  ])
  const { baseComplete, bandComplete } = getQuoteAllocationReadiness(quote, warehouseData.primaryBooking)
  const allocationComplete = quote.status === "paid" && baseComplete && bandComplete
  const warehouseBlockMessage = getWarehouseStepBlockMessage(
    getNextFulfillmentStep(quote.fulfillment_status, Boolean(config.druck)),
    { hasBooking: Boolean(quote.booking_id), baseComplete, bandComplete },
  )

  const price = quote.price_snapshot_json as {
    positionen?: { pos: string; summe: number }[]
    gesamt_netto?: number
    mwst_19?: number
    gesamt_brutto?: number
  }
  // Client-Workflow-Komponenten benötigen `public_token` nicht – nur der
  // serverseitig gerenderte Info-Tab (unten) erhält den vollen `quote`.
  const { public_token: _publicToken, ...quoteForClient } = quote
  const emailStepHref = emailIntake && emailFingerprint
    ? `${EMAIL_OFFER_INBOX}/${emailFingerprint}?auftrag=${quote.id}`
    : undefined
  const linkedOffer = emailIntake?.offers.find((offer) => offer.id === quote.id)
  const additionalOffer = linkedOffer && !linkedOffer.email_dispatch_key ? emailIntake?.offers.find((candidate) =>
    candidate.modus !== linkedOffer.modus && candidate.can_manage_pdf && !candidate.revise_pending &&
    candidate.recipient.trim().toLowerCase() === linkedOffer.recipient.trim().toLowerCase()) : undefined
  const emailDispatch = emailIntake && emailFingerprint && linkedOffer && (
    (quote.status === "submitted" && (quote.manual_offer_delivery === "draft_ready" ||
      (quote.manual_offer_delivery === "pending" && linkedOffer.can_manage_pdf))) ||
    (linkedOffer.email_dispatch_key && ["draft_ready", "email_sent"].includes(quote.manual_offer_delivery ?? ""))
  ) ? {
    fingerprint: emailFingerprint,
    offer: linkedOffer,
    relatedOffers: emailIntake.offers,
    additionalOffer: additionalOffer ? {
      ...additionalOffer,
      displayTitle: offerTitle(additionalOffer.sevdesk_order_id, additionalOffer.title),
    } : undefined,
  } : undefined
  const offerReview = quote.manual_offer_delivery ? (
    <ManualOfferReview
      key={`${quote.id}:${quote.manual_offer_delivery}:${linkedOffer?.email_dispatch_key ?? ""}`}
      quoteId={quote.id}
      status={quote.manual_offer_delivery}
      orderNumber={quote.sevdesk_order_number}
      title={offerTitle(quote.sevdesk_order_id, typeof config.menge === "number" ? buildOfferHeader(config) : "Angebot")}
      canReject={quote.status === "submitted" && !linkedOffer?.email_dispatch_key}
      canManagePdf={Boolean(linkedOffer?.can_manage_pdf)}
      emailDispatch={emailDispatch}
    />
  ) : undefined
  const showSyncAboveWorkflow = quote.manual_offer_delivery === "email_sent" &&
    quote.status !== "approved" && quote.status !== "payment_pending"
  const sentMessage = approvalMail?.offer_email_sent_at ? approvalMail.email_dispatch_message : null
  const approvalHistory = quote.approved_at ? (
    <div className="space-y-3 rounded-lg border bg-muted/25 p-4 text-sm">
      <p className="font-medium">Angebot freigegeben am {formatDateTime(quote.approved_at)}</p>
      {approvalMail?.offer_email_sent_at && <p>Mail versendet am {formatDateTime(approvalMail.offer_email_sent_at)}</p>}
      {quote.sevdesk_order_number && <p>sevdesk-Angebot {quote.sevdesk_order_number}</p>}
      {userCanAdmin && quote.offer_pdf_filename && <Link className="text-primary underline" href={`/api/admin/quotes/${quote.id}/offer-pdf`} target="_blank" rel="noopener">
        {quote.offer_pdf_filename}
      </Link>}
      {sentMessage && <QuoteEmailPreview subject={sentMessage.subject} body={sentMessage.body} />}
    </div>
  ) : undefined

  const warehouseContext = {
    allocationComplete,
    packingDocsPrinted: Boolean(quote.packing_docs_printed_at),
  }

  const warehousePanelProps = {
    quoteId: quote.id,
    quoteStatus: quote.status,
    modus: config.modus ?? "miete",
    requiredMenge: config.menge ?? 0,
    hasDruck: Boolean(config.druck),
    canPrint: quote.status === "paid",
    allocationReady: allocationComplete,
    fulfillmentStatus: quote.fulfillment_status,
    warehouseData,
  }

  return (
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="w-full space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <Button asChild variant="ghost" size="icon" className="shrink-0 mt-0.5">
              <Link href="/warenverwaltung/auftraege">
                <ArrowLeft className="h-5 w-5" />
              </Link>
            </Button>
            <div>
              <h2 className="text-2xl font-bold">{formatAuftragHeading(quote)}</h2>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {emailStepHref && (
              <Button asChild size="sm" variant="outline">
                <Link href={emailStepHref}><Mail /> Zur E-Mail-Anfrage</Link>
              </Button>
            )}
            <Badge variant="outline">{SOURCE_LABELS[quote.source]}</Badge>
            <Badge variant={statusBadgeVariant(quote.status)}>
              {getQuoteStatusLabel(quote)}
            </Badge>
            {quote.fulfillment_status && (
              <Badge variant="secondary">
                {FULFILLMENT_STATUS_LABELS[quote.fulfillment_status]}
              </Badge>
            )}
          </div>
        </div>

        {showSyncAboveWorkflow && offerReview}
        <AuftragDetailView
          quote={quoteForClient}
          userCanAdmin={userCanAdmin}
          leadEmail={quote.lead_email || ""}
          events={events}
          stripeConfigured={isStripeConfigured()}
          sevdeskConfigured={isSevdeskConfigured()}
          warehouseContext={warehouseContext}
          warehouseBlockMessage={warehouseBlockMessage}
          warehousePanelProps={warehousePanelProps}
          emailStepHref={emailStepHref}
          offerReview={showSyncAboveWorkflow ? undefined : offerReview}
          approvalHistory={approvalHistory}
          invoiceReview={invoiceReview}
          infoTab={<AuftragInfoTab quote={quote} config={config} price={price} versions={versions} />}
        />
      </div>
    </OperationsShell>
  )
}
