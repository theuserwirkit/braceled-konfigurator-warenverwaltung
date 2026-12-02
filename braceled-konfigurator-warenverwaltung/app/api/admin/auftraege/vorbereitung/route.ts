import { canAdmin, getUser } from "@/lib/auth"
import { runOfferPreparationBatch } from "@/lib/konfigurator/offer-preparation-worker"

export const maxDuration = 180

export async function POST(request: Request) {
  const user = await getUser()
  if (!(await canAdmin(user)) || request.headers.get("x-braceled-staff") !== "1") {
    return Response.json({ error: "Keine Berechtigung." }, { status: 403 })
  }

  const result = await runOfferPreparationBatch()
  console.info("[admin:angebote-vorbereiten]", result.jobs)
  return Response.json(result, { status: result.ok ? 200 : 500 })
}
