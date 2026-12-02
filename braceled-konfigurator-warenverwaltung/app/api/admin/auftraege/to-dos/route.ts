import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { listOrderEmailIntakes } from "@/lib/konfigurator/email-offer-intake"
import { listOrderTodos } from "@/lib/konfigurator/order-todos"

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" }
  const user = await getUser()
  if (!user || !(await canEdit(user))) return Response.json({ error: "Kein Zugriff" }, { status: 403, headers })

  const admin = await canAdmin(user)
  const todos = await listOrderTodos(admin ? listOrderEmailIntakes() : Promise.resolve([]), admin)
  return Response.json(todos, { headers })
}
