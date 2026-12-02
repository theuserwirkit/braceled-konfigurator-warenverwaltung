import { timingSafeEqual } from "node:crypto"
import { runOfferPreparationBatch } from "@/lib/konfigurator/offer-preparation-worker"

export const dynamic = "force-dynamic"
export const maxDuration = 180

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  const expected = Buffer.from(`Bearer ${secret ?? ""}`)
  const actual = Buffer.from(request.headers.get("authorization") ?? "")
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const result = await runOfferPreparationBatch()
  console.info("[cron:angebote-vorbereiten]", result.jobs)
  return Response.json(result, { status: result.ok ? 200 : 500 })
}
