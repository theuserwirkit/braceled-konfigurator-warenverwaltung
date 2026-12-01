import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { ArrowLeft, ArrowRight, Mail } from "lucide-react"
import { canAdmin, getUser, requireRole } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { getEmailOfferIntake, getRetryEmailOfferInput, setEmailOfferReviewClosed } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX, forwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { enqueueEmailImport } from "@/lib/konfigurator/offer-preparation-jobs"
import { startOfferPreparation } from "@/lib/konfigurator/offer-preparation-worker"
import { PendingEmailImport } from "@/components/admin/pending-email-import"
import { ManualQuoteForm } from "@/components/admin/manual-quote-form"
import { EmailOfferDrafts } from "@/components/admin/email-offer-drafts"
import { EMAIL_OFFER_MODES, EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import { getManualOfferConfigurationError } from "@/lib/konfigurator/manual-offer"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { formatDate } from "@/lib/utils/date"
import { getOrderPipelineSteps } from "@/lib/konfigurator/order-pipeline"
import { OrderPipelineStepper } from "@/components/admin/order-pipeline-stepper"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { EmailOfferSource } from "@/components/admin/email-offer-source"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export const dynamic = "force-dynamic"

export default async function EmailAnfragePage({ params, searchParams }: {
  params: Promise<{ fingerprint: string }>
  searchParams: Promise<{ auftrag?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canAdmin(user))) redirect("/warenverwaltung/auftraege")

  const [{ fingerprint }, { auftrag }] = await Promise.all([params, searchParams])
  const [intake, quoteStats] = await Promise.all([
    getEmailOfferIntake(fingerprint),
    getQuoteRequestStats(),
  ])
  if (!intake) notFound()

  const config = intake.extracted_config
  const importJobId = intake.status === "preparing" ? intake.active_job_id : null
  const source = <EmailOfferSource source={intake.source_text} fields={config} email={intake.customer_email} />
  const activeOffer = intake.offers.find((offer) => String(offer.id) === auftrag)
    ?? intake.offers.findLast((offer) => offer.status === "submitted")
  const pipelineSteps = getOrderPipelineSteps(activeOffer?.has_print ?? Boolean(config.druck), true)
  const closed = Boolean(intake.review_closed_at) || intake.status === "ready"
  const reviseModes = EMAIL_OFFER_MODES.filter((mode) =>
    intake.offers.some((offer) => offer.modus === mode && offer.revisable && offer.revise_pending))
  const availableModes = intake.status === "preparing" ? [] : EMAIL_OFFER_MODES.filter((mode) =>
    reviseModes.includes(mode) || !intake.offers.some((offer) => offer.modus === mode && offer.status !== "cancelled" && offer.status !== "expired"))
  const accepted = intake.accepted_data
  const saved = accepted ? {
    revision: accepted.revision, acceptedAt: accepted.acceptedAt,
    email: accepted.email, notes: accepted.notes, paymentMode: accepted.paymentMode, config: accepted.config,
  } : null
  const subject = intake.subject || "E-Mail ohne Betreff"
  const replyTo = intake.customer_email
    ? `mailto:${encodeURIComponent(intake.customer_email).replace(/%40/g, "@")}?subject=${encodeURIComponent(/^(re|aw):/i.test(subject) ? subject : `Re: ${subject}`)}`
    : undefined
  async function changeReviewStatus() {
    "use server"
    await requireRole(["ADMIN"])
    await setEmailOfferReviewClosed(fingerprint, !closed)
  }

  async function retry() {
    "use server"
    await requireRole(["ADMIN"])
    const input = await getRetryEmailOfferInput(forwardedEmailReference(fingerprint))
    if (!input) return
    const result = await enqueueEmailImport(input)
    if (result.status === "preparing" && result.jobId) startOfferPreparation(result.jobId)
    revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  }

  const questions = (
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
  )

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
        {importJobId && <PendingEmailImport id={importJobId} />}
        <Card className="gap-3 py-4">
          <CardHeader><CardTitle>Auftragsabwicklung</CardTitle></CardHeader>
          <CardContent className="grid gap-3">
            <OrderPipelineStepper steps={pipelineSteps} currentIndex={0} firstStepNumber={0} />
            {activeOffer && (
              <Button asChild size="sm" className="w-fit">
                <Link href={`/warenverwaltung/auftraege/${activeOffer.id}`}>
                  {activeOffer.email_sent || !activeOffer.has_pdf || activeOffer.revise_pending || importJobId ? "Auftrag öffnen" : "Weiter zur Freigabe"} · {EMAIL_OFFER_MODE_LABELS[activeOffer.modus]}
                  <ArrowRight />
                </Link>
              </Button>
            )}
          </CardContent>
        </Card>
        {importJobId ? source : <ManualQuoteForm key={saved?.revision ?? fingerprint}
          stripeConfigured={isStripeConfigured()}
          configurationError={getManualOfferConfigurationError()}
          emailReview={{
            fingerprint, extracted: config, email: intake.customer_email, subject, saved, availableModes, reviseModes,
            offers: <EmailOfferDrafts offers={intake.offers} />,
            source,
            questions,
          }}
        />}
      </div>
    </OperationsShell>
  )
}
