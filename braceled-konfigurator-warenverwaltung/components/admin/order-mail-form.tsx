"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { BRACELED_EMAIL_FOOTER, stripBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"

export function OrderMailForm({ recipient, draft, attachment, label = "Freigeben und senden", send }: {
  recipient: string
  draft: OrderEmailMessage
  attachment?: string | null
  label?: string
  send: (message: OrderEmailMessage) => Promise<{ success: boolean; error?: string }>
}) {
  const router = useRouter()
  const [message, setMessage] = useState(() => ({ ...draft, body: stripBraceledEmailFooter(draft.body) }))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  return (
    <form className="space-y-3 rounded-lg border p-4" onSubmit={async (event) => {
      event.preventDefault()
      if (pending) return
      setError("")
      setPending(true)
      try {
        const result = await send(message)
        if (result.success) router.refresh()
        else setError(result.error || "Die Mail konnte nicht versendet werden.")
      } catch {
        setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
      } finally {
        setPending(false)
      }
    }}>
      <p className="text-sm font-semibold">Mailvorschau</p>
      <p className="text-sm text-muted-foreground">Empfänger {recipient}</p>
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
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">Signatur und Impressum</summary>
        <p className="mt-2 whitespace-pre-wrap break-words">{BRACELED_EMAIL_FOOTER}</p>
      </details>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button disabled={pending || !message.subject.trim() || !message.body.trim()}>{pending ? "Wird gesendet …" : label}</Button>
      </div>
    </form>
  )
}
