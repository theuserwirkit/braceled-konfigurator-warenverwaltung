import type { OrderTodo, OrderTodoPriority } from "@/lib/konfigurator/order-todo-priority"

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

export function customerActionColor(priority: OrderTodoPriority) {
  return priority === "scheduled" ? NEW_COLORS : PRIORITY_COLORS[priority]
}

export function OrderTodoCustomerBadge({ todo }: { todo: OrderTodo }) {
  if (!todo.customerAction) return null
  const pulse = todo.priority === "scheduled" ? "motion-safe:animate-pulse" : ""
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${customerActionColor(todo.priority)}`}>
      <span className={`size-2 shrink-0 rounded-full bg-current ${pulse}`} aria-hidden="true" />
      NEU: {todo.customerAction}
    </span>
  )
}

export function OrderTodoDeadlineBadge({ todo }: { todo: OrderTodo }) {
  if (!todo.deadline) return null
  const label = PRIORITY_LABELS[todo.priority]
  return (
    <span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-medium ${PRIORITY_COLORS[todo.priority]}`}>
      {label ? `${label} · ` : ""}{todo.deadline}
    </span>
  )
}
