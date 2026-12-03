"use client"

import { useId, useRef, useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { FileText, Info, Loader2, TriangleAlert } from "lucide-react"
import { OfferPreparationProgress } from "@/components/admin/offer-preparation-progress"
import { EmailOfferDispatchReview } from "@/components/admin/email-offer-dispatch-review"
import { OfferReviewCard, OfferReviewPdfActions } from "@/components/admin/offer-review-card"
import { EmailRecipientPreview, QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { stripBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import { QuoteEmailEditor } from "@/components/admin/quote-email-editor"
import { EmailOfferDraftDialog } from "@/components/admin/email-offer-draft-dialog"
import { useEmailOfferReviewStatus } from "@/components/admin/email-offer-review-status"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/hooks/use-toast"
import { getBillingPostalCodeRules, resolveBillingCountry } from "@/lib/konfigurator/billing-country"
import { equalSplitToMenge, groupSizeRules, gruppenVerteilungGueltig, maxGruppenAnzahl } from "@/lib/konfigurator/gruppen-config"
import { applyLieferpaket, firstAllowedLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, LIEFERPAKET_OPTIONS, workdaysUntilEvent, type Lieferpaket } from "@/lib/konfigurator/lieferpaket"
import {
  getDeliveryCountryShipping, getDruckArtOptions, getProbedruckOptions, LIEFERLAND_OPTIONS, MAX_MENGE, MENGE_STEP, MIN_MENGE,
  PRODUCT_OPTIONS, STATION_OPTIONS, SZENARIO_OPTIONS, TECHNIKER_STEUERPULT_OPTIONS,
  TEXTILBAND_MAX_GRUPPEN, VARIANTE_OPTIONS, type DruckArt, type ProbedruckOption,
} from "@/lib/konfigurator/product-info"
import { configForEmailOfferMode, type AcceptedEmailOfferData, type EmailOfferMode } from "@/lib/konfigurator/email-offer-draft"
import type { EmailOfferPdfAction, ManualOfferAction, ManualOfferResult } from "@/lib/konfigurator/manual-offer"
import type { EmailOfferFields } from "@/lib/konfigurator/email-offer-intake"
import { submitOffer } from "@/lib/konfigurator/staff-offer-request"
import type { OfferPaymentMode, QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { formatEur, rechnePreis } from "@/lib/pricing/preis-engine"
import {
  DEFAULT_STRIPE_FEE_RATE_BPS, isStripeFeeRateBps, priceWithOfferPayment, STRIPE_FEE_RATE_OPTIONS, type StripeFeeRateBps,
} from "@/lib/konfigurator/stripe-offer-fee"

const products = PRODUCT_OPTIONS.filter((product) => product.available)
const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid min-w-0 content-start gap-1.5 text-sm font-medium">{label}{children}</label>
}

function Options({ options }: { options: ReadonlyArray<{ value: string; label: string }> }) {
  return <>{options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</>
}

const reviewActionLabels: Record<ManualOfferAction, string> = {
  prepare: "Angebotsentwurf fertigstellen",
  preview: "Mailvorschau öffnen",
  send: "Angebot per E-Mail senden",
  reject: "Entwurf ablehnen",
  reimport: "Aus sevdesk neu importieren",
  sync: "sevdesk-Versandstatus aktualisieren",
}

export function ManualOfferReview({ quoteId, status, orderNumber, sevdeskOrderId, title, canReject, canManagePdf = false, emailDispatch }: {
  quoteId: number
  status: NonNullable<QuoteRequest["manual_offer_delivery"]>
  orderNumber: string | null
  sevdeskOrderId?: string | null
  title: ReactNode
  canReject: boolean
  canManagePdf?: boolean
  emailDispatch?: Omit<ComponentProps<typeof EmailOfferDispatchReview>, "disabled" | "otherPdfAction" | "onPdfAction" | "children">
}) {
  const router = useRouter()
  const [refreshing, startRefresh] = useTransition()
  const [queued, setQueued] = useState(false)
  const [pendingAction, setPendingAction] = useState<ManualOfferAction | null>(null)
  const [pdfRequest, setPdfRequest] = useState<{ action: EmailOfferPdfAction; quoteId: number } | null>(null)
  const [pdfRevision, setPdfRevision] = useState(0)
  const [reviewed, setReviewed] = useState(false)
  const [preview, setPreview] = useState<ManualOfferResult["preview"]>()
  const [error, setError] = useState("")
  const pending = pendingAction !== null || pdfRequest !== null || refreshing
  const draftReady = status === "draft_ready"
  const hasPdf = emailDispatch?.offer.has_pdf ?? draftReady
  const action = ({
    pending: "prepare",
    draft_ready: "preview",
    draft_rejected: "reimport",
    email_sent: "sync",
  } as const)[status]
  const description = {
    pending: canManagePdf ? null : "Der sevdesk-Entwurf oder das PDF steht noch aus.",
    draft_ready: null,
    draft_rejected: orderNumber
      ? `Überarbeite Angebot ${orderNumber} in sevdesk und importiere es anschließend erneut.`
      : "Überarbeite das verknüpfte Angebot in sevdesk und importiere es anschließend erneut.",
    email_sent: "Die Kundenmail wurde versendet. Der Versandstatus in sevdesk steht noch aus.",
  }[status]
  const pdfHref = `/api/admin/quotes/${quoteId}/offer-pdf`

  async function submit(nextAction: ManualOfferAction) {
    if (pending) return
    setPendingAction(nextAction)
    setError("")
    try {
      const result = await submitOffer({ action: nextAction, quoteId, reviewed, previewId: preview?.id,
        message: nextAction === "send" && preview ? { subject: preview.subject, body: preview.body } : undefined,
      }, undefined, () => setQueued(true))
      if (!result.success) {
        setError(result.error || "Die Verarbeitung ist fehlgeschlagen.")
        if (nextAction === "send") setPreview(undefined)
        if (nextAction !== "preview") startRefresh(() => router.refresh())
        return
      }
      if (nextAction === "preview") {
        if (result.preview) {
          const preview = result.preview
          setPreview(preview.editable === false ? preview : { ...preview, body: stripBraceledEmailFooter(preview.body) })
        }
        else setError("Die Mailvorschau konnte nicht geladen werden.")
        return
      }
      setReviewed(false)
      setPreview(undefined)
      toast({ title: {
        prepare: "Angebotsentwurf erstellt",
        reject: "Angebotsentwurf intern abgelehnt",
        reimport: "Angebot aus sevdesk importiert",
        send: "Angebot versendet",
        sync: "sevdesk-Status aktualisiert",
      }[nextAction] })
      startRefresh(() => router.refresh())
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
    } finally {
      setQueued(false)
      setPendingAction(null)
    }
  }

  async function submitPdf(action: EmailOfferPdfAction, targetQuoteId: number, expectedOrderId?: string) {
    if (pending) return
    setPdfRequest({ action, quoteId: targetQuoteId })
    setError("")
    try {
      const result = await submitOffer({ action, quoteId: targetQuoteId, expectedOrderId }, undefined, () => setQueued(true))
      if (!result.success) {
        setError(result.error || "Die PDF-Aktion ist fehlgeschlagen.")
        return
      }
      setReviewed(false)
      setPreview(undefined)
      setPdfRevision((revision) => revision + 1)
      toast({ title: {
        delete_pdf: "PDF aus dem Angebot gelöscht",
        refresh_pdf: "PDF aus sevdesk abgerufen",
        recreate_offer: "Neuer sevDesk-Entwurf erstellt",
      }[action] })
      startRefresh(() => router.refresh())
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
      setReviewed(false)
      setPreview(undefined)
      setPdfRevision((revision) => revision + 1)
      startRefresh(() => router.refresh())
    } finally {
      setQueued(false)
      setPdfRequest(null)
    }
  }

  const reviewCard = (
    <OfferReviewCard
      caption="Angebot zu diesem Auftrag"
      title={title}
      reference={orderNumber ? `sevdesk-Angebot ${orderNumber}` : `Auftrag #${quoteId}`}
    >
      {description && <p className="text-sm text-muted-foreground" role="status">{description}</p>}
      {(draftReady || canManagePdf) && (
        <OfferReviewPdfActions quoteId={quoteId} hasPdf={hasPdf} canManage={canManagePdf} sevdeskOrderId={sevdeskOrderId} disabled={pending}
          pendingAction={pdfRequest?.quoteId === quoteId ? pdfRequest.action : undefined} onAction={submitPdf} />
      )}
      {draftReady && canReject && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="outline" className="w-fit text-destructive" disabled={pending}>
              {pendingAction === "reject" && <Loader2 className="size-4 animate-spin" />}
              {reviewActionLabels.reject}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Entwurf intern ablehnen?</AlertDialogTitle>
              <AlertDialogDescription>
                Wristlink entfernt das bisherige PDF aus der Freigabe. Der Auftrag bleibt offen und das Angebot bleibt in sevdesk bestehen.
                Nach der Überarbeitung kannst du es aus sevdesk neu importieren. Die Aktion ist rein intern.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Abbrechen</AlertDialogCancel>
              <AlertDialogAction className="bg-destructive bg-none text-white hover:bg-destructive/90" onClick={() => submit("reject")} disabled={pending}>
                {reviewActionLabels.reject}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {!draftReady && !emailDispatch && !canManagePdf && (
        <div className="flex flex-wrap gap-2">
          {status === "draft_rejected" && (
            <Button asChild variant="outline">
              <a href="https://my.sevdesk.de/" target="_blank" rel="noopener noreferrer">sevdesk öffnen</a>
            </Button>
          )}
          <Button type="button" className="h-auto min-h-9 max-w-full whitespace-normal" onClick={() => submit(action)} disabled={pending}>
            {pendingAction === action && <Loader2 className="size-4 animate-spin" />}
            {reviewActionLabels[action]}
          </Button>
        </div>
      )}
    </OfferReviewCard>
  )

  return (
    <Card>
      <CardHeader><CardTitle>Angebotsprüfung</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        {queued && <OfferPreparationProgress message={pdfRequest?.action === "recreate_offer" ? "Angebot wird in sevDesk neu erstellt …"
          : pdfRequest ? "PDF wird aus sevdesk abgerufen …" : undefined} />}
        {emailDispatch ? (
          <EmailOfferDispatchReview key={pdfRevision} {...emailDispatch} disabled={pending} onPdfAction={submitPdf}
            otherPdfAction={pdfRequest?.quoteId === emailDispatch.additionalOffer?.id ? pdfRequest?.action : undefined}>
            {reviewCard}
          </EmailOfferDispatchReview>
        ) : reviewCard}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {draftReady && !emailDispatch && (
          <>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={reviewed} disabled={pending}
                onChange={(event) => {
                  setReviewed(event.target.checked)
                  setPreview(undefined)
                }} />
              <span>Ich habe das Angebots-PDF geprüft.</span>
            </label>
            {!preview && (
              <Button type="button" className="w-fit" onClick={() => submit("preview")} disabled={pending || !reviewed}>
                {pendingAction === "preview" && <Loader2 className="size-4 animate-spin" />}
                {reviewActionLabels.preview}
              </Button>
            )}
          </>
        )}
        {draftReady && reviewed && preview && (
          <section aria-label="Vorschau der Angebotsmail" className="min-w-0 space-y-3">
            <h3 className="text-sm font-semibold">Vorschau der Angebotsmail</h3>
            <EmailRecipientPreview recipients={{ to: preview.recipient, cc: preview.cc }} />
            {preview.editable === false ? <QuoteEmailPreview subject={preview.subject} body={preview.body} /> : (
              <QuoteEmailEditor value={preview} disabled={pending} onChange={(message) => setPreview({ ...preview, ...message })} />
            )}
            <p className="break-words text-sm">
              Anhang: <Link href={pdfHref} target="_blank" rel="noopener" className="text-primary underline">{preview.attachment}</Link>
            </p>
            <Button type="button" onClick={() => submit("send")} disabled={pending || !preview.subject.trim() || !preview.body.trim()}>
              {pendingAction === "send" && <Loader2 className="size-4 animate-spin" />}
              {reviewActionLabels.send}
            </Button>
          </section>
        )}
      </CardContent>
    </Card>
  )
}

export function ManualQuoteForm({ billingCountries, stripeConfigured, configurationError, emailReview }: {
  billingCountries: ReadonlyArray<{ value: string; label: string }>
  stripeConfigured: boolean
  configurationError: string | null
  emailReview?: {
    fingerprint: string
    extracted: EmailOfferFields
    email: string | null
    subject: string
    saved: Omit<AcceptedEmailOfferData, "requestIds"> | null
    availableModes: EmailOfferMode[]
    confirmBlocked: boolean
    reviseModes: EmailOfferMode[]
    offers: ReactNode
    source: ReactNode
    questions: ReactNode
  }
}) {
  const saved = emailReview?.saved
  const reviewStatus = useEmailOfferReviewStatus()
  const confirmBlocked = reviewStatus ? !reviewStatus.closed : emailReview?.confirmBlocked
  const extracted = saved?.config ?? emailReview?.extracted
  const formId = useId()
  const [revision, setRevision] = useState(saved?.revision)
  const [dirty, setDirty] = useState(false)
  const [creating, setCreating] = useState(false)
  const scenario = extracted?.szenario?.trim()
  const scenarioOption = SZENARIO_OPTIONS.find(({ value, label }) => value === scenario || label === scenario)
  const router = useRouter()
  const requestId = useRef<string | null>(null)
  const [queued, setQueued] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<ManualOfferResult | null>(null)
  const [produkt, setProdukt] = useState(emailReview ? (products.some(({ value }) => value === extracted?.produkt) ? extracted?.produkt ?? "" : "") : "armband")
  const [modus, setModus] = useState<EmailOfferMode>(extracted?.modus === "kauf" ? "kauf" : "miete")
  const [variante, setVariante] = useState<string>(extracted?.variante ?? "standard")
  const [menge, setMenge] = useState(emailReview ? String(extracted?.menge ?? "") : "300")
  const [von, setVon] = useState(extracted?.von ?? "")
  const [explicitEnd, setExplicitEnd] = useState(extracted?.eventEndDerived ? "" : extracted?.bis ?? "")
  const [station, setStation] = useState<string>(extracted?.station ?? "keine")
  const [ecoModus, setEcoModus] = useState<string>(extracted?.stationModus ?? emailReview?.extracted.modus ?? "miete")
  const [gruppen, setGruppen] = useState(extracted?.gruppen ?? 1)
  const [fineGroups, setFineGroups] = useState(saved?.config.staffFineGroups === true)
  const [editedGroups, setEditedGroups] = useState<{ layout: string; values: string[] } | null>(null)
  const [druck, setDruck] = useState<"none" | "optional" | DruckArt>(
    saved?.config.druckOptional ? "optional" : extracted?.druck ? extracted.druckArt ?? "logo" : "none",
  )
  const [recipientEmail, setRecipientEmail] = useState(saved?.email ?? emailReview?.email ?? "")
  const [billingCountry, setBillingCountry] = useState(() => resolveBillingCountry(extracted?.kontaktLand, extracted?.kontaktPlz, extracted?.land))
  const [logoSelected, setLogoSelected] = useState(false)
  const [probedruckOption, setProbedruck] = useState<ProbedruckOption>(extracted?.probedruckOption ?? "none")
  const [druckTextilband, setDruckTextilband] = useState(extracted?.druckTextilband ?? false)
  const [paket, setPaket] = useState<Lieferpaket>(extracted?.lieferpaket ?? "regulaer")
  const [flex, setFlex] = useState(extracted?.flexRueckgabe ?? false)
  const [land, setLand] = useState<string>(
    extracted?.land ? (LIEFERLAND_OPTIONS.some(({ value }) => value === extracted.land) ? extracted.land : "") : "DE",
  )
  const [techniker, setTechniker] = useState(saved?.config.techniker ?? false)
  const [technikerTage, setTechnikerTage] = useState(String(saved?.config.technikerTage ?? 1))
  const [technikerKm, setTechnikerKm] = useState(String(saved?.config.technikerKm ?? ""))
  const [technikerSteuerpult, setTechnikerSteuerpult] = useState<"mitbuchen" | "vorhanden">(saved?.config.technikerSteuerpult ?? "vorhanden")
  const [vorprogrammiertZusenden, setVorprogrammiert] = useState(saved?.config.vorprogrammiertZusenden ?? false)
  const [paymentMode, setPaymentMode] = useState<OfferPaymentMode>(saved?.paymentMode ?? "manual")
  const [stripeFeeRateBps, setStripeFeeRateBps] = useState<StripeFeeRateBps>(
    saved?.stripeFeeRateBps ?? (saved?.paymentMode === "stripe" ? DEFAULT_STRIPE_FEE_RATE_BPS : 0),
  )
  const billingPostcodeRules = getBillingPostalCodeRules(billingCountry)
  const amount = Number(menge)
  const pro = station === "pro"
  const textil = produkt === "textilband"
  const print = emailReview || modus === "kauf" ? druck : "none"
  const hasSavedLogo = Boolean(saved?.config.logoId && saved.email === recipientEmail.trim().toLowerCase())
  const logoMissing = Boolean(emailReview) && print === "logo" && !logoSelected && !hasSavedLogo
  const logoWarningId = `${formId}-logo-warning`
  const staffFineGroups = pro && fineGroups
  const { min: groupMin, step: groupStep } = groupSizeRules(staffFineGroups)
  const availableGroups = maxGruppenAnzahl(amount, staffFineGroups)
  const groupLimit = Math.max(1, textil ? Math.min(availableGroups, TEXTILBAND_MAX_GRUPPEN) : availableGroups)
  const groupCount = pro ? Math.max(1, Math.min(gruppen, groupLimit)) : 0
  const groupLayout = `${groupCount}:${amount}:${staffFineGroups}`
  const extractedSizes = extracted?.gruppenGroessen
  const initialGroupSizes = extractedSizes?.length === groupCount && gruppenVerteilungGueltig(extractedSizes, amount, staffFineGroups)
    ? extractedSizes : equalSplitToMenge(Math.min(MAX_MENGE, amount), groupCount, staffFineGroups)
  const groupFields = editedGroups?.layout === groupLayout ? editedGroups.values : initialGroupSizes.map(String)
  const groupSizes = groupFields.map(Number)
  const groupValid = !pro || gruppenVerteilungGueltig(groupSizes, amount, staffFineGroups)
  const daysToEvent = von ? workdaysUntilEvent(von) : null
  const deliveryPackage = isLieferpaketAllowed(paket, daysToEvent) ? paket : (firstAllowedLieferpaket(daysToEvent) ?? paket)
  const shipping = getDeliveryCountryShipping(land, deliveryPackage)
  const flexAvailable = (emailReview || modus === "miete") && isFlexRueckgabeAllowed(daysToEvent, deliveryPackage)
  const config: QuoteConfig = {
    produkt, modus, variante: textil ? "standard" : variante, menge: amount, von,
    bis: explicitEnd || von || undefined,
    eventEndDerived: von && !explicitEnd ? true : undefined,
    station, stationModus: pro ? "miete" : ecoModus, gruppen: groupCount, gruppenGroessen: groupSizes,
    ...(staffFineGroups ? { staffFineGroups: true as const } : {}),
    druck: print === "logo" || print === "vollflaechig",
    druckOptional: print === "optional",
    druckArt: print === "logo" || print === "vollflaechig" ? print : undefined,
    druckTextilband: textil && druckTextilband, probedruckOption: print === "logo" ? probedruckOption : "none",
    land, ...applyLieferpaket(deliveryPackage, flexAvailable && flex),
    techniker: pro && techniker,
    technikerTage: pro && techniker ? Number(technikerTage) : undefined,
    technikerKm: pro && techniker && technikerKm !== "" ? Number(technikerKm) : undefined,
    technikerSteuerpult: pro && techniker ? technikerSteuerpult : undefined,
    vorprogrammiertZusenden: pro && vorprogrammiertZusenden,
  }
  const basePrice = rechnePreis(config)
  const price = basePrice.gueltig ? priceWithOfferPayment(basePrice, paymentMode, stripeFeeRateBps) : basePrice
  const sendReady = !configurationError && Boolean(land) && groupValid && price.gueltig && isLieferpaketAllowed(deliveryPackage, daysToEvent)

  const [prepareBothModes, setPrepareBothModes] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || creating || !groupValid || confirmBlocked || (!emailReview && (!sendReady || failure?.quoteId))) return
    const fields = new FormData(event.currentTarget)
    const field = (name: string) => String(fields.get(name) || "").trim()
    const file = fields.get("logo")
    const submittedStation = field("station") || station
    const data = {
      email: field("email"), notes: field("notes"), paymentMode,
      ...(paymentMode === "stripe" ? { stripeFeeRateBps } : {}),
      config: {
        ...config,
        variante: textil ? "standard" : field("variante") || variante,
        station: submittedStation,
        stationModus: submittedStation === "pro" ? "miete" : ecoModus,
        kontaktName: field("kontaktName"), kontaktFirma: field("kontaktFirma"),
        kontaktTelefon: field("kontaktTelefon") || undefined, kontaktStrasse: field("kontaktStrasse"),
        kontaktPlz: field("kontaktPlz"), kontaktOrt: field("kontaktOrt"), kontaktLand: billingCountry,
        szenario: field("szenario"),
        technikerAdresse: field("technikerAdresse"),
        repeaterBasisstation: submittedStation === "pro" && fields.has("repeater"),
      },
    }
    requestId.current ??= crypto.randomUUID()
    setSubmitting(true)
    setFailure(null)
    try {
      const result = await submitOffer(emailReview ? {
        action: "accept_email_data", emailFingerprint: emailReview.fingerprint, data,
      } : {
        requestId: requestId.current, ...data,
      }, file instanceof File ? file : undefined, () => setQueued(true))
      if (!result.success) {
        setFailure(result)
        return
      }
      const contactInfo = data.config.kontaktTelefon
        ? undefined : "Telefonnummer fehlt. Die Daten sind gespeichert und das Angebot kann geprüft werden."
      if (emailReview && result.revision) {
        setRevision(result.revision)
        setDirty(false)
        toast({ title: "Anfragedaten bestätigt", description: contactInfo })
        const modes = emailReview.availableModes.filter((mode) => prepareBothModes || mode === data.config.modus)
        if (!emailReview.saved && modes.length && !configurationError) {
          const drafts = await submitOffer({
            action: "prepare_email_offers", emailFingerprint: emailReview.fingerprint, revision: result.revision, modes,
          }, undefined, () => setQueued(true))
          if (!drafts.success) setFailure(drafts)
          const first = drafts.results?.find((draft) => draft.success && draft.quoteId)
          if (drafts.success && first?.quoteId) {
            router.push(`/warenverwaltung/auftraege/${first.quoteId}?schritt=angebot`)
            return
          }
        }
        router.refresh()
      } else if (result.quoteId) {
        toast({ title: "Angebotsentwurf erstellt", description: [result.orderNumber, contactInfo].filter(Boolean).join(" · ") || undefined })
        router.push(`/warenverwaltung/auftraege/${result.quoteId}`)
      }
    } catch {
      setFailure({ success: false, error: "Die Verbindung wurde unterbrochen. Bitte erneut versuchen." })
    } finally {
      setQueued(false)
      setSubmitting(false)
    }
  }

  async function createEmailDrafts(modes: EmailOfferMode[], onQueued: () => void) {
    if (!emailReview || !revision || dirty) return "Bitte zuerst die Daten akzeptieren."
    setCreating(true)
    setFailure(null)
    try {
      const result = await submitOffer({
        action: "prepare_email_offers", emailFingerprint: emailReview.fingerprint, revision, modes,
      }, undefined, () => {
        setQueued(true)
        onQueued()
      })
      router.refresh()
      if (!result.success) {
        setFailure(result)
        return result.error || "Ein Angebot konnte nicht erstellt werden."
      }
      toast({ title: modes.some((mode) => emailReview.reviseModes.includes(mode))
        ? "Angebotsentwürfe aktualisiert" : modes.length === 2 ? "Zwei Angebotsentwürfe erstellt" : "Angebotsentwurf erstellt" })
      document.getElementById("anfragen-angebote")?.scrollIntoView({ block: "start" })
      return undefined
    } catch {
      const error = "Die Verbindung wurde unterbrochen. Bitte erneut versuchen."
      setFailure({ success: false, error })
      return error
    } finally {
      setQueued(false)
      setCreating(false)
    }
  }

  const groupNotice = pro && (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
      <span>{staffFineGroups ? "Kleine Gruppen aktiviert (mindestens 3 Bänder je Gruppe)." : "Kleine Gruppen unter 50 Bändern"}</span>
      {staffFineGroups ? (
        <Button type="button" size="sm" variant="outline" disabled={submitting || creating} onClick={() => {
          setFineGroups(false)
          setEditedGroups(null)
          setDirty(true)
        }}>50er-Raster verwenden</Button>
      ) : (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={submitting || creating}><Info /> INFO</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Kleine Gruppen für dieses Angebot freigeben?</AlertDialogTitle>
              <AlertDialogDescription>
                Stimme kleine Gruppen intern ab. Nach der Freigabe kannst du ab 3 Bändern je Gruppe in Einerschritten planen.
                Die Gesamtmenge liegt weiterhin im 50er-Raster.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Beim 50er-Raster bleiben</AlertDialogCancel>
              <AlertDialogAction onClick={() => {
                setFineGroups(true)
                setEditedGroups(null)
                setDirty(true)
              }}>Ja, wissen wir</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
  const fields = (
    <form id={formId} onSubmit={handleSubmit} onChange={emailReview ? () => setDirty(true) : undefined}
      className={emailReview ? "grid min-w-0 gap-5" : "grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,23rem)]"}>
      <fieldset disabled={submitting || creating || Boolean(failure?.quoteId)} className="grid min-w-0 gap-5">
        <Card>
          <CardHeader><CardTitle>Kunde</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Firma"><Input name="kontaktFirma" defaultValue={extracted?.kontaktFirma ?? undefined} required maxLength={200} /></Field>
            <Field label="Ansprechpartner"><Input name="kontaktName" defaultValue={extracted?.kontaktName ?? undefined} required maxLength={200} /></Field>
            <Field label="E-Mail für den Angebotsversand"><Input name="email" value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)} type="email" required maxLength={255} /></Field>
            <Field label="Telefon (optional)"><Input name="kontaktTelefon" defaultValue={extracted?.kontaktTelefon ?? undefined} type="tel" maxLength={50} /></Field>
            <Field label="Straße und Hausnummer"><Input name="kontaktStrasse" defaultValue={extracted?.kontaktStrasse ?? undefined} required maxLength={300} /></Field>
            <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
              <Field label="Firmen-PLZ">
                <Input name="kontaktPlz" defaultValue={extracted?.kontaktPlz ?? undefined}
                  inputMode={billingPostcodeRules.inputMode} pattern={billingPostcodeRules.pattern} maxLength={billingPostcodeRules.maxLength}
                  title={billingPostcodeRules.error} placeholder={billingPostcodeRules.example} required />
              </Field>
              <Field label="Ort"><Input name="kontaktOrt" defaultValue={extracted?.kontaktOrt ?? undefined} required maxLength={200} /></Field>
            </div>
            <Field label="Rechnungsland">
              <select className={selectClass} value={billingCountry} onChange={(event) => setBillingCountry(event.target.value)} required>
                <Options options={billingCountries} />
              </select>
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Veranstaltung und Lieferung</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Veranstaltungsart">
              <select name="szenario" className={selectClass} defaultValue={scenarioOption?.value ?? scenario ?? (emailReview ? "" : "corporate")} required>
                {emailReview && <option value="">Bitte auswählen</option>}
                {scenario && !scenarioOption && <option value={scenario}>{scenario}</option>}
                <Options options={SZENARIO_OPTIONS} />
              </select>
            </Field>
            <Field label="Veranstaltungsadresse"><Input name="technikerAdresse" defaultValue={saved?.config.technikerAdresse ?? emailReview?.extracted.veranstaltungsort ?? undefined} required maxLength={500} /></Field>
            <Field label="Eventbeginn"><Input type="date" required value={von} onChange={(event) => setVon(event.target.value)} /></Field>
            <Field label="Eventende (optional)">
              <Input type="date" value={config.bis ?? ""} min={von || undefined}
                onChange={(event) => setExplicitEnd(event.target.value)} />
            </Field>
            <Field label="Lieferland"><select className={selectClass} value={land} onChange={(event) => setLand(event.target.value)} required>{emailReview && <option value="">Bitte auswählen</option>}<Options options={LIEFERLAND_OPTIONS} /></select></Field>
            <Field label="Lieferpaket">
              <select className={selectClass} value={deliveryPackage} onChange={(event) => setPaket(event.target.value as Lieferpaket)}>
                {LIEFERPAKET_OPTIONS.map((item) => <option key={item.value} value={item.value} disabled={!isLieferpaketAllowed(item.value, daysToEvent)}>{item.label}</option>)}
              </select>
            </Field>
            {shipping && land !== "DE" && <p className="text-sm text-muted-foreground">{shipping.hinweis}</p>}
            {(emailReview || modus === "miete") && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={flexAvailable && flex} disabled={!flexAvailable} onChange={(event) => setFlex(event.target.checked)} /> Flex-Rückgabe
            </label>}
            {!isLieferpaketAllowed(deliveryPackage, daysToEvent) && <p className="text-sm text-destructive sm:col-span-2">Kein Lieferpaket mit ausreichendem Vorlauf verfügbar.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Produkt und Druck</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Produkt"><select className={selectClass} value={produkt} onChange={(event) => setProdukt(event.target.value)} required>{emailReview && <option value="">Bitte auswählen</option>}<Options options={products} /></select></Field>
            <Field label="Miete oder Kauf">
              <select className={selectClass} value={modus} onChange={(event) => setModus(event.target.value as EmailOfferMode)}>
                <option value="miete">Miete</option>
                <option value="kauf">Kauf</option>
              </select>
            </Field>
            <Field label="Menge"><Input type="number" value={menge} onChange={(event) => setMenge(event.target.value)} min={MIN_MENGE} max={MAX_MENGE} step={MENGE_STEP} required /></Field>
            {!textil && <Field label="Variante"><select name="variante" className={selectClass} value={variante} onChange={(event) => setVariante(event.target.value)}><Options options={VARIANTE_OPTIONS} /></select></Field>}
            <fieldset aria-label="LED-Element bedrucken" className="grid gap-3 rounded-md border p-3 sm:col-span-2 sm:grid-cols-2">
              {(emailReview || modus === "kauf") ? (
                <Field label="LED-Element bedrucken">
                  <select className={selectClass} value={druck} onChange={(event) => {
                    setDruck(event.target.value as typeof druck)
                    setLogoSelected(false)
                  }}>
                    <option value="none">Kein Druck</option>
                    {emailReview && <option value="optional">Logo-Druck optional anbieten (3 × 2 cm)</option>}
                    <Options options={getDruckArtOptions(produkt)} />
                  </select>
                  {emailReview && druck !== "none" && <span className="text-xs font-normal text-muted-foreground">
                    {druck === "optional" ? "Optionale Position für Kauf und Miete" : "Fester LED-Druck für das Kaufangebot"}
                  </span>}
                </Field>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm font-medium">LED-Element bedrucken</p>
                  <p className="text-xs text-muted-foreground">Für Kaufangebote verfügbar.</p>
                </div>
              )}
              {print === "logo" && <>
                <Field label="Probedruck"><select className={selectClass} value={probedruckOption} onChange={(event) => setProbedruck(event.target.value as ProbedruckOption)}><Options options={getProbedruckOptions(produkt)} /></select></Field>
                <Field label="Logo (PNG, max. 2 MB)">
                  <Input type="file" accept="image/png" name="logo" required={!emailReview}
                    aria-describedby={logoMissing ? logoWarningId : undefined}
                    onChange={(event) => setLogoSelected(Boolean(event.target.files?.[0]?.size))} />
                  {hasSavedLogo && <span className="text-xs font-normal text-muted-foreground">Logo bereits hinterlegt</span>}
                </Field>
              </>}
            </fieldset>
            {textil && <label className="flex items-start gap-2 rounded-md border p-3 text-sm sm:col-span-2">
              <input className="mt-1" type="checkbox" checked={druckTextilband} onChange={(event) => setDruckTextilband(event.target.checked)} />
              <span className="grid gap-1">
                <span className="font-medium">Textilband bedrucken</span>
                <span className="text-xs text-muted-foreground">Für Kauf und Miete verfügbar.</span>
              </span>
            </label>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Steuerung und Technik</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Basis-Station"><select name="station" className={selectClass} value={station} onChange={(event) => setStation(event.target.value)}><Options options={STATION_OPTIONS} /></select></Field>
            {station === "eco" && <Field label="ECO Handcontroller"><select className={selectClass} value={ecoModus} onChange={(event) => setEcoModus(event.target.value)}><option value="miete">Miete</option><option value="kauf">Kauf</option></select></Field>}
            {pro && <>
              <Field label="Anzahl Gruppen"><Input type="number" min={1} max={groupLimit} value={groupCount} onChange={(event) => setGruppen(event.target.valueAsNumber || 1)} required /></Field>
              <div className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-4">
                {groupFields.map((value, index) => (
                  <Field key={index} label={`Gruppe ${index + 1}`}>
                    <Input type="number" min={groupMin} max={MAX_MENGE} step={groupStep} value={value} required
                      onChange={(event) => {
                        const values = [...groupFields]
                        values[index] = event.target.value
                        setEditedGroups({ layout: groupLayout, values })
                      }} />
                  </Field>
                ))}
                {!groupValid && <p className="col-span-full text-sm text-destructive" role="status">
                  Verteile insgesamt {amount} Bänder. Je Gruppe mindestens {groupMin} Bänder in {groupStep === 1 ? "Einerschritten" : "50er-Schritten"}.
                </p>}
              </div>
              {!emailReview && <div className="sm:col-span-2">{groupNotice}</div>}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={vorprogrammiertZusenden} onChange={(event) => setVorprogrammiert(event.target.checked)} /> Szenen vorprogrammieren</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="repeater" defaultChecked={saved?.config.repeaterBasisstation} /> Repeater-Basisstation</label>
              <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={techniker} onChange={(event) => setTechniker(event.target.checked)} /> Techniker vor Ort buchen</label>
              {techniker && <>
                <Field label="Einsatztage"><Input type="number" min={1} required value={technikerTage} onChange={(event) => setTechnikerTage(event.target.value)} /></Field>
                <Field label="Einfache Fahrtstrecke (km)"><Input type="number" min={0} required value={technikerKm} onChange={(event) => setTechnikerKm(event.target.value)} /></Field>
                <Field label="Licht-Steuerpult"><select className={selectClass} value={technikerSteuerpult} onChange={(event) => setTechnikerSteuerpult(event.target.value as typeof technikerSteuerpult)}><Options options={TECHNIKER_STEUERPULT_OPTIONS} /></select></Field>
              </>}
            </>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Interne Notizen</CardTitle></CardHeader>
          <CardContent><Textarea aria-label="Interne Notizen" name="notes" defaultValue={saved?.notes ?? (emailReview ? `Weitergeleitete Anfrage · ${emailReview.subject || "E-Mail ohne Betreff"}` : undefined)} maxLength={5000} rows={3} /></CardContent>
        </Card>
      </fieldset>

      <aside className={emailReview ? "min-w-0" : "min-w-0 lg:sticky lg:top-6"}>
        <Card>
          <CardHeader><CardTitle>{emailReview ? "Zahlung" : "Angebotsentwurf"}</CardTitle></CardHeader>
          <CardContent className="grid gap-4">
            {!emailReview && (price.gueltig ? (
              <div className="grid gap-2 text-sm">
                {price.positionen.map((position) => (
                  <div key={position.pos} className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{position.pos}</span>
                    <span className="shrink-0 tabular-nums">{formatEur(position.summe)}</span>
                  </div>
                ))}
                <div className="flex justify-between gap-4 border-t pt-2 font-medium"><span>Gesamt netto</span><span>{formatEur(price.gesamt_netto)}</span></div>
                <div className="flex justify-between gap-4 font-medium"><span>Gesamt brutto</span><span>{formatEur(price.gesamt_brutto)}</span></div>
              </div>
            ) : <p className="text-sm text-destructive">{price.fehler.join(" · ")}</p>)}
            <Field label="Zahlungsart im Angebot">
              <select className={selectClass} value={paymentMode} disabled={submitting || creating || Boolean(failure?.quoteId)} onChange={(event) => setPaymentMode(event.target.value as OfferPaymentMode)}>
                {stripeConfigured && <option value="stripe">Stripe</option>}
                <option value="manual">Rechnung / Überweisung</option>
              </select>
            </Field>
            {paymentMode === "stripe" && <>
              <Field label="Stripe-Zuschlag auf den Nettobetrag">
                <select className={selectClass} value={stripeFeeRateBps} disabled={submitting || creating || Boolean(failure?.quoteId)} onChange={(event) => {
                  const value = Number(event.target.value)
                  if (isStripeFeeRateBps(value)) setStripeFeeRateBps(value)
                }}>
                  {STRIPE_FEE_RATE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <p className="text-sm text-muted-foreground">Der Stripe-Zahlungslink steht nach der Annahme bereit.</p>
            </>}
            {!emailReview && <p className="text-sm text-muted-foreground">Versand nach Prüfung und Freigabe.</p>}
            {!emailReview && <>
              {configurationError && <Alert variant="destructive"><AlertDescription>{configurationError}</AlertDescription></Alert>}
              {queued && <OfferPreparationProgress />}
              {failure && <Alert variant="destructive"><AlertDescription>{failure.error || "Die Verarbeitung ist fehlgeschlagen."}</AlertDescription></Alert>}
              {failure?.quoteId ? (
                <Button asChild><Link href={`/warenverwaltung/auftraege/${failure.quoteId}`}>Auftrag öffnen und fortsetzen</Link></Button>
              ) : (
                <Button type="submit" disabled={submitting || !sendReady}>
                  {submitting ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />}
                  {submitting ? "Angebotsentwurf wird vorbereitet …" : "Angebotsentwurf erstellen"}
                </Button>
              )}
            </>}
          </CardContent>
        </Card>
      </aside>
    </form>
  )
  if (!emailReview) return fields

  const options = emailReview.availableModes.map((mode) => {
    const offerPrice = rechnePreis(configForEmailOfferMode(config, mode))
    return offerPrice.gueltig ? { mode, total: priceWithOfferPayment(offerPrice, paymentMode, stripeFeeRateBps).gesamt_netto } : { mode, errors: offerPrice.fehler }
  })
  return (
    <div className="space-y-5">
      <Card className="py-4">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" form={formId} variant={revision && !dirty ? "outline" : "default"}
              disabled={submitting || creating || !groupValid || confirmBlocked || Boolean(revision && !dirty)}>
              {submitting && <Loader2 className="size-4 animate-spin" />}
              {emailReview.saved ? "Anfragedaten bestätigen" : "Daten bestätigen und Angebot vorbereiten"}
            </Button>
            {!emailReview.saved && emailReview.availableModes.length === 2 && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={prepareBothModes} disabled={submitting || creating}
                onChange={(event) => setPrepareBothModes(event.target.checked)} />
              Kauf- und Mietangebot vorbereiten
            </label>}
            <EmailOfferDraftDialog disabled={!revision || dirty || submitting || creating || Boolean(configurationError)}
              options={options} reviseModes={emailReview.reviseModes}
              suggestedMode={modus} onCreate={createEmailDrafts} />
            {revision && !dirty && <span className="text-sm text-muted-foreground" role="status">Daten akzeptiert</span>}
            {revision && dirty && <span className="text-sm text-muted-foreground" role="status">Änderungen noch offen</span>}
          </div>
          {confirmBlocked && (
            <Alert>
              <Info />
              <AlertDescription>Bitte klicke zuerst auf „Rückfragen erledigt“. Danach kannst du die Daten bestätigen.</AlertDescription>
            </Alert>
          )}
          {queued && <OfferPreparationProgress />}
          {(failure?.error || configurationError) && (
            <Alert variant="destructive"><AlertDescription>{failure?.error || configurationError}</AlertDescription></Alert>
          )}
          {logoMissing && (
            <Alert id={logoWarningId} className="border-amber-300 bg-amber-50 text-amber-950 [&>svg]:text-current dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              <TriangleAlert />
              <AlertDescription>Die Druckdatei fehlt. Du kannst den Angebotsentwurf erstellen und das Logo später ergänzen.</AlertDescription>
            </Alert>
          )}
          {groupNotice}
          {emailReview.offers}
        </CardContent>
      </Card>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
        <div className="min-w-0 lg:sticky lg:top-4">{emailReview.source}</div>
        <div className="grid min-w-0 gap-5">
          {emailReview.questions}
          <div className="space-y-1">
            <h3 className="text-lg font-semibold">Erkannte Daten</h3>
            {saved && <p className="text-sm text-muted-foreground">Nach einer Datenänderung kannst du Entwurfs-PDFs aktualisieren.</p>}
          </div>
          {fields}
        </div>
      </div>
    </div>
  )
}
