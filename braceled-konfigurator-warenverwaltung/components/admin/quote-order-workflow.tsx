"use client"

import { useEffect, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import dynamic from "next/dynamic"
import { ArrowLeft, ArrowRight, Check, Loader2, Package, Printer } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { OrderPipelineStepper } from "@/components/admin/order-pipeline-stepper"
import { QuoteApprovalActions } from "@/components/admin/quote-approval-actions"
import { QuotePaymentActions } from "@/components/admin/quote-payment-actions"
import { QuoteInvoiceReview } from "@/components/admin/quote-invoice-review"
import { QuoteStockBooking } from "@/components/admin/quote-stock-booking"
import { requiresInvoiceReview, type InvoiceReview } from "@/lib/konfigurator/invoice-review"
import { formatDateTime } from "@/lib/utils/date"
import { QuoteFulfillmentWorkflow } from "@/components/admin/quote-fulfillment-workflow"
import { QuoteWarehousePanel, type QuoteWarehousePanelProps } from "@/components/admin/quote-warehouse-panel"
import { adminRetryRecordedStripePayment } from "@/lib/actions/quotes"
import { confirmPackingDocsPrinted } from "@/lib/actions/quote-warehouse"
import {
  getOrderPipelinePhase,
  getOrderPipelineSteps,
  isOrderPipelineComplete,
  type OrderPipelineStepKey,
  type WarehousePipelineContext,
} from "@/lib/konfigurator/order-pipeline"
import { buildOrderContext } from "@/lib/konfigurator/order-context"
import { isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { STATUS_LABELS } from "@/lib/konfigurator/quote-status"
import type { QuoteFulfillmentEvent, QuoteRequest, QuoteStatus } from "@/lib/konfigurator/types"
import { toast } from "@/hooks/use-toast"

const QuoteWarehouseModal = dynamic(() => import("@/components/admin/quote-warehouse-modal").then((module) => module.QuoteWarehouseModal))
const QuotePackingPrintModal = dynamic(() => import("@/components/admin/quote-packing-print-modal").then((module) => module.QuotePackingPrintModal))
const OrderPackingChecklistUi = dynamic(() => import("@/components/admin/order-packing-checklist-ui").then((module) => module.OrderPackingChecklistUi))

const STEP_INTRO: Partial<Record<OrderPipelineStepKey, string>> = {
  material_zuweisen:
    "Leuchtgruppen, Chargen und ggf. Basis-Station zuordnen. Vollständige Zuweisung ist Voraussetzung für den Druck.",
  unterlagen_drucken:
    "Pack-Checkliste, Tüten-Labels und Übersicht im Popup öffnen, drucken und danach den Schritt abschließen.",
  verpackt:
    "Alles laut Checkliste in die Tüten packen, dann als gepackt markieren.",
}

const TERMINAL_STATUSES: QuoteStatus[] = ["rejected", "expired", "cancelled", "draft"]

export function QuoteOrderWorkflow({
  quote,
  userCanAdmin,
  leadEmail,
  events,
  stripeConfigured,
  sevdeskConfigured,
  warehouseContext,
  warehouseBlockMessage,
  warehousePanelProps,
  emailStepHref,
  offerReview,
  approvalHistory,
  invoiceReview,
}: {
  /** Ohne `public_token` – der Token wird ausschließlich im Info-Tab serverseitig gerendert. */
  quote: Omit<QuoteRequest, "public_token">
  userCanAdmin: boolean
  leadEmail: string
  events: QuoteFulfillmentEvent[]
  stripeConfigured: boolean
  sevdeskConfigured: boolean
  warehouseContext: WarehousePipelineContext
  warehouseBlockMessage: string | null
  warehousePanelProps: QuoteWarehousePanelProps
  emailStepHref?: string
  offerReview?: ReactNode
  approvalHistory?: ReactNode
  invoiceReview: InvoiceReview | null
}) {
  const router = useRouter()
  const [openMaterial, setOpenMaterial] = useState(false)
  const [openPrint, setOpenPrint] = useState(false)
  const [actionPending, setActionPending] = useState(false)

  const isTerminalStatus = TERMINAL_STATUSES.includes(quote.status)
  const hasDruck = Boolean(quote.config_json?.druck)
  const hasEmailStep = Boolean(emailStepHref)
  const hasInvoiceStep = requiresInvoiceReview(quote) && (quote.status !== "paid" || Boolean(invoiceReview?.created))
  const steps = getOrderPipelineSteps(hasDruck, hasEmailStep, hasInvoiceStep)
  const awaitingOfferDispatch = Boolean(offerReview && quote.manual_offer_delivery !== "email_sent")
  const awaitingPayment = quote.status === "approved" || quote.status === "payment_pending"
  const stockPending = quote.status === "paid" && quote.config_json.modus === "kauf" && !quote.booking_id
  const awaitingInvoice = hasInvoiceStep && awaitingPayment && !invoiceReview?.reviewedAt
  const phase = awaitingOfferDispatch ? "freigabe"
    : awaitingInvoice ? "rechnung" : getOrderPipelinePhase(quote, hasDruck, warehouseContext)
  const currentIndex = phase ? Math.max(0, steps.findIndex((step) => step.key === phase)) : steps.length - 1
  const [viewIndex, setViewIndex] = useState(currentIndex)
  const complete = isOrderPipelineComplete(quote, hasDruck)
  const orderContext = buildOrderContext(quote)
  const isViewingCurrent = viewIndex === currentIndex
  const primaryBooking = warehousePanelProps.warehouseData.primaryBooking

  useEffect(() => {
    if (isTerminalStatus) return
    setViewIndex(currentIndex)
  }, [currentIndex, isTerminalStatus])

  function selectStep(index: number) {
    if (index === 0 && emailStepHref) {
      router.push(emailStepHref)
      return
    }
    setViewIndex(index)
    const section = document.getElementById(`auftrag-schritt-${steps[index]?.key}`)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: "start" })
  }

  async function retryStripeBooking() {
    setActionPending(true)
    try {
      const result = await adminRetryRecordedStripePayment(quote.id)
      if (!result.success) {
        toast({
          title: "Lagerbuchung noch offen",
          description: result.error || "Die Lagerbuchung konnte noch nicht abgeschlossen werden.",
          variant: "destructive",
        })
      }
      router.refresh()
    } catch {
      toast({ title: "Lagerbuchung konnte nicht geprüft werden", variant: "destructive" })
    } finally {
      setActionPending(false)
    }
  }

  async function handleConfirmPrint() {
    setActionPending(true)
    try {
      const result = await confirmPackingDocsPrinted(quote.id)
      if (result.success) {
        setOpenPrint(false)
        toast({ title: "Druck bestätigt", description: "Weiter mit „Als gepackt markieren“." })
        router.refresh()
      } else {
        toast({ title: "Nicht möglich", description: result.error, variant: "destructive" })
      }
    } catch (error) {
      toast({
        title: "Fehler",
        description: error instanceof Error ? error.message : "Unbekannter Fehler",
        variant: "destructive",
      })
    } finally {
      setActionPending(false)
    }
  }

  function handlePrimaryAction() {
    if (!phase || stockPending) return

    if (phase === "material_zuweisen") {
      if (!warehouseContext.allocationComplete) {
        setOpenMaterial(true)
        return
      }
      router.refresh()
      return
    }

    if (phase === "unterlagen_drucken") {
      void handleConfirmPrint()
      return
    }

    if (quote.status === "paid") {
      document.getElementById("fulfillment-advance-btn")?.click()
    }
  }

  function primaryLabel(): string {
    if (!phase) return "Schritt abschließen"
    if (phase === "material_zuweisen") {
      return warehouseContext.allocationComplete
        ? "Zuweisung abschließen"
        : "Material zuweisen"
    }
    if (phase === "unterlagen_drucken") return "Druck erledigt – Schritt abschließen"
    if (phase === "verpackt") return "Als gepackt markieren"
    return `Schritt abschließen: ${steps[currentIndex]?.label ?? ""}`
  }

  const isWarehousePhase =
    phase === "material_zuweisen" ||
    phase === "unterlagen_drucken" ||
    phase === "verpackt"

  const showFooter = !complete || viewIndex > 0
  const showPrimary =
    !stockPending &&
    (userCanAdmin || phase === "material_zuweisen" || phase === "unterlagen_drucken") &&
    (isWarehousePhase || (quote.status === "paid" && phase && phase !== "freigabe" && phase !== "geldeingang"))

  if (isTerminalStatus) {
    return (
      <Card id="auftrag-workflow-panel">
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <CardTitle>Auftragsabwicklung</CardTitle>
            <span className="text-sm text-muted-foreground">{leadEmail}</span>
          </div>
          <p className="text-sm text-muted-foreground">{orderContext}</p>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Status der Auftragsabwicklung {" "}
            {STATUS_LABELS[quote.status] || quote.status}.
          </p>
          {approvalHistory && <div className="mt-4">{approvalHistory}</div>}
          {invoiceReview?.created && <div className="mt-4"><QuoteInvoiceReview quoteId={quote.id} invoice={invoiceReview} editable={false} /></div>}
        </CardContent>
      </Card>
    )
  }

  function renderStepContent(step: OrderPipelineStepKey, completed: boolean) {
    if (step === "emailanfrage") return (
      <Link href={emailStepHref!} className="text-sm text-primary underline">E-Mail-Anfrage öffnen</Link>
    )

    if (step === "freigabe") {
      if (awaitingOfferDispatch) return offerReview
      if (completed) return (
        <div className="space-y-3">
          {approvalHistory ?? <p className="text-sm text-muted-foreground">Angebot freigegeben.</p>}
          {offerReview}
        </div>
      )
      if (!userCanAdmin) return <p className="text-sm text-muted-foreground">Das Angebot wartet auf die Freigabe.</p>
      return (
        <QuoteApprovalActions
          quoteId={quote.id}
          status={quote.status}
          source={quote.source}
          forwardedEmail={isForwardedEmailReference(quote.external_ref)}
          stripeConfigured={stripeConfigured}
          offerPdfFilename={quote.offer_pdf_filename}
          sevdeskConfigured={sevdeskConfigured}
          sevdeskOrderNumber={quote.sevdesk_order_number}
          embedded
        />
      )
    }

    if (step === "rechnung") {
      return (
        <div className="space-y-4">
          <QuoteInvoiceReview key={invoiceReview?.revision ?? "invoice"} quoteId={quote.id} invoice={invoiceReview}
            editable={userCanAdmin && awaitingPayment && !quote.manual_offer_delivery}
            canSend={userCanAdmin && quote.status === "payment_pending" && Boolean(quote.accepted_at)} />
          {awaitingInvoice && userCanAdmin && <QuoteApprovalActions quoteId={quote.id} status={quote.status}
            source={quote.source} stripeConfigured={stripeConfigured} embedded />}
        </div>
      )
    }

    if (step === "geldeingang") {
      if (completed) return (
        <div className="space-y-2 text-sm">
          <p>Geldeingang bestätigt am {formatDateTime(quote.paid_at)}.</p>
          {quote.payment_note && <p className="whitespace-pre-wrap">{quote.payment_note}</p>}
        </div>
      )
      if (quote.payment_received_at) {
        return (
          <div className="space-y-3 rounded-md border border-amber-300 p-4 text-sm">
            <p className="font-medium">Geldeingang erfasst. Lagerbuchung offen.</p>
            {quote.payment_booking_error && <p>{quote.payment_booking_error}</p>}
            {userCanAdmin && quote.payment_method === "stripe" && (
              <Button type="button" disabled={actionPending} onClick={() => void retryStripeBooking()}>
                Lagerbuchung erneut abschließen
              </Button>
            )}
          </div>
        )
      }
      if (!userCanAdmin) return <p className="text-sm text-muted-foreground">Der Geldeingang wartet auf Bestätigung.</p>
      return (
        <div className="space-y-4">
          {quote.payment_follow_up_at && (
            <p className="text-sm text-muted-foreground">Wiedervorlage Zahlung am {formatDateTime(quote.payment_follow_up_at)}.</p>
          )}
          {quote.payment_booking_error && <p role="status" className="text-sm text-amber-700">{quote.payment_booking_error}</p>}
          <QuotePaymentActions quoteId={quote.id} status={quote.status} stripePaymentLinkUrl={quote.stripe_payment_link_url} embedded />
          <QuoteApprovalActions quoteId={quote.id} status={quote.status} source={quote.source}
            stripeConfigured={stripeConfigured} embedded />
        </div>
      )
    }

    if (stockPending && step === phase) {
      return <QuoteStockBooking quoteId={quote.id} canManage={userCanAdmin} />
    }

    if (completed) {
      if (step === "material_zuweisen") return <QuoteWarehousePanel {...warehousePanelProps} embedded variant="reference" />
      const event = events.find((entry) => entry.to_status === step)
      return (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{event ? `Abgeschlossen am ${formatDateTime(event.created_at)}.` : "Schritt abgeschlossen."}</p>
          {event?.comment && <p className="whitespace-pre-wrap">{event.comment}</p>}
        </div>
      )
    }

    if (step === "material_zuweisen") return <QuoteWarehousePanel {...warehousePanelProps} embedded variant="reference" />
    if (step === "unterlagen_drucken") return <p className="text-sm text-muted-foreground">{STEP_INTRO.unterlagen_drucken}</p>
    const fulfillment = userCanAdmin && quote.status === "paid" && leadEmail && !complete ? (
      <QuoteFulfillmentWorkflow
        quote={quote}
        leadEmail={leadEmail}
        events={events}
        blockMessage={warehouseBlockMessage}
        embedded
        hideAdvanceButtons
      />
    ) : null

    if (step === "verpackt") return (
      <div className="space-y-4">
        <OrderPackingChecklistUi quote={quote} primaryBooking={primaryBooking} events={events} />
        {fulfillment}
      </div>
    )
    return fulfillment ?? <p className="text-sm text-muted-foreground">{complete ? "Alle Schritte abgeschlossen." : "Schritt in Bearbeitung."}</p>
  }

  return (
    <>
      {openPrint && <QuotePackingPrintModal
        quoteId={quote.id}
        quoteStatus={quote.status}
        canPrint={warehousePanelProps.canPrint ?? false}
        allocationReady={warehousePanelProps.allocationReady ?? false}
        quote={quote}
        primaryBooking={primaryBooking}
        events={events}
        open={openPrint}
        onOpenChange={setOpenPrint}
        showTrigger={false}
        onConfirmPrint={() => void handleConfirmPrint()}
        confirmingPrint={actionPending}
      />}

      {primaryBooking && openMaterial && (
        <QuoteWarehouseModal
          open={openMaterial}
          onOpenChange={setOpenMaterial}
          quoteId={quote.id}
        />
      )}

      <Card id="auftrag-workflow-panel">
        <CardHeader className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <CardTitle>Auftragsabwicklung</CardTitle>
            <span className="text-sm text-muted-foreground">{leadEmail}</span>
          </div>
          <p className="text-sm text-muted-foreground">{orderContext}</p>
          <OrderPipelineStepper
            steps={steps}
            currentIndex={currentIndex}
            viewIndex={viewIndex}
            firstStepNumber={hasEmailStep ? 0 : 1}
            onStepSelect={selectStep}
          />

          {showFooter && (
            <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                disabled={viewIndex <= 0}
                onClick={() => selectStep(Math.max(0, viewIndex - 1))}
              >
                <ArrowLeft className="h-4 w-4" />
                Zum letzten Schritt
              </Button>

              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                {!isViewingCurrent && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full sm:w-auto"
                    onClick={() => selectStep(currentIndex)}
                  >
                    Zum aktuellen Schritt
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                )}

              </div>
            </div>
          )}
        </CardHeader>

        <CardContent className="divide-y border-t">
          {steps.map((step, index) => {
            const active = index === currentIndex && !complete
            const completed = index < currentIndex || complete
            return (
              <section key={step.key} id={`auftrag-schritt-${step.key}`} tabIndex={-1}
                aria-labelledby={`auftrag-titel-${step.key}`} className="scroll-mt-4 space-y-3 py-5 outline-none">
                <h3 id={`auftrag-titel-${step.key}`} className="text-lg font-semibold">{step.label}</h3>
                {active && STEP_INTRO[step.key] && step.key !== "unterlagen_drucken" && (
                  <p className="text-sm text-muted-foreground">{STEP_INTRO[step.key]}</p>
                )}
                {active || completed ? renderStepContent(step.key, completed) : (
                  <p className="text-sm text-muted-foreground">
                    {step.key === "geldeingang" && awaitingInvoice ? "Wartet auf die Rechnungsprüfung." : "Noch ausstehend."}
                  </p>
                )}
                {active && (showPrimary || phase === "unterlagen_drucken") && (
                  <div className="flex flex-wrap gap-2">
                    {phase === "unterlagen_drucken" && (
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full sm:w-auto"
                        disabled={!warehousePanelProps.canPrint}
                        onClick={() => setOpenPrint(true)}
                      >
                        <Printer className="h-4 w-4" />
                        Lagerunterlagen öffnen
                      </Button>
                    )}

                    {showPrimary && (
                      <Button
                        type="button"
                        className="w-full gap-2 sm:w-auto"
                        disabled={
                          actionPending ||
                          (phase === "material_zuweisen" && !primaryBooking) ||
                          (phase === "unterlagen_drucken" && !warehousePanelProps.allocationReady)
                        }
                        onClick={handlePrimaryAction}
                      >
                        {actionPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : phase === "material_zuweisen" && !warehouseContext.allocationComplete ? (
                          <Package className="h-4 w-4" />
                        ) : (
                          <Check className="h-4 w-4" />
                        )}
                        {primaryLabel()}
                      </Button>
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </CardContent>
      </Card>
    </>
  )
}
