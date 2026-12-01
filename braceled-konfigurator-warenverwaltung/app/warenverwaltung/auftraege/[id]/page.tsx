import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getQuoteById, getQuoteRequestStats } from "@/lib/actions/quotes"
import { listFulfillmentEvents } from "@/lib/actions/fulfillment"
import {
  getGroups,
  getBatches,
  getBases,
  getCustomers,
  getOpenRentals,
  getInventoryLots,
} from "@/lib/actions/bookings"
import {
  getQuoteWarehouseData,
  getWarehousePipelineContext,
  isQuoteWarehouseReadyForPrint,
} from "@/lib/actions/quote-warehouse"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { isSevdeskConfigured } from "@/lib/konfigurator/sevdesk"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Mail } from "lucide-react"
import { AuftragDetailView } from "@/components/admin/auftrag-detail-view"
import { AuftragInfoTab } from "@/components/admin/auftrag-info-tab"
import { getQuoteStatusLabel, SOURCE_LABELS, statusBadgeVariant } from "@/lib/konfigurator/quote-status"
import { loadPackingSheetForQuote } from "@/lib/konfigurator/packing-sheet-loader"
import { FULFILLMENT_STATUS_LABELS } from "@/lib/konfigurator/fulfillment-status"
import { formatAuftragHeading } from "@/lib/konfigurator/auftrag-heading"
import { listQuoteVersions } from "@/lib/konfigurator/quote-versions"
import { EMAIL_OFFER_INBOX, getEmailFingerprint, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { getEmailOfferIntake } from "@/lib/konfigurator/email-offer-intake"
import { ManualOfferReview } from "@/components/admin/manual-quote-form"

export const dynamic = "force-dynamic"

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

  const needsReturnModal =
    quote.fulfillment_status === "zurueckgepackt" &&
    config.modus === "miete" &&
    Boolean(quote.booking_id) &&
    !quote.return_booking_id

  const needsBookingModalProps =
    quote.status === "paid" ||
    (config.modus === "miete" && Boolean(quote.booking_id)) ||
    needsReturnModal

  const [events, warehouseData, bookingModalData, canPrintWarehouseLabels, warehouseContext, packingSheetData, versions, emailIntake] =
    await Promise.all([
      ["paid", "approved", "payment_pending", "submitted"].includes(quote.status)
        ? listFulfillmentEvents(quoteId).catch(() => [])
        : Promise.resolve([]),
      getQuoteWarehouseData(quoteId),
      needsBookingModalProps
        ? Promise.all([
            getGroups(),
            getBatches(),
            getCustomers(),
            getBases(),
            getInventoryLots(),
            getOpenRentals(),
          ]).then(([groups, batches, customers, bases, inventoryLots, openRentals]) => ({
            groups,
            batches,
            customers,
            bases,
            inventoryLots,
            openRentals,
          }))
        : Promise.resolve(null),
      quote.status === "paid" ? isQuoteWarehouseReadyForPrint(quoteId) : Promise.resolve(false),
      quote.status === "paid"
        ? getWarehousePipelineContext(quoteId)
        : Promise.resolve({ allocationComplete: false, packingDocsPrinted: false }),
      quote.status === "paid"
        ? loadPackingSheetForQuote(quoteId).catch(() => null)
        : Promise.resolve(null),
      listQuoteVersions(quote.id),
      emailFingerprint ? getEmailOfferIntake(emailFingerprint) : Promise.resolve(null),
    ])

  const bookingModalProps = bookingModalData
    ? {
        groups: bookingModalData.groups,
        batches: bookingModalData.batches,
        customers: bookingModalData.customers,
        bases: bookingModalData.bases,
        inventoryLots: bookingModalData.inventoryLots,
        openRentals: bookingModalData.openRentals,
      }
    : null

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
  const emailDispatch = emailIntake && emailFingerprint && linkedOffer && (
    (quote.status === "submitted" && quote.manual_offer_delivery === "draft_ready") ||
    (linkedOffer.email_dispatch_key && ["draft_ready", "email_sent"].includes(quote.manual_offer_delivery ?? ""))
  ) ? { fingerprint: emailFingerprint, offer: linkedOffer, relatedOffers: emailIntake.offers } : undefined
  const offerReview = quote.manual_offer_delivery ? (
    <ManualOfferReview
      key={`${quote.id}:${quote.manual_offer_delivery}:${linkedOffer?.email_dispatch_key ?? ""}`}
      quoteId={quote.id}
      status={quote.manual_offer_delivery}
      orderNumber={quote.sevdesk_order_number}
      canReject={quote.status === "submitted"}
      canRefreshDraftPdf={Boolean(emailIntake && quote.status === "submitted")}
      emailDispatch={emailDispatch}
    />
  ) : undefined
  const showSyncAboveWorkflow = quote.manual_offer_delivery === "email_sent" &&
    quote.status !== "approved" && quote.status !== "payment_pending"

  const resolvedWarehouseContext = {
    ...warehouseContext,
    packingDocsPrinted:
      Boolean(quote.packing_docs_printed_at) || warehouseContext.packingDocsPrinted,
  }

  const warehousePanelProps = {
    quoteId: quote.id,
    quoteStatus: quote.status,
    modus: (config.modus ?? "miete") as "miete" | "kauf",
    requiredMenge: config.menge ?? 0,
    hasDruck: Boolean(config.druck),
    canPrint: quote.status === "paid",
    allocationReady: canPrintWarehouseLabels,
    fulfillmentStatus: quote.fulfillment_status,
    warehouseData: {
      primaryBooking: warehouseData.primaryBooking,
      returnBooking: warehouseData.returnBooking,
      remainingByGroup: warehouseData.remainingByGroup,
      stationInfo: warehouseData.stationInfo,
      availableBases: warehouseData.availableBases,
      bandBatchPools: warehouseData.bandBatchPools,
    },
    groups: bookingModalData?.groups ?? [],
    batches: bookingModalData?.batches ?? [],
    bookingModalProps:
      bookingModalProps ?? {
        groups: [],
        batches: [],
        customers: [],
        bases: [],
        inventoryLots: [],
        openRentals: [],
      },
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
          warehouseContext={resolvedWarehouseContext}
          warehousePanelProps={warehousePanelProps}
          packingSheetData={packingSheetData}
          emailStepHref={emailStepHref}
          offerReview={showSyncAboveWorkflow ? undefined : offerReview}
          infoTab={<AuftragInfoTab quote={quote} config={config} price={price} versions={versions} />}
        />
      </div>
    </OperationsShell>
  )
}
