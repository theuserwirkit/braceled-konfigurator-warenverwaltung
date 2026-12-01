import { z } from "zod"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { dispatchEmailOffers, MAX_DISPATCH_BODY_LENGTH } from "@/lib/konfigurator/email-offer-dispatch"
import { EMAIL_OFFER_MODES } from "@/lib/konfigurator/email-offer-draft"
import { emailFingerprintPattern } from "@/lib/konfigurator/email-offer-reference"
import { acceptEmailOfferData, createAcceptedEmailOfferDrafts, createManualOfferDraft, processManualOffer } from "@/lib/konfigurator/manual-offer"

export const maxDuration = 180

const fingerprint = z.string().regex(emailFingerprintPattern)
const quoteIds = z.array(z.number().int().positive().max(2147483647)).min(1).max(2)
const existingOfferSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("preview"), quoteId: z.number().int().positive(), reviewed: z.literal(true) }),
  z.object({ action: z.literal("send"), quoteId: z.number().int().positive(), previewId: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({ action: z.literal("reject"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("reimport"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("sync"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("refresh_pdf"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("accept_email_data"), emailFingerprint: fingerprint, data: z.unknown() }),
  z.object({
    action: z.literal("prepare_email_offers"), emailFingerprint: fingerprint, revision: z.uuid(),
    modes: z.array(z.enum(EMAIL_OFFER_MODES)).min(1).max(2).refine((modes) => new Set(modes).size === modes.length),
  }),
  z.object({
    action: z.literal("preview_email_offers"), emailFingerprint: fingerprint, quoteIds, reviewed: z.literal(true),
  }),
  z.object({
    action: z.literal("dispatch_email_offers"), emailFingerprint: fingerprint,
    quoteIds, previewId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    body: z.string().max(MAX_DISPATCH_BODY_LENGTH).optional(),
  }),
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
    const action = existing.data
    let result
    switch (action?.action) {
      case "accept_email_data":
        result = await acceptEmailOfferData(action.emailFingerprint, action.data, logo)
        break
      case "prepare_email_offers":
        result = await createAcceptedEmailOfferDrafts(action.emailFingerprint, action.revision, action.modes)
        break
      case "dispatch_email_offers":
        result = await dispatchEmailOffers(action.emailFingerprint, action.quoteIds, {
          kind: "send", previewId: action.previewId, body: action.body,
        })
        break
      case "preview_email_offers":
        result = await dispatchEmailOffers(action.emailFingerprint, action.quoteIds, { kind: "preview" })
        break
      case "refresh_pdf":
        if (!(await canAdmin(user))) return Response.json({ success: false, error: "Keine Berechtigung." }, { status: 403 })
        result = await processManualOffer(action.quoteId, action.action)
        break
      case "send":
        result = await processManualOffer(action.quoteId, action.action, action.previewId)
        break
      case "prepare":
      case "preview":
      case "reject":
      case "reimport":
      case "sync":
        result = await processManualOffer(action.quoteId, action.action)
        break
      default:
        result = await createManualOfferDraft(payload, logo)
    }
    return Response.json(result, { status: result.success ? 200 : 422 })
  } catch (error) {
    console.error("Manual offer request failed:", error)
    return Response.json({ success: false, error: "Die Verarbeitung ist fehlgeschlagen. Bitte erneut versuchen." }, { status: 500 })
  }
}
