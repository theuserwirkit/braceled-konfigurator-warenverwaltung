import { timingSafeEqual } from "node:crypto"
import { runOfferPreparation } from "@/lib/konfigurator/offer-preparation-worker"

export const dynamic = "force-dynamic"
export const maxDuration = 180

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  const expected = Buffer.from(`Bearer ${secret ?? ""}`)
  const actual = Buffer.from(request.headers.get("authorization") ?? "")
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const results = await Promise.allSettled(Array.from({ length: 3 }, () => runOfferPreparation()))
  const ok = results.every((result) => result.status === "fulfilled")
  const jobs = results.map((result) => result.status === "fulfilled" ? result.value : "worker_error")
  console.info("[cron:angebote-vorbereiten]", jobs)
  return Response.json({ ok, jobs }, { status: ok ? 200 : 500 })
}
