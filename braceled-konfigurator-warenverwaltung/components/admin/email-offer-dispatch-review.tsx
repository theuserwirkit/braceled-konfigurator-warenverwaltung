"use client"

import { useId, useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/hooks/use-toast"
import { EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import type { DispatchPreview } from "@/lib/konfigurator/email-offer-dispatch"
import type { LinkedOffer } from "@/lib/konfigurator/email-offer-intake"
import { submitOffer } from "@/lib/konfigurator/staff-offer-request"

export function EmailOfferDispatchReview({ fingerprint, offer, relatedOffers, disabled }: {
  fingerprint: string
  offer: LinkedOffer
  relatedOffers: LinkedOffer[]
  disabled: boolean
}) {
  const router = useRouter()
  const bodyId = useId()
  const [includeOther, setIncludeOther] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [preview, setPreview] = useState<DispatchPreview>()
  const [body, setBody] = useState("")
  const [pendingAction, setPendingAction] = useState<"preview" | "send" | null>(null)
  const [refreshing, startRefresh] = useTransition()
  const [error, setError] = useState("")

  const dispatchKey = offer.email_dispatch_key
  const other = relatedOffers.find((candidate) =>
    candidate.modus !== offer.modus && candidate.status === "submitted" &&
    candidate.has_pdf && !candidate.email_dispatch_key && !candidate.email_sent && !candidate.revise_pending &&
    candidate.recipient.trim().toLowerCase() === offer.recipient.trim().toLowerCase())
  const selected = dispatchKey
    ? relatedOffers.filter((candidate) => candidate.email_dispatch_key === dispatchKey)
    : includeOther && other ? [offer, other] : [offer]
  const selectedIds = selected.map(({ id }) => id).sort((a, b) => a - b)
  const syncOnly = Boolean(dispatchKey && selected.length && selected.every(({ email_sent }) => email_sent))
  const pending = disabled || pendingAction !== null || refreshing
  const canPreview = Boolean(selected.length && offer.has_pdf && (dispatchKey || (reviewed && !offer.revise_pending)))
  const currentPreview = preview && preview.attachments.every(({ quoteId }) => selectedIds.includes(quoteId)) &&
    preview.attachments.length === selectedIds.length ? preview : undefined

  async function submit(action: "preview" | "send") {
    if (pending) return
    setPendingAction(action)
    setError("")
    try {
      const result = await submitOffer(action === "preview" ? {
        action: "preview_email_offers", emailFingerprint: fingerprint, quoteIds: selectedIds, reviewed: true,
      } : {
        action: "dispatch_email_offers", emailFingerprint: fingerprint, quoteIds: selectedIds,
        previewId: currentPreview?.id, body: currentPreview?.editable ? body : undefined,
      })
      if (!result.success) {
        setError(result.error || "Die Verarbeitung ist fehlgeschlagen.")
        if (action === "send") {
          if (result.previewChanged) setPreview(undefined)
          startRefresh(() => router.refresh())
        }
        return
      }
      if (action === "preview") {
        if (result.dispatchPreview) {
          setPreview(result.dispatchPreview)
          setBody(result.dispatchPreview.body)
        } else {
          setError("Die Mailvorschau konnte nicht geladen werden.")
        }
        return
      }
      setPreview(undefined)
      setReviewed(false)
      toast({
        title: syncOnly ? "sevDesk-Status aktualisiert"
          : selected.length === 2 ? "Beide Angebote in einer E-Mail versendet" : "Angebot versendet",
        description: result.syncPending ? "Der Versandstatus in sevDesk steht noch aus." : undefined,
      })
      startRefresh(() => router.refresh())
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
      if (action === "send") startRefresh(() => router.refresh())
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <div className="grid gap-4">
      {!dispatchKey && other && (
        <div className="grid gap-2 rounded-md border bg-muted/40 p-3 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={includeOther} disabled={pending}
              onChange={(event) => {
                setIncludeOther(event.target.checked)
                setReviewed(false)
                setPreview(undefined)
              }} />
            <span>Weiteres Angebot zu dieser Anfrage. <strong>{EMAIL_OFFER_MODE_LABELS[other.modus]}</strong> ebenfalls anhängen.</span>
          </label>
          <Link className="w-fit text-primary underline" href={`/api/admin/quotes/${other.id}/offer-pdf`} target="_blank" rel="noopener">
            PDF prüfen · {other.sevdesk_order_number || `Auftrag #${other.id}`}
          </Link>
        </div>
      )}
      {!dispatchKey && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={reviewed} disabled={pending}
            onChange={(event) => {
              setReviewed(event.target.checked)
              setPreview(undefined)
            }} />
          <span>{selected.length === 2 ? "Ich habe beide Angebots-PDFs geprüft." : "Ich habe das Angebots-PDF geprüft."}</span>
        </label>
      )}
      {offer.revise_pending && (
        <p className="text-sm text-muted-foreground">Bitte übernimm zuerst die akzeptierten Daten in den Angebotsentwurf.</p>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {syncOnly ? (
        <Button type="button" className="w-fit" onClick={() => submit("send")} disabled={pending}>
          {pendingAction === "send" && <Loader2 className="size-4 animate-spin" />}
          sevDesk-Status aktualisieren
        </Button>
      ) : currentPreview ? (
        <section aria-label="Vorschau der Angebotsmail" className="min-w-0 space-y-3">
          <h3 className="text-sm font-semibold">Vorschau der Angebotsmail</h3>
          <p className="break-words text-sm">An: <strong>{currentPreview.recipient}</strong></p>
          <QuoteEmailPreview subject={currentPreview.subject} body={currentPreview.editable ? undefined : currentPreview.body} />
          {currentPreview.editable && (
            <label htmlFor={bodyId} className="grid gap-1.5 text-sm font-medium">
              Mailtext
              <Textarea id={bodyId} className="font-normal" rows={10} value={body} disabled={pending}
                onChange={(event) => setBody(event.target.value)} />
            </label>
          )}
          <div className="space-y-1 text-sm">
            <p className="font-medium">PDF-Anhänge</p>
            <ul className="grid gap-1">
              {currentPreview.attachments.map(({ quoteId, filename }) => (
                <li key={quoteId}>
                  <Link href={`/api/admin/quotes/${quoteId}/offer-pdf`} target="_blank" rel="noopener"
                    className="break-words text-primary underline">{filename}</Link>
                </li>
              ))}
            </ul>
          </div>
          <Button type="button" onClick={() => submit("send")} disabled={pending || !body.trim()}>
            {pendingAction === "send" && <Loader2 className="size-4 animate-spin" />}
            {dispatchKey ? "Versand erneut prüfen" : selected.length === 2 ? "Beide Angebote gemeinsam versenden" : "Angebot per E-Mail senden"}
          </Button>
        </section>
      ) : (
        <Button type="button" className="w-fit" onClick={() => submit("preview")} disabled={pending || !canPreview}>
          {pendingAction === "preview" && <Loader2 className="size-4 animate-spin" />}
          Mailvorschau öffnen
        </Button>
      )}
    </div>
  )
}
