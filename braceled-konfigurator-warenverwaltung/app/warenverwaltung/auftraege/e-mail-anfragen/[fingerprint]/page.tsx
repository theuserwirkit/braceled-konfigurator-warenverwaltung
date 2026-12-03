import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { canAdmin, getUser, requireRole } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { getEmailIntakeStatusLabel, getEmailOfferIntake, getRetryEmailOfferInput } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX, forwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { enqueueEmailImport } from "@/lib/konfigurator/offer-preparation-jobs"
import { startOfferPreparation } from "@/lib/konfigurator/offer-preparation-worker"
import { PendingEmailImport } from "@/components/admin/pending-email-import"
import { EMAIL_OFFER_MODE_LABELS } from "@/lib/konfigurator/email-offer-draft"
import { formatDate } from "@/lib/utils/date"
import { getOrderPipelineSteps } from "@/lib/konfigurator/order-pipeline"
import { OrderPipelineStepper } from "@/components/admin/order-pipeline-stepper"
import { OrderEmailInquiryForm } from "@/components/admin/order-email-inquiry-form"
import { EmailOfferReviewStatusBadge, EmailOfferReviewStatusProvider, EmailOfferWhileReviewOpen } from "@/components/admin/email-offer-review-status"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { EmailOfferSource } from "@/components/admin/email-offer-source"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { EmailIntakeArchiveButton } from "@/components/admin/email-intake-archive-button"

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
    ?? intake.offers.findLast((offer) => offer.email_sent)
    ?? intake.offers.findLast((offer) => offer.status === "submitted")
  const requestedPrint = Boolean(config.druck || (config.produkt === "textilband" && config.druckTextilband))
  const pipelineSteps = getOrderPipelineSteps(activeOffer?.has_print ?? requestedPrint, true)
  const closed = Boolean(intake.review_closed_at) || intake.status === "ready"
  const archived = Boolean(intake.archived_at) || intake.offer_sent
  const subject = intake.subject || "E-Mail ohne Betreff"
  const openLabel = intake.status === "error" ? "Importfehler" : intake.status === "preparing" ? "Im Import" : "Rückfragen offen"
  async function retry() {
    "use server"
    await requireRole(["ADMIN"])
    const input = await getRetryEmailOfferInput(forwardedEmailReference(fingerprint))
    if (!input) return
    const result = await enqueueEmailImport(input)
    if (result.status === "preparing" && result.jobId) startOfferPreparation(result.jobId)
    revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  }

  return <EmailOfferReviewStatusProvider key={fingerprint} initialClosed={closed}>
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="space-y-5">
        <Button asChild size="sm" variant="ghost" className="-ml-2">
          <Link href={archived ? `${EMAIL_OFFER_INBOX}?archiv=1` : EMAIL_OFFER_INBOX}><ArrowLeft /> Zurück zu E-Mail-Anfragen</Link>
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="break-words text-2xl font-bold">{subject}</h2>
            <p className="text-sm text-muted-foreground">Eingegangen am {formatDate(intake.created_at)}</p>
          </div>
          <div className="flex flex-wrap items-start gap-2">
            <EmailOfferReviewStatusBadge archived={archived} label={getEmailIntakeStatusLabel(intake)} openLabel={openLabel} />
            {!intake.offer_sent && <EmailIntakeArchiveButton fingerprint={fingerprint} archived={archived} />}
          </div>
        </div>
        {importJobId && <PendingEmailImport id={importJobId} />}
        {!archived && intake.status === "error" && (
          <EmailOfferWhileReviewOpen>
            <form action={retry}><Button size="sm" variant="outline">Import wiederholen</Button></form>
          </EmailOfferWhileReviewOpen>
        )}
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
        {importJobId ? source : <OrderEmailInquiryForm intake={intake} fingerprint={fingerprint} />}
      </div>
    </OperationsShell>
  </EmailOfferReviewStatusProvider>
}
