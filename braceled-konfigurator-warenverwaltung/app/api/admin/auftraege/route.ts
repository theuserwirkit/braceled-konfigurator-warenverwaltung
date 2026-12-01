import { z } from "zod"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { createManualOfferDraft, processManualOffer } from "@/lib/konfigurator/manual-offer"

const existingOfferSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("send"), quoteId: z.number().int().positive(), reviewed: z.literal(true) }),
  z.object({ action: z.literal("sync"), quoteId: z.number().int().positive() }),
])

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
    if (payload && typeof payload === "object" && "emailFingerprint" in payload && !(await canAdmin(user))) {
      return Response.json({ success: false, error: "Keine Berechtigung für E-Mail-Anfragen." }, { status: 403 })
    }
    const existing = existingOfferSchema.safeParse(payload)
    if (!existing.success && payload && typeof payload === "object" && "action" in payload) {
      return Response.json({ success: false, error: "Bitte bestätige zuerst die Angebotsprüfung." }, { status: 422 })
    }
    const result = existing.success
      ? await processManualOffer(existing.data.quoteId, existing.data.action)
      : await createManualOfferDraft(payload, logo)
    return Response.json(result, { status: result.success ? 200 : 422 })
  } catch (error) {
    console.error("Manual offer request failed:", error)
    return Response.json({ success: false, error: "Die Verarbeitung ist fehlgeschlagen. Bitte erneut versuchen." }, { status: 500 })
  }
}
