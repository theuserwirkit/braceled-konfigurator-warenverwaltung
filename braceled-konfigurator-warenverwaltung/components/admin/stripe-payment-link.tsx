"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"

export function StripePaymentLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <section className="space-y-2 rounded-md border p-3 text-sm sm:p-4" aria-label="Stripe-Zahlungslink">
      <h3 className="font-semibold">Stripe-Zahlungslink</h3>
      <p className="text-muted-foreground">Der Link startet Stripe Checkout für den vereinbarten Betrag. Die erfolgreiche Zahlung wird automatisch im Auftrag verbucht.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={async () => {
          try {
            await navigator.clipboard.writeText(url)
            setCopied(true)
          } catch {
            setCopied(false)
          }
        }}>{copied ? "Zahlungslink kopiert" : "Zahlungslink kopieren"}</Button>
        <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Zahlungslink öffnen</a>
      </div>
    </section>
  )
}
