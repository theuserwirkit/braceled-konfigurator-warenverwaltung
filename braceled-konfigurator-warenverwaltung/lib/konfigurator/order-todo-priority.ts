import { addWorkdays, formatDate, toBerlinDate } from "@/lib/utils/date"

export type OrderTodoPriority = "overdue" | "due_today" | "due_soon" | "scheduled"
export type OrderTodoDeadline = {
  day: Date
  label: string
  externalDate?: boolean
}

export type OrderTodo = {
  href: string
  action: string
  target: string
  detail?: string
  orderId?: number
  commissioned?: boolean
  customerAction?: string
  deadline?: string
  priority: OrderTodoPriority
}

export function orderTodoDay(value: string | Date | null | undefined) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return null
  return new Date(`${toBerlinDate(value)}T12:00:00`)
}

export function orderTodoDeadline(value: string | Date | null | undefined, label: string, externalDate = false) {
  const day = orderTodoDay(value)
  return day ? { day, label, externalDate } : undefined
}

export function orderResponseDeadline(value: string | Date | null | undefined, label: string) {
  const day = orderTodoDay(value)
  return day ? { day: addWorkdays(day, 1), label } : undefined
}

export function firstOrderDeadline(a: OrderTodoDeadline | undefined, b: OrderTodoDeadline | undefined) {
  if (!a || (b && b.day <= a.day)) return b
  return a
}

export function orderTodoUrgency(deadline: OrderTodoDeadline | undefined, today: Date): {
  sortAt: number
  priority: OrderTodoPriority
  deadline?: string
} {
  if (!deadline) return { priority: "scheduled", sortAt: Number.POSITIVE_INFINITY }
  const { day, label, externalDate } = deadline
  const priority = day < today ? "overdue" : day.getTime() === today.getTime() ? "due_today"
    : externalDate && day <= addWorkdays(today, 2) ? "due_soon" : "scheduled"
  return { priority, sortAt: day.getTime(), deadline: `${label} ${formatDate(day)}` }
}

const PRIORITY_ORDER = { overdue: 0, due_today: 1, due_soon: 2, scheduled: 3 } as const

export function compareOrderTodos(
  a: OrderTodo & { sortAt: number; openedAt: number },
  b: OrderTodo & { sortAt: number; openedAt: number },
) {
  return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
    a.sortAt - b.sortAt ||
    Number(Boolean(b.customerAction)) - Number(Boolean(a.customerAction)) ||
    a.openedAt - b.openedAt ||
    a.target.localeCompare(b.target, "de")
}

export function topCommissionedOrderTodos(todos: OrderTodo[]) {
  const top: OrderTodo[] = []
  const selectedOrderIds = new Set<number>()
  for (const todo of todos) {
    if (!todo.commissioned || todo.orderId == null || selectedOrderIds.has(todo.orderId)) continue
    selectedOrderIds.add(todo.orderId)
    top.push(todo)
    if (top.length === 3) break
  }
  return top
}
