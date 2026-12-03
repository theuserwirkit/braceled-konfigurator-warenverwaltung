"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import type { OrderTodo } from "@/lib/konfigurator/order-todo-priority"

const OrderTodoContext = createContext<OrderTodo[]>([])
const REFRESH_INTERVAL_MS = 60_000

export function useOrderTodos() {
  return useContext(OrderTodoContext)
}

export function OrderTodoFeed({ todos, children, live = true }: {
  todos: OrderTodo[]
  children: ReactNode
  live?: boolean
}) {
  const [updates, setUpdates] = useState<{ initial: OrderTodo[]; todos: OrderTodo[] }>()
  const current = live && updates?.initial === todos ? updates.todos : todos

  useEffect(() => {
    if (!live) return
    let request: AbortController | null = null
    let interval: number | undefined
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
    function scheduleRefresh() {
      window.clearInterval(interval)
      if (document.visibilityState === "visible") {
        interval = window.setInterval(refresh, REFRESH_INTERVAL_MS)
      }
    }
    function handleVisibilityChange() {
      refresh()
      scheduleRefresh()
    }
    scheduleRefresh()
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      request?.abort()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [live, todos])

  return <OrderTodoContext.Provider value={current}>{children}</OrderTodoContext.Provider>
}
