"use client"

import { useState, useTransition, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { OfferReviewCard, OfferReviewPdfActions } from "@/components/admin/offer-review-card"
import { EmailRecipientPreview, QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { stripBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import { QuoteEmailEditor } from "@/components/admin/quote-email-editor"
import { Button } from "@/components/ui/button"
import { toast } from "@/hooks/use-toast"
import { EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import type { DispatchPreview } from "@/lib/konfigurator/email-offer-dispatch"
import type { LinkedOffer } from "@/lib/konfigurator/email-offer-intake"
import type { EmailOfferPdfAction } from "@/lib/konfigurator/manual-offer"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"
import { submitOffer } from "@/lib/konfigurator/staff-offer-request"

export function EmailOfferDispatchReview({ fingerprint, offer, relatedOffers, additionalOffer: other, disabled, otherPdfAction, onPdfAction, children }: {
  fingerprint: string
  offer: LinkedOffer
  relatedOffers: LinkedOffer[]
  additionalOffer?: LinkedOffer & { displayTitle: ReactNode }
  disabled: boolean
  otherPdfAction?: EmailOfferPdfAction
  onPdfAction: (action: EmailOfferPdfAction, quoteId: number, expectedOrderId?: string) => void
  children: ReactNode
}) {
  const router = useRouter()
  const [includeOther, setIncludeOther] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [preview, setPreview] = useState<DispatchPreview>()
  const [message, setMessage] = useState<OrderEmailMessage>({ subject: "", body: "" })
  const [pendingAction, setPendingAction] = useState<"preview" | "send" | null>(null)
  const [refreshing, startRefresh] = useTransition()
  const [error, setError] = useState("")

  const dispatchKey = offer.email_dispatch_key
  const selected = dispatchKey
    ? relatedOffers.filter((candidate) => candidate.email_dispatch_key === dispatchKey)
    : includeOther && other?.has_pdf ? [offer, other] : [offer]
  const selectedIds = selected.map(({ id }) => id).sort((a, b) => a - b)
  const syncOnly = Boolean(dispatchKey && selected.length && selected.every(({ email_sent }) => email_sent))
  const pending = disabled || pendingAction !== null || refreshing
  const canPreview = Boolean(selected.length && offer.has_pdf && (dispatchKey || (reviewed && !offer.revise_pending)))
  const currentPreview = canPreview && preview && preview.attachments.every(({ quoteId }) => selectedIds.includes(quoteId)) &&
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
        previewId: currentPreview?.id, ...(currentPreview?.editable ? message : {}),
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
          setMessage({ subject: result.dispatchPreview.subject, body: stripBraceledEmailFooter(result.dispatchPreview.body) })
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
    <div className="@container grid min-w-0 gap-4">
      <div className={other ? "grid gap-4 @2xl:grid-cols-2" : undefined}>
        {children}
        {other && (
          <OfferReviewCard
            caption="Weiteres Angebot zu dieser Anfrage"
            title={other.displayTitle}
            reference={other.sevdesk_order_number ? `sevdesk-Angebot ${other.sevdesk_order_number}` : `Auftrag #${other.id}`}
          >
            <OfferReviewPdfActions quoteId={other.id} hasPdf={other.has_pdf} canManage={other.can_manage_pdf}
              sevdeskOrderId={other.email_sent ? null : other.sevdesk_order_id}
              openPdfLabel="PDF zum weiteren Angebot öffnen" disabled={pending} pendingAction={otherPdfAction} onAction={onPdfAction} />
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <input type="checkbox" checked={includeOther && other.has_pdf} disabled={pending || !other.has_pdf}
                onChange={(event) => {
                  setIncludeOther(event.target.checked)
                  setReviewed(false)
                  setPreview(undefined)
                }} />
              <span>{EMAIL_OFFER_MODE_LABELS[other.modus]} ebenfalls anhängen.</span>
            </label>
          </OfferReviewCard>
        )}
      </div>
      {!dispatchKey && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={reviewed} disabled={pending || !offer.has_pdf}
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
          <EmailRecipientPreview recipients={{ to: currentPreview.recipient, cc: currentPreview.cc }} />
          {currentPreview.editable
            ? <QuoteEmailEditor value={message} onChange={setMessage} disabled={pending} />
            : <QuoteEmailPreview subject={currentPreview.subject} body={currentPreview.body} />}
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
          <Button type="button" className="h-auto min-h-9 max-w-full whitespace-normal" onClick={() => submit("send")}
            disabled={pending || (currentPreview.editable && (!message.subject.trim() || !message.body.trim()))}>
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
