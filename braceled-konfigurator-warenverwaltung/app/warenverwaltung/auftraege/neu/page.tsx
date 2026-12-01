import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { ArrowLeft } from "lucide-react"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { ManualQuoteForm } from "@/components/admin/manual-quote-form"
import { EmailOfferSource } from "@/components/admin/email-offer-source"
import { Button } from "@/components/ui/button"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { getEmailOfferIntake } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX } from "@/lib/konfigurator/email-offer-reference"
import { getManualOfferConfigurationError } from "@/lib/konfigurator/manual-offer"

export const dynamic = "force-dynamic"

export default async function NeuerAuftragPage({ searchParams }: {
  searchParams: Promise<{ mail?: string; modus?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")

  const { mail, modus } = await searchParams
  if (mail && !(await canAdmin(user))) redirect("/warenverwaltung/auftraege")

  const [quoteStats, intake] = await Promise.all([
    getQuoteRequestStats({ skipExpire: true }),
    mail ? getEmailOfferIntake(mail) : Promise.resolve(null),
  ])
  if (mail && !intake) notFound()
  const draftMode = modus === "kauf" || modus === "miete" ? modus : intake?.extracted_config.modus
  const emailHref = mail ? `${EMAIL_OFFER_INBOX}/${mail}` : null
  if (intake && emailHref) {
    const offer = intake.offers.find((entry) => entry.modus === draftMode)
    if (offer) redirect(`/warenverwaltung/auftraege/${offer.id}`)
    if (!draftMode || intake.status === "ready" || intake.status === "preparing") {
      redirect(emailHref)
    }
  }

  const emailPrefill = mail && intake && draftMode ? {
    fingerprint: mail,
    config: intake.extracted_config,
    email: intake.customer_email,
    modus: draftMode,
    subject: intake.subject,
    reasons: intake.review_closed_at ? [] : intake.reasons,
  } : undefined

  return (
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="flex flex-col gap-6">
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="w-fit gap-2 -ml-2 text-muted-foreground hover:text-foreground"
        >
          <Link href={emailHref ?? "/warenverwaltung/auftraege"}>
            <ArrowLeft className="h-4 w-4" />
            {emailHref ? "Zurück zur E-Mail-Anfrage" : "Zurück zu Aufträgen"}
          </Link>
        </Button>

        <h2 className="text-2xl font-bold">Neuer Auftrag</h2>
        <ManualQuoteForm
          key={emailPrefill ? `${emailPrefill.fingerprint}:${emailPrefill.modus}` : "manual"}
          emailPrefill={emailPrefill}
          emailSource={intake && <EmailOfferSource source={intake.source_text} fields={intake.extracted_config} email={intake.customer_email} />}
          stripeConfigured={isStripeConfigured()}
          configurationError={getManualOfferConfigurationError()}
        />
      </div>
    </OperationsShell>
  )
}
