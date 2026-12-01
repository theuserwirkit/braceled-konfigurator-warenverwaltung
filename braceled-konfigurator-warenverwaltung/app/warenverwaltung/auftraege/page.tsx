import Link from "next/link"
import { Suspense } from "react"
import { redirect } from "next/navigation"
import { canEdit, getUser, canAdmin } from "@/lib/auth"
import { expireStaleQuotes } from "@/lib/quotes-internal"
import { getQuoteRequestStats, listPriorityFulfillmentOrders, listQuoteRequests } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { QuotesListPanel } from "@/components/dashboard/quotes-list-panel"
import { Button } from "@/components/ui/button"
import { EmailOfferReview } from "@/components/admin/email-offer-review"
import type { QuoteSource, QuoteStatus } from "@/lib/konfigurator/types"

export const dynamic = "force-dynamic"

export default async function AuftraegePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; source?: string; archiv?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")
  const userCanAdmin = await canAdmin(user)

  const params = await searchParams
  const statusFilter = params.status as QuoteStatus | "all" | "active" | "fulfillment_open" | undefined
  const sourceFilter = params.source as QuoteSource | "all" | undefined
  const showArchived = params.archiv === "1"

  const quoteFilters: {
    status?: QuoteStatus | "active" | "fulfillment_open"
    source?: QuoteSource
    archived?: boolean
  } = { archived: showArchived }
  if (sourceFilter && sourceFilter !== "all") quoteFilters.source = sourceFilter
  if (statusFilter && statusFilter !== "all") quoteFilters.status = statusFilter

  const [_, stats, quotes, priorityOrders, quoteStats] = await Promise.all([
    expireStaleQuotes(),
    getQuoteRequestStats({ skipExpire: true, archived: showArchived }),
    listQuoteRequests(quoteFilters, { skipExpire: true, tableView: true, limit: 100 }),
    showArchived ? Promise.resolve([]) : listPriorityFulfillmentOrders(3),
    getQuoteRequestStats({ skipExpire: true }),
  ])

  return (
    <OperationsShell
      activeTab="auftraege"
      quoteStats={quoteStats}
      userCanManageOrders
      headerActions={userCanAdmin && (
        <Button
          asChild
          variant="outline"
          size="lg"
          className="gap-2 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/20 hover:border-primary-foreground/30"
        >
          <Link href="/admin/einstellungen/e-mails">E-Mails</Link>
        </Button>
      )}
    >
      {userCanAdmin && !showArchived && (
        <Suspense fallback={null}>
          <EmailOfferReview />
        </Suspense>
      )}
      <QuotesListPanel
        quotes={quotes}
        stats={stats}
        priorityOrders={priorityOrders}
        statusFilter={statusFilter}
        sourceFilter={sourceFilter}
        showArchived={showArchived}
      />
    </OperationsShell>
  )
}
