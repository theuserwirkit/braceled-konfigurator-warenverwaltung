import { getStats, getBaseStats } from "@/lib/actions/bookings"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import {
  BookingModalProvider,
  OperationsHeaderActions,
} from "@/components/dashboard/operations-header-actions"
import { KPICards } from "@/components/dashboard/kpi-cards"
import { AvailabilityTable } from "@/components/dashboard/availability-table"
import { OrderTodos } from "@/components/admin/order-todos"
import { OrderTodoFeed } from "@/components/admin/order-todo-feed"
import { listOrderEmailIntakes } from "@/lib/konfigurator/email-offer-intake"
import { listOrderTodos } from "@/lib/konfigurator/order-todos"
import { isAuthenticated, getUser, canEdit, canAdmin } from "@/lib/auth"
import { redirect } from "next/navigation"

export default async function DashboardPage() {
  const authenticated = await isAuthenticated()

  if (!authenticated) {
    redirect("/login")
  }

  const user = await getUser()
  const userCanEdit = await canEdit(user)
  const userCanAdmin = await canAdmin(user)

  const [stats, baseStats, quoteStats, todos] = await Promise.all([
    getStats(),
    getBaseStats(),
    userCanEdit ? getQuoteRequestStats() : Promise.resolve({}),
    userCanEdit ? listOrderTodos(userCanAdmin ? listOrderEmailIntakes() : Promise.resolve([]), userCanAdmin) : [],
  ])

  return (
    <BookingModalProvider>
      <OperationsShell
        activeTab="overview"
        quoteStats={quoteStats}
        userCanManageOrders={userCanEdit}
        headerActions={
          <OperationsHeaderActions
            userCanEdit={userCanEdit}
            userCanAdmin={userCanAdmin}
          />
        }
      >
        <div className="flex flex-col gap-8">
          {userCanEdit && <OrderTodoFeed todos={todos}><OrderTodos compact /></OrderTodoFeed>}

          <section>
            <KPICards stats={stats} />
          </section>

          <section>
            <AvailabilityTable stats={stats} baseStats={baseStats} />
          </section>
        </div>
      </OperationsShell>
    </BookingModalProvider>
  )
}
