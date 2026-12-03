"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { StripeFeeRateSelect } from "@/components/admin/quote-offer-payment-settings"
import { StripePaymentLink } from "@/components/admin/stripe-payment-link"
import { Button } from "@/components/ui/button"
import { releaseAcceptedQuoteStripeLink } from "@/lib/actions/offer-payment-mode"
import type { InvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getLateStripeLinkPreview, type StripeFeeRateBps } from "@/lib/konfigurator/stripe-offer-fee"
import { formatEur } from "@/lib/pricing/preis-engine"

export function QuoteReleaseStripeLink({ quoteId, updatedAt, price, invoice }: {
  quoteId: number
  updatedAt: string | null
  price: Record<string, unknown>
  invoice: InvoiceReview | null
}) {
  const router = useRouter()
  const [rate, setRate] = useState<StripeFeeRateBps>(0)
  const [releasedUrl, setReleasedUrl] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const preview = getLateStripeLinkPreview(price, rate)
  const hasInvoice = Boolean(invoice?.created || invoice?.creationStartedAt || invoice?.sentAt)
  const needsInvoiceCorrection = Boolean(hasInvoice && preview &&
    (rate !== 0 || invoice?.invoiceGrossCents !== preview.baseGrossCents))
  const amounts = preview && <dl className="grid gap-2 text-sm sm:grid-cols-2" aria-live="polite">
    <div><dt className="text-muted-foreground">Aufschlag netto</dt><dd>{formatEur(preview.feeNetCents / 100)}</dd></div>
    <div><dt className="text-muted-foreground">Gesamtbetrag brutto</dt><dd className="font-medium">{formatEur(preview.grossCents / 100)}</dd></div>
  </dl>

  if (releasedUrl) return <div className="space-y-3">
    <StripePaymentLink url={releasedUrl} />
    {amounts}
  </div>

  return (
    <form className="space-y-3 rounded-md border p-3 sm:p-4" onSubmit={async (event) => {
      event.preventDefault()
      if (pending || !preview || needsInvoiceCorrection) return
      setPending(true)
      setError("")
      try {
        const result = await releaseAcceptedQuoteStripeLink(quoteId, rate, updatedAt)
        if (result.success) {
          setReleasedUrl(result.url)
          router.refresh()
        } else setError(result.error)
      } catch {
        setError("Der Stripe-Zahlungslink konnte nicht freigeschaltet werden. Bitte erneut versuchen.")
      } finally {
        setPending(false)
      }
    }}>
      <h3 className="font-medium">Stripe-Zahlungslink</h3>
      <StripeFeeRateSelect value={rate} onChange={(next) => {
        setRate(next)
        setError("")
      }} disabled={pending} />
      {amounts}
      {!preview && <p className="text-sm text-destructive">Für diese Auswahl fehlt ein gültiger Zahlungsbetrag.</p>}
      {needsInvoiceCorrection && <p className="text-sm text-muted-foreground">
        {invoice?.invoiceGrossCents !== preview?.baseGrossCents
          ? "Rechnungsbetrag und vereinbarte Summe weichen ab. Bitte korrigiere die Rechnung vor der Freischaltung."
          : "Für die vorhandene Rechnung ist die Freischaltung ohne Aufschlag möglich."}
      </p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" variant="outline" disabled={pending || !preview || needsInvoiceCorrection}>
        {pending ? "Wird freigeschaltet …" : "Stripe-Zahlungslink freischalten"}
      </Button>
    </form>
  )
}
