import Link from "next/link"
import { Mail } from "lucide-react"
import { redirect } from "next/navigation"
import { canEdit, getUser, canAdmin } from "@/lib/auth"
import { getQuoteRequestStats, listQuoteRequests } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { QuotesListPanel } from "@/components/dashboard/quotes-list-panel"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { listOrderEmailIntakes } from "@/lib/konfigurator/email-offer-intake"
import { getEmailIntakeAction, listOrderTodos } from "@/lib/konfigurator/order-todos"
import { OrderTodos } from "@/components/admin/order-todos"
import { OrderTodoFeed } from "@/components/admin/order-todo-feed"
import { RunOfferPreparationButton } from "@/components/admin/run-offer-preparation-button"
import { EMAIL_OFFER_INBOX } from "@/lib/konfigurator/email-offer-reference"
import type { QuoteSource, QuoteStatus } from "@/lib/konfigurator/types"

export const dynamic = "force-dynamic"

export default async function AuftraegePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; source?: string; archiv?: string; q?: string | string[]; seite?: string }>
}) {
  const user = await getUser()
  if (!user) redirect("/login")
  if (!(await canEdit(user))) redirect("/warenverwaltung")
  const userCanAdmin = await canAdmin(user)

  const params = await searchParams
  const statusFilter = params.status as QuoteStatus | "all" | "active" | "fulfillment_open" | undefined
  const sourceFilter = params.source as QuoteSource | "all" | undefined
  const showArchived = params.archiv === "1"
  const search = (typeof params.q === "string" ? params.q : "").trim().slice(0, 120)
  const pageSize = 50
  const requestedPage = Number(params.seite)
  const page = Number.isSafeInteger(requestedPage) && Number.isSafeInteger(requestedPage * pageSize) && requestedPage > 0
    ? requestedPage : 1

  const quoteFilters: {
    status?: QuoteStatus | "active" | "fulfillment_open"
    source?: QuoteSource
    archived?: boolean
    search?: string
  } = { archived: showArchived, search }
  if (sourceFilter && sourceFilter !== "all") quoteFilters.source = sourceFilter
  if (statusFilter && statusFilter !== "all") quoteFilters.status = statusFilter

  const emailIntakesPromise = userCanAdmin && !showArchived ? listOrderEmailIntakes() : Promise.resolve([])
  const [quoteStats, archivedStats, quotes, emailIntakes, todos] = await Promise.all([
    getQuoteRequestStats(),
    showArchived ? getQuoteRequestStats({ archived: true }) : null,
    listQuoteRequests(quoteFilters, { tableView: true, limit: pageSize + 1, offset: (page - 1) * pageSize }),
    emailIntakesPromise,
    showArchived ? Promise.resolve([]) : listOrderTodos(emailIntakesPromise, userCanAdmin),
  ])
  const stats = archivedStats ?? quoteStats

  const openEmails = emailIntakes.filter((intake) =>
    !intake.review_closed_at && (intake.status === "needs_review" || intake.status === "error")
  ).length
  const emailRequests = emailIntakes.filter((intake) => !intake.has_quote)
  const showEmailRows = page === 1 &&
    (!sourceFilter || sourceFilter === "all" || sourceFilter === "n8n_email") &&
    (!statusFilter || ["all", "active", "submitted"].includes(statusFilter))
  const emailRows = showEmailRows ? emailRequests.slice(0, 100).map((intake) => ({
    ...intake, action: getEmailIntakeAction(intake),
  })) : []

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
      <OrderTodoFeed todos={todos} live={!showArchived}>
        {!showArchived && <div className="mb-6"><OrderTodos /></div>}
        {userCanAdmin && (
          <div className="mb-4 flex flex-wrap items-start gap-2">
            <Button asChild variant="outline">
              <Link href={EMAIL_OFFER_INBOX}>
                <Mail aria-hidden="true" /> E-Mail-Anfragen {!showArchived && <Badge variant="secondary">{openEmails} offene Rückfragen</Badge>}
              </Link>
            </Button>
            {!showArchived && <RunOfferPreparationButton />}
          </div>
        )}
        <QuotesListPanel
          quotes={quotes.slice(0, pageSize)}
          page={page}
          search={search}
          hasNextPage={quotes.length > pageSize}
          stats={stats}
          emailRows={emailRows}
          emailRequestCount={emailRequests.length}
          statusFilter={statusFilter}
          sourceFilter={sourceFilter}
          showArchived={showArchived}
        />
      </OrderTodoFeed>
    </OperationsShell>
  )
}
