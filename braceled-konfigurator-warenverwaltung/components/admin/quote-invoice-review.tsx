"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { updateOrderInvoice } from "@/lib/actions/order-invoice"
import type { InvoiceReview } from "@/lib/konfigurator/invoice-review"
import { formatEur } from "@/lib/pricing/preis-engine"
import { formatDateTime } from "@/lib/utils/date"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export function QuoteInvoiceReview({ quoteId, invoice, editable, canSend = false }: {
  quoteId: number
  invoice: InvoiceReview | null
  editable: boolean
  canSend?: boolean
}) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState("")
  const [chooseInvoice, setChooseInvoice] = useState(false)
  const [invoiceNumber, setInvoiceNumber] = useState("")
  const revision = invoice?.revision
  const offerGrossCents = invoice?.offerGrossCents
  const invoiceGrossCents = invoice?.invoiceGrossCents
  const hasPdf = Boolean(revision)
  const difference = offerGrossCents !== invoiceGrossCents

  async function submit(action: Parameters<typeof updateOrderInvoice>[1]) {
    if (pending) return
    setPending(true)
    setError("")
    try {
      const result = await updateOrderInvoice(quoteId, action)
      if (result.success) {
        setReviewed(false)
        setAcknowledged(false)
        setChooseInvoice(false)
        router.refresh()
      } else {
        setChooseInvoice(Boolean(result.chooseInvoice))
        setError(result.error ?? "Die Rechnungsaktion ist fehlgeschlagen.")
      }
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-4 rounded-lg border bg-muted/25 p-4">
      {invoice?.number && <p className="text-sm font-medium">sevdesk-Rechnung {invoice.number}</p>}
      {editable && !invoice?.sentAt && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending || invoice?.created} onClick={() => void submit({ kind: "create" })}>
            Rechnung in sevdesk erstellen
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => void submit({ kind: "fetch", invoiceNumber: chooseInvoice ? invoiceNumber : undefined })}>
            Rechnung aus sevdesk abrufen
          </Button>
        </div>
      )}
      {chooseInvoice && <label className="grid max-w-xs gap-1 text-sm font-medium">
        Rechnungsnummer
        <Input value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} maxLength={100} disabled={pending} />
      </label>}
      {!hasPdf && <p className="text-sm text-muted-foreground">
        {invoice?.created ? "Die Rechnung ist in sevdesk vorhanden. Rufe das PDF zur Prüfung ab." : "Die Rechnung wurde noch nicht abgerufen."}
      </p>}
      {revision && invoice && offerGrossCents != null && invoiceGrossCents != null && (
        <>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div><dt className="text-muted-foreground">Angebotssumme brutto</dt><dd className="font-medium">{formatEur(offerGrossCents / 100)}</dd></div>
            <div><dt className="text-muted-foreground">Rechnungssumme brutto</dt><dd className="font-medium">{formatEur(invoiceGrossCents / 100)}</dd></div>
          </dl>
          <Button asChild variant="outline">
            <Link href={`/api/admin/quotes/${quoteId}/invoice-pdf`} target="_blank" rel="noopener">Rechnungs-PDF öffnen</Link>
          </Button>
          {invoice.reviewedAt ? (
            <p className="text-sm">Rechnungsprüfung bestätigt am {formatDateTime(invoice.reviewedAt)}.{invoice.differenceAcknowledged && " Abweichende Gesamtsummen wurden bestätigt."}</p>
          ) : editable && (
            <div className="flex flex-col items-start gap-3 text-sm">
              {difference && <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:bg-amber-950/30">
                <input type="checkbox" className="mt-0.5" disabled={pending} checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                Mir ist bewusst, dass Angebot und Rechnung unterschiedliche Gesamtsummen haben.
              </label>}
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" disabled={pending} checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
                Ich habe die Rechnung geprüft.
              </label>
              <Button type="button" disabled={pending || !reviewed || (difference && !acknowledged)} onClick={() => void submit({
                kind: "review", revision, reviewed, acknowledgeDifference: acknowledged, offerGrossCents, invoiceGrossCents,
              })}>Rechnungsprüfung bestätigen</Button>
            </div>
          )}
        </>
      )}
      {invoice?.sentAt && <p className="text-sm">Rechnung versendet am {formatDateTime(invoice.sentAt)}.</p>}
      {canSend && revision && invoice?.reviewedAt && !invoice.sentAt && (
        <Button type="button" disabled={pending} onClick={() => void submit({ kind: "send", revision })}>
          Geprüfte Rechnung per E-Mail senden
        </Button>
      )}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  )
}
