import { z } from "zod"
import { canEdit, getUser } from "@/lib/auth"
import { createAndSendManualOffer, retryManualOffer } from "@/lib/konfigurator/manual-offer"

export async function POST(request: Request) {
  const user = await getUser()
  if (!user) return Response.json({ success: false, error: "Bitte anmelden." }, { status: 401 })
  if (!(await canEdit(user)) || request.headers.get("x-braceled-staff") !== "1") {
    return Response.json({ success: false, error: "Keine Berechtigung." }, { status: 403 })
  }

  let payload: unknown
  let logo: File | null = null
  try {
    const body = await request.formData()
    payload = JSON.parse(String(body.get("payload")))
    const file = body.get("logo")
    if (file instanceof File && file.size > 0) logo = file
  } catch {
    return Response.json({ success: false, error: "Ungültige Auftragsdaten." }, { status: 400 })
  }

  try {
    const retry = z.object({ retryQuoteId: z.number().int().positive() }).safeParse(payload)
    const result = retry.success
      ? await retryManualOffer(retry.data.retryQuoteId)
      : await createAndSendManualOffer(payload, logo)
    return Response.json(result, { status: result.success ? 200 : 422 })
  } catch (error) {
    console.error("Manual offer request failed:", error)
    return Response.json({ success: false, error: "Die Verarbeitung ist fehlgeschlagen. Bitte erneut versuchen." }, { status: 500 })
  }
}
