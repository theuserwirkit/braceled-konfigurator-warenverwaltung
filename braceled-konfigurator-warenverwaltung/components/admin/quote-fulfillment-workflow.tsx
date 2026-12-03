"use client"

import { EmailRecipientPreview, QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import type { EmailRecipients } from "@/lib/konfigurator/order-email"
import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  AlertTriangle,
  Check,
  Circle,
  Copy,
  Loader2,
  Mail,
  MailX,
  Package,
  RotateCcw,
} from "lucide-react"
import { advanceFulfillmentStep, previewFulfillmentEmail, completeFulfillmentWithoutReturn } from "@/lib/actions/fulfillment"
import {
  FULFILLMENT_STATUS_LABELS,
  getActiveFulfillmentSteps,
  getNextFulfillmentStep,
  isFulfillmentComplete,
  canCompleteWithoutReturn,
} from "@/lib/konfigurator/fulfillment-status"
import { VERSAND_DIENSTLEISTER_OPTIONS } from "@/lib/konfigurator/versand-dienstleister"
import { buildOrderContext } from "@/lib/konfigurator/order-context"
import { orderHasReturn, orderNeedsProof } from "@/lib/konfigurator/order-workflow"
import type { FulfillmentStatus, QuoteFulfillmentEvent, QuoteRequest, VersandDienstleister } from "@/lib/konfigurator/types"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { toast } from "@/hooks/use-toast"

function FulfillmentStepper({
  steps,
  current,
}: {
  steps: FulfillmentStatus[]
  current: FulfillmentStatus | null | undefined
}) {
  const currentIdx = current ? steps.indexOf(current) : -1
  const progressValue =
    currentIdx >= 0 ? Math.round(((currentIdx + 1) / steps.length) * 100) : 0

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          Fortschritt: {currentIdx >= 0 ? currentIdx + 1 : 0}/{steps.length}
        </span>
        {current && (
          <span className="font-medium">{FULFILLMENT_STATUS_LABELS[current]}</span>
        )}
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-primary/20">
        <div
          className="h-full rounded-full bg-primary transition-all"
          style={{ width: `${progressValue}%` }}
        />
      </div>
      <div className="flex items-start gap-0 overflow-x-auto pb-1">
        {steps.map((step, idx) => {
          const done = currentIdx > idx
          const active = current === step
          return (
            <div key={step} className="flex min-w-0 flex-1 items-center last:flex-none">
              <div className="flex min-w-[4.5rem] flex-col items-center gap-1.5">
                <div
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-medium transition-colors",
                    done && "border-primary bg-primary text-primary-foreground",
                    active && !done && "border-primary text-primary ring-2 ring-primary/30",
                    !done && !active && "border-muted-foreground/30 text-muted-foreground",
                  )}
                >
                  {done ? <Check className="h-4 w-4" /> : active ? <Circle className="h-3 w-3 fill-current" /> : idx + 1}
                </div>
                <span
                  className={cn(
                    "max-w-[5.5rem] text-center text-[10px] leading-tight",
                    active && "font-medium text-foreground",
                    !active && "text-muted-foreground",
                  )}
                >
                  {FULFILLMENT_STATUS_LABELS[step]}
                </span>
              </div>
              {idx < steps.length - 1 && (
                <div
                  className={cn(
                    "mx-0.5 mt-[-1.25rem] h-0.5 min-w-[0.75rem] flex-1",
                    done ? "bg-primary" : "bg-muted",
                  )}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function QuoteFulfillmentWorkflow({
  quote,
  leadEmail,
  events,
  blockMessage,
  embedded = false,
  hideAdvanceButtons = false,
}: {
  /** Ohne `public_token` – der Token wird ausschließlich im Info-Tab serverseitig gerendert. */
  quote: Omit<QuoteRequest, "public_token">
  leadEmail: string
  events: QuoteFulfillmentEvent[]
  blockMessage: string | null
  embedded?: boolean
  hideAdvanceButtons?: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [comment, setComment] = useState("")
  const [internalNote, setInternalNote] = useState("")
  const [trackingNumber, setTrackingNumber] = useState(quote.tracking_number || "")
  const [versandDienstleister, setVersandDienstleister] = useState<VersandDienstleister | "">(
    quote.versand_dienstleister || "",
  )
  const [sendMail, setSendMail] = useState(false)
  const [recipients, setRecipients] = useState<EmailRecipients | null>(null)
  const [mailSubject, setMailSubject] = useState("")
  const [mailBody, setMailBody] = useState("")
  const [editedStep, setEditedStep] = useState<string | null>(null)
  const [previewVersion, setPreviewVersion] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmSendMail, setConfirmSendMail] = useState(false)

  const hasDruck = orderNeedsProof(quote.config_json, quote.print_required_at)
  const steps = getActiveFulfillmentSteps(hasDruck)
  const current = quote.fulfillment_status
  const returnRequired = orderHasReturn(quote.config_json)
  const next = getNextFulfillmentStep(current, hasDruck, returnRequired)
  const step = next ? `${quote.id}:${next}` : null
  const mailEdited = step != null && editedStep === step
  const complete = isFulfillmentComplete(current, hasDruck)
  const canSkipReturn = !returnRequired && canCompleteWithoutReturn(current)

  const previewStep = useRef<string | null>(null)
  useEffect(() => {
    if (!next || !step) return
    const firstPreview = previewStep.current !== step
    if (mailEdited && !firstPreview) {
      setPreviewLoading(false)
      return
    }

    let active = true
    const timer = setTimeout(async () => {
      setPreviewLoading(true)
      try {
        const preview = await previewFulfillmentEmail(quote.id, next, {
          comment,
          trackingNumber,
          versandDienstleister: versandDienstleister || undefined,
        })
        if (!active) return
        if (firstPreview) {
          previewStep.current = step
          setSendMail(false)
        }
        setRecipients(preview?.recipients ?? null)
        setMailSubject(preview?.subject ?? "")
        setMailBody(preview?.body ?? "")
      } catch {
        if (active) {
          setRecipients(null)
          setSendMail(false)
        }
      } finally {
        if (active) setPreviewLoading(false)
      }
    }, firstPreview ? 0 : 400)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [next, quote.id, comment, trackingNumber, versandDienstleister, mailEdited, step, previewVersion])

  if (quote.status !== "paid") return null

  const trackingRequired = next === "versand_beauftragt"
  const trackingMissing = trackingRequired && !trackingNumber.trim()
  const carrierMissing = trackingRequired && !versandDienstleister
  const stepBlocked = trackingMissing || carrierMissing || Boolean(blockMessage)
  const orderContext = buildOrderContext(quote)

  async function handleSkipReturn() {
    setLoading(true)
    setError(null)
    try {
      const result = await completeFulfillmentWithoutReturn(quote.id)
      if (!result.success) {
        setError(result.error || "Fehler")
        setLoading(false)
        return
      }
      toast({
        title: "Ohne Rücksendung abgeschlossen",
        description: "Der Vorgang ist beendet – keine Rücksendeschritte nötig.",
      })
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verbindungsfehler – bitte erneut versuchen")
    }
    setLoading(false)
  }

  async function handleAdvance() {
    if (!next) return
    setLoading(true)
    setError(null)
    try {
      const result = await advanceFulfillmentStep(quote.id, {
        expectedStep: next,
        comment,
        internalNote,
        trackingNumber: trackingRequired ? trackingNumber : undefined,
        versandDienstleister:
          trackingRequired && versandDienstleister ? versandDienstleister : undefined,
        sendMail: confirmSendMail,
        mailSubject: confirmSendMail ? mailSubject : undefined,
        mailBody: confirmSendMail ? mailBody : undefined,
        reviewedRecipients: confirmSendMail ? recipients ?? undefined : undefined,
      })
      if (!result.success) {
        setError(result.error || "Fehler")
        setLoading(false)
        setConfirmOpen(false)
        return
      }
      const stepLabel = FULFILLMENT_STATUS_LABELS[next]
      toast({
        title: `Schritt „${stepLabel}" abgeschlossen`,
        description: result.mailSent
          ? `Kunden-Mail an ${leadEmail} gesendet.`
          : confirmSendMail ? "Der Kunden-Mailversand ist nicht bestätigt." : "Ohne Kunden-Mail fortgefahren.",
      })
      setComment("")
      setInternalNote("")
      setConfirmOpen(false)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verbindungsfehler – bitte erneut versuchen")
      setConfirmOpen(false)
    }
    setLoading(false)
  }

  function handleResetMail() {
    setEditedStep(null)
    setPreviewVersion((version) => version + 1)
  }

  async function copyTracking() {
    if (!trackingNumber.trim()) return
    await navigator.clipboard.writeText(trackingNumber.trim())
    toast({ title: "Kopiert", description: "Tracking-Nummer in Zwischenablage." })
  }

  const workflowBody = (
    <>
      {!embedded && <FulfillmentStepper steps={steps} current={current} />}

      {next ? (
          <div className="space-y-4 rounded-lg border p-4">
            {!hideAdvanceButtons && (
              <p className="font-medium">
                Nächster Schritt: {FULFILLMENT_STATUS_LABELS[next as FulfillmentStatus]}
              </p>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="space-y-2">
              <Label htmlFor="fulfillment-comment">Kommentar für den Kunden (optional)</Label>
              <p className="text-xs text-muted-foreground">
                Wird in der Kunden-Mail vor der Signatur eingefügt, sobald du hier etwas einträgst.
              </p>
              <Textarea
                id="fulfillment-comment"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="z. B. voraussichtlicher Versandtermin …"
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="fulfillment-internal-note">Interne Notiz (optional)</Label>
              <p className="text-xs text-muted-foreground">
                Nur für euch im Backend – erscheint nicht in der Kunden-Mail.
              </p>
              <Textarea
                id="fulfillment-internal-note"
                value={internalNote}
                onChange={(e) => setInternalNote(e.target.value)}
                placeholder="z. B. Lagerplatz, interne Absprache …"
                rows={2}
              />
            </div>
            {trackingRequired && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Versand-Dienstleister *</Label>
                  <Select
                    value={versandDienstleister || undefined}
                    onValueChange={(value) => setVersandDienstleister(value as VersandDienstleister)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Dienstleister wählen …" />
                    </SelectTrigger>
                    <SelectContent>
                      {VERSAND_DIENSTLEISTER_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Tracking-Nummer *</Label>
                  <div className="flex gap-2">
                    <Input
                      value={trackingNumber}
                      onChange={(e) => setTrackingNumber(e.target.value)}
                      placeholder="Sendungsverfolgungsnummer"
                      className="font-mono"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => void copyTracking()}
                      disabled={!trackingNumber.trim()}
                      title="Kopieren"
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            )}
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="send-mail"
                  checked={sendMail}
                  onCheckedChange={(v) => setSendMail(v === true)}
                />
                <Label htmlFor="send-mail" className="flex cursor-pointer items-center gap-1 font-normal">
                  <Mail className="h-4 w-4" />
                  Kunden-Mail senden
                </Label>
              </div>
              {sendMail && (
                <Accordion type="single" collapsible defaultValue="mail">
                  <AccordionItem value="mail" className="border rounded-md px-3">
                    <AccordionTrigger className="py-3 text-sm hover:no-underline">
                      <span className="flex items-center gap-2">
                        Mail bearbeiten
                        {previewLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                        {mailEdited && (
                          <span className="text-xs font-normal text-amber-600">angepasst</span>
                        )}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="space-y-3 pb-4">
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleResetMail}
                          disabled={previewLoading}
                        >
                          <RotateCcw className="mr-1 h-3 w-3" />
                          Aus Template laden
                        </Button>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="mail-subject">Betreff</Label>
                        <Input
                          id="mail-subject"
                          value={mailSubject}
                          onChange={(e) => {
                            setEditedStep(step)
                            setMailSubject(e.target.value)
                          }}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="mail-body">Nachricht</Label>
                        <Textarea
                          id="mail-body"
                          value={mailBody}
                          onChange={(e) => {
                            setEditedStep(step)
                            setMailBody(e.target.value)
                          }}
                          rows={8}
                          className="font-sans text-sm"
                        />
                      </div>
                      {recipients && <EmailRecipientPreview recipients={recipients} />}
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              )}
            </div>
            {blockMessage && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{blockMessage}</p>
              </div>
            )}
            <div className={hideAdvanceButtons ? "sr-only" : "flex flex-wrap gap-2"}>
              <Button
                id="fulfillment-advance-btn"
                onClick={() => {
                  setConfirmSendMail(sendMail)
                  setConfirmOpen(true)
                }}
                disabled={loading || stepBlocked || (sendMail && (previewLoading || !recipients || !mailSubject.trim() || !mailBody.trim()))}
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  `Schritt abschließen: ${FULFILLMENT_STATUS_LABELS[next]}`
                )}
              </Button>
              {sendMail && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setConfirmSendMail(false)
                    setConfirmOpen(true)
                  }}
                  disabled={loading || stepBlocked}
                >
                  Nur Schritt, keine Mail
                </Button>
              )}
            </div>
            {canSkipReturn && (
              <div className="pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleSkipReturn()}
                  disabled={loading}
                >
                  Ohne Rücksendung abschließen
                </Button>
                <p className="mt-1 text-xs text-muted-foreground">
                  Für Fälle ohne Rückgabe (z. B. Kauf ohne Station).
                </p>
              </div>
            )}
          </div>
        ) : complete ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900 dark:bg-emerald-950/20">
            <div className="flex items-start gap-3">
              <Package className="mt-0.5 h-5 w-5 text-emerald-600" />
              <div className="space-y-1">
                <p className="font-medium text-emerald-800 dark:text-emerald-200">
                  Alle Fulfillment-Schritte abgeschlossen
                </p>
                {quote.tracking_number && (
                  <p className="text-sm text-muted-foreground">
                    {quote.versand_dienstleister ? `${quote.versand_dienstleister}: ` : "Tracking: "}
                    <span className="font-mono">{quote.tracking_number}</span>
                  </p>
                )}
                {quote.config_json.modus === "miete" && (
                  <p className="text-sm text-muted-foreground">
                    Bei Mietaufträgen: Rückgabe unten erfassen.
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Alle Fulfillment-Schritte abgeschlossen.</p>
        )}

        {events.length > 0 && (
          <div className="space-y-3">
            <h4 className="text-sm font-medium">Historie</h4>
            <ol className="relative space-y-0 border-l border-muted pl-4">
              {[...events].reverse().map((ev) => (
                <li key={ev.id} className="relative pb-4 last:pb-0">
                  <span className="absolute -left-[1.3rem] top-1 flex h-5 w-5 items-center justify-center rounded-full border bg-background">
                    {ev.mail_sent ? (
                      <Mail className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <MailX className="h-3 w-3 text-muted-foreground" />
                    )}
                  </span>
                  <div className="rounded-md border bg-card p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {FULFILLMENT_STATUS_LABELS[ev.to_status]}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(ev.created_at).toLocaleString("de-DE")}
                      </span>
                    </div>
                    {ev.created_by && (
                      <p className="mt-0.5 text-xs text-muted-foreground">von {ev.created_by}</p>
                    )}
                    {ev.comment && (
                      <p className="mt-1 text-muted-foreground">
                        <span className="font-medium text-foreground">Kundenkommentar:</span> {ev.comment}
                      </p>
                    )}
                    {ev.internal_note && (
                      <p className="mt-1 text-muted-foreground">
                        <span className="font-medium text-foreground">Interne Notiz:</span> {ev.internal_note}
                      </p>
                    )}
                    {ev.tracking_number && (
                      <p className="mt-1 font-mono text-xs">
                        {ev.versand_dienstleister ? `${ev.versand_dienstleister}: ` : "Tracking: "}
                        {ev.tracking_number}
                      </p>
                    )}
                    {ev.mail_sent ? (
                      <p className="mt-1 flex items-center gap-1 text-xs text-emerald-600">
                        <Mail className="h-3 w-3" />
                        Mail gesendet{ev.mail_subject ? `: ${ev.mail_subject}` : ""}
                      </p>
                    ) : (
                      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                        <MailX className="h-3 w-3" />
                        Keine Mail gesendet
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </>
  )

  const dialog = (
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Schritt „{next ? FULFILLMENT_STATUS_LABELS[next] : ""}" abschließen?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                {confirmSendMail && recipients ? (
                  <>
                    <EmailRecipientPreview recipients={recipients} />
                    <QuoteEmailPreview subject={mailSubject} body={mailBody} />
                  </>
                ) : (
                  <p>Der Schritt wird ohne Kunden-Mail fortgesetzt.</p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loading}>Abbrechen</AlertDialogCancel>
            <Button
              type="button"
              onClick={() => void handleAdvance()}
              disabled={loading}
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Bestätigen"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
  )

  if (embedded) {
    return (
      <div id="fulfillment-workflow" className="space-y-6">
        {!hasDruck && (
          <p className="text-xs text-muted-foreground">
            Ohne Druck: Schritt „Bedruckt" entfällt.
          </p>
        )}
        {workflowBody}
        {dialog}
      </div>
    )
  }

  return (
    <Card id="fulfillment-workflow">
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle>Auftragsabwicklung</CardTitle>
          <span className="text-sm text-muted-foreground">{leadEmail}</span>
        </div>
        <p className="text-sm text-muted-foreground">{orderContext}</p>
        {!hasDruck && (
          <p className="text-xs text-muted-foreground">
            Ohne Druck: Schritt „Bedruckt" entfällt.
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-6">
        {workflowBody}
      </CardContent>
      {dialog}
    </Card>
  )
}
