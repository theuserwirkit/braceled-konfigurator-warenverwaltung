import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { ArrowLeft, FileText, Mail } from "lucide-react"
import { canAdmin, getUser, requireRole } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { getEmailOfferIntake, retryEmailOfferIntake, setEmailOfferReviewClosed } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX, forwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { PRODUCT_OPTIONS, STATION_OPTIONS } from "@/lib/konfigurator/product-info"
import { formatDate } from "@/lib/utils/date"
import { OrderPipelineStepper } from "@/components/admin/order-pipeline-stepper"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { EmailOfferSource } from "@/components/admin/email-offer-source"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export const dynamic = "force-dynamic"

const number = new Intl.NumberFormat("de-DE")
const modeLabel = { kauf: "Kauf", miete: "Miete" } as const
const draftAction = { kauf: "Kaufentwurf vorbereiten", miete: "Mietentwurf vorbereiten" } as const

export default async function EmailAnfragePage({ params }: { params: Promise<{ fingerprint: string }> }) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canAdmin(user))) redirect("/warenverwaltung/auftraege")

  const { fingerprint } = await params
  const [intake, quoteStats] = await Promise.all([
    getEmailOfferIntake(fingerprint),
    getQuoteRequestStats({ skipExpire: true }),
  ])
  if (!intake) notFound()

  const config = intake.extracted_config
  const closed = Boolean(intake.review_closed_at) || intake.status === "ready"
  const canPrepare = intake.status === "needs_review" || intake.status === "error"
  const modes = config.modus ? [config.modus] : (["kauf", "miete"] as const)
  const missingModes = modes.filter((mode) => !intake.offers.some((offer) => offer.modus === mode))
  const subject = intake.subject || "E-Mail ohne Betreff"
  const replyTo = intake.customer_email
    ? `mailto:${encodeURIComponent(intake.customer_email).replace(/%40/g, "@")}?subject=${encodeURIComponent(/^(re|aw):/i.test(subject) ? subject : `Re: ${subject}`)}`
    : undefined
  const facts = [
    ["Ansprechpartner", config.kontaktName],
    ["Firma", config.kontaktFirma],
    ["E-Mail", intake.customer_email],
    ["Telefon", config.kontaktTelefon],
    ["Firmenanschrift", [config.kontaktStrasse, [config.kontaktPlz, config.kontaktOrt].filter(Boolean).join(" ")].filter(Boolean).join(", ")],
    ["Produkt", PRODUCT_OPTIONS.find((option) => option.value === config.produkt)?.label],
    ["Menge", config.menge == null ? undefined : `${number.format(config.menge)} Stück`],
    ["Kauf oder Miete", config.modus ? modeLabel[config.modus] : undefined],
    ["Veranstaltung", config.szenario],
    ["Veranstaltungsort", config.veranstaltungsort],
    ["Eventbeginn", config.von ? formatDate(config.von) : undefined],
    ["Eventende", config.bis ? formatDate(config.bis) : undefined],
    ["Lieferland", config.land],
    ["Steuerung", STATION_OPTIONS.find((option) => option.value === config.station)?.label],
  ]

  async function changeReviewStatus() {
    "use server"
    await requireRole(["ADMIN"])
    await setEmailOfferReviewClosed(fingerprint, !closed)
  }

  async function retry() {
    "use server"
    await requireRole(["ADMIN"])
    await retryEmailOfferIntake(forwardedEmailReference(fingerprint))
    revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  }

  return (
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="space-y-5">
        <Button asChild size="sm" variant="ghost" className="-ml-2">
          <Link href={closed ? `${EMAIL_OFFER_INBOX}?erledigt=1` : EMAIL_OFFER_INBOX}><ArrowLeft /> Zurück zu E-Mail-Anfragen</Link>
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="break-words text-2xl font-bold">{subject}</h2>
            <p className="text-sm text-muted-foreground">Eingegangen am {formatDate(intake.created_at)}</p>
          </div>
          <Badge variant={closed ? "secondary" : "outline"}>
            {closed ? "Rückfragen erledigt" : intake.status === "preparing" ? "Im Import" : "Rückfragen offen"}
          </Badge>
        </div>
        <Card className="gap-3 py-4">
          <CardHeader><CardTitle>Auftragsabwicklung</CardTitle></CardHeader>
          <CardContent><OrderPipelineStepper steps={[{ key: "emailanfrage", label: "E-Mailanfrage" }]} currentIndex={0} firstStepNumber={0} /></CardContent>
        </Card>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]">
          <EmailOfferSource source={intake.source_text} fields={config} email={intake.customer_email} />
          <div className="grid gap-5">
            <Card>
              <CardHeader><CardTitle>Angebotsentwurf</CardTitle></CardHeader>
              <CardContent className="grid gap-3">
                {intake.offers.map((offer) => (
                  <Button asChild key={offer.id} variant="outline" className="justify-start">
                    <Link href={`/warenverwaltung/auftraege/${offer.id}`}>
                      <FileText /> {modeLabel[offer.modus]} · {offer.sevdesk_order_number || `Auftrag #${offer.id}`}
                      {offer.has_pdf ? " · PDF" : ""}
                    </Link>
                  </Button>
                ))}
                {canPrepare && missingModes.length > 0 && (
                  <>
                    <p className="text-sm text-muted-foreground">Öffnet „Neuer Auftrag“ mit den erkannten Daten. Versand nach Freigabe.</p>
                    {missingModes.map((mode) => (
                      <Button asChild key={mode} variant={mode === "miete" && missingModes.length === 2 ? "outline" : "default"}>
                        <Link href={`/warenverwaltung/auftraege/neu?mail=${fingerprint}&modus=${mode}`}>
                          <FileText /> {draftAction[mode]}
                        </Link>
                      </Button>
                    ))}
                  </>
                )}
                {!canPrepare && !intake.offers.length && (
                  <p className="text-sm text-muted-foreground">Kein verknüpfter Angebotsentwurf.</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Erkannte Daten</CardTitle></CardHeader>
              <CardContent>
                <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                  {facts.map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-sm text-muted-foreground">{label}</dt>
                      <dd className="break-words font-medium">{value || "Offen"}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Rückfragen</CardTitle></CardHeader>
              <CardContent className="grid gap-3">
                {intake.reasons.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-sm">
                    {intake.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
                  </ul>
                )}
                {replyTo && <Button asChild size="sm" variant="outline"><a href={replyTo}><Mail /> Rückfrage im Mailprogramm öffnen</a></Button>}
                {!closed && intake.status === "error" && (
                  <form action={retry}><Button size="sm" variant="outline" className="w-full">Import wiederholen</Button></form>
                )}
                {intake.status !== "ready" && intake.status !== "preparing" && (
                  <form action={changeReviewStatus}>
                    <Button size="sm" variant="outline" className="w-full">{closed ? "Rückfragen wieder öffnen" : "Rückfragen erledigt markieren"}</Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </OperationsShell>
  )
}
