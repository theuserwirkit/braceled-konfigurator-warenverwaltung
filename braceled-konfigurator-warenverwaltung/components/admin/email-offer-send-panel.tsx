"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { FileText, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { toast } from "@/hooks/use-toast"
import { submitOffer } from "@/components/admin/manual-quote-form"
import { EMAIL_OFFER_MODES, EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import type { LinkedOffer } from "@/lib/konfigurator/email-offer-intake"

export function EmailOfferSendPanel({ fingerprint, offers }: { fingerprint: string; offers: LinkedOffer[] }) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const outstanding = offers.find((offer) => offer.email_dispatch_key && (!offer.email_sent || !offer.sevdesk_synced))
  const dispatchOffers = outstanding ? offers.filter((offer) => offer.email_dispatch_key === outstanding.email_dispatch_key) : []
  const syncOnly = dispatchOffers.length > 0 && dispatchOffers.every((offer) => offer.email_sent)
  const selectable = (offer: LinkedOffer) => offer.status === "submitted" && offer.has_pdf && !offer.email_sent && !offer.email_dispatch_key && !offer.revise_pending
  const selected = outstanding ? dispatchOffers : offers.filter((offer) => selectable(offer) && selectedIds.includes(offer.id))
  const recipients = [...new Set(selected.map((offer) => offer.recipient.trim().toLowerCase()))]
  const canSend = recipients.length === 1 && !!recipients[0] && (syncOnly || reviewed)

  async function send() {
    if (pending || !canSend || !selected.length) return
    setPending(true)
    setError("")
    try {
      const result = await submitOffer({
        action: "dispatch_email_offers", emailFingerprint: fingerprint, quoteIds: selected.map((offer) => offer.id), reviewed: true,
      })
      router.refresh()
      if (!result.success) setError(result.error || "Die Verarbeitung ist fehlgeschlagen.")
      else {
        setSelectedIds([])
        toast({ title: syncOnly ? "sevDesk-Status aktualisiert" : selected.length > 1 ? "Beide Angebote in einer E-Mail versendet" : "Angebot versendet",
          description: result.syncPending ? "Der Versandstatus in sevDesk steht noch aus." : undefined })
      }
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte denselben Versand erneut versuchen.")
      router.refresh()
    } finally {
      setPending(false)
      setReviewed(false)
    }
  }

  return (
    <Card id="anfragen-angebote" className="scroll-mt-4">
      <CardHeader><CardTitle>Angebote und Versand</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {EMAIL_OFFER_MODES.map((mode) => {
            const offer = offers.find((entry) => entry.modus === mode)
            const chosen = offer != null && selected.some((entry) => entry.id === offer.id)
            return (
              <div key={mode} className="grid gap-3 rounded-lg border p-4">
                <label className="flex items-start gap-3 text-sm font-medium">
                  <input type="checkbox" className="mt-1" checked={chosen}
                    disabled={pending || Boolean(outstanding) || !offer || !selectable(offer)}
                    onChange={(event) => {
                      if (!offer) return
                      setSelectedIds((ids) => event.target.checked ? [...ids, offer.id] : ids.filter((id) => id !== offer.id))
                      setReviewed(false)
                    }} />
                  <span>{EMAIL_OFFER_MODE_LABELS[mode]}</span>
                </label>
                <p className="text-sm text-muted-foreground">
                  {!offer ? "Entwurf ausstehend" : offer.email_sent ? "Versendet"
                    : offer.email_dispatch_key ? "Versand zur Bestätigung offen"
                    : offer.revise_pending ? "PDF mit akzeptierten Daten aktualisieren"
                    : offer.has_pdf && offer.status === "submitted" ? "PDF zur Prüfung"
                    : offer.status === "submitted" ? "PDF ausstehend" : "Auftragsstatus prüfen"}
                </p>
                {offer?.rental_hold_pending && (
                  <p className="text-sm text-amber-700 dark:text-amber-400">Mietbestand noch nicht reserviert.</p>
                )}
                {offer && <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline"><Link href={`/warenverwaltung/auftraege/${offer.id}`}>
                    {offer.sevdesk_order_number || `Auftrag #${offer.id}`}
                  </Link></Button>
                  {offer.has_pdf && <Button asChild size="sm" variant="outline">
                    <Link href={`/api/admin/quotes/${offer.id}/offer-pdf`} target="_blank" rel="noopener"><FileText /> PDF prüfen</Link>
                  </Button>}
                </div>}
              </div>
            )
          })}
        </div>
        {recipients.length > 1 && <p role="alert" className="text-sm text-destructive">Die Angebote haben unterschiedliche Empfängeradressen.</p>}
        {recipients.length === 1 && !syncOnly && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={reviewed} disabled={pending}
              onChange={(event) => setReviewed(event.target.checked)} />
            <span>Ich habe {selected.length === 2 ? "beide PDFs" : "das PDF"} geprüft und gebe den Versand an <strong>{recipients[0]}</strong> frei.</span>
          </label>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {(outstanding || offers.some(selectable)) && (
          <Button type="button" className="w-fit" disabled={pending || !canSend} onClick={send}>
            {pending && <Loader2 className="size-4 animate-spin" />}
            {syncOnly ? "sevDesk-Status aktualisieren"
              : outstanding ? "Versand erneut prüfen"
              : selected.length === 2 ? "Beide Angebote gemeinsam versenden" : "Ausgewähltes Angebot versenden"}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
