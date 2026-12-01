"use client"

import { useRef, useState, type FormEvent, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { FileText, Loader2 } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
import type { EmailOfferFields } from "@/lib/konfigurator/email-offer-intake"
import type { OfferPaymentMode, QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import { formatEur, rechnePreis } from "@/lib/pricing/preis-engine"

const products = PRODUCT_OPTIONS.filter((product) => product.available)
const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid min-w-0 content-start gap-1.5 text-sm font-medium">{label}{children}</label>
}

function Options({ options }: { options: ReadonlyArray<{ value: string; label: string }> }) {
  return <>{options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</>
}

type OfferResult = { success: boolean; error?: string; quoteId?: number; orderNumber?: string }

async function submitOffer(payload: object, logo?: File): Promise<OfferResult> {
  const body = new FormData()
  body.set("payload", JSON.stringify(payload))
  if (logo?.size) body.set("logo", logo)
  const response = await fetch("/api/admin/auftraege", {
    method: "POST", body, headers: { "x-braceled-staff": "1" },
  })
  return response.json()
}

export function ManualOfferReview({ quoteId, status, recipient }: {
  quoteId: number
  status: NonNullable<QuoteRequest["manual_offer_delivery"]>
  recipient: string
}) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [error, setError] = useState("")
  const draftReady = status === "draft_ready"
  const action = draftReady ? "send" : status === "email_sent" ? "sync" : "prepare"
  const buttonLabel = {
    prepare: "Angebotsentwurf fertigstellen",
    send: "Angebot freigeben und senden",
    sync: "sevdesk-Versandstatus aktualisieren",
  }[action]
  const description = {
    prepare: "Der sevdesk-Entwurf oder das PDF steht noch aus.",
    send: "Der sevdesk-Entwurf ist bereit zur Prüfung.",
    sync: "Die Kundenmail wurde versendet. Der Versandstatus in sevdesk steht noch aus.",
  }[action]

  async function submit() {
    if (pending || (draftReady && !reviewed)) return
    setPending(true)
    setError("")
    try {
      const result = await submitOffer({ action, quoteId, reviewed })
      if (!result.success) setError(result.error || "Die Verarbeitung ist fehlgeschlagen.")
      else toast({ title: {
        prepare: "Angebotsentwurf erstellt",
        send: "Angebot versendet",
        sync: "sevdesk-Status aktualisiert",
      }[action] })
      router.refresh()
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
    } finally {
      setPending(false)
      setReviewed(false)
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Angebotsprüfung</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground" role="status">{description}</p>
        {draftReady && (
          <>
            <Button asChild variant="outline" className="w-fit">
              <Link href={`/api/admin/quotes/${quoteId}/offer-pdf`} target="_blank" rel="noopener">
                <FileText className="size-4" /> Angebots-PDF öffnen
              </Link>
            </Button>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={reviewed} disabled={pending}
                onChange={(event) => setReviewed(event.target.checked)} />
              <span>Ich habe das PDF geprüft und gebe den Versand an <strong>{recipient}</strong> frei.</span>
            </label>
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="button" className="w-fit" onClick={submit} disabled={pending || (draftReady && !reviewed)}>
          {pending && <Loader2 className="size-4 animate-spin" />}
          {buttonLabel}
        </Button>
      </CardContent>
    </Card>
  )
}

export function ManualQuoteForm({ stripeConfigured, configurationError, emailPrefill, emailSource }: {
  stripeConfigured: boolean
  configurationError: string | null
  emailSource?: ReactNode
  emailPrefill?: {
    fingerprint: string
    config: EmailOfferFields
    email: string | null
    modus: "kauf" | "miete"
    subject: string
    reasons: string[]
  }
}) {
  const extracted = emailPrefill?.config
  const scenario = extracted?.szenario?.trim()
  const scenarioOption = SZENARIO_OPTIONS.find(({ value, label }) => value === scenario || label === scenario)
  const router = useRouter()
  const requestId = useRef<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState<OfferResult | null>(null)
  const [produkt, setProdukt] = useState(emailPrefill ? (products.some(({ value }) => value === extracted?.produkt) ? extracted?.produkt ?? "" : "") : "armband")
  const [modus, setModus] = useState<string>(emailPrefill?.modus ?? "miete")
  const [variante, setVariante] = useState<string>(extracted?.variante ?? "standard")
  const [menge, setMenge] = useState(emailPrefill ? String(extracted?.menge ?? "") : "300")
  const [von, setVon] = useState(extracted?.von ?? "")
  const [station, setStation] = useState<string>(extracted?.station ?? "keine")
  const [ecoModus, setEcoModus] = useState<string>(extracted?.stationModus ?? emailPrefill?.modus ?? "miete")
  const [gruppen, setGruppen] = useState(extracted?.gruppen ?? 1)
  const [druck, setDruck] = useState<"none" | DruckArt>(extracted?.druck ? extracted.druckArt ?? "none" : "none")
  const [probedruckOption, setProbedruck] = useState<ProbedruckOption>(extracted?.probedruckOption ?? "none")
  const [druckTextilband, setDruckTextilband] = useState(extracted?.druckTextilband ?? false)
  const [paket, setPaket] = useState<Lieferpaket>(extracted?.lieferpaket ?? "regulaer")
  const [flex, setFlex] = useState(extracted?.flexRueckgabe ?? false)
  const [land, setLand] = useState<string>(
    extracted?.land ? (LIEFERLAND_OPTIONS.some(({ value }) => value === extracted.land) ? extracted.land : "") : "DE",
  )
  const [techniker, setTechniker] = useState(false)
  const [technikerTage, setTechnikerTage] = useState("1")
  const [technikerKm, setTechnikerKm] = useState("")
  const [technikerSteuerpult, setTechnikerSteuerpult] = useState<"mitbuchen" | "vorhanden">("vorhanden")
  const [vorprogrammiertZusenden, setVorprogrammiert] = useState(false)
  const [paymentMode, setPaymentMode] = useState<OfferPaymentMode>(stripeConfigured ? "stripe" : "manual")
  const amount = Number(menge)
  const pro = station === "pro"
  const textil = produkt === "textilband"
  const print = modus === "kauf" ? druck : "none"
  const groupLimit = Math.max(1, Math.min(maxGruppenAnzahl(amount), textil ? TEXTILBAND_MAX_GRUPPEN : 20))
  const groupCount = pro ? Math.max(1, Math.min(gruppen, groupLimit)) : 0
  const extractedSizes = extracted?.gruppenGroessen
  const groupSizes = extractedSizes?.length === groupCount && gruppenVerteilungGueltig(extractedSizes, amount)
    ? extractedSizes : equalSplitToMenge(Math.min(MAX_MENGE, amount), groupCount)
  const daysToEvent = von ? workdaysUntilEvent(von) : null
  const deliveryPackage = isLieferpaketAllowed(paket, daysToEvent) ? paket : (firstAllowedLieferpaket(daysToEvent) ?? paket)
  const flexAvailable = modus === "miete" && isFlexRueckgabeAllowed(daysToEvent, deliveryPackage)
  const config: QuoteConfig = {
    produkt, modus, variante: textil ? "standard" : variante, menge: amount, von,
    station, stationModus: pro ? "miete" : ecoModus, gruppen: groupCount,
    druck: print !== "none", druckArt: print === "none" ? undefined : print,
    druckTextilband: textil && druckTextilband, probedruckOption: print === "logo" ? probedruckOption : "none",
    land, ...applyLieferpaket(deliveryPackage, flexAvailable && flex),
    techniker: pro && techniker,
    technikerTage: pro && techniker ? Number(technikerTage) : undefined,
    technikerKm: pro && techniker && technikerKm !== "" ? Number(technikerKm) : undefined,
    technikerSteuerpult: pro && techniker ? technikerSteuerpult : undefined,
    vorprogrammiertZusenden: pro && vorprogrammiertZusenden,
  }
  const price = rechnePreis(config)
  const sendReady = !configurationError && Boolean(land) && price.gueltig && isLieferpaketAllowed(deliveryPackage, daysToEvent)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || !sendReady || failure?.quoteId) return
    const fields = new FormData(event.currentTarget)
    const field = (name: string) => String(fields.get(name) || "").trim()
    const file = fields.get("logo")
    requestId.current ??= crypto.randomUUID()
    setSubmitting(true)
    setFailure(null)
    try {
      const result = await submitOffer({
        requestId: requestId.current, email: field("email"), notes: field("notes"), paymentMode,
        emailFingerprint: emailPrefill?.fingerprint,
        config: {
          ...config,
          kontaktName: field("kontaktName"), kontaktFirma: field("kontaktFirma"),
          kontaktTelefon: field("kontaktTelefon"), kontaktStrasse: field("kontaktStrasse"),
          kontaktPlz: field("kontaktPlz"), kontaktOrt: field("kontaktOrt"),
          szenario: field("szenario"), bis: field("bis") || undefined,
          technikerAdresse: field("technikerAdresse"),
          gruppenGroessen: fields.getAll("gruppengroesse").map(Number),
          repeaterBasisstation: pro && fields.has("repeater"),
        },
      }, file instanceof File ? file : undefined)
      if (!result.success || !result.quoteId) {
        setFailure(result)
        return
      }
      toast({ title: "Angebotsentwurf erstellt", description: result.orderNumber })
      router.push(`/warenverwaltung/auftraege/${result.quoteId}`)
    } catch {
      setFailure({ success: false, error: "Die Verbindung wurde unterbrochen. Erneut versuchen setzt denselben Auftrag fort." })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,23rem)]">
      <fieldset disabled={submitting || Boolean(failure?.quoteId)} className="grid min-w-0 gap-5">
        {emailPrefill && (
          <Alert>
            <AlertDescription className="block">
              <p className="break-words font-medium text-foreground">{emailPrefill.subject || "E-Mail ohne Betreff"}</p>
              <a href="#originalmail" className="text-sm underline underline-offset-2">Originalmail lesen</a>
              {emailPrefill.reasons.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {emailPrefill.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        <Card>
          <CardHeader><CardTitle>Kunde</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Firma"><Input name="kontaktFirma" defaultValue={extracted?.kontaktFirma ?? undefined} required maxLength={200} /></Field>
            <Field label="Ansprechpartner"><Input name="kontaktName" defaultValue={extracted?.kontaktName ?? undefined} required maxLength={200} /></Field>
            <Field label="E-Mail für den Angebotsversand"><Input name="email" defaultValue={emailPrefill?.email ?? undefined} type="email" required maxLength={255} /></Field>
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
              <select name="szenario" className={selectClass} defaultValue={scenarioOption?.value ?? scenario ?? (emailPrefill ? "" : "corporate")} required>
                {emailPrefill && <option value="">Bitte auswählen</option>}
                {scenario && !scenarioOption && <option value={scenario}>{scenario}</option>}
                <Options options={SZENARIO_OPTIONS} />
              </select>
            </Field>
            <Field label="Veranstaltungsadresse"><Input name="technikerAdresse" defaultValue={extracted?.veranstaltungsort ?? undefined} required maxLength={500} /></Field>
            <Field label="Eventbeginn"><Input type="date" required value={von} onChange={(event) => setVon(event.target.value)} /></Field>
            <Field label="Eventende (optional)"><Input type="date" name="bis" defaultValue={extracted?.bis ?? undefined} min={von || undefined} /></Field>
            <Field label="Lieferland"><select className={selectClass} value={land} onChange={(event) => setLand(event.target.value)} required>{emailPrefill && <option value="">Bitte auswählen</option>}<Options options={LIEFERLAND_OPTIONS} /></select></Field>
            <Field label="Lieferpaket">
              <select className={selectClass} value={deliveryPackage} onChange={(event) => setPaket(event.target.value as Lieferpaket)}>
                {LIEFERPAKET_OPTIONS.map((item) => <option key={item.value} value={item.value} disabled={!isLieferpaketAllowed(item.value, daysToEvent)}>{item.label}</option>)}
              </select>
            </Field>
            {land !== "DE" && <p className="text-sm text-muted-foreground">Versandkosten für dieses Lieferland nach Absprache.</p>}
            {modus === "miete" && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={flexAvailable && flex} disabled={!flexAvailable} onChange={(event) => setFlex(event.target.checked)} /> Flex-Rückgabe
            </label>}
            {!isLieferpaketAllowed(deliveryPackage, daysToEvent) && <p className="text-sm text-destructive sm:col-span-2">Kein Lieferpaket mit ausreichendem Vorlauf verfügbar.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Produkt und Druck</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Produkt"><select className={selectClass} value={produkt} onChange={(event) => setProdukt(event.target.value)} required>{emailPrefill && <option value="">Bitte auswählen</option>}<Options options={products} /></select></Field>
            <Field label="Miete oder Kauf"><select className={selectClass} value={modus} onChange={(event) => setModus(event.target.value)}><option value="miete">Miete</option><option value="kauf">Kauf</option></select></Field>
            <Field label="Menge"><Input type="number" value={menge} onChange={(event) => setMenge(event.target.value)} min={MIN_MENGE} max={MAX_MENGE} step={MENGE_STEP} required /></Field>
            {!textil && <Field label="Variante"><select className={selectClass} value={variante} onChange={(event) => setVariante(event.target.value)}><Options options={VARIANTE_OPTIONS} /></select></Field>}
            {modus === "kauf" && <Field label="Druck">
              <select className={selectClass} value={druck} onChange={(event) => setDruck(event.target.value as typeof druck)}>
                <option value="none">Kein Druck</option><Options options={getDruckArtOptions(produkt)} />
              </select>
            </Field>}
            {textil && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={druckTextilband} onChange={(event) => setDruckTextilband(event.target.checked)} /> Textilband bedrucken</label>}
            {print === "logo" && <>
              <Field label="Probedruck"><select className={selectClass} value={probedruckOption} onChange={(event) => setProbedruck(event.target.value as ProbedruckOption)}><Options options={getProbedruckOptions(produkt)} /></select></Field>
              <Field label="Logo (PNG, max. 2 MB)"><Input type="file" accept="image/png" name="logo" required /></Field>
            </>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Steuerung und Technik</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Basis-Station"><select className={selectClass} value={station} onChange={(event) => setStation(event.target.value)}><Options options={STATION_OPTIONS} /></select></Field>
            {station === "eco" && <Field label="ECO Handcontroller"><select className={selectClass} value={ecoModus} onChange={(event) => setEcoModus(event.target.value)}><option value="miete">Miete</option><option value="kauf">Kauf</option></select></Field>}
            {pro && <>
              <Field label="Anzahl Gruppen"><Input type="number" min={1} max={groupLimit} value={groupCount} onChange={(event) => setGruppen(event.target.valueAsNumber || 1)} required /></Field>
              <div key={`${groupCount}-${amount}`} className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-4">
                {groupSizes.map((size, index) => (
                  <Field key={index} label={`Gruppe ${index + 1}`}><Input type="number" name="gruppengroesse" min={50} max={MAX_MENGE} step={50} defaultValue={size} required /></Field>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={vorprogrammiertZusenden} onChange={(event) => setVorprogrammiert(event.target.checked)} /> Szenen vorprogrammieren</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="repeater" /> Repeater-Basisstation</label>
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
          <CardContent><Textarea aria-label="Interne Notizen" name="notes" defaultValue={emailPrefill ? [`Weitergeleitete Anfrage · ${emailPrefill.subject || "E-Mail ohne Betreff"}`, ...emailPrefill.reasons].join("\n") : undefined} maxLength={5000} rows={3} /></CardContent>
        </Card>
      </fieldset>

      <aside className={emailSource ? "grid min-w-0 gap-5" : "min-w-0 lg:sticky lg:top-6"}>
        <Card>
          <CardHeader><CardTitle>Angebotsentwurf</CardTitle></CardHeader>
          <CardContent className="grid gap-4">
            {price.gueltig ? (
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
            ) : <p className="text-sm text-destructive">{price.fehler.join(" · ")}</p>}
            <Field label="Zahlungsart nach Annahme">
              <select className={selectClass} value={paymentMode} disabled={submitting || Boolean(failure?.quoteId)} onChange={(event) => setPaymentMode(event.target.value as OfferPaymentMode)}>
                {stripeConfigured && <option value="stripe">Online-Zahlung mit Stripe</option>}
                <option value="manual">Rechnung / Überweisung</option>
              </select>
            </Field>
            <p className="text-sm text-muted-foreground">Der Versand erfolgt nach der Prüfung und Freigabe in der Auftragsansicht.</p>
            {configurationError && <Alert variant="destructive"><AlertDescription>{configurationError}</AlertDescription></Alert>}
            {failure && <Alert variant="destructive"><AlertDescription>{failure.error || "Die Verarbeitung ist fehlgeschlagen."}</AlertDescription></Alert>}
            {failure?.quoteId ? (
              <Button asChild><Link href={`/warenverwaltung/auftraege/${failure.quoteId}`}>Auftrag öffnen und fortsetzen</Link></Button>
            ) : (
              <Button type="submit" disabled={submitting || !sendReady}>
                {submitting ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />}
                {submitting ? "Angebotsentwurf wird erstellt …" : "Angebotsentwurf erstellen"}
              </Button>
            )}
          </CardContent>
        </Card>
        {emailSource}
      </aside>
    </form>
  )
}
