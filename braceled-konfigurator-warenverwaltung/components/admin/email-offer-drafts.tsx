import Link from "next/link"
import { FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EMAIL_OFFER_MODES, EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import type { LinkedOffer } from "@/lib/konfigurator/email-offer-intake"

export function EmailOfferDrafts({ offers }: { offers: LinkedOffer[] }) {
  return (
    <section id="anfragen-angebote" aria-labelledby="anfragen-angebote-titel" className="grid scroll-mt-4 gap-3 border-t pt-4">
      <h3 id="anfragen-angebote-titel" className="text-sm font-semibold">Angebotsentwürfe</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {EMAIL_OFFER_MODES.map((mode) => {
          const offer = offers.find((entry) => entry.modus === mode)
          return (
            <div key={mode} className="grid content-start gap-3 rounded-lg border p-4">
              <p className="text-sm font-medium">{EMAIL_OFFER_MODE_LABELS[mode]}</p>
              <p className="text-sm text-muted-foreground">
                {!offer ? "Entwurf ausstehend" : offer.email_sent ? "Versendet"
                  : offer.email_dispatch_key ? "Versand zur Bestätigung offen"
                  : offer.revise_pending ? "PDF mit akzeptierten Daten aktualisieren"
                  : offer.has_pdf ? "PDF zur Prüfung" : "PDF ausstehend"}
              </p>
              {offer?.rental_hold_pending && (
                <p className="text-sm text-amber-700 dark:text-amber-400">Mietbestand noch nicht reserviert.</p>
              )}
              {offer && (
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/warenverwaltung/auftraege/${offer.id}`}>
                      {offer.email_sent || !offer.has_pdf || offer.revise_pending ? "Auftrag öffnen" : "Zur Freigabe"} · {offer.sevdesk_order_number || `#${offer.id}`}
                    </Link>
                  </Button>
                  {offer.has_pdf && (
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/api/admin/quotes/${offer.id}/offer-pdf`} target="_blank" rel="noopener"><FileText /> PDF prüfen</Link>
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
