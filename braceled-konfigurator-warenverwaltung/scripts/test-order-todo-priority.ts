import assert from "node:assert/strict"
import {
  compareOrderTodos, firstOrderDeadline, orderResponseDeadline, orderTodoDay,
  orderTodoDeadline, orderTodoUrgency, topCommissionedOrderTodos, type OrderTodo,
} from "../lib/konfigurator/order-todo-priority"

const friday = orderTodoDay("2026-12-04")!
const monday = orderTodoDay("2026-12-07")!
const response = orderResponseDeadline("2026-12-04T20:00:00Z", "Antwort bis")

assert.equal(orderTodoDay("2026-12-03T23:10:00Z")?.getTime(), friday.getTime())
assert.equal(response?.day.getTime(), monday.getTime())
assert.equal(orderTodoUrgency(response, friday).priority, "due_soon", "Restfrist zählt in Kalendertagen")
assert.equal(orderTodoUrgency(response, monday).priority, "due_today")
assert.equal(orderTodoUrgency(response, orderTodoDay("2026-12-08")!).priority, "overdue")

for (const [deadline, expected] of [
  ["2026-12-05", "due_tomorrow"],
  ["2026-12-06", "due_soon"],
  ["2026-12-08", "due_soon"],
  ["2026-12-09", "scheduled"],
  ["2026-12-18", "scheduled"],
] as const) {
  assert.equal(orderTodoUrgency(orderTodoDeadline(deadline, "Versand spätestens"), friday).priority, expected)
}
assert.equal(orderTodoUrgency(undefined, friday).priority, "scheduled")

const earlierPickup = orderTodoDeadline("2026-12-04", "Abholung am")
assert.equal(firstOrderDeadline(response, earlierPickup), earlierPickup, "Fixer Versandtermin zieht die Reaktionsfrist vor")
assert.equal(orderTodoUrgency(earlierPickup, monday).priority, "overdue")

const todo = (href: string, orderId?: number, priority: OrderTodo["priority"] = "scheduled", commissioned = true) => ({
  href, orderId, priority, commissioned, action: href, target: href, sortAt: 1, openedAt: 1,
})
const queue = [
  todo("D", 4), todo("B", 2, "due_today"), todo("A", 1, "overdue"),
  todo("A-more", 1, "overdue"), todo("C", 3, "due_tomorrow"), todo("D-soon", 4, "due_soon"),
  { ...todo("New inquiry", 5, "overdue", false), customerAction: "Kundenanfrage" },
].sort(compareOrderTodos)
assert.deepEqual(topCommissionedOrderTodos(queue).map(({ href }) => href), ["A", "B", "C"])
assert.equal(queue[0].href, "New inquiry")
console.log("OK – Berliner Tagesgrenzen, Reaktions- und Logistikfristen, drei beauftragte Aufträge")
