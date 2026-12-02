import { timingSafeEqual } from "node:crypto"
import { revalidatePath } from "next/cache"
import { expireStaleQuotes } from "@/lib/konfigurator/quote-expiry"
import { revalidateBookingPaths } from "@/lib/actions/quote-booking-internal"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  const expected = Buffer.from(`Bearer ${secret ?? ""}`)
  const actual = Buffer.from(request.headers.get("authorization") ?? "")
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    const result = await expireStaleQuotes()
    if (result.expired > 0 || result.releasedHolds > 0) {
      revalidateBookingPaths()
      revalidatePath("/angebot/[token]", "page")
    }
    console.info("[cron:angebote-ablaufen] Lauf abgeschlossen", result)
    return Response.json({ ok: result.stripeErrors === 0, ...result }, {
      status: result.stripeErrors > 0 ? 502 : 200,
    })
  } catch (error) {
    console.error("[cron:angebote-ablaufen] fehlgeschlagen:", error)
    return Response.json({ ok: false }, { status: 500 })
  }
}
