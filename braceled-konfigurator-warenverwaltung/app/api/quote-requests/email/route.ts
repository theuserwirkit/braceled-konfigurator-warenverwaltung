import type { NextRequest } from "next/server"
import { unauthorizedResponse, verifyApiKey } from "@/lib/api-auth"
import { checkN8nApiRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { forwardedEmailSchema } from "@/lib/konfigurator/email-offer-intake"
import { recoverForwardedEmailFields } from "@/lib/konfigurator/forwarded-email-fields"

import { enqueueEmailImport } from "@/lib/konfigurator/offer-preparation-jobs"
import { startOfferPreparation } from "@/lib/konfigurator/offer-preparation-worker"

export const maxDuration = 180

export async function POST(request: NextRequest) {
  if (!verifyApiKey(request)) return unauthorizedResponse()

  const rateLimit = await checkN8nApiRateLimit(getClientIp(request))
  if (!rateLimit.success) return rateLimitResponse(rateLimit)

  const input = forwardedEmailSchema.safeParse(await request.json().catch(() => null))
  if (!input.success) {
    return Response.json({ error: "Ungültiger E-Mail-Import", fields: input.error.issues.map((issue) => issue.path) },
      { status: 400 })
  }

  const { email, sourceText, config, review } = input.data
  const recovered = recoverForwardedEmailFields(config, email, sourceText, review)
  const result = await enqueueEmailImport({ ...input.data, config: recovered.config, review: recovered.reasons })
  if (result.status === "preparing") {
    if (result.jobId) startOfferPreparation(result.jobId)
    return Response.json({ status: result.status }, { status: 202 })
  }
  return Response.json(result)
}
