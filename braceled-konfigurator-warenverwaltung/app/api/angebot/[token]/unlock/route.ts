import { NextRequest } from "next/server"
import { z } from "zod"
import { setAngebotAccess } from "@/lib/konfigurator/angebot-access"
import { isSameOriginOrderDocumentWrite, readCustomerOrder } from "@/lib/konfigurator/customer-order-access"
import { verifyPlzInput } from "@/lib/konfigurator/plz"
import { getQuoteAccessPlz } from "@/lib/konfigurator/kontakt-adresse"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const token = (await params).token.toLowerCase()
  if (!isSameOriginOrderDocumentWrite(request)) return new Response(null, { status: 403 })
  if (!z.uuid().safeParse(token).success) return new Response(null, { status: 404 })
  const ip = getClientIp(request)
  const rateLimit = await checkRateLimit(`angebot:unlock:${ip}:${token}`, 10, 15 * 60 * 1000)
  if (!rateLimit.success) return rateLimitResponse(rateLimit)

  const quote = await readCustomerOrder(token)
  if (!quote) {
    return Response.json({ error: "Anfrage nicht gefunden" }, { status: 404 })
  }

  const expectedPlz = getQuoteAccessPlz(quote.config_json)
  if (!expectedPlz) {
    return Response.json({ error: "Bitte bestätige zuerst deine E-Mail-Adresse." }, { status: 403 })
  }

  let body: { plz?: string }
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Ungültiger JSON-Body" }, { status: 400 })
  }

  const plz = typeof body?.plz === "string" ? body.plz.trim() : ""
  if (plz && plz.length <= 16) {
    const orderLimit = await checkRateLimit(`angebot:unlock:order:${token}`, 25, 15 * 60 * 1000)
    if (!orderLimit.success) return rateLimitResponse(orderLimit)
  }
  if (!plz || plz.length > 16 || !verifyPlzInput(plz, expectedPlz)) {
    return Response.json(
      { error: "Die Postleitzahl stimmt nicht mit deiner Firmenadresse überein." },
      { status: 403 },
    )
  }

  await setAngebotAccess(quote.public_token, expectedPlz)
  return Response.json({ success: true })
}
