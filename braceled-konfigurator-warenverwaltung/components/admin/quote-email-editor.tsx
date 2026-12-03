import { useId } from "react"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { BRACELED_EMAIL_FOOTER } from "@/lib/konfigurator/email-footer"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"

export function QuoteEmailEditor({ value, onChange, disabled }: {
  value: OrderEmailMessage
  onChange: (value: OrderEmailMessage) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="space-y-3 rounded-md border bg-muted/40 p-3">
      <label htmlFor={`${id}-subject`} className="grid gap-1.5 text-sm font-medium">
        Betreff
        <Input id={`${id}-subject`} maxLength={300} value={value.subject} disabled={disabled}
          onChange={(event) => onChange({ ...value, subject: event.target.value })} />
      </label>
      <label htmlFor={`${id}-body`} className="grid gap-1.5 text-sm font-medium">
        Mailtext
        <Textarea id={`${id}-body`} className="font-normal" maxLength={20000} rows={10} value={value.body} disabled={disabled}
          onChange={(event) => onChange({ ...value, body: event.target.value })} />
      </label>
      <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{BRACELED_EMAIL_FOOTER}</p>
    </div>
  )
}
