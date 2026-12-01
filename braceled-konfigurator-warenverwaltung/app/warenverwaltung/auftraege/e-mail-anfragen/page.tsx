import Link from "next/link"
import { redirect } from "next/navigation"
import { ArrowLeft, ChevronRight } from "lucide-react"
import { canAdmin, getUser } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { listEmailOfferIntakes } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX, getEmailFingerprint } from "@/lib/konfigurator/email-offer-reference"
import { formatDate } from "@/lib/utils/date"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"

export const dynamic = "force-dynamic"

const PAGE_SIZE = 25
const number = new Intl.NumberFormat("de-DE")

export default async function EmailAnfragenPage({ searchParams }: {
  searchParams: Promise<{ erledigt?: string; seite?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canAdmin(user))) redirect("/warenverwaltung/auftraege")

  const { erledigt, seite } = await searchParams
  const closed = erledigt === "1"
  const page = seite && /^[1-9]\d{0,6}$/.test(seite) ? Number(seite) : 1
  const [quoteStats, rows] = await Promise.all([
    getQuoteRequestStats({ skipExpire: true }),
    listEmailOfferIntakes(closed, (page - 1) * PAGE_SIZE, PAGE_SIZE + 1),
  ])

  const doneHref = `${EMAIL_OFFER_INBOX}?erledigt=1`
  const pagingHref = (nextPage: number) => `${EMAIL_OFFER_INBOX}?${closed ? "erledigt=1&" : ""}seite=${nextPage}`
  const list = rows.slice(0, PAGE_SIZE)

  return (
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="space-y-5">
        <Button asChild size="sm" variant="ghost" className="-ml-2">
          <Link href="/warenverwaltung/auftraege"><ArrowLeft /> Zurück zu Aufträgen</Link>
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold">E-Mail-Anfragen</h2>
          <nav aria-label="Status der E-Mail-Anfragen" className="flex gap-2">
            <Button asChild size="sm" variant={closed ? "outline" : "default"}>
              <Link href={EMAIL_OFFER_INBOX} aria-current={closed ? undefined : "page"}>Rückfragen offen</Link>
            </Button>
            <Button asChild size="sm" variant={closed ? "default" : "outline"}>
              <Link href={doneHref} aria-current={closed ? "page" : undefined}>Rückfragen erledigt</Link>
            </Button>
          </nav>
        </div>
        <Card className="gap-0 py-0">
          {list.length ? (
            <ul className="divide-y">
              {list.map((intake) => {
                const { kontaktFirma, kontaktName, menge } = intake.extracted_config
                return (
                  <li key={intake.external_ref}>
                    <Link
                      href={`${EMAIL_OFFER_INBOX}/${getEmailFingerprint(intake.external_ref)}`}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-muted/50 focus-visible:outline-ring sm:grid-cols-[minmax(0,1fr)_8rem_9rem_auto]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{intake.subject || "E-Mail ohne Betreff"}</span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {[kontaktFirma || kontaktName, intake.customer_email].filter(Boolean).join(" · ") || "Kontakt offen"}
                        </span>
                      </span>
                      <span className="col-start-1 row-start-2 text-sm text-muted-foreground sm:col-auto sm:row-auto">
                        {menge == null ? "Menge offen" : `${number.format(menge)} Stück`}
                      </span>
                      <span className="hidden text-sm text-muted-foreground sm:block">{formatDate(intake.created_at)}</span>
                      <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-2 sm:col-auto sm:row-auto">
                        {intake.offer_count > 0 && (
                          <Badge variant="secondary">{intake.offer_count} {intake.offer_count === 1 ? "Angebot" : "Angebote"}</Badge>
                        )}
                        {!closed && intake.status !== "needs_review" && <Badge variant="outline">Importfehler</Badge>}
                        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">
              {page > 1 ? "Auf dieser Seite sind keine Anfragen." : closed ? "Keine Anfragen mit erledigten Rückfragen." : "Keine offenen Rückfragen."}
            </p>
          )}
        </Card>
        {(page > 1 || rows.length > PAGE_SIZE) && (
          <nav className="flex items-center justify-end gap-3" aria-label="Seiten der E-Mail-Anfragen">
            {page > 1 && <Button asChild size="sm" variant="outline"><Link href={pagingHref(page - 1)}>Zurück</Link></Button>}
            <span className="text-sm text-muted-foreground">Seite {page}</span>
            {rows.length > PAGE_SIZE && <Button asChild size="sm" variant="outline"><Link href={pagingHref(page + 1)}>Weiter</Link></Button>}
          </nav>
        )}
      </div>
    </OperationsShell>
  )
}
