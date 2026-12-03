"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { updateOrderInvoice } from "@/lib/actions/order-invoice"
import type { InvoiceReview } from "@/lib/konfigurator/invoice-review"
import { formatEur } from "@/lib/pricing/preis-engine"
import { formatDateTime } from "@/lib/utils/date"
import { Button } from "@/components/ui/button"
import { OrderMailForm } from "@/components/admin/order-mail-form"
import { Input } from "@/components/ui/input"

export function QuoteInvoiceReview({ quoteId, invoice, editable, agreedPrice = false, canPrepareStripeInvoice = false }: {
  quoteId: number
  invoice: InvoiceReview | null
  editable: boolean
  agreedPrice?: boolean
  canPrepareStripeInvoice?: boolean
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
        if (action.kind === "prepare") router.refresh()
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
      {editable && !hasPdf && !invoice?.sentAt && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {canPrepareStripeInvoice
              ? invoice?.creationStartedAt
                ? "Die Anlage wurde angestoßen. Rufe die zugehörige Rechnung aus sevdesk ab."
                : "Bereite die Rechnung aus dem bezahlten Angebot vor oder rufe einen bestehenden Beleg ab."
              : "Lege die Rechnung in sevdesk aus dem angenommenen Angebot an. Rufe sie anschließend hier ab."}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {canPrepareStripeInvoice && !invoice?.creationStartedAt && !chooseInvoice && (
              <Button type="button" disabled={pending} onClick={() => void submit({ kind: "prepare" })}>
                Rechnung in sevdesk vorbereiten
              </Button>
            )}
            <Button type="button" disabled={pending} onClick={() => void submit({ kind: "fetch", invoiceNumber: chooseInvoice ? invoiceNumber : undefined })}>
              Rechnung aus Sevdesk abrufen
            </Button>
          </div>
        </div>
      )}
      {chooseInvoice && <label className="grid max-w-xs gap-1 text-sm font-medium">
        Rechnungsnummer
        <Input value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} maxLength={100} disabled={pending} />
      </label>}
      {!hasPdf && !invoice?.sentAt && <p className="text-sm text-muted-foreground">
        {invoice?.created ? "Die Rechnung ist in sevdesk vorhanden. Rufe das PDF zur Prüfung ab." : "Die Rechnung wurde noch nicht abgerufen."}
      </p>}
      {revision && invoice && offerGrossCents != null && invoiceGrossCents != null && (
        <>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div><dt className="text-muted-foreground">{agreedPrice ? "Vereinbarter Gesamtpreis brutto" : "Angebotssumme brutto"}</dt><dd className="font-medium">{formatEur(offerGrossCents / 100)}</dd></div>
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
      {editable && hasPdf && !invoice?.sentAt && (
        <details className="text-sm">
          <summary className="cursor-pointer">Rechnung in sevdesk geändert?</summary>
          <Button type="button" variant="outline" className="mt-2" disabled={pending}
            onClick={() => void submit({ kind: "fetch", invoiceNumber: chooseInvoice ? invoiceNumber : undefined })}>
            Rechnung erneut abrufen
          </Button>
        </details>
      )}
      {invoice?.sentAt && <p className="text-sm">Rechnung versendet am {formatDateTime(invoice.sentAt)}.</p>}
      {editable && revision && invoice?.reviewedAt && !invoice.sentAt && <OrderMailForm
        key={revision}
        quoteId={quoteId}
        attachment={invoice.filename}
        draft={{
          subject: `Deine BraceLED-Rechnung${invoice.number ? ` ${invoice.number}` : ""}`,
          body: `Hallo,\n\nim Anhang findest du die Rechnung${invoice.number ? ` ${invoice.number}` : ""} für deinen BraceLED-Auftrag.${invoice.invoiceGrossCents === null ? "" : ` Die Rechnungssumme beträgt ${formatEur(invoice.invoiceGrossCents / 100)} brutto.`}\n\nDu findest das Rechnungs-PDF auch in deiner Auftragsübersicht. Falls noch eine Überweisung aussteht, findest du Zahlungsfrist, Bankverbindung und Verwendungszweck auf dem Beleg.`,
        }}
        send={(message, reviewedRecipients) => updateOrderInvoice(quoteId, { kind: "send", revision, message, reviewedRecipients })}
      />}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  )
}
