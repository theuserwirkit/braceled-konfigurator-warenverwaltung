import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { ArrowLeft } from "lucide-react"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { ManualQuoteForm } from "@/components/admin/manual-quote-form"
import { Button } from "@/components/ui/button"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { getEmailOfferIntake } from "@/lib/konfigurator/email-offer-intake"
import { EMAIL_OFFER_INBOX } from "@/lib/konfigurator/email-offer-reference"
import { getManualOfferConfigurationError } from "@/lib/konfigurator/manual-offer"
import { BILLING_COUNTRY_OPTIONS } from "@/lib/konfigurator/billing-country"

export const dynamic = "force-dynamic"

export default async function NeuerAuftragPage({ searchParams }: {
  searchParams: Promise<{ mail?: string; modus?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")

  const { mail, modus } = await searchParams
  if (mail && !(await canAdmin(user))) redirect("/warenverwaltung/auftraege")

  if (mail) {
    const intake = await getEmailOfferIntake(mail)
    if (!intake) notFound()
    const offer = intake.offers.find((entry) => entry.modus === modus)
    if (offer) redirect(`/warenverwaltung/auftraege/${offer.id}`)
    redirect(`${EMAIL_OFFER_INBOX}/${mail}`)
  }
  const quoteStats = await getQuoteRequestStats()

  return (
    <OperationsShell activeTab="auftraege" quoteStats={quoteStats} userCanManageOrders>
      <div className="flex flex-col gap-6">
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="w-fit gap-2 -ml-2 text-muted-foreground hover:text-foreground"
        >
          <Link href="/warenverwaltung/auftraege">
            <ArrowLeft className="h-4 w-4" />
            Zurück zu Aufträgen
          </Link>
        </Button>

        <h2 className="text-2xl font-bold">Neuer Auftrag</h2>
        <ManualQuoteForm
          billingCountries={BILLING_COUNTRY_OPTIONS}
          stripeConfigured={isStripeConfigured()}
          configurationError={getManualOfferConfigurationError()}
        />
      </div>
    </OperationsShell>
  )
}
