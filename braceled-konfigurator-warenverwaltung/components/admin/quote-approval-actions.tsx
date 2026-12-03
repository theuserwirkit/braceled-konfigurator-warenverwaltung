"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Loader2 } from "lucide-react"
import {
  adminApproveQuote,
  previewQuoteApprovalEmail,
} from "@/lib/actions/quotes"
import { REJECTION_REASONS, type RejectionReasonId } from "@/lib/konfigurator/rejection-reasons"
import type { OfferPaymentMode, QuoteSource, QuoteStatus } from "@/lib/konfigurator/types"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { EmailRecipientPreview } from "@/components/admin/quote-email-preview"
import { stripBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import { QuoteEmailEditor } from "@/components/admin/quote-email-editor"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"
import { QuoteOfferPdfUpload } from "@/components/admin/quote-offer-pdf-upload"
import { QuoteClosureDialog } from "@/components/admin/quote-closure-dialog"

export function QuoteApprovalActions({
  quoteId,
  status,
  source,
  forwardedEmail = false,
  stripeConfigured,
  paymentMode = "manual",
  stripeOfferPrepared = false,
  paymentSettingsPending = false,
  offerPdfFilename,
  sevdeskConfigured = false,
  sevdeskOrderNumber,
  embedded = false,
}: {
  quoteId: number
  status: QuoteStatus
  source: QuoteSource
  forwardedEmail?: boolean
  stripeConfigured: boolean
  paymentMode?: OfferPaymentMode
  stripeOfferPrepared?: boolean
  paymentSettingsPending?: boolean
  offerPdfFilename?: string | null
  sevdeskConfigured?: boolean
  sevdeskOrderNumber?: string | null
  embedded?: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState<"preview" | "approve" | null>(null)
  const [reasonId, setReasonId] = useState<RejectionReasonId>("nicht_lieferbar")
  const [error, setError] = useState<string | null>(null)
  const [approvePreview, setApprovePreview] = useState<Awaited<ReturnType<typeof previewQuoteApprovalEmail>>>(null)
  const [approvalDraft, setApprovalDraft] = useState<OrderEmailMessage | null>(null)

  const skipStripe = paymentMode === "manual"
  const isLegacyEmail = source === "n8n_email" && !forwardedEmail
  const needsImportPdf = !isLegacyEmail && (!offerPdfFilename || !sevdeskOrderNumber)
  const approvalMessage = approvalDraft ?? approvePreview
  const paymentNeedsPreparation = paymentSettingsPending || (!skipStripe && (!stripeConfigured || !stripeOfferPrepared))

  async function loadApprovalPreview() {
    setLoading("preview")
    setError(null)
    setApprovePreview(null)
    setApprovalDraft(null)
    try {
      const preview = await previewQuoteApprovalEmail(quoteId, paymentMode)
      if (preview) setApprovePreview({ ...preview, body: stripBraceledEmailFooter(preview.body) })
      else setError("Für dieses Angebot ist keine Mailvorschau verfügbar.")
    } catch {
      setError("Die Mailvorschau konnte nicht geladen werden.")
    } finally {
      setLoading(null)
    }
  }

  async function handleApprove() {
    if (!approvePreview || !approvalMessage) return
    setLoading("approve")
    setError(null)
    try {
      const result = await adminApproveQuote(quoteId, {
        skipStripe,
        previewId: approvePreview.previewId,
        message: { subject: approvalMessage.subject, body: approvalMessage.body },
      })
      if (!result.success) {
        setError(result.error || "Die Angebotsmail konnte nicht versendet werden.")
        return
      }
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verbindungsfehler")
    } finally {
      setLoading(null)
    }
  }

  if (status === "payment_pending" || status === "approved") {
    return <QuoteClosureDialog quoteId={quoteId} action={{ kind: "cancel" }} />
  }
  if (status !== "submitted") return null

  const content = (
    <div className="space-y-4">
      {error && <p className="text-sm text-destructive">{error}</p>}

      <Card className="border-emerald-200 dark:border-emerald-900">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg text-emerald-800 dark:text-emerald-200">Angebot versenden</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isLegacyEmail && (
            <p className="text-sm text-muted-foreground">
              Der Kunde erhält das Angebot und kann es auf seiner Angebotsseite annehmen (AGB-Bestätigung).
              Erst danach wird bezahlt. Die Reservierung läuft nach 7 Tagen ohne Annahme ab.
            </p>
          )}
          {paymentNeedsPreparation && <p className="text-sm text-destructive">
            Bitte die Zahlungsart im Angebotsentwurf übernehmen.
          </p>}

          {forwardedEmail ? (
            offerPdfFilename && (
              <div className="space-y-1 rounded-md border p-3 text-sm">
                <p>sevDesk-Angebot {sevdeskOrderNumber}</p>
                <a
                  href={`/api/admin/quotes/${quoteId}/offer-pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline"
                >
                  {offerPdfFilename}
                </a>
              </div>
            )
          ) : (
            <QuoteOfferPdfUpload
              quoteId={quoteId}
              filename={offerPdfFilename ?? null}
              sevdeskConfigured={sevdeskConfigured}
              sevdeskOrderNumber={sevdeskOrderNumber}
              stripe={paymentMode === "stripe"}
            />
          )}

          {needsImportPdf && (
            <p className="text-sm text-muted-foreground">Das sevDesk-PDF muss vor der Freigabe fertig sein.</p>
          )}
          <Button type="button" onClick={loadApprovalPreview} variant={approvePreview ? "outline" : "default"}
            disabled={loading !== null || needsImportPdf || paymentNeedsPreparation}>
            {loading === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : approvePreview ? "Vorschau neu laden" : "Mailvorschau öffnen"}
          </Button>
          {approvePreview && approvalMessage && <div className="space-y-3">
            <EmailRecipientPreview recipients={approvePreview.recipients} />
            {approvePreview.attachment && <a href={`/api/admin/quotes/${quoteId}/offer-pdf`} target="_blank"
              rel="noreferrer" className="block text-sm text-primary underline">{approvePreview.attachment}</a>}
            <QuoteEmailEditor value={approvalMessage} onChange={setApprovalDraft} disabled={loading !== null} />
            <Button type="button" onClick={handleApprove} disabled={loading !== null || needsImportPdf || paymentNeedsPreparation ||
              !approvalMessage.subject.trim() || !approvalMessage.body.trim()}>
              {loading === "approve" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Angebotsmail freigeben und senden"}
            </Button>
          </div>}
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg text-destructive">Ablehnung</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Ablehnungsgrund</Label>
            <Select value={reasonId} onValueChange={(v) => setReasonId(v as RejectionReasonId)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REJECTION_REASONS.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <QuoteClosureDialog quoteId={quoteId} action={{ kind: "reject", reasonId }} disabled={loading !== null} />
        </CardContent>
      </Card>
    </div>
  )

  return embedded ? content : <div className="space-y-4">{content}</div>
}
