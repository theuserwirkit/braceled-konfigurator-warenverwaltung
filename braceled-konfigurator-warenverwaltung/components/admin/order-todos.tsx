"use client"

import Link from "next/link"
import { ArrowRight, ChevronDown, ListChecks } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { topCommissionedOrderTodos, type OrderTodo } from "@/lib/konfigurator/order-todo-priority"
import { useOrderTodos } from "./order-todo-feed"
import { customerActionColor, OrderTodoCustomerBadge, OrderTodoDeadlineBadge } from "./order-todo-indicators"

const CARD_GRID = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"

function TodoLink({ todo }: { todo: OrderTodo }) {
  return (
    <Link href={todo.href} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border p-3 hover:bg-muted/50 focus-visible:outline-ring">
      <div className="min-w-0 space-y-1">
        <OrderTodoCustomerBadge todo={todo} />
        <p className="text-sm font-semibold">{todo.action}</p>
        <p className="break-words text-sm text-muted-foreground">{todo.target}</p>
        {todo.detail && <p className="break-words text-sm text-muted-foreground">{todo.detail}</p>}
        <OrderTodoDeadlineBadge todo={todo} />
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
        <CardTitle className="flex items-center gap-2"><ListChecks className="size-5" aria-hidden="true" /> Offene To-dos</CardTitle>
        {compact && <Link href="/warenverwaltung/auftraege#offene-to-dos" className="flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline">
          Alle To-dos ansehen <ArrowRight className="size-4" aria-hidden="true" />
        </Link>}
      </CardHeader>
      <CardContent className="space-y-4">
        <div role="status" aria-atomic="true">
          {customerCount > 0 && (
            <p className={`flex items-center gap-2 rounded-md border p-3 text-sm font-medium ${customerActionColor(customerPriority)}`}>
              <span className={`size-2.5 shrink-0 rounded-full bg-current ${customerPriority === "scheduled" ? "motion-safe:animate-pulse" : ""}`} aria-hidden="true" />
              {customerCount === 1 ? "NEU: 1 Kundenaktion braucht eine Reaktion" : `NEU: ${customerCount} Kundenaktionen brauchen eine Reaktion`}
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
              {more.length === 1 ? "1 weiteres To-do" : `${more.length} weitere To-dos`}
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className={`${CARD_GRID} p-3 pt-0`}>
              {more.map((todo) => <TodoLink key={todo.href} todo={todo} />)}
            </div>
          </details>
        )}

        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer font-medium">Wann ist ein To-do fällig?</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Auf Annahme, Zahlung oder Probedruck-Kommentare reagiert das Team bis zum nächsten Arbeitstag. Ein früherer Versandtermin zieht die Frist vor.</li>
            <li>Für Packen, Druck und Versand zählt der frühere Termin aus geplanter Abholung und spätestem Versand laut Lieferpaket. Für Rückgaben zählt der Rückgabetermin.</li>
            <li>Gelb markiert heute fällige Aufgaben oder einen Versand- oder Rückgabetermin innerhalb von zwei Arbeitstagen. Rot erscheint ab dem Kalendertag nach Ablauf der Frist.</li>
            <li>Arbeitstage sind Montag bis Freitag. Die Fristen richten sich nach dem Datum in Deutschland.</li>
          </ul>
        </details>
      </CardContent>
    </Card>
  )
}
