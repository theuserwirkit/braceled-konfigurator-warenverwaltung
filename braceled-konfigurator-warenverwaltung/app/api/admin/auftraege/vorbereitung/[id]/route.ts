import { z } from "zod"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { getOfferPreparation } from "@/lib/konfigurator/offer-preparation-jobs"

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUser()
  if (!user || !(await canEdit(user))) return Response.json({ error: "Keine Berechtigung." }, { status: 403 })

  const { id } = await params
  const job = z.uuid().safeParse(id).success ? await getOfferPreparation(id) : null
  if (!job || (job.adminOnly && !(await canAdmin(user)))) {
    return Response.json({ error: "Angebotsvorbereitung nicht gefunden." }, { status: 404 })
  }
  return Response.json({ status: job.status, result: job.result }, { headers: { "Cache-Control": "no-store" } })
}
