"use client"

import { useId, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { saveOfferPaymentMode } from "@/lib/actions/offer-payment-mode"
import { STRIPE_FEE_RATE_OPTIONS, type StripeFeeRateBps } from "@/lib/konfigurator/stripe-offer-fee"
import { formatEur } from "@/lib/pricing/preis-engine"
import type { OfferPaymentMode } from "@/lib/konfigurator/types"

export function StripeFeeRateSelect({ value, onChange, disabled }: {
  value: StripeFeeRateBps
  onChange: (value: StripeFeeRateBps) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="grid grow gap-1.5 text-sm font-medium sm:max-w-xs">
      <label htmlFor={id}>Stripe-Aufschlag</label>
      <select id={id} value={value} disabled={disabled} onChange={(event) => {
        const option = STRIPE_FEE_RATE_OPTIONS.find((option) => String(option.value) === event.target.value)
        if (option) onChange(option.value)
      }} className="h-9 rounded-md border border-input bg-background px-2">
        {STRIPE_FEE_RATE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>
  )
}

export function QuoteOfferPaymentSettings({ quoteId, payment, stripeConfigured, feeRateBps, feeNetCents, pdfNeedsRefresh, hasSevdesk }: {
  quoteId: number
  payment: OfferPaymentMode
  stripeConfigured: boolean
  feeRateBps: StripeFeeRateBps
  feeNetCents: number | null
  pdfNeedsRefresh: boolean
  hasSevdesk: boolean
}) {
  const router = useRouter()
  const paymentId = useId()
  const [selected, setSelected] = useState(payment)
  const [selectedRate, setSelectedRate] = useState<StripeFeeRateBps>(payment === "stripe" ? feeRateBps : 0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const rateChanged = selected === "stripe" && selectedRate !== feeRateBps
  const refreshStripePdf = selected === "stripe" && selected === payment && !rateChanged && feeNetCents !== null && hasSevdesk
  const requiresUpdate = selected !== payment || rateChanged || (selected === "stripe" && feeNetCents === null) ||
    pdfNeedsRefresh || refreshStripePdf
  return (
    <form className="space-y-2 rounded-md border p-3 sm:p-4" onSubmit={async (event) => {
      event.preventDefault()
      if (pending || !requiresUpdate) return
      setPending(true)
      setError("")
      try {
        const result = await saveOfferPaymentMode(quoteId, selected, selected === "stripe" ? selectedRate : undefined)
        if (!result.success) setError(result.error || "Die Zahlungsart konnte nicht gespeichert werden.")
      } catch {
        setError("Die Zahlungsart konnte nicht gespeichert werden.")
      } finally {
        router.refresh()
        setPending(false)
      }
    }}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid grow gap-1.5 text-sm font-medium sm:max-w-xs">
          <label htmlFor={paymentId}>Zahlungsart im Angebot</label>
          <select id={paymentId} value={selected} disabled={pending} onChange={(event) => {
            setSelected(event.target.value as OfferPaymentMode)
            setError("")
          }} className="h-9 rounded-md border border-input bg-background px-2">
            <option value="manual">Rechnung / Überweisung</option>
            <option value="stripe" disabled={!stripeConfigured}>{stripeConfigured ? "Stripe" : "Stripe (nicht eingerichtet)"}</option>
          </select>
        </div>
        {selected === "stripe" && <StripeFeeRateSelect value={selectedRate} onChange={(rate) => {
          setSelectedRate(rate)
          setError("")
        }} disabled={pending || !stripeConfigured} />}
        <Button type="submit" variant="outline" disabled={!requiresUpdate || pending || (selected === "stripe" && !stripeConfigured)}>
          {pending ? "Wird übernommen …" : refreshStripePdf ? "Stripe-PDF aktualisieren" : "Zahlungsart übernehmen"}
        </Button>
      </div>
      {selected === "stripe" && <p className="text-sm text-muted-foreground">
        {selectedRate > 0
          ? <>Der Aufschlag wird auf den Nettobetrag berechnet{selected === payment && !rateChanged && feeNetCents !== null ? ` (${formatEur(feeNetCents / 100)} netto)` : ""}. </>
          : "Die Online-Zahlung ist ohne Aufschlag ausgewählt. "}
        Der Zahlungslink steht nach der Annahme bereit.
      </p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  )
}
