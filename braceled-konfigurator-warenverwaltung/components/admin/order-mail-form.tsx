"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { BRACELED_EMAIL_FOOTER, stripBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import type { EmailRecipients, OrderEmailMessage } from "@/lib/konfigurator/order-email"
import { previewOrderMailRecipients } from "@/lib/actions/quotes"
import { EmailRecipientPreview } from "@/components/admin/quote-email-preview"

export function OrderMailForm({ quoteId, draft, attachment, label = "Freigeben und senden", send }: {
  quoteId: number
  draft: OrderEmailMessage
  attachment?: string | null
  label?: string
  send: (message: OrderEmailMessage, recipients: EmailRecipients) => Promise<{ success: boolean; error?: string }>
}) {
  const router = useRouter()
  const [message, setMessage] = useState(() => ({ ...draft, body: stripBraceledEmailFooter(draft.body) }))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [recipients, setRecipients] = useState<EmailRecipients | null>(null)
  const [previewRun, setPreviewRun] = useState(0)

  useEffect(() => {
    let active = true
    previewOrderMailRecipients(quoteId).then((result) => {
      if (!active) return
      setRecipients(result)
      if (!result) setError("Für diesen Auftrag ist keine Mailvorschau verfügbar.")
    }).catch(() => {
      if (active) setError("Die Empfänger konnten nicht geladen werden.")
    })
    return () => { active = false }
  }, [quoteId, previewRun])

  async function confirmSend() {
    if (pending || !recipients) return
    setError("")
    setPending(true)
    try {
      const result = await send(message, recipients)
      if (result.success) router.refresh()
      else setError(result.error || "Die Mail konnte nicht versendet werden.")
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  return (
    <section aria-label="Mailvorschau" className="space-y-3 rounded-lg border p-4">
      <p className="text-sm font-semibold">Mailvorschau</p>
      {recipients && <EmailRecipientPreview recipients={recipients} />}
      {attachment && <p className="text-sm text-muted-foreground">Anhang {attachment}</p>}
      <label className="grid gap-1 text-sm font-medium">
        Betreff
        <Input required maxLength={300} disabled={pending} value={message.subject}
          onChange={(event) => setMessage({ ...message, subject: event.target.value })} />
      </label>
      <label className="grid gap-1 text-sm font-medium">
        Nachricht
        <Textarea required maxLength={20000} rows={7} disabled={pending} value={message.body}
          onChange={(event) => setMessage({ ...message, body: event.target.value })} />
      </label>
      <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{BRACELED_EMAIL_FOOTER}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {error && <Button type="button" variant="outline" disabled={pending} onClick={() => {
          setRecipients(null)
          setError("")
          setPreviewRun((run) => run + 1)
        }}>Empfänger neu laden</Button>}
        <Button type="button" onClick={confirmSend} disabled={pending || !recipients || !message.subject.trim() || !message.body.trim()}>{pending ? "Wird gesendet …" : label}</Button>
      </div>
    </section>
  )
}
