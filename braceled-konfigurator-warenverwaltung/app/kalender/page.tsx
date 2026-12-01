import { getCalendarData, getBufferSettings } from "@/lib/actions/bookings"
import { getQuoteRequestStats } from "@/lib/actions/quotes"
import { CalendarView } from "@/components/calendar/calendar-view"
import { OperationsShell } from "@/components/dashboard/operations-shell"
import { isAuthenticated, getUser, canEdit } from "@/lib/auth"
import { redirect } from "next/navigation"

export default async function KalenderPage() {
  const authenticated = await isAuthenticated()
  if (!authenticated) redirect("/login")

  const user = await getUser()
  const userCanManageOrders = await canEdit(user)

  const [calendarData, bufferSettings, quoteStats] = await Promise.all([
    getCalendarData(),
    getBufferSettings(),
    userCanManageOrders ? getQuoteRequestStats() : Promise.resolve({}),
  ])

  return (
    <OperationsShell activeTab="kalender" quoteStats={quoteStats} userCanManageOrders={userCanManageOrders}>
      <CalendarView
        rentalEvents={calendarData.rentalEvents}
        saleEvents={calendarData.saleEvents}
        bandStock={calendarData.bandStock}
        baseStock={calendarData.baseStock}
        departureBufferDays={bufferSettings.departureBufferDays}
        returnBufferDays={bufferSettings.returnBufferDays}
      />
    </OperationsShell>
  )
}
