import Link from "next/link"
import type { ReactNode } from "react"
import { FileText, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import type { EmailOfferPdfAction } from "@/lib/konfigurator/manual-offer"

export function OfferReviewCard({ caption, title, reference, children }: {
  caption: string
  title: ReactNode
  reference: string
  children?: ReactNode
}) {
  return (
    <section aria-label={caption} className="flex min-w-0 flex-col gap-4 rounded-lg border bg-muted/30 p-4">
      <header className="grid gap-1.5">
        <p className="text-sm font-medium text-muted-foreground">{caption}</p>
        <h4 className="wrap-anywhere text-base leading-snug font-semibold">{title}</h4>
        <p className="wrap-anywhere text-sm text-muted-foreground">{reference}</p>
      </header>
      {children && <div className="mt-auto grid gap-3">{children}</div>}
    </section>
  )
}

export function OfferReviewPdfActions({ quoteId, hasPdf, canManage, sevdeskOrderId, disabled, pendingAction, onAction, openPdfLabel }: {
  quoteId: number
  hasPdf: boolean
  canManage: boolean
  sevdeskOrderId?: string | null
  disabled: boolean
  pendingAction?: EmailOfferPdfAction
  onAction: (action: EmailOfferPdfAction, quoteId: number, expectedOrderId?: string) => void
  openPdfLabel?: string
}) {
  return (
    <div className="grid gap-2">
      {hasPdf ? (
        <Button asChild variant="outline" className="h-auto min-h-9 w-fit max-w-full whitespace-normal">
          <Link href={`/api/admin/quotes/${quoteId}/offer-pdf`} target="_blank" rel="noopener" aria-label={openPdfLabel}>
            <FileText className="size-4" /> Angebots-PDF öffnen
          </Link>
        </Button>
      ) : <p role="status" className="text-sm text-muted-foreground">Für dieses Angebot ist aktuell kein PDF hinterlegt.</p>}
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal text-destructive" disabled={disabled || !hasPdf}>
                {pendingAction === "delete_pdf" && <Loader2 className="size-4 animate-spin" />}
                PDF aus Angebot löschen
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>PDF aus Angebot löschen?</AlertDialogTitle>
                <AlertDialogDescription>
                  Wristlink entfernt die hinterlegte PDF-Datei. Das Angebot bleibt bestehen und das PDF kann erneut aus sevdesk abgerufen werden.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Abbrechen</AlertDialogCancel>
                <AlertDialogAction className="bg-destructive bg-none text-white hover:bg-destructive/90" disabled={disabled} onClick={() => onAction("delete_pdf", quoteId)}>
                  PDF löschen
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button type="button" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={disabled} onClick={() => onAction("refresh_pdf", quoteId)}>
            {pendingAction === "refresh_pdf" && <Loader2 className="size-4 animate-spin" />}
            PDF aus sevdesk neu abrufen
          </Button>
          {sevdeskOrderId && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={disabled}>
                  {pendingAction === "recreate_offer" && <Loader2 className="size-4 animate-spin" />}
                  Angebot in Sevdesk neu erstellen
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Angebot in Sevdesk neu erstellen?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Aus den gespeicherten Angebotsdaten wird ein neuer Entwurf mit eigener Angebotsnummer erstellt.
                    Danach wird sein PDF mit diesem Auftrag verknüpft.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Abbrechen</AlertDialogCancel>
                  <AlertDialogAction disabled={disabled} onClick={() => onAction("recreate_offer", quoteId, sevdeskOrderId)}>
                    Entwurf neu erstellen
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      )}
    </div>
  )
}
