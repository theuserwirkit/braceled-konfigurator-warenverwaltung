"use client"

import Link from "next/link"
import { ArrowRight, ChevronDown, ListChecks } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { topCommissionedOrderTodos, type OrderTodo } from "@/lib/konfigurator/order-todo-priority"
import { useOrderTodos } from "./order-todo-feed"
import { ORDER_TASK_COLORS, OrderTaskBadge } from "./order-todo-indicators"

const CARD_GRID = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"

function TodoLink({ todo }: { todo: OrderTodo }) {
  return (
    <Link href={todo.href} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border p-3 hover:bg-muted/50 focus-visible:outline-ring">
      <div className="min-w-0 space-y-1">
        <OrderTaskBadge todo={todo} />
        {todo.customerAction && <p className="break-words text-sm text-muted-foreground">{todo.customerAction}</p>}
        <p className="break-words text-sm text-muted-foreground">{todo.target}</p>
        {todo.detail && <p className="break-words text-sm text-muted-foreground">{todo.detail}</p>}
      </div>
      <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  )
}

export function OrderTodos({ compact = false }: { compact?: boolean }) {
  const current = useOrderTodos()
  const top = topCommissionedOrderTodos(current)
  const customerActions = current.filter((todo) => todo.customerAction)
  const customerPriority = customerActions[0]?.priority ?? "scheduled"
  const more = compact ? [] : current.filter((todo) => !top.includes(todo) && !todo.customerAction)
  const additionalCustomerActions = customerActions.filter((todo) => !top.includes(todo))
  const customerCount = customerActions.length

  return (
    <Card id="offene-to-dos" className="scroll-mt-24">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2"><ListChecks className="size-5" aria-hidden="true" /> Offene Tasks</CardTitle>
        {compact && <Link href="/warenverwaltung/auftraege#offene-to-dos" className="flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline">
          Alle Tasks ansehen <ArrowRight className="size-4" aria-hidden="true" />
        </Link>}
      </CardHeader>
      <CardContent className="space-y-4">
        <div role="status" aria-atomic="true">
          {customerCount > 0 && (
            <p className={`flex items-center gap-2 rounded-md border p-3 text-sm font-medium ${ORDER_TASK_COLORS[customerPriority]}`}>
              <span className={`size-2.5 shrink-0 rounded-full bg-current ${customerPriority === "scheduled" ? "motion-safe:animate-pulse" : ""}`} aria-hidden="true" />
              {customerCount === 1 ? "1 offener Task aus einer Kundenaktion" : `${customerCount} offene Tasks aus Kundenaktionen`}
            </p>
          )}
        </div>

        {top.length > 0 ? (
          <div className={CARD_GRID} aria-label="Dringendste beauftragte Aufgaben">
            {top.map((todo) => <TodoLink key={todo.href} todo={todo} />)}
          </div>
        ) : <p className="text-sm text-muted-foreground">Keine offenen Aufgaben aus beauftragten Aufträgen.</p>}

        {additionalCustomerActions.length > 0 && (
          <details className="group min-w-0 rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-ring">
              {additionalCustomerActions.length === 1 ? "1 offene Kundenaktion ansehen" : `${additionalCustomerActions.length} offene Kundenaktionen ansehen`}
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className={`${CARD_GRID} p-3 pt-0`}>
              {additionalCustomerActions.map((todo) => <TodoLink key={todo.href} todo={todo} />)}
            </div>
          </details>
        )}

        {more.length > 0 && (
          <details className="group min-w-0 rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-ring">
              {more.length === 1 ? "1 weiterer Task" : `${more.length} weitere Tasks`}
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className={`${CARD_GRID} p-3 pt-0`}>
              {more.map((todo) => <TodoLink key={todo.href} todo={todo} />)}
            </div>
          </details>
        )}

        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer font-medium">Wann ist ein Task fällig?</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Für interne Reaktionen wie Angebotsprüfung, Rechnungsversand und Probedruck-Kommentare hat das Team zwei Werktage. Eine frühere Versandfrist zieht die Reaktionsfrist vor.</li>
            <li>Für Packen, Druck und Versand zählt der frühere Termin aus geplanter Abholung und spätestem Versand laut Lieferpaket. Für Rückgaben zählt der Rückgabetermin.</li>
            <li>Gelb gilt ab vier Kalendertagen vor der Frist bis einschließlich Fälligkeitstag. Rot gilt ab dem Tag danach. Grün gilt ab fünf Kalendertagen Restfrist und für Tasks ohne feste Frist.</li>
            <li>Werktage sind Montag bis Freitag. Die Fristen richten sich nach dem Datum in Deutschland.</li>
          </ul>
        </details>
      </CardContent>
    </Card>
  )
}
