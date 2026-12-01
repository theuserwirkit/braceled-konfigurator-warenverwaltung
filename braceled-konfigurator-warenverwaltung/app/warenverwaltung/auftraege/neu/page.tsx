import Link from "next/link"
import { redirect } from "next/navigation"
import { ArrowLeft } from "lucide-react"
import { canEdit, getUser } from "@/lib/auth"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { ManualQuoteForm } from "@/components/admin/manual-quote-form"
import { Button } from "@/components/ui/button"
import { isStripeConfigured } from "@/lib/konfigurator/stripe"
import { getManualOfferConfigurationError } from "@/lib/konfigurator/manual-offer"

export const dynamic = "force-dynamic"

export default async function NeuerAuftragPage() {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")

  const quoteStats = await getQuoteRequestStats({ skipExpire: true })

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
          stripeConfigured={isStripeConfigured()}
          configurationError={getManualOfferConfigurationError()}
        />
      </div>
    </OperationsShell>
  )
}
