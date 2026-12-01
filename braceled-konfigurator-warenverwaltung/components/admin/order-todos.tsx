import Link from "next/link"
import { ArrowRight, ChevronDown, ListChecks } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { OrderTodo } from "@/lib/konfigurator/order-todos"

const VISIBLE_TODOS = 6

function TodoLink({ todo }: { todo: OrderTodo }) {
  return (
    <Link href={todo.href} className="flex items-start justify-between gap-3 rounded-lg border p-3 hover:bg-muted/50 focus-visible:outline-ring">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-semibold">{todo.action}</p>
        <p className="truncate text-sm text-muted-foreground" title={todo.target}>{todo.target}</p>
        {todo.date && <Badge variant={todo.urgent ? "destructive" : "outline"}>{todo.date}</Badge>}
      </div>
      <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  )
}

export function OrderTodos({ todos }: { todos: OrderTodo[] }) {
  const next = todos.slice(0, VISIBLE_TODOS)
  const more = todos.slice(VISIBLE_TODOS)

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ListChecks className="size-5" aria-hidden="true" /> Offene To-dos</CardTitle>
      </CardHeader>
      <CardContent>
        {!next.length ? (
          <p className="text-sm text-muted-foreground">Keine offenen To-dos.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {next.map((todo) => <TodoLink key={todo.href + todo.action} todo={todo} />)}
            {more.length > 0 && (
              <details className="group min-w-0 rounded-lg border sm:col-span-2 lg:col-span-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-ring">
                  {more.length} {more.length === 1 ? "weiteres To-do" : "weitere To-dos"}
                  <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="grid gap-3 p-3 pt-0 sm:grid-cols-2 lg:grid-cols-3">
                  {more.map((todo) => <TodoLink key={todo.href + todo.action} todo={todo} />)}
                </div>
              </details>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
