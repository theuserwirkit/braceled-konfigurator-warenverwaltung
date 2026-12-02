import type { OrderTodo, OrderTodoPriority } from "@/lib/konfigurator/order-todo-priority"

const PRIORITY_LABELS = {
  overdue: "Überfällig",
  due_today: "Heute fällig",
  due_tomorrow: "Morgen fällig",
  due_soon: "Zeitkritisch",
  scheduled: null,
} satisfies Record<OrderTodoPriority, string | null>

const URGENT_COLORS = "border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200"

export const ORDER_TASK_COLORS = {
  overdue: URGENT_COLORS,
  due_today: URGENT_COLORS,
  due_tomorrow: URGENT_COLORS,
  due_soon: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100",
  scheduled: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
} satisfies Record<OrderTodoPriority, string>

export function OrderTaskBadge({ todo }: { todo: OrderTodo }) {
  const label = PRIORITY_LABELS[todo.priority]
  return (
    <span className={`inline-block rounded-md border px-2.5 py-1.5 leading-snug ${ORDER_TASK_COLORS[todo.priority]}`}>
      <span className="block font-medium">
        {todo.customerAction && todo.priority === "scheduled" && (
          <span className="mr-1.5 inline-block size-2 rounded-full bg-current align-middle motion-safe:animate-pulse" aria-hidden="true" />
        )}
        Task: {todo.action}
      </span>
      {todo.deadline && (
        <span className="mt-0.5 block text-xs">{label ? `${label} · ` : ""}{todo.deadline}</span>
      )}
    </span>
  )
}
