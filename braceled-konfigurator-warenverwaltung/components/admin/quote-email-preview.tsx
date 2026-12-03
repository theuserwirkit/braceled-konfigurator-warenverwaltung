import type { EmailRecipients } from "@/lib/konfigurator/order-email"

export function EmailRecipientPreview({ recipients }: { recipients: EmailRecipients }) {
  return (
    <dl className="space-y-1 break-words text-sm text-muted-foreground">
      <div><dt className="inline font-medium">Empfänger </dt><dd className="inline">{recipients.to}</dd></div>
      {recipients.cc.length > 0 && <div><dt className="inline font-medium">CC </dt><dd className="inline">{recipients.cc.join(", ")}</dd></div>}
    </dl>
  )
}

export function QuoteEmailPreview({ subject, body }: { subject: string; body?: string }) {
  return (
    <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
      <p className="break-words font-medium text-muted-foreground">Betreff: {subject}</p>
      {body !== undefined && <pre className="whitespace-pre-wrap break-words font-sans text-foreground">{body}</pre>}
    </div>
  )
}
