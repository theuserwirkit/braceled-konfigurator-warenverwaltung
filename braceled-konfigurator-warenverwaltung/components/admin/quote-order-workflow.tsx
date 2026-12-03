"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import dynamic from "next/dynamic"
import { ArrowLeft, ArrowRight, Check, Circle, Clock, Minus, LockKeyhole, Truck, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { QuoteApprovalActions } from "@/components/admin/quote-approval-actions"
import { QuoteInvoiceReview } from "@/components/admin/quote-invoice-review"
import { QuotePaymentActions } from "@/components/admin/quote-payment-actions"
import { QuotePaymentWarehouseNotice } from "@/components/admin/quote-payment-warehouse-notice"
import { QuoteWarehousePanel, type QuoteWarehousePanelProps } from "@/components/admin/quote-warehouse-panel"
import { QuoteStockBooking } from "@/components/admin/quote-stock-booking"
import { OfferDecision } from "@/components/admin/offer-decision"
import { OrderOfferSummary } from "@/components/admin/order-offer-summary"
import { StripePaymentLink } from "@/components/admin/stripe-payment-link"
import { QuoteOfferPaymentSettings } from "@/components/admin/quote-offer-payment-settings"
import { QuoteReleaseStripeLink } from "@/components/admin/quote-release-stripe-link"
import { getStripeOfferFeeGrossCents, readLateStripeLink, readStripeOfferFeeNetCents, readStripeOfferFeeRateBps, STRIPE_FEE_RATE_OPTIONS } from "@/lib/konfigurator/stripe-offer-fee"
import { OrderMailForm } from "@/components/admin/order-mail-form"
import { OrderProofStep, OrderShippingStep, OrderStepAction } from "@/components/admin/order-step-actions"
import { advanceFulfillmentStep, reopenOrderFulfillmentStep } from "@/lib/actions/fulfillment"
import { updateOrderOperations } from "@/lib/actions/order-operations"
import { confirmPackingDocsPrinted } from "@/lib/actions/quote-warehouse"
import { canActivateOrderPrint, canPrepareOrderShipping, getOrderNextStep, getOrderReturnOpenQuantity, getOrderWorkflow, getOrderReopenTarget, ORDER_STEPS, orderNeedsProof, PACKING_PRINT_SKIPPED_NOTE, reachedStatus, type OrderOperations, type OrderStep, type OrderStepStatus, type PrintProof } from "@/lib/konfigurator/order-workflow"
import { canRecordStaffOfferDecision, isOfferExpired } from "@/lib/konfigurator/angebot-annahme"
import { buildOrderContext } from "@/lib/konfigurator/order-context"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import { buildOrderPaymentMailDraft, buildOrderPrintMailDraft } from "@/lib/konfigurator/order-email"
import { isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { grossCents, type InvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getAcceptedGrossCents } from "@/lib/konfigurator/offer-acceptance-price"
import { getQuotePaymentAmountCents } from "@/lib/konfigurator/quote-payment"
import { PACKING_DOCUMENTS, type PackingDocument } from "@/lib/konfigurator/packing-sheet"
import { formatEur } from "@/lib/pricing/preis-engine"
import type { FulfillmentStatus, QuoteFulfillmentEvent, QuoteRequest } from "@/lib/konfigurator/types"
import { formatDateTime } from "@/lib/utils/date"
import { cn } from "@/lib/utils"

const QuotePackingPrintModal = dynamic(() => import("@/components/admin/quote-packing-print-modal").then((module) => module.QuotePackingPrintModal))
const QuoteWarehouseModal = dynamic(() => import("@/components/admin/quote-warehouse-modal").then((module) => module.QuoteWarehouseModal))
const OrderPackingChecklistUi = dynamic(() => import("@/components/admin/order-packing-checklist-ui").then((module) => module.OrderPackingChecklistUi))

const STEP_STATUS = {
  done: { label: "Erledigt", Icon: Check, color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  declined: { label: "Abgesagt", Icon: X, color: "bg-muted text-muted-foreground" },
  ready: { label: "Zu bearbeiten", Icon: Circle, color: "bg-primary/10 text-primary" },
  waiting: { label: "Wartet auf Kunden", Icon: Clock, color: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  blocked: { label: "Ausstehend", Icon: LockKeyhole, color: "bg-muted text-muted-foreground" },
  skipped: { label: "Entfällt", Icon: Minus, color: "bg-muted text-muted-foreground" },
} satisfies Record<OrderStepStatus, { label: string; Icon: typeof Check; color: string }>

const PREREQUISITES: Record<OrderStep, string> = {
  anfrage: "Die Angaben zur Anfrage müssen vorliegen.",
  angebot: "Wartet auf vollständige Anfragedaten.",
  annahme: "Wartet auf den Angebotsversand.",
  rechnung: "Wartet auf die Annahme des Angebots.",
  geldeingang: "Wartet auf die Angebotsannahme beziehungsweise den Rechnungsversand.",
  vorbereitung: "Wartet auf den bestätigten Geldeingang.",
  packen: "Wartet auf vollständige Materialzuordnung.",
  probedruck: "Wartet auf das Packen.",
  druck: "Wartet auf die Freigabe des aktuellen Probedrucks durch den Kunden.",
  versand: "Versandbeauftragung und Übergabe werden nach dem Packen bestätigt.",
  rueckgabe: "Wartet auf die Übergabe an den Versanddienstleister.",
}

export type QuoteOrderWorkflowProps = {
  quote: Omit<QuoteRequest, "public_token">
  userCanAdmin: boolean
  leadEmail: string
  events: QuoteFulfillmentEvent[]
  stripeConfigured: boolean
  sevdeskConfigured: boolean
  allocationComplete: boolean
  warehousePanelProps: QuoteWarehousePanelProps
  inquiry?: ReactNode
  offerReview?: ReactNode
  approvalHistory?: ReactNode
  invoiceReview: InvoiceReview | null
  offerSent: boolean
  offerVersion: number
  stripePaymentUrl?: string
  operations: OrderOperations | null
  proof: PrintProof | null
  initialStep?: OrderStep
}

export function QuoteOrderWorkflow({
  quote, userCanAdmin, leadEmail, events, stripeConfigured, sevdeskConfigured, allocationComplete,
  warehousePanelProps, inquiry, offerReview, approvalHistory, invoiceReview, offerSent, offerVersion, stripePaymentUrl, operations, proof, initialStep,
}: QuoteOrderWorkflowProps) {
  const legacyPaymentMail = events.some((event) => event.to_status === "angenommen" && event.mail_sent)
  const legacyPrintMail = events.some((event) => event.to_status === "bedruckt" && event.mail_sent)
  const legacyShippingMail = events.some((event) => ["versand_beauftragt", "versandt"].includes(event.to_status) && event.mail_sent)
  const returnOpenQuantity = getOrderReturnOpenQuantity(warehousePanelProps.warehouseData.returnProgress)
  const state = getOrderWorkflow(quote, {
    allocationComplete, invoiceSent: Boolean(invoiceReview?.sentAt), proof, operations, offerSent, legacyPaymentMail, legacyPrintMail, legacyShippingMail, returnOpenQuantity,
  })
  const paymentBlocked = quote.status !== "paid" && Boolean(quote.payment_received_at)
  const needsPrintProof = orderNeedsProof(quote.config_json, quote.print_required_at)
  const next = getOrderNextStep(state, paymentBlocked)
  const defaultStep = state.annahme === "declined" ? "annahme" : next?.step ?? "anfrage"
  const [selected, setSelected] = useState<OrderStep | undefined>(initialStep)
  const router = useRouter()
  const [packingDocument, setPackingDocument] = useState<PackingDocument | null>(null)
  const [reservationOpen, setReservationOpen] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [packingError, setPackingError] = useState("")
  const step = selected ?? defaultStep
  const stepIndex = ORDER_STEPS.findIndex(([id]) => id === step)
  const navRef = useRef<HTMLElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const rail = navRef.current
    const selectedButton = selectedRef.current
    if (!rail || !selectedButton) return
    const railRect = rail.getBoundingClientRect()
    const buttonRect = selectedButton.getBoundingClientRect()
    if (buttonRect.left < railRect.left) rail.scrollLeft -= railRect.left - buttonRect.left
    if (buttonRect.right > railRect.right) rail.scrollLeft += buttonRect.right - railRect.right
  }, [step])
  const label = ORDER_STEPS[stepIndex]?.[1]
  const status = state[step]
  const closed = Boolean(quote.archived_at) || ["expired", "rejected", "cancelled"].includes(quote.status)
  const editable = userCanAdmin && !closed
  const reached = (target: FulfillmentStatus) => reachedStatus(quote.fulfillment_status, target)
  const advance = (expectedStep: FulfillmentStatus, skipPackingPrint = false) => advanceFulfillmentStep(quote.id, { expectedStep, skipPackingPrint, sendMail: false })
  const storedBooking = warehousePanelProps.warehouseData.primaryBooking
  const primaryBooking = storedBooking?.status === "STORNIERT" ? null : storedBooking
  const tracking = operations?.shippingTracking ?? quote.tracking_number
  const carrier = operations?.shippingCarrier ?? quote.versand_dienstleister
  const acceptedGross = getAcceptedGrossCents(quote.price_snapshot_json)
  const orderNumber = formatAuftragsNr(quote)
  const lateLink = readLateStripeLink(quote.price_snapshot_json)
  const paidGross = quote.payment_method === "stripe" && lateLink
    ? getQuotePaymentAmountCents(quote)
    : acceptedGross ?? Number(quote.price_snapshot_json.gesamt_brutto) * 100
  const nextBlocker = paymentBlocked ? "Bestandsbuchung offen." : next?.status === "waiting" ? "Wartet auf Kunden" :
    next?.step === "vorbereitung" && !primaryBooking ? "Bestandsbuchung fehlt." :
    next?.step === "vorbereitung" && !allocationComplete ? "Materialzuordnung offen." :
    next?.step === "rueckgabe" && reached("ruecksendung_angekommen") && returnOpenQuantity !== 0
      ? returnOpenQuantity === null ? "Rückgabepositionen prüfen." : `${returnOpenQuantity} Stück aus Rückgabe offen.`
      : null
  const canPrepare = editable && canPrepareOrderShipping(quote) && !operations?.shippingOrderedAt && !operations?.shippingMailSentAt
  const latestEvent = events[events.length - 1]
  const currentFulfillment = quote.fulfillment_status
  const canReopen = editable && currentFulfillment && getOrderReopenTarget(currentFulfillment) &&
    latestEvent?.to_status === currentFulfillment && !latestEvent.mail_sent && !latestEvent.mail_subject &&
    (currentFulfillment !== "verpackt" || (!proof && !operations?.shippingOrderedAt && !operations?.shippingMailSentAt))
  const printSkipped = reached("verpackt") && !quote.packing_docs_printed_at &&
    [...events].reverse().find((event) => event.to_status === "verpackt")?.internal_note?.includes(PACKING_PRINT_SKIPPED_NOTE)

  function showPackingPrint() {
    setPackingError("")
    setPackingDocument("checkliste")
  }

  const packingDocsPrinted = Boolean(quote.packing_docs_printed_at)
  const canConfirmPrint = editable && !packingDocsPrinted
  const canReserve = !closed && ["submitted", "approved", "payment_pending"].includes(quote.status)
  const reservationUntil = quote.status === "submitted" ? quote.reservation_expires_at
    : quote.accepted_at && quote.offer_payment_mode === "manual" ? null : quote.expires_at
  const warehouse = <QuoteWarehousePanel {...warehousePanelProps}
    warehouseData={{ ...warehousePanelProps.warehouseData, primaryBooking }}
    embedded canChangeAllocation={!closed} />

  function renderReservation() {
    if (!primaryBooking && !canReserve) return null
    return (
      <div className="space-y-3 rounded-md border p-3 sm:p-4">
        <h3 className="font-medium">Lagerreservierung</h3>
        {primaryBooking ? <>
          <p className="text-sm">Buchung #{primaryBooking.id} · {quote.config_json.menge} Bänder
            {primaryBooking.status === "ANFRAGE" && reservationUntil && <> · gültig bis {formatDateTime(reservationUntil)}</>}
          </p>
          {warehouse}
        </> : <>
          <p className="text-sm text-muted-foreground">Die Lagerreservierung für {quote.config_json.menge} Bänder ist offen.</p>
          <Button type="button" onClick={() => setReservationOpen(true)}>Lagerreservierung prüfen</Button>
        </>}
      </div>
    )
  }

  const offerSummary = <OrderOfferSummary quote={quote} canOpenPdf={userCanAdmin} />
  const activatePrint = editable && canActivateOrderPrint(quote) && <OrderStepAction variant="outline"
    action={() => updateOrderOperations(quote.id, { kind: "activate_print" })}>Druck trotzdem aktivieren</OrderStepAction>
  const offerGrossCents = grossCents(quote.price_snapshot_json.gesamt_brutto)
  const decisionForm = editable && canRecordStaffOfferDecision(quote) &&
    <OfferDecision key={`${quote.id}:${offerVersion}:${quote.updated_at}:${offerGrossCents}`} quoteId={quote.id}
      stripe={quote.offer_payment_mode === "stripe"} offerGrossCents={offerGrossCents}
      offerVersion={offerVersion} offerUpdatedAt={quote.updated_at ?? null} />
  const paymentLink = stripePaymentUrl && <StripePaymentLink url={stripePaymentUrl} />
  const stripeRelease = editable && stripeConfigured && !stripePaymentUrl && !lateLink &&
    quote.status === "payment_pending" && quote.accepted_at && quote.offer_payment_mode !== "stripe" &&
    !quote.payment_received_at && !quote.stripe_checkout_session_id && !isOfferExpired(quote) && (
      <QuoteReleaseStripeLink key={`${quote.id}:${quote.updated_at}`} quoteId={quote.id}
        updatedAt={quote.updated_at ?? null} price={quote.price_snapshot_json} invoice={invoiceReview} />
    )
  const lateLinkTotal = paymentLink && lateLink && <p className="text-sm">
    {STRIPE_FEE_RATE_OPTIONS.find(({ value }) => value === lateLink.rateBps)?.label}
    {` · ${formatEur(lateLink.feeNetCents / 100)} netto · Gesamtbetrag brutto `}
    <strong>{formatEur((lateLink.baseGrossCents + getStripeOfferFeeGrossCents(lateLink.feeNetCents)) / 100)}</strong>
  </p>
  const feeNetCents = readStripeOfferFeeNetCents(quote.price_snapshot_json)
  const feeRateBps = readStripeOfferFeeRateBps(quote.price_snapshot_json)
  const paymentMode = quote.offer_payment_mode ?? "manual"
  const paymentSettings = editable && quote.status === "submitted" &&
    (quote.source !== "n8n_email" || isForwardedEmailReference(quote.external_ref)) && (
      <QuoteOfferPaymentSettings key={`${quote.id}:${paymentMode}:${feeRateBps}:${feeNetCents}`} quoteId={quote.id}
        payment={paymentMode} stripeConfigured={stripeConfigured} feeNetCents={feeNetCents} feeRateBps={feeRateBps} hasSevdesk={Boolean(quote.sevdesk_order_id)}
        pdfNeedsRefresh={quote.price_snapshot_json.stripe_offer_fee_needs_sync === true ||
          (Boolean(quote.sevdesk_order_id && !quote.offer_pdf_filename) && quote.manual_offer_delivery !== "draft_rejected")} />
    )

  function renderStep() {
    if (step === "anfrage") return <>
      <p className="text-sm">{buildOrderContext(quote)}</p>
      <dl className="grid gap-1 text-sm">
        <div><dt className="inline font-medium">Kundenkontakt </dt><dd className="inline">{leadEmail || "Offen"}</dd></div>
        {quote.submitted_at && <div><dt className="inline font-medium">Eingegangen </dt><dd className="inline">{formatDateTime(quote.submitted_at)}</dd></div>}
      </dl>
      {inquiry}
    </>
    if (status === "blocked" && !(step === "versand" && canPrepare)) {
      return <>
        <p className="text-sm text-muted-foreground">{closed ? "Der Auftrag ist geschlossen." : PREREQUISITES[step]}</p>
        {step === "geldeingang" && <>{stripeRelease}{lateLinkTotal}{paymentLink}</>}
      </>
    }
    if (status === "skipped") return <>
      <p className="text-sm text-muted-foreground">
        {step === "probedruck" && needsPrintProof ? "Der Auftrag war bei Einführung der Probedruckfreigabe bereits bedruckt." : "Dieser Schritt entfällt bei diesem Auftrag."}
      </p>
      {step === "annahme" && <>{offerSummary}{renderReservation()}</>}
      {(step === "probedruck" || step === "druck") && activatePrint}
    </>

    switch (step) {
      case "angebot":
        return <>
          {offerSummary}
          {editable && quote.status === "submitted" && inquiry && (
            <Button type="button" size="sm" variant="outline" onClick={() => setSelected("anfrage")}>Kauf oder Miete auswählen</Button>
          )}
          {paymentSettings}
          {decisionForm}
          {activatePrint}
          {paymentLink}
          {approvalHistory}
          {editable && (offerReview || (quote.status === "submitted" && <QuoteApprovalActions key={`${paymentMode}:${quote.price_snapshot_json.gesamt_brutto}`} quoteId={quote.id}
            status={quote.status} source={quote.source} forwardedEmail={isForwardedEmailReference(quote.external_ref)}
            stripeConfigured={stripeConfigured} paymentMode={paymentMode} stripeOfferPrepared={feeNetCents !== null}
            paymentSettingsPending={quote.price_snapshot_json.stripe_offer_fee_needs_sync === true}
            offerPdfFilename={quote.offer_pdf_filename}
            sevdeskConfigured={sevdeskConfigured} sevdeskOrderNumber={quote.sevdesk_order_number} embedded />))}
          {editable && ["approved", "payment_pending"].includes(quote.status) && <details className="rounded-md border p-3">
            <summary className="cursor-pointer text-sm font-medium">Auftrag stornieren</summary>
            <div className="mt-3"><QuoteApprovalActions quoteId={quote.id} status={quote.status} source={quote.source}
              stripeConfigured={stripeConfigured} embedded /></div>
          </details>}
          {renderReservation()}
        </>
      case "annahme":
        if (status === "declined") return <>
          {offerSummary}
          <p className="text-sm font-medium">Absagegrund</p>
          <p className="whitespace-pre-wrap break-words text-sm">{quote.rejection_reason}</p>
        </>
        if (quote.accepted_at) return <>
          {offerSummary}
          <p className="text-sm">
            {quote.config_json.modus === "kauf" ? "Kaufangebot" : "Mietangebot"}
            {quote.sevdesk_order_number && ` ${quote.sevdesk_order_number}`} angenommen am {formatDateTime(quote.accepted_at)}.
          </p>
          {acceptedGross !== null && <p className="text-sm">Vereinbarter Gesamtpreis brutto <strong>{formatEur(acceptedGross / 100)}</strong></p>}
          {paymentLink}
          {renderReservation()}
        </>
        return <>
          {offerSummary}
          {quote.offer_payment_mode && <p className="text-sm text-muted-foreground">Der Kunde kann auf der Angebotsseite zusagen.</p>}
          {decisionForm}
          {renderReservation()}
        </>
      case "rechnung":
        return quote.sevdesk_order_id
          ? <QuoteInvoiceReview key={invoiceReview?.revision ?? "invoice"} quoteId={quote.id}
              invoice={invoiceReview} editable={editable} recipient={leadEmail} agreedPrice={acceptedGross !== null}
              canPrepareStripeInvoice={quote.stripe_uses_sevdesk_invoice === true && Boolean(quote.payment_received_at)} />
          : <p className="text-sm">Für den Abruf fehlt das verknüpfte sevdesk-Angebot.</p>
      case "geldeingang":
        if (paymentBlocked) return <QuotePaymentWarehouseNotice quoteId={quote.id} error={quote.payment_booking_error} canManage={editable} />
        if (quote.status !== "paid") return editable
          ? <>
            {quote.payment_follow_up_at && <p className="text-sm text-muted-foreground">
              Wiedervorlage Zahlung am {formatDateTime(quote.payment_follow_up_at)}.
            </p>}
            {stripeRelease}
            {lateLinkTotal}
            {paymentLink}
            <QuotePaymentActions quoteId={quote.id} status={quote.status} stripePaymentLinkUrl={stripePaymentUrl ? undefined : quote.stripe_payment_link_url} recordOnly embedded />
          </>
          : <p className="text-sm">Wartet auf Bestätigung des Geldeingangs.</p>
        return <>
          <p className="text-sm">Geldeingang erfasst am {formatDateTime(quote.paid_at)}.</p>
          {quote.payment_note && <p className="whitespace-pre-wrap text-sm">{quote.payment_note}</p>}
          {status === "done" ? <p className="text-sm">Bestätigung an den Kunden gesendet.</p> : editable && <OrderMailForm
            recipient={leadEmail}
            draft={buildOrderPaymentMailDraft(orderNumber, Number.isFinite(paidGross) ? formatEur(paidGross / 100) : undefined)}
            send={(message) => updateOrderOperations(quote.id, { kind: "payment_mail", message })}
          />}
        </>
      case "vorbereitung":
        return <>
          {!primaryBooking && quote.config_json.modus === "kauf"
            ? <QuoteStockBooking quoteId={quote.id} canManage={editable} />
            : warehouse}
          {editable && !reached("vorbereitet") && primaryBooking && <OrderStepAction action={() => advance(quote.fulfillment_status === null ? "angenommen" : "vorbereitet")}>Vorbereitung übernehmen</OrderStepAction>}
          {!closed && reached("vorbereitet") && allocationComplete && !packingDocsPrinted && <div className="flex justify-end">
            <Button type="button" onClick={showPackingPrint}>Lagerunterlagen öffnen</Button>
          </div>}
          {packingError && <p role="alert" className="text-sm text-destructive">{packingError}</p>}
          {packingDocsPrinted && <div className="space-y-2">
            <p className="text-sm">Lagerunterlagen gedruckt am {formatDateTime(quote.packing_docs_printed_at)}.</p>
            <div className="grid gap-2 sm:flex sm:flex-wrap" aria-label="Gedruckte Lagerunterlagen">
              {PACKING_DOCUMENTS.map(({ value, label }) => <Button key={value} type="button" variant="outline"
                onClick={() => setPackingDocument(value)}>{label} öffnen</Button>)}
            </div>
          </div>}
          {printSkipped && <p className="text-sm text-muted-foreground">Mit digitaler Packliste gepackt.</p>}
          {canReopen && currentFulfillment === "vorbereitet" && <OrderStepAction variant="outline" action={() => reopenOrderFulfillmentStep(quote.id, currentFulfillment)}>
            Vorbereitung erneut öffnen
          </OrderStepAction>}
        </>
      case "packen":
        return <>
          <OrderPackingChecklistUi quote={quote} primaryBooking={primaryBooking} events={events}
            checkedItems={operations?.packingChecks}
            onComplete={editable && status !== "done" ? () => advance("verpackt", !packingDocsPrinted) : undefined}
            completionLabel={packingDocsPrinted ? "Als gepackt bestätigen" : "Ohne Ausdruck als gepackt bestätigen"} />
          {editable && status !== "done" && !packingDocsPrinted &&
            <Button type="button" variant="outline" onClick={showPackingPrint}>Lagerunterlagen öffnen</Button>}
          {packingError && <p role="alert" className="text-sm text-destructive">{packingError}</p>}
          {printSkipped && <p className="text-sm text-muted-foreground">Mit digitaler Packliste gepackt.</p>}
          {canReopen && currentFulfillment === "verpackt" && <OrderStepAction variant="outline" action={() => reopenOrderFulfillmentStep(quote.id, currentFulfillment)}>
            Packen erneut öffnen
          </OrderStepAction>}
        </>
      case "probedruck":
        return <OrderProofStep key={proof?.id ?? "new"} quoteId={quote.id} customer={leadEmail} proof={proof} editable={editable && !reached("bedruckt")} />
      case "druck":
        return reached("bedruckt") ? <>
          <p className="text-sm">Seriendruck abgeschlossen.</p>
          {status === "done" ? <p className="text-sm">Druckinfo an den Kunden gesendet.</p> : editable && <OrderMailForm
            recipient={leadEmail} draft={buildOrderPrintMailDraft(orderNumber)}
            send={(message) => updateOrderOperations(quote.id, { kind: "print_mail", message })}
          />}
        </> : <>
          <p className="text-sm">Der Kunde hat den Probedruck freigegeben. Führe den Seriendruck nach dieser Vorlage aus.</p>
          <Link className="text-sm text-primary underline" href={`/api/admin/quotes/${quote.id}/proof`} target="_blank" rel="noopener">Freigegebenes Foto öffnen</Link>
          {editable && <OrderStepAction action={() => advance("bedruckt")}>Seriendruck abschließen</OrderStepAction>}
        </>
      case "versand":
        return <OrderShippingStep key={`${carrier}:${tracking}:${operations?.pickupDate}`} quoteId={quote.id} customer={leadEmail}
          operations={operations} carrier={carrier} tracking={tracking}
          ordered={Boolean(operations?.shippingOrderedAt) || reached("versand_beauftragt")}
          handedOver={reached("versandt")} readyToHandOver={!needsPrintProof || reached("bedruckt")}
          mailed={Boolean(operations?.shippingMailSentAt) || legacyShippingMail} editable={editable} canOrder={reached("verpackt")} />
      case "rueckgabe":
        return <>
          {reached("ruecksendung_angekommen") ? <p className="text-sm">Rücksendung eingegangen. Prüfe Vollständigkeit und Zustand und buche das Material zurück.</p>
            : <p className="text-sm">Bestätige die Rücksendung, sobald das Paket angekommen ist.</p>}
          {reached("ruecksendung_angekommen") && <QuoteWarehousePanel {...warehousePanelProps} embedded section="return" />}
          {reached("ruecksendung_angekommen") && returnOpenQuantity !== 0 && <p className="text-sm text-muted-foreground">
            {returnOpenQuantity === null ? "Bitte die Rückgabepositionen der Mietbuchung prüfen." : `Noch offene Rückgabemenge: ${returnOpenQuantity}.`}
          </p>}
          {editable && !reached("zurueckgepackt") && (reached("ruecksendung_angekommen")
            ? <OrderStepAction disabled={returnOpenQuantity !== 0} action={() => advance("zurueckgepackt")}>Rückgabe abschließen</OrderStepAction>
            : <OrderStepAction action={() => advance("ruecksendung_angekommen")}>Eingang bestätigen</OrderStepAction>)}
        </>
    }
  }

  return (
    <Card>
      <CardHeader className="gap-4">
        {(next || canPrepare) && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
          {next && <div>
            <p className="text-xs font-medium text-muted-foreground">Nächster Schritt</p>
            <p className="font-semibold">{next.label}</p>
            {nextBlocker && <p className="text-sm text-muted-foreground">{nextBlocker}</p>}
          </div>}
          <div className="flex flex-wrap gap-2">
            {next && next.step !== step && <Button type="button" size="sm" variant="outline" onClick={() => setSelected(undefined)}>Zum nächsten Schritt</Button>}
            {canPrepare && step !== "versand" && <Button type="button" size="sm" variant="outline" onClick={() => setSelected("versand")}>
              <Truck className="h-4 w-4" aria-hidden="true" /> Versand vorbereiten
            </Button>}
          </div>
        </div>}
        <nav ref={navRef} aria-label="Schritte der Auftragsabwicklung" className="overflow-x-auto pb-2">
          <ol className="flex min-w-max gap-1">
            {ORDER_STEPS.map(([id, title]) => {
              const { Icon, color, label: statusLabel } = STEP_STATUS[state[id]]
              return <li key={id}>
                <button ref={step === id ? selectedRef : undefined} type="button" aria-current={next?.step === id ? "step" : undefined} aria-pressed={step === id}
                  aria-label={`${title}, ${statusLabel}`} onClick={() => setSelected(id)}
                  className={cn("flex w-20 flex-col items-center gap-2 rounded-md p-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary sm:w-24",
                    step === id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50")}>
                  <span className={cn("grid size-8 place-items-center rounded-full", color)}><Icon aria-hidden="true" size={16} /></span>
                  {title}
                </button>
              </li>
            })}
          </ol>
        </nav>
      </CardHeader>
      <CardContent>
        <section className="space-y-4 border-t pt-5" aria-labelledby="selected-order-step">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="selected-order-step" className="text-xl font-semibold">{label}</h2>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className={STEP_STATUS[status].color}>{step === "versand" && canPrepare && status === "blocked" ? "Vorbereitung möglich" : STEP_STATUS[status].label}</Badge>
              <Button type="button" variant="outline" size="icon" aria-label="Vorherigen Schritt ansehen" disabled={stepIndex <= 0}
                onClick={() => setSelected(ORDER_STEPS[stepIndex - 1]?.[0])}><ArrowLeft className="h-4 w-4" aria-hidden="true" /></Button>
              <Button type="button" variant="outline" size="icon" aria-label="Folgenden Schritt ansehen" disabled={stepIndex >= ORDER_STEPS.length - 1}
                onClick={() => setSelected(ORDER_STEPS[stepIndex + 1]?.[0])}><ArrowRight className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
          </div>
          <div key={step} className="space-y-4">{renderStep()}</div>
        </section>
      </CardContent>
      {reservationOpen && <QuoteWarehouseModal quoteId={quote.id} open={reservationOpen} onOpenChange={setReservationOpen} mode="reservation" />}
      {packingDocument && <QuotePackingPrintModal quoteId={quote.id} quoteStatus={quote.status} canPrint
        allocationReady={allocationComplete} quote={quote} primaryBooking={primaryBooking} events={events}
        open onOpenChange={(open) => { if (!open) setPackingDocument(null) }} showTrigger={false}
        initialDocument={packingDocument}
        confirmingPrint={printing}
        onConfirmPrint={canConfirmPrint ? async () => {
          setPrinting(true)
          try {
            const result = await confirmPackingDocsPrinted(quote.id)
            if (result.success) router.refresh()
            else setPackingError(result.error)
          } catch {
            setPackingError("Lagerunterlagen konnten nicht bestätigt werden.")
          } finally {
            setPrinting(false)
            setPackingDocument(null)
          }
        } : undefined} />}
    </Card>
  )
}
