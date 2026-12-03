import { revalidatePath } from "next/cache"
import { Mail } from "lucide-react"
import { requireRole } from "@/lib/auth"
import { BILLING_COUNTRY_OPTIONS } from "@/lib/konfigurator/billing-country"
import { type getEmailOfferIntake, setEmailOfferReviewClosed } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX } from "@/lib/konfigurator/email-offer-reference"
import { EMAIL_OFFER_MODES } from "@/lib/konfigurator/email-offer-draft"
import { recoverForwardedEmailFields } from "@/lib/konfigurator/forwarded-email-fields"
import { getManualOfferConfigurationError } from "@/lib/konfigurator/manual-offer"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { ManualQuoteForm } from "@/components/admin/manual-quote-form"
import { EmailOfferDrafts } from "@/components/admin/email-offer-drafts"
import { EmailOfferClarificationNotes } from "@/components/admin/email-offer-clarification-notes"
import { EmailOfferSource } from "@/components/admin/email-offer-source"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"

export function OrderEmailInquiryForm({ intake, fingerprint }: {
  intake: NonNullable<Awaited<ReturnType<typeof getEmailOfferIntake>>>
  fingerprint: string
}) {
  const subject = intake.subject || "E-Mail ohne Betreff"
  const { config, suggestedEmail, reasons } = recoverForwardedEmailFields(
    intake.extracted_config, intake.customer_email, intake.source_text, intake.reasons,
  )
  const email = intake.customer_email ?? suggestedEmail ?? null
  const source = <EmailOfferSource source={intake.source_text} fields={config} email={email} />
  const closed = Boolean(intake.review_closed_at) || intake.status === "ready"
  const reviseModes = EMAIL_OFFER_MODES.filter((mode) =>
    intake.offers.some((offer) => offer.modus === mode && offer.revisable && offer.revise_pending))
  const availableModes = intake.status === "preparing" ? [] : EMAIL_OFFER_MODES.filter((mode) =>
    reviseModes.includes(mode) || !intake.offers.some((offer) => offer.modus === mode && offer.status !== "cancelled" && offer.status !== "expired"))
  const accepted = intake.accepted_data
  const saved = accepted ? {
    revision: accepted.revision, acceptedAt: accepted.acceptedAt,
    email: accepted.email, notes: accepted.notes, paymentMode: accepted.paymentMode,
    stripeFeeRateBps: accepted.stripeFeeRateBps, config: accepted.config,
  } : null
  const replyTo = intake.customer_email
    ? `mailto:${encodeURIComponent(intake.customer_email).replace(/%40/g, "@")}?subject=${encodeURIComponent(/^(re|aw):/i.test(subject) ? subject : `Re: ${subject}`)}`
    : undefined
  async function changeReviewStatus() {
    "use server"
    await requireRole(["ADMIN"])
    await setEmailOfferReviewClosed(fingerprint, !closed)
  }

  const questions = (
    <Card>
      <CardHeader><CardTitle>Rückfragen</CardTitle></CardHeader>
      <CardContent className="grid gap-3">
        {reasons.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-sm">
            {reasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        )}
        <EmailOfferClarificationNotes key={fingerprint} fingerprint={fingerprint} initialNotes={intake.clarification_notes} />
        {replyTo && <Button asChild size="sm" variant="outline"><a href={replyTo}><Mail /> Rückfrage im Mailprogramm öffnen</a></Button>}
        {intake.status !== "ready" && intake.status !== "preparing" && (
          <form action={changeReviewStatus}>
            <Button size="sm" variant="outline" className="w-full">{closed ? "Rückfragen wieder öffnen" : "Rückfragen erledigt"}</Button>
          </form>
        )}
      </CardContent>
    </Card>
  )

  return <ManualQuoteForm key={saved?.revision ?? fingerprint}
    billingCountries={BILLING_COUNTRY_OPTIONS}
    stripeConfigured={isStripeConfigured()}
    configurationError={getManualOfferConfigurationError()}
    emailReview={{
      fingerprint, extracted: config, email, subject, saved, availableModes, reviseModes, confirmBlocked: !closed,
      offers: <EmailOfferDrafts offers={intake.offers} />,
      source,
      questions,
    }}
  />
}
