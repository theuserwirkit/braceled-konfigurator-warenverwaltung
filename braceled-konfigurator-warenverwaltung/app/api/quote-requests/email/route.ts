import type { NextRequest } from "next/server"
import { unauthorizedResponse, verifyApiKey } from "@/lib/api-auth"
import { checkN8nApiRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { forwardedEmailSchema, importForwardedEmail } from "@/lib/konfigurator/email-offer-intake"

export const maxDuration = 120

export async function POST(request: NextRequest) {
  if (!verifyApiKey(request)) return unauthorizedResponse()

  const rateLimit = await checkN8nApiRateLimit(getClientIp(request))
  if (!rateLimit.success) return rateLimitResponse(rateLimit)

  const input = forwardedEmailSchema.safeParse(await request.json().catch(() => null))
  if (!input.success) {
    return Response.json({ error: "Ungültiger E-Mail-Import", fields: input.error.issues.map((issue) => issue.path) },
      { status: 400 })
  }

  const result = await importForwardedEmail(input.data)
  const status = result.status === "busy" || result.status === "error" ? 503 : 200
  return Response.json(result, { status })
}
