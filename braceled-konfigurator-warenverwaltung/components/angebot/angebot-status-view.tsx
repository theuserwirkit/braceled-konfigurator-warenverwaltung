import Image from "next/image"
import Link from "next/link"
import { CalendarDays, Check, Circle, CreditCard, Download, FileText, Package, Pencil } from "lucide-react"
import { AngebotAnnehmenCard } from "@/components/angebot/angebot-annehmen-card"
import { ArtworkUpload } from "@/components/angebot/artwork-upload"
import { ProbedruckFreigabe } from "@/components/angebot/probedruck-freigabe"
import { getAcceptedGrossCents } from "@/lib/konfigurator/offer-acceptance-price"
import { getQuotePaymentAmountCents } from "@/lib/konfigurator/quote-payment"
import { readLateStripeLink } from "@/lib/konfigurator/stripe-offer-fee"
import { orderHasReturn, orderNeedsProof, type PrintProof } from "@/lib/konfigurator/order-workflow"
import { QuoteVersionTimeline } from "@/components/angebot/quote-version-timeline"
import { TrustpilotReviewCollector } from "@/components/angebot/trustpilot-review-collector"
import { OfferWristbandPreview } from "@/components/konfigurator/offer-wristband-preview"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { canPayOnline, isOfferAwaitingAcceptance, isOfferExpired } from "@/lib/konfigurator/angebot-annahme"
import { PRICING_NOTICE_B2B } from "@/lib/konfigurator/consent"
import { FULFILLMENT_STATUS_LABELS, FULFILLMENT_STEPS } from "@/lib/konfigurator/fulfillment-status"
import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import { buildLogisticsTimeline } from "@/lib/konfigurator/logistics-timeline"
import { getWristbandMockupUrl, PRODUKT_ANZEIGE } from "@/lib/konfigurator/product-info"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import type { QuoteVersionRow } from "@/lib/konfigurator/quote-versions"
import type { FulfillmentStatus, QuoteRequest, QuoteStatus, VersandDienstleister } from "@/lib/konfigurator/types"
import { formatPriceSummary } from "@/lib/pricing/display"
import { formatEur } from "@/lib/pricing/preis-engine"
import { cn } from "@/lib/utils"
import { formatDate } from "@/lib/utils/date"

const headline: Record<QuoteStatus, string> = {
  draft: "Dein Angebot ist in Vorbereitung",
  submitted: "Wir prüfen deine Anfrage",
  approved: "Dein Angebot ist da",
  payment_pending: "Dein Angebot ist angenommen",
  paid: "Dein Auftrag ist gebucht",
  rejected: "Deine Anfrage konnte nicht bestätigt werden",
  expired: "Dein Angebot ist abgelaufen",
  cancelled: "Dein Auftrag ist storniert",
}

const carrierTrackingUrls: Record<VersandDienstleister, string> = {
  DHL: "https://www.dhl.de/de/privatkunden/dhl-sendungsverfolgung.html?piececode=",
  UPS: "https://www.ups.com/track?loc=de_DE&tracknum=",
  FedEx: "https://www.fedex.com/fedextrack/?trknbr=",
  TNT: "https://www.tnt.com/express/de_de/site/sendungsverfolgung.html?searchType=con&cons=",
}

type FulfillmentEvent = {
  to_status: FulfillmentStatus
  created_at: string
  tracking_number: string | null
  versand_dienstleister: string | null
}
type OrderStep = { id: string; label: string; plan?: string; actual?: string | null; done?: boolean }
const customerActionClass = "bg-[#e1ccff] text-[#281649] hover:bg-[#f1e5ff]"

export function AngebotStatusView({ quote, fulfillmentEvents, versions, proof, invoice, artwork, uploadAllowed, logoPrint, stripeConfigured, shippingOrdered, approvedTracking, approvedCarrier, canEdit, hasOfferPdf, paid, cancelled, justAccepted, paymentError }: {
  quote: QuoteRequest
  fulfillmentEvents: FulfillmentEvent[]
  versions: QuoteVersionRow[]
  proof: PrintProof | null
  invoice: { number: string | null; grossCents: number | null } | null
  artwork: { logoId: string | null; filename: string | null; receivedAt: string | null; hasProof: boolean }
  uploadAllowed: boolean
  logoPrint: boolean
  shippingOrdered: boolean
  approvedTracking: string | null
  approvedCarrier: string | null
  stripeConfigured: boolean
  canEdit: boolean
  hasOfferPdf: boolean
  paid?: string
  cancelled?: string
  justAccepted?: boolean
  paymentError?: boolean
}) {
  const { config_json: config, public_token: token } = quote
  const price = quote.price_snapshot_json as {
    positionen?: { pos: string; summe: number }[]
    gesamt_netto?: number
    mwst_19?: number
    gesamt_brutto?: number
  }
  const status = (quote.status === "approved" || quote.status === "payment_pending") && !quote.payment_received_at && isOfferExpired(quote)
    ? "expired" : quote.status
  const received = quote.payment_received_at || quote.paid_at
  const paidInFull = Boolean(received || status === "paid")
  const isActive = !quote.archived_at && ["approved", "payment_pending", "paid"].includes(status)
  const awaitingAcceptance = isActive && isOfferAwaitingAcceptance(quote)
  const stripeAmountCents = getQuotePaymentAmountCents(quote)
  const acceptedAmount = getAcceptedGrossCents(quote.price_snapshot_json)
  const payableGross = acceptedAmount === null ? price.gesamt_brutto ?? null : acceptedAmount / 100
  const payableGrossCents = payableGross === null ? null : Math.round(payableGross * 100)
  const stripeFee = readLateStripeLink(quote.price_snapshot_json)
  const payOnline = isActive && stripeConfigured && stripeAmountCents > 0 && canPayOnline(quote)
  const invoiceGrossCents = invoice?.grossCents ?? null
  const separatePayableAmount = (acceptedAmount !== null && acceptedAmount !== Math.round((price.gesamt_brutto ?? 0) * 100)) ||
    (invoiceGrossCents !== null && invoiceGrossCents !== Math.round((price.gesamt_brutto ?? 0) * 100)) ||
    (payOnline && stripeAmountCents !== payableGrossCents)
  const plan = new Map(buildLogisticsTimeline(config).map((step) => [step.id, step.dateLabel]))
  const proofDeadline = plan.get("freigabe")
  const onlinePaymentDeadline = payOnline && quote.offer_payment_mode === "stripe" && quote.expires_at ? formatDate(quote.expires_at) : undefined
  const shippingPaymentDeadline = plan.get("zahlungseingang")
  const paymentDeadline = onlinePaymentDeadline ?? shippingPaymentDeadline
  const paymentDeadlineLabel = onlinePaymentDeadline ? "Online-Zahlung bis" : "Zahlungseingang für Liefertermin bis"
  const hasPrint = orderNeedsProof(config, quote.print_required_at)
  const canReview = isActive && status === "paid" && (!quote.fulfillment_status || ["angenommen", "vorbereitet", "verpackt"].includes(quote.fulfillment_status))
  const hasArtwork = Boolean(artwork.filename || artwork.hasProof)
  const canUploadArtwork = uploadAllowed && !hasArtwork
  const events = new Map(fulfillmentEvents.map((event) => [event.to_status, event]))
  const fulfillment = quote.fulfillment_status
  const atLeast = (step: FulfillmentStatus) => Boolean(fulfillment && FULFILLMENT_STEPS.indexOf(fulfillment) >= FULFILLMENT_STEPS.indexOf(step))
  const latestShipment = events.get("versandt") ?? events.get("versand_beauftragt")
  const tracking = approvedTracking || latestShipment?.tracking_number || (atLeast("versand_beauftragt") ? quote.tracking_number : null)
  const carrier = approvedCarrier || latestShipment?.versand_dienstleister || (atLeast("versand_beauftragt") ? quote.versand_dienstleister : null)
  const carrierUrl = carrier && Object.hasOwn(carrierTrackingUrls, carrier) ? carrierTrackingUrls[carrier as VersandDienstleister] : null
  const trackingHref = tracking && carrierUrl ? `${carrierUrl}${encodeURIComponent(tracking)}` : null
  const offerNumber = formatAuftragsNr(quote)
  const api = `/api/angebot/${token}`
  const invoiceHref = `${api}/invoice-pdf`
  const invoiceVisible = isActive || paidInFull || Boolean(invoice)
  const dateSuffix = (date: string | undefined) => date ? ` bis ${date}` : ""
  const dated = (label: string, date: string | null | undefined) => date ? `${label} am ${formatDate(date)}` : label

  const steps: OrderStep[] = [
    {
      id: "offer", label: "Angebot", plan: quote.expires_at && status !== "payment_pending" && !paidInFull ? `Gültig bis ${formatDate(quote.expires_at)}` : undefined,
      actual: quote.accepted_at || paidInFull ? dated("Angenommen", quote.accepted_at) : status === "approved" ? "Liegt vor" : headline[status],
      done: Boolean(quote.accepted_at || paidInFull),
    },
    {
      id: "payment", label: "Rechnung & Zahlung", plan: paymentDeadline ? `${paymentDeadlineLabel} ${paymentDeadline}` : undefined,
      actual: paidInFull ? dated("Eingegangen", received) : isActive ? "Zahlung offen" : undefined, done: paidInFull,
    },
  ]
  const proofState = proof?.approvedAt ? "approved" : proof?.rejectedAt ? "rejected" : proof ? "pending" : null
  const proofLabel = proof?.approvedAt ? "Freigegeben" : proof?.rejectedAt ? "Abgelehnt" : "Freigabe offen"
  if (hasPrint) steps.push(
    { id: "artwork", label: "Druckdaten", plan: plan.get("druckdaten") ? `Einreichen${dateSuffix(plan.get("druckdaten"))}` : undefined,
      actual: hasArtwork ? dated("Erhalten", artwork.receivedAt) : "Datei fehlt", done: hasArtwork },
    { id: "proof", label: "Druckfreigabe", plan: proofDeadline ? `Freigeben${dateSuffix(proofDeadline)}` : undefined,
      actual: proof ? dated(proofLabel, proof.approvedAt ?? proof.rejectedAt) : hasArtwork ? "Proof in Vorbereitung" : "Wartet auf Druckdaten",
      done: proofState === "approved" },
  )
  const productionStep = hasPrint ? "bedruckt" : "verpackt"
  steps.push(
    { id: "production", label: "Produktion", plan: plan.get("produktion") ? `Geplant${dateSuffix(plan.get("produktion"))}` : undefined,
      actual: atLeast(productionStep) ? dated(FULFILLMENT_STATUS_LABELS[productionStep], events.get(productionStep)?.created_at) :
        atLeast("vorbereitet") && fulfillment ? FULFILLMENT_STATUS_LABELS[fulfillment] : undefined, done: atLeast(productionStep) },
    { id: "shipping", label: "Versand", plan: plan.get("ankunft") ? `Ankunft geplant am ${plan.get("ankunft")}` : undefined,
      actual: atLeast("versandt") ? dated("Versandt", events.get("versandt")?.created_at) :
        atLeast("versand_beauftragt") || shippingOrdered ? dated("Versand beauftragt", events.get("versand_beauftragt")?.created_at) : undefined, done: atLeast("versandt") },
  )
  if (orderHasReturn(config)) steps.push({
    id: "return", label: "Rücksendung", plan: plan.get("rueckAufgabe") ? `Rückversand am ${plan.get("rueckAufgabe")} · Rücklieferung bis ${plan.get("ruecklieferung")}` : undefined,
    actual: fulfillment === "zurueckgepackt" ? dated("Abgeschlossen", events.get("zurueckgepackt")?.created_at) :
      atLeast("ruecksendung_angekommen") ? dated("Eingegangen", events.get("ruecksendung_angekommen")?.created_at) : undefined,
    done: atLeast("ruecksendung_angekommen"),
  })

  const proofAction = (className?: string) => proof && (
    <ProbedruckFreigabe key={proof.id} token={token} proof={proof} deadline={proofDeadline} readOnly={!canReview} className={className} />
  )
  const uploadAction = (className?: string) => <ArtworkUpload endpoint={`${api}/artwork`} logo={logoPrint} className={className} />
  const primaryStep = !isActive ? undefined : awaitingAcceptance ? "offer" :
    !paidInFull && status === "payment_pending" ? "payment" : canUploadArtwork ? "artwork" :
      canReview && proofState === "pending" ? "proof" : atLeast("versandt") ? "shipping" :
        hasPrint && canReview && proofState !== "approved" ? "proof" : "production"
  let hero = { label: "Aktueller Stand", title: headline[status], description: "" }
  if (quote.archived_at) hero = { ...hero, title: "Dieser Auftrag ist archiviert" }
  else if (status === "submitted") hero.description = "Wir prüfen deine Konfiguration und melden uns mit deinem Angebot."
  else if (status === "rejected") hero.description = quote.rejection_reason || "Melde dich bei uns, wenn du Fragen zu deiner Anfrage hast."
  else if (status === "expired") hero.description = "Melde dich bei uns, wenn du ein neues Angebot brauchst."
  else if (primaryStep === "offer") hero = { label: "Du bist dran", title: "Dein Angebot ist da", description: "Prüfe dein Angebot und nimm es direkt hier an." }
  else if (primaryStep === "payment") hero = {
    label: payOnline || invoice ? "Du bist dran" : "Aktueller Stand",
    title: invoice ? "Deine Rechnung liegt bereit" : payOnline ? "Zahlung abschließen" : "Dein Angebot ist angenommen",
    description: onlinePaymentDeadline ? `Die Online-Zahlung ist bis ${onlinePaymentDeadline} möglich.` : paymentDeadline
      ? `Für den geplanten Liefertermin ist der Zahlungseingang bis ${paymentDeadline} vorgesehen.`
      : "Deinen Zahlungsstatus findest du unter Rechnung & Zahlung.",
  }
  else if (primaryStep === "artwork") hero = { label: "Du bist dran", title: logoPrint ? "Lade dein Logo hoch" : "Reiche deine Druckdaten ein", description: `Bitte lade deine Druckdaten${dateSuffix(plan.get("druckdaten"))} hoch.` }
  else if (primaryStep === "proof" && proofState === "pending") hero = { label: "Du bist dran", title: "Dein Druckproof ist da", description: `Sieh dir das Foto an und gib den Druckproof${dateSuffix(proofDeadline)} frei.` }
  else if (primaryStep === "proof" && proofState === "rejected") hero = { label: "Wir sind dran", title: "Wir überarbeiten deinen Druckproof", description: "Du kannst die neue Version hier prüfen, sobald das neue Foto vorliegt." }
  else if (primaryStep === "proof") hero = { label: "Wir sind dran", title: hasArtwork ? "Wir prüfen deine Druckdaten" : "Wir bereiten deinen Druckproof vor", description: "Dein Druckproof erscheint hier, sobald das Foto zur Freigabe bereitsteht." }
  else if (primaryStep === "shipping") hero = { label: "Deine Sendung", title: atLeast("ruecksendung_angekommen") ? "Deine Rücksendung ist angekommen" : "Deine Armbänder wurden verschickt", description: tracking ? `${carrier ? `${carrier} · ` : ""}${tracking}` : dated("Versandt", events.get("versandt")?.created_at) }
  else if (paidInFull && status !== "cancelled") hero = { label: "Wir sind dran", title: fulfillment ? "Wir bearbeiten deinen Auftrag" : "Deine Zahlung ist eingegangen", description: fulfillment ? `Aktueller Stand: ${FULFILLMENT_STATUS_LABELS[fulfillment]}.` : "Wir bereiten die nächsten Schritte vor." }

  const eventDate = config.von ? formatDate(config.von) : null
  const address = formatKontaktAdresse(config)
  const product = PRODUKT_ANZEIGE[config.produkt] ?? config.produkt
  const summary = price.gesamt_netto != null ? formatPriceSummary({
    gesamt_netto: price.gesamt_netto, mwst_19: price.mwst_19 || 0, gesamt_brutto: price.gesamt_brutto || 0,
  }) : null
  const activeTimeline = !["rejected", "expired", "cancelled"].includes(status) && !quote.archived_at ?
    primaryStep ?? (status === "paid" ? undefined : "offer") : undefined
  const notice = paid === "1" && !paidInFull ? "Zahlung wird verarbeitet – vielen Dank!" :
    cancelled === "1" && !paidInFull ? "Zahlung abgebrochen. Du kannst es erneut versuchen, solange die Online-Zahlung verfügbar ist." :
      paymentError && !paidInFull ? "Die Online-Zahlung konnte gerade nicht gestartet werden." :
        justAccepted && quote.accepted_at ? "Vielen Dank. Deine Angebotsannahme ist im Auftrag erfasst." : null

  return (
    <div className="min-h-screen bg-[#f5f5fa] text-[#19192b] dark:bg-[#15141e] dark:text-foreground">
      <header className="bg-[#17142a] text-white">
        <div className="mx-auto flex min-h-14 max-w-[1240px] flex-wrap items-center justify-between gap-2 px-4 sm:px-7">
          <span className="flex items-center gap-2 font-extrabold tracking-widest"><span aria-hidden="true" className="h-3 w-5 -rotate-24 rounded-[50%] border-2 border-[#cdb5ff] shadow-[0_0_12px_#a876ff7a]" /><span>BRACE<span className="text-[#cdb5ff]">LED</span></span></span>
          <span className="text-sm text-[#ded8f2]">Auftrag {offerNumber}</span>
        </div>
      </header>
      <main className="mx-auto max-w-[1240px] px-4 pb-10 pt-5 sm:px-7 sm:pt-7">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            {config.kontaktFirma && <p className="mb-1 text-xs font-bold uppercase tracking-[.13em] text-violet-800 dark:text-violet-300">{config.kontaktFirma}</p>}
            <h1 className="text-[clamp(1.7rem,4vw,2.5rem)] font-bold leading-tight tracking-tight">Dein BraceLED-Auftrag</h1>
          </div>
          {eventDate && <p className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarDays className="size-4" aria-hidden="true" /> Event am <strong className="text-foreground">{eventDate}</strong></p>}
        </div>

        {notice && <p role="status" className="mb-4 rounded-lg border bg-card px-4 py-3 text-sm">{notice}</p>}
        <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-4">
            <section aria-labelledby="next-order-heading" className="rounded-2xl border border-[#3e2867] bg-[radial-gradient(ellipse_at_100%_0%,#553393_0%,#2c1e49_53%,#211737_100%)] p-5 text-[#ebe0fa] sm:p-6">
              <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-[#e0ccff]"><span aria-hidden="true" className="size-2 rounded-full bg-[#c79aff] shadow-[0_0_10px_#c79aff80]" />{hero.label}</p>
              <h2 id="next-order-heading" className="text-xl font-bold tracking-tight text-white sm:text-2xl">{hero.title}</h2>
              {hero.description && <p className="mt-1 text-sm leading-relaxed sm:text-base">{hero.description}</p>}
              {primaryStep === "offer" && <Button asChild size="sm" className={cn(customerActionClass, "mt-4")}><a href="#angebot-annehmen">Angebot ansehen</a></Button>}
              {primaryStep === "payment" && <Button asChild size="sm" className={cn(customerActionClass, "mt-4")}><a href="#rechnung-zahlung">{invoice ? "Zur Rechnung" : "Rechnung & Zahlung ansehen"}</a></Button>}
              {primaryStep === "artwork" && <div className="mt-4">{uploadAction(customerActionClass)}</div>}
              {primaryStep === "proof" && proof && <div className="mt-4 flex flex-wrap items-center gap-3">{proofAction(customerActionClass)}<span className="text-xs text-[#e0ccff]">Version {proof.version}</span></div>}
              {primaryStep === "shipping" && trackingHref && <Button asChild size="sm" className={cn(customerActionClass, "mt-4")}><a href={trackingHref} target="_blank" rel="noreferrer">Sendung verfolgen</a></Button>}
            </section>

            {awaitingAcceptance && quote.offer_payment_mode && (
              <AngebotAnnehmenCard token={token} auftragsNr={offerNumber} totalBrutto={quote.offer_payment_mode === "stripe" && stripeAmountCents > 0 ? stripeAmountCents / 100 : payableGross}
                gueltigBis={quote.expires_at ? formatDate(quote.expires_at) : null} paymentMode={quote.offer_payment_mode} />
            )}

            <Card className="gap-3 rounded-2xl py-4 shadow-none">
              <CardHeader className="flex flex-row items-center gap-3 px-4 sm:px-5">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200"><Package className="size-5" aria-hidden="true" /></span>
                <div><CardTitle>Produktion &amp; Versand</CardTitle><CardDescription>So weit ist deine Bestellung</CardDescription></div>
              </CardHeader>
              <CardContent className="px-3 sm:px-4">
                <ol className="relative space-y-0.5 before:absolute before:inset-y-4 before:left-[17px] before:w-px before:bg-border">
                  {steps.map((step) => {
                    const current = step.id === activeTimeline
                    return <li key={step.id} aria-current={current ? "step" : undefined} className={cn("relative grid min-h-11 grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2 rounded-lg px-2 py-1.5 sm:grid-cols-[20px_minmax(0,1fr)_auto] sm:items-center", current && "bg-violet-100/80 dark:bg-violet-950/65")}>
                      <span className={cn("z-10 grid size-5 place-items-center rounded-full", step.done ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : current ? "border border-violet-700 bg-card text-violet-700 dark:text-violet-300" : "border bg-card text-muted-foreground")}>
                        {step.done ? <Check className="size-3.5" aria-hidden="true" /> : current ? <Circle className="size-2 fill-current" aria-hidden="true" /> : null}
                      </span>
                      <div className="min-w-0"><p className="text-sm font-semibold">{step.label}</p>{step.plan && <p className="text-xs text-muted-foreground">{step.plan}</p>}</div>
                      {step.actual && <p className={cn("col-start-2 text-xs sm:col-start-3 sm:text-right", step.done ? "text-emerald-800 dark:text-emerald-200" : current ? "font-semibold text-violet-800 dark:text-violet-200" : "text-muted-foreground")}>{step.actual}</p>}
                      <div className="col-start-2 col-end-[-1] empty:hidden">
                        {step.id === "proof" && primaryStep !== "proof" && proofAction("mt-1 h-auto px-2 py-1 text-xs")}
                        {step.id === "artwork" && primaryStep !== "artwork" && canUploadArtwork && uploadAction("mt-1 h-auto px-2 py-1 text-xs")}
                        {step.id === "shipping" && tracking && <p className="mt-1 break-all text-xs text-muted-foreground">{carrier ? `${carrier}: ` : "Trackingnummer: "}{tracking}{trackingHref && primaryStep !== "shipping" ? <> · <a className="underline" href={trackingHref} target="_blank" rel="noreferrer">Sendung verfolgen</a></> : null}</p>}
                      </div>
                    </li>
                  })}
                </ol>
                {fulfillmentEvents.length > 0 && <details className="mx-2 mt-3 border-t pt-3 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Verlauf der Bearbeitung</summary>
                  <ol className="mt-2 space-y-1">{fulfillmentEvents.map((event, index) => <li key={`${event.to_status}-${index}`} className="flex flex-wrap justify-between gap-x-2"><span>{FULFILLMENT_STATUS_LABELS[event.to_status]}</span><span className="text-muted-foreground">{formatDate(event.created_at)}</span></li>)}</ol>
                </details>}
              </CardContent>
            </Card>
            {summary && price.positionen && <Card className="rounded-2xl shadow-none">
              <CardHeader><CardTitle>Preisübersicht (B2B)</CardTitle><CardDescription>{PRICING_NOTICE_B2B}</CardDescription></CardHeader>
              <CardContent className="space-y-2">
                {price.positionen.map((position, index) => <div key={`${position.pos}-${index}`} className="flex justify-between gap-3 text-sm"><span>{position.pos}</span><span className="shrink-0">{formatEur(position.summe)} netto</span></div>)}
                <dl className="space-y-1 border-t pt-2 text-sm">
                  <div className="flex justify-between gap-2"><dt>Gesamt netto</dt><dd>{summary.nettoLabel}</dd></div>
                  <div className="flex justify-between gap-2 text-muted-foreground"><dt>zzgl. 19 % MwSt.</dt><dd>{summary.mwstLabel}</dd></div>
                  {price.gesamt_brutto != null && <div className="flex justify-between gap-2 font-bold"><dt>{separatePayableAmount ? "Gesamtbetrag laut Angebot" : "Gesamtbetrag inkl. MwSt."}</dt><dd>{summary.bruttoLabel}</dd></div>}
                </dl>
              </CardContent>
            </Card>}
          </div>

          <aside className="grid min-w-0 content-start gap-4" aria-label="Armband, Rechnung und Angebotsdetails">
            {config.produkt === "armband" && <OfferWristbandPreview
              logoUrl={logoPrint && artwork.logoId ? `${api}/artwork?v=${artwork.logoId}` : null}
              showDesign={config.showDesign}
              orderLabel={logoPrint ? artwork.logoId ? "Mit deinem Logo" : "Logo steht noch aus" : config.druck ? "Mit Druck" : "Ohne Logodruck"}
            />}
            {config.produkt === "textilband" && (
              <section aria-labelledby="textilband-preview-heading" className="overflow-hidden rounded-2xl border bg-[#17142a] text-white">
                <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3">
                  <h2 id="textilband-preview-heading" className="font-bold">Dein LED-Textilarmband</h2>
                  <span className="text-xs text-[#ded8f2]">Produktfoto</span>
                </div>
                <Image
                  src={getWristbandMockupUrl(config.produkt)}
                  alt="Weißes LED-Modul mit Textilarmband"
                  width={1024}
                  height={576}
                  sizes="(min-width: 1280px) 460px, (min-width: 768px) 39vw, 100vw"
                  className="block h-auto w-full"
                />
              </section>
            )}
            {invoiceVisible && <Card id="rechnung-zahlung" className="scroll-mt-4 gap-3 rounded-2xl py-4 shadow-none">
              <CardHeader className="px-4"><CardTitle>Rechnung &amp; Zahlung</CardTitle></CardHeader>
              <CardContent className="space-y-3 px-4 text-sm">
                <dl className="divide-y">
                  {invoice?.number && <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">Rechnung</dt><dd>{invoice.number}</dd></div>}
                  {payableGross !== null && invoiceGrossCents !== payableGrossCents && <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">{acceptedAmount !== null ? "Vereinbarter Gesamtbetrag" : "Gesamtbetrag laut Angebot"}</dt><dd className="text-right"><strong>{formatEur(payableGross)}</strong><span className="block text-xs text-muted-foreground">inkl. MwSt.</span></dd></div>}
                  {invoiceGrossCents !== null && <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">Rechnungsbetrag</dt><dd className="text-right"><strong>{formatEur(invoiceGrossCents / 100)}</strong><span className="block text-xs text-muted-foreground">inkl. MwSt.</span></dd></div>}
                  <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">{paidInFull ? "Zahlung eingegangen" : paymentDeadline ? paymentDeadlineLabel : "Zahlungsstatus"}</dt><dd>{paidInFull ? received ? formatDate(received) : "Bestätigt" : paymentDeadline || "Offen"}</dd></div>
                </dl>
                {payOnline && stripeFee && <dl className="space-y-1 rounded-lg border p-3 text-xs">
                  <div className="flex justify-between gap-2"><dt>Stripe-Aufschlag inkl. MwSt.</dt><dd>{formatEur((stripeAmountCents - stripeFee.baseGrossCents) / 100)}</dd></div>
                  <div className="flex justify-between gap-2 font-semibold"><dt>Online-Zahlungsbetrag inkl. MwSt.</dt><dd>{formatEur(stripeAmountCents / 100)}</dd></div>
                </dl>}
                <div className="flex flex-wrap gap-2">
                  {invoice && <Button asChild variant="outline" size="sm"><a href={invoiceHref}><Download className="size-4" /> Rechnung herunterladen</a></Button>}
                  {payOnline && <Button asChild size="sm"><a href={`/angebot/${token}/bezahlen`} referrerPolicy="no-referrer"><CreditCard className="size-4" /> {formatEur(stripeAmountCents / 100)} online bezahlen</a></Button>}
                </div>
                {!invoice && <p className="text-xs text-muted-foreground">Deine Rechnung erscheint hier, sobald sie bereitsteht.</p>}
                {invoice && !paidInFull && quote.offer_payment_mode === "manual" && <p className="text-xs text-muted-foreground">Die Zahlungsinformationen stehen auf deiner Rechnung.</p>}
                {status === "payment_pending" && quote.offer_payment_mode === "stripe" && !stripeConfigured && <p className="text-xs text-muted-foreground">Die Online-Zahlung ist derzeit nicht verfügbar.</p>}
              </CardContent>
            </Card>}
            <Card className="gap-3 rounded-2xl py-4 shadow-none">
              <CardHeader className="px-4"><CardTitle>Deine Konfiguration</CardTitle></CardHeader>
              <CardContent className="space-y-3 px-4 text-sm">
                <dl className="divide-y">
                  <div className="flex flex-wrap justify-between gap-x-2 py-2"><dt className="text-muted-foreground">Produkt</dt><dd>{product} · {config.modus === "miete" ? "Miete" : "Kauf"}</dd></div>
                  <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">Menge</dt><dd>{new Intl.NumberFormat("de-DE").format(config.menge)}</dd></div>
                  {config.modus === "miete" && config.von && <div className="flex flex-wrap justify-between gap-2 py-2"><dt className="text-muted-foreground">Zeitraum</dt><dd>{formatDate(config.von)} – {formatDate(config.bis || config.von)}</dd></div>}
                  {address && <div className="py-2"><dt className="text-muted-foreground">Firmenadresse</dt><dd className="break-words">{address}</dd></div>}
                  {config.technikerAdresse && <div className="py-2"><dt className="text-muted-foreground">Veranstaltungsort</dt><dd className="break-words">{config.technikerAdresse}</dd></div>}
                </dl>
                <div className="flex flex-wrap gap-2">
                  {hasOfferPdf && <Button asChild variant="outline" size="sm"><a href={`${api}/offer-pdf`} target="_blank" rel="noreferrer"><FileText className="size-4" /> Angebot als PDF</a></Button>}
                  {canEdit && status !== "expired" && !quote.archived_at && <Button asChild variant="outline" size="sm"><Link href={`/konfigurator?edit=${token}`}><Pencil className="size-4" /> Anfrage ändern</Link></Button>}
                </div>
              </CardContent>
            </Card>
            {versions.length > 0 && <Card className="rounded-2xl shadow-none"><CardHeader><CardTitle>Änderungsverlauf</CardTitle></CardHeader><CardContent><QuoteVersionTimeline versions={versions} publicToken={token} /></CardContent></Card>}
          </aside>
        </div>

        <div className="mt-4"><TrustpilotReviewCollector /></div>
      </main>
    </div>
  )
}
