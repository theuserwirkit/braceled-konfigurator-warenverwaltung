export function QuoteEmailPreview({ subject, body }: { subject: string; body?: string }) {
  return (
    <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
      <p className="break-words font-medium text-muted-foreground">Betreff: {subject}</p>
      {body !== undefined && <pre className="whitespace-pre-wrap break-words font-sans text-foreground">{body}</pre>}
    </div>
  )
}
