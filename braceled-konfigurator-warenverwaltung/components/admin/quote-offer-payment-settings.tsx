"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { saveOfferPaymentMode } from "@/lib/actions/offer-payment-mode"
import { formatEur } from "@/lib/pricing/preis-engine"
import type { OfferPaymentMode } from "@/lib/konfigurator/types"

export function QuoteOfferPaymentSettings({ quoteId, payment, stripeConfigured, feeNetCents, pdfNeedsRefresh, hasSevdesk }: {
  quoteId: number
  payment: OfferPaymentMode
  stripeConfigured: boolean
  feeNetCents: number | null
  pdfNeedsRefresh: boolean
  hasSevdesk: boolean
}) {
  const router = useRouter()
  const [selected, setSelected] = useState(payment)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const refreshStripePdf = selected === "stripe" && selected === payment && Boolean(feeNetCents) && hasSevdesk
  const requiresUpdate = selected !== payment || (selected === "stripe" && !feeNetCents) || pdfNeedsRefresh || refreshStripePdf
  return (
    <form className="space-y-2 rounded-md border p-3 sm:p-4" onSubmit={async (event) => {
      event.preventDefault()
      if (pending || !requiresUpdate) return
      setPending(true)
      setError("")
      try {
        const result = await saveOfferPaymentMode(quoteId, selected)
        if (!result.success) setError(result.error || "Die Zahlungsart konnte nicht gespeichert werden.")
      } catch {
        setError("Die Zahlungsart konnte nicht gespeichert werden.")
      } finally {
        router.refresh()
        setPending(false)
      }
    }}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid grow gap-1.5 text-sm font-medium sm:max-w-xs">
          Zahlungsart im Angebot
          <select value={selected} disabled={pending} onChange={(event) => {
            setSelected(event.target.value as OfferPaymentMode)
            setError("")
          }} className="h-9 rounded-md border border-input bg-background px-2">
            <option value="manual">Rechnung / Überweisung</option>
            <option value="stripe" disabled={!stripeConfigured}>Stripe {stripeConfigured ? "(1,5 %)" : "(nicht eingerichtet)"}</option>
          </select>
        </label>
        <Button type="submit" variant="outline" disabled={!requiresUpdate || pending || (selected === "stripe" && !stripeConfigured)}>
          {pending ? "Wird übernommen …" : refreshStripePdf ? "Stripe-PDF aktualisieren" : "Zahlungsart übernehmen"}
        </Button>
      </div>
      {selected === "stripe" && <p className="text-sm text-muted-foreground">
        Das Angebot enthält 1,5 % Zahlungsabwicklung auf den Nettobetrag{selected === payment && feeNetCents ? ` (${formatEur(feeNetCents / 100)} netto)` : ""}.
        Der Zahlungslink steht nach der Annahme bereit.
      </p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  )
}
