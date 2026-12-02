"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowRight, ChevronDown, ListChecks } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { topCommissionedOrderTodos, type OrderTodo, type OrderTodoPriority } from "@/lib/konfigurator/order-todo-priority"

const PRIORITY_LABELS = {
  overdue: "Überfällig",
  due_today: "Heute fällig",
  due_soon: "Zeitkritisch",
  scheduled: null,
} satisfies Record<OrderTodoPriority, string | null>

const PRIORITY_COLORS = {
  overdue: "border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
  due_today: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100",
  due_soon: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100",
  scheduled: "border-border bg-muted/40 text-muted-foreground",
} satisfies Record<OrderTodoPriority, string>

const NEW_COLORS = "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"
const CARD_GRID = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"

function TodoLink({ todo }: { todo: OrderTodo }) {
  const priority = PRIORITY_LABELS[todo.priority]
  const color = todo.customerAction && todo.priority === "scheduled" ? NEW_COLORS : PRIORITY_COLORS[todo.priority]
  return (
    <Link href={todo.href} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border p-3 hover:bg-muted/50 focus-visible:outline-ring">
      <div className="min-w-0 space-y-1">
        {todo.customerAction && (
          <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${color}`}>
            <span className={`size-2 shrink-0 rounded-full bg-current ${todo.priority === "scheduled" ? "motion-safe:animate-pulse" : ""}`} aria-hidden="true" />
            NEU: {todo.customerAction}
          </span>
        )}
        <p className="text-sm font-semibold">{todo.action}</p>
        <p className="break-words text-sm text-muted-foreground">{todo.target}</p>
        {todo.detail && <p className="break-words text-sm text-muted-foreground">{todo.detail}</p>}
        {todo.deadline && (
          <span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-medium ${PRIORITY_COLORS[todo.priority]}`}>
            {priority ? `${priority} · ` : ""}{todo.deadline}
          </span>
        )}
      </div>
      <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  )
}

export function OrderTodos({ todos, compact = false }: { todos: OrderTodo[]; compact?: boolean }) {
  const [updates, setUpdates] = useState<{ initial: OrderTodo[]; todos: OrderTodo[] }>()
  const current = updates?.initial === todos ? updates.todos : todos

  useEffect(() => {
    let request: AbortController | null = null
    function refresh() {
      if (request || document.visibilityState !== "visible") return
      const controller = new AbortController()
      request = controller
      void fetch("/api/admin/auftraege/to-dos", { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (response.ok && !controller.signal.aborted) {
            const result = await response.json() as OrderTodo[]
            if (!controller.signal.aborted) setUpdates({ initial: todos, todos: result })
          }
        })
        .catch(() => undefined)
        .finally(() => { request = null })
    }
    const interval = window.setInterval(refresh, 30_000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      request?.abort()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [todos])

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
            <p className={`flex items-center gap-2 rounded-md border p-3 text-sm font-medium ${customerPriority === "scheduled" ? NEW_COLORS : PRIORITY_COLORS[customerPriority]}`}>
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
