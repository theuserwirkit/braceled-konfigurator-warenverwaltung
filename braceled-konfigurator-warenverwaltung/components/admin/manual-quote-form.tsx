"use client"

import { useId, useRef, useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { FileText, Loader2, TriangleAlert } from "lucide-react"
import { OfferPreparationProgress } from "@/components/admin/offer-preparation-progress"
import { EmailOfferDispatchReview } from "@/components/admin/email-offer-dispatch-review"
import { OfferReviewCard, OfferReviewPdfActions } from "@/components/admin/offer-review-card"
import { QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { QuoteEmailEditor } from "@/components/admin/quote-email-editor"
import { EmailOfferDraftDialog } from "@/components/admin/email-offer-draft-dialog"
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
import { equalSplitToMenge, gruppenVerteilungGueltig, maxGruppenAnzahl } from "@/lib/konfigurator/gruppen-config"
import { applyLieferpaket, firstAllowedLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, LIEFERPAKET_OPTIONS, workdaysUntilEvent, type Lieferpaket } from "@/lib/konfigurator/lieferpaket"
import {
  getDruckArtOptions, getProbedruckOptions, LIEFERLAND_OPTIONS, MAX_MENGE, MENGE_STEP, MIN_MENGE,
  PRODUCT_OPTIONS, STATION_OPTIONS, SZENARIO_OPTIONS, TECHNIKER_STEUERPULT_OPTIONS,
  TEXTILBAND_MAX_GRUPPEN, VARIANTE_OPTIONS, type DruckArt, type ProbedruckOption,
} from "@/lib/konfigurator/product-info"
import { configForEmailOfferMode, type AcceptedEmailOfferData, type EmailOfferMode } from "@/lib/konfigurator/email-offer-draft"
import type { EmailOfferPdfAction, ManualOfferAction, ManualOfferResult } from "@/lib/konfigurator/manual-offer"
import type { EmailOfferFields } from "@/lib/konfigurator/email-offer-intake"
import { submitOffer } from "@/lib/konfigurator/staff-offer-request"
import type { OfferPaymentMode, QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { formatEur, rechnePreis } from "@/lib/pricing/preis-engine"
import { priceWithOfferPayment } from "@/lib/konfigurator/stripe-offer-fee"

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

export function ManualOfferReview({ quoteId, status, orderNumber, title, canReject, canManagePdf = false, emailDispatch }: {
  quoteId: number
  status: NonNullable<QuoteRequest["manual_offer_delivery"]>
  orderNumber: string | null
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
        if (result.preview) setPreview(result.preview)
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

  async function submitPdf(action: EmailOfferPdfAction, targetQuoteId: number) {
    if (pending) return
    setPdfRequest({ action, quoteId: targetQuoteId })
    setError("")
    try {
      const result = await submitOffer({ action, quoteId: targetQuoteId }, undefined, () => setQueued(true))
      if (!result.success) {
        setError(result.error || "Die PDF-Aktion ist fehlgeschlagen.")
        return
      }
      setReviewed(false)
      setPreview(undefined)
      setPdfRevision((revision) => revision + 1)
      toast({ title: action === "delete_pdf" ? "PDF aus dem Angebot gelöscht" : "PDF aus sevdesk abgerufen" })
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
        <OfferReviewPdfActions quoteId={quoteId} hasPdf={hasPdf} canManage={canManagePdf} disabled={pending}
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
        {queued && <OfferPreparationProgress message={pdfRequest ? "PDF wird aus sevdesk abgerufen …" : undefined} />}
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
            <p className="break-words text-sm">An: <strong>{preview.recipient}</strong></p>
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

export function ManualQuoteForm({ stripeConfigured, configurationError, emailReview }: {
  stripeConfigured: boolean
  configurationError: string | null
  emailReview?: {
    fingerprint: string
    extracted: EmailOfferFields
    email: string | null
    subject: string
    saved: Omit<AcceptedEmailOfferData, "requestIds"> | null
    availableModes: EmailOfferMode[]
    reviseModes: EmailOfferMode[]
    offers: ReactNode
    source: ReactNode
    questions: ReactNode
  }
}) {
  const saved = emailReview?.saved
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
  const [modus, setModus] = useState<string>(emailReview?.extracted.modus ?? "miete")
  const [variante, setVariante] = useState<string>(extracted?.variante ?? "standard")
  const [menge, setMenge] = useState(emailReview ? String(extracted?.menge ?? "") : "300")
  const [von, setVon] = useState(extracted?.von ?? "")
  const [station, setStation] = useState<string>(extracted?.station ?? "keine")
  const [ecoModus, setEcoModus] = useState<string>(extracted?.stationModus ?? emailReview?.extracted.modus ?? "miete")
  const [gruppen, setGruppen] = useState(extracted?.gruppen ?? 1)
  const [druck, setDruck] = useState<"none" | "optional" | DruckArt>(
    saved?.config.druckOptional ? "optional" : extracted?.druck ? extracted.druckArt ?? "logo" : "none",
  )
  const [recipientEmail, setRecipientEmail] = useState(saved?.email ?? emailReview?.email ?? "")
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
  const amount = Number(menge)
  const pro = station === "pro"
  const textil = produkt === "textilband"
  const print = emailReview || modus === "kauf" ? druck : "none"
  const hasSavedLogo = Boolean(saved?.config.logoId && saved.email === recipientEmail.trim().toLowerCase())
  const logoMissing = Boolean(emailReview) && print === "logo" && !logoSelected && !hasSavedLogo
  const logoWarningId = `${formId}-logo-warning`
  const groupLimit = Math.max(1, Math.min(maxGruppenAnzahl(amount), textil ? TEXTILBAND_MAX_GRUPPEN : 20))
  const groupCount = pro ? Math.max(1, Math.min(gruppen, groupLimit)) : 0
  const extractedSizes = extracted?.gruppenGroessen
  const groupSizes = extractedSizes?.length === groupCount && gruppenVerteilungGueltig(extractedSizes, amount)
    ? extractedSizes : equalSplitToMenge(Math.min(MAX_MENGE, amount), groupCount)
  const daysToEvent = von ? workdaysUntilEvent(von) : null
  const deliveryPackage = isLieferpaketAllowed(paket, daysToEvent) ? paket : (firstAllowedLieferpaket(daysToEvent) ?? paket)
  const flexAvailable = (emailReview || modus === "miete") && isFlexRueckgabeAllowed(daysToEvent, deliveryPackage)
  const config: QuoteConfig = {
    produkt, modus, variante: textil ? "standard" : variante, menge: amount, von,
    station, stationModus: pro ? "miete" : ecoModus, gruppen: groupCount,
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
  const price = basePrice.gueltig ? priceWithOfferPayment(basePrice, paymentMode) : basePrice
  const sendReady = !configurationError && Boolean(land) && price.gueltig && isLieferpaketAllowed(deliveryPackage, daysToEvent)

  const [prepareBothModes, setPrepareBothModes] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || creating || (!emailReview && (!sendReady || failure?.quoteId))) return
    const fields = new FormData(event.currentTarget)
    const field = (name: string) => String(fields.get(name) || "").trim()
    const file = fields.get("logo")
    const submittedStation = field("station") || station
    const submittedSizes = fields.getAll("gruppengroesse").map(Number)
    const data = {
      email: field("email"), notes: field("notes"), paymentMode,
      config: {
        ...config,
        variante: textil ? "standard" : field("variante") || variante,
        station: submittedStation,
        stationModus: submittedStation === "pro" ? "miete" : ecoModus,
        gruppen: submittedStation === "pro" ? submittedSizes.length : 0,
        kontaktName: field("kontaktName"), kontaktFirma: field("kontaktFirma"),
        kontaktTelefon: field("kontaktTelefon"), kontaktStrasse: field("kontaktStrasse"),
        kontaktPlz: field("kontaktPlz"), kontaktOrt: field("kontaktOrt"),
        szenario: field("szenario"), bis: field("bis") || undefined,
        technikerAdresse: field("technikerAdresse"),
        gruppenGroessen: submittedSizes,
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
      if (emailReview && result.revision) {
        setRevision(result.revision)
        setDirty(false)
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
        toast({ title: "Anfragedaten bestätigt" })
        router.refresh()
      } else if (result.quoteId) {
        toast({ title: "Angebotsentwurf erstellt", description: result.orderNumber })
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
            <Field label="Telefon"><Input name="kontaktTelefon" defaultValue={extracted?.kontaktTelefon ?? undefined} type="tel" required maxLength={50} /></Field>
            <Field label="Straße und Hausnummer"><Input name="kontaktStrasse" defaultValue={extracted?.kontaktStrasse ?? undefined} required maxLength={300} /></Field>
            <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3">
              <Field label="Firmen-PLZ"><Input name="kontaktPlz" defaultValue={extracted?.kontaktPlz ?? undefined} inputMode="numeric" pattern="[0-9]{5}" maxLength={5} required /></Field>
              <Field label="Ort"><Input name="kontaktOrt" defaultValue={extracted?.kontaktOrt ?? undefined} required maxLength={200} /></Field>
            </div>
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
            <Field label="Eventende (optional)"><Input type="date" name="bis" defaultValue={extracted?.bis ?? undefined} min={von || undefined} /></Field>
            <Field label="Lieferland"><select className={selectClass} value={land} onChange={(event) => setLand(event.target.value)} required>{emailReview && <option value="">Bitte auswählen</option>}<Options options={LIEFERLAND_OPTIONS} /></select></Field>
            <Field label="Lieferpaket">
              <select className={selectClass} value={deliveryPackage} onChange={(event) => setPaket(event.target.value as Lieferpaket)}>
                {LIEFERPAKET_OPTIONS.map((item) => <option key={item.value} value={item.value} disabled={!isLieferpaketAllowed(item.value, daysToEvent)}>{item.label}</option>)}
              </select>
            </Field>
            {land !== "DE" && <p className="text-sm text-muted-foreground">Versandkosten für dieses Lieferland nach Absprache.</p>}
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
            {!emailReview && <Field label="Miete oder Kauf"><select className={selectClass} value={modus} onChange={(event) => setModus(event.target.value)}><option value="miete">Miete</option><option value="kauf">Kauf</option></select></Field>}
            <Field label="Menge"><Input type="number" value={menge} onChange={(event) => setMenge(event.target.value)} min={MIN_MENGE} max={MAX_MENGE} step={MENGE_STEP} required /></Field>
            {!textil && <Field label="Variante"><select name="variante" className={selectClass} value={variante} onChange={(event) => setVariante(event.target.value)}><Options options={VARIANTE_OPTIONS} /></select></Field>}
            {(emailReview || modus === "kauf") && <Field label={emailReview ? "Druck (Kaufangebot)" : "Druck"}>
              <select className={selectClass} value={druck} onChange={(event) => {
                setDruck(event.target.value as typeof druck)
                setLogoSelected(false)
              }}>
                <option value="none">Kein Druck</option>
                {emailReview && <option value="optional">Logo-Druck optional anbieten (3 × 2 cm)</option>}
                <Options options={getDruckArtOptions(produkt)} />
              </select>
            </Field>}
            {textil && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={druckTextilband} onChange={(event) => setDruckTextilband(event.target.checked)} /> Textilband bedrucken</label>}
            {print === "logo" && <>
              <Field label="Probedruck"><select className={selectClass} value={probedruckOption} onChange={(event) => setProbedruck(event.target.value as ProbedruckOption)}><Options options={getProbedruckOptions(produkt)} /></select></Field>
              <Field label="Logo (PNG, max. 2 MB)">
                <Input type="file" accept="image/png" name="logo" required={!emailReview}
                  aria-describedby={logoMissing ? logoWarningId : undefined}
                  onChange={(event) => setLogoSelected(Boolean(event.target.files?.[0]?.size))} />
                {hasSavedLogo && <span className="text-xs font-normal text-muted-foreground">Logo bereits hinterlegt</span>}
              </Field>
            </>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Steuerung und Technik</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Basis-Station"><select name="station" className={selectClass} value={station} onChange={(event) => setStation(event.target.value)}><Options options={STATION_OPTIONS} /></select></Field>
            {station === "eco" && <Field label="ECO Handcontroller"><select className={selectClass} value={ecoModus} onChange={(event) => setEcoModus(event.target.value)}><option value="miete">Miete</option><option value="kauf">Kauf</option></select></Field>}
            {pro && <>
              <Field label="Anzahl Gruppen"><Input type="number" min={1} max={groupLimit} value={groupCount} onChange={(event) => setGruppen(event.target.valueAsNumber || 1)} required /></Field>
              <div key={`${groupCount}-${amount}`} className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-4">
                {groupSizes.map((size, index) => (
                  <Field key={index} label={`Gruppe ${index + 1}`}><Input type="number" name="gruppengroesse" min={50} max={MAX_MENGE} step={50} defaultValue={size} required /></Field>
                ))}
              </div>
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
              <select className={selectClass} value={paymentMode} disabled={submitting || Boolean(failure?.quoteId)} onChange={(event) => setPaymentMode(event.target.value as OfferPaymentMode)}>
                {stripeConfigured && <option value="stripe">Stripe (1,5 % Zahlungsabwicklung)</option>}
                <option value="manual">Rechnung / Überweisung</option>
              </select>
            </Field>
            {paymentMode === "stripe" && <p className="text-sm text-muted-foreground">1,5 % Zahlungsabwicklung auf den Nettobetrag. Der Zahlungslink steht nach der Annahme bereit.</p>}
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
    return offerPrice.gueltig ? { mode, total: priceWithOfferPayment(offerPrice, paymentMode).gesamt_netto } : { mode, errors: offerPrice.fehler }
  })
  return (
    <div className="space-y-5">
      <Card className="py-4">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" form={formId} variant={revision && !dirty ? "outline" : "default"}
              disabled={submitting || creating || Boolean(revision && !dirty)}>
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
              suggestedMode={emailReview.extracted.modus} onCreate={createEmailDrafts} />
            {revision && !dirty && <span className="text-sm text-muted-foreground" role="status">Daten akzeptiert</span>}
            {revision && dirty && <span className="text-sm text-muted-foreground" role="status">Änderungen noch offen</span>}
          </div>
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
