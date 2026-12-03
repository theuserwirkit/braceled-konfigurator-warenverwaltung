"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { EmailRecipientPreview, QuoteEmailPreview } from "@/components/admin/quote-email-preview"
import { adminCloseQuote, previewQuoteClosureEmail } from "@/lib/actions/quotes"

export function QuoteClosureDialog({ quoteId, action, disabled }: {
  quoteId: number
  action: Parameters<typeof previewQuoteClosureEmail>[1]
  disabled?: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<"preview" | "save" | null>(null)
  const [error, setError] = useState("")
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewQuoteClosureEmail>>>(null)
  const label = action.kind === "reject" ? "Ablehnen" : "Stornieren"

  function changeOpen(next: boolean) {
    if (busy) return
    setOpen(next)
    setPreview(null)
    setError("")
  }

  async function loadPreview() {
    setBusy("preview")
    setError("")
    setPreview(null)
    try {
      const draft = await previewQuoteClosureEmail(quoteId, action)
      setPreview(draft)
      if (!draft) setError("Für diesen Auftrag ist keine Mailvorschau verfügbar.")
    } catch {
      setError("Die Mailvorschau konnte nicht geladen werden.")
    } finally {
      setBusy(null)
    }
  }

  async function closeQuote(previewId?: string) {
    setBusy("save")
    setError("")
    try {
      const result = await adminCloseQuote(quoteId, action, previewId ? { previewId } : undefined)
      if (!result.success) {
        setError(result.error ?? "Der Auftrag konnte nicht aktualisiert werden.")
        return
      }
      setOpen(false)
      setPreview(null)
      router.refresh()
    } catch {
      setError("Der Auftrag konnte nicht aktualisiert werden. Bitte versuche es erneut.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><Button type="button" variant="destructive" disabled={disabled}>{label} …</Button></DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Auftrag {label.toLowerCase()}?</DialogTitle>
          <DialogDescription>Du kannst den Auftrag ohne Kundenmail schließen oder die Kundenmail vor dem Versand prüfen.</DialogDescription>
        </DialogHeader>
        {preview && <div className="min-w-0 space-y-3">
          <EmailRecipientPreview recipients={preview.recipients} />
          <QuoteEmailPreview subject={preview.subject} body={preview.body} />
        </div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="sm:flex-wrap">
          <Button type="button" variant="ghost" disabled={!!busy} onClick={() => changeOpen(false)}>Zurück</Button>
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => closeQuote()}>{label} ohne Mail</Button>
          {(!preview || error) && <Button type="button" disabled={!!busy} onClick={loadPreview}>
            {busy === "preview" ? "Vorschau wird geladen …" : preview ? "Mailvorschau neu laden" : "Mailvorschau öffnen"}
          </Button>}
          {preview && <Button type="button" variant="destructive" disabled={!!busy} onClick={() => closeQuote(preview.previewId)}>
            {busy === "save" ? "Wird verarbeitet …" : `${label} und Mail senden`}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
