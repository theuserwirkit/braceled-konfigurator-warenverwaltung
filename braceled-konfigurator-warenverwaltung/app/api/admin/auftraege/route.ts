import { z } from "zod"
import { formatZodError } from "@/lib/api-schemas"
import { readOfferLogo } from "@/lib/konfigurator/logo-storage"
import { enqueueOfferPreparation, type OfferPreparation } from "@/lib/konfigurator/offer-preparation-jobs"
import { startOfferPreparation } from "@/lib/konfigurator/offer-preparation-worker"
import { canAdmin, canEdit, getUser } from "@/lib/auth"
import { dispatchEmailOffers, MAX_DISPATCH_BODY_LENGTH } from "@/lib/konfigurator/email-offer-dispatch"
import { EMAIL_OFFER_MODES } from "@/lib/konfigurator/email-offer-draft"
import { emailFingerprintPattern } from "@/lib/konfigurator/email-offer-reference"
import { orderEmailMessageSchema } from "@/lib/konfigurator/order-email"
import { acceptEmailOfferData, manualSubmissionSchema, processEmailOfferPdf, processManualOffer } from "@/lib/konfigurator/manual-offer"

export const maxDuration = 180

const fingerprint = z.string().regex(emailFingerprintPattern)
const quoteIds = z.array(z.number().int().positive().max(2147483647)).min(1).max(2)
const existingOfferSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("preview"), quoteId: z.number().int().positive(), reviewed: z.literal(true) }),
  z.object({ action: z.literal("send"), quoteId: z.number().int().positive(), previewId: z.string().regex(/^[a-f0-9]{64}$/), message: orderEmailMessageSchema.optional() }),
  z.object({ action: z.literal("reject"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("reimport"), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("sync"), quoteId: z.number().int().positive() }),
  z.object({ action: z.enum(["delete_pdf", "refresh_pdf"]), quoteId: z.number().int().positive() }),
  z.object({ action: z.literal("recreate_offer"), quoteId: z.number().int().positive(), expectedOrderId: z.string().regex(/^\d{1,20}$/) }),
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
    subject: z.string().max(300).optional(),
  }),
])

async function acceptPreparation(job: Exclude<OfferPreparation, { kind: "email_import" }>) {
  const { id, enqueued } = await enqueueOfferPreparation(job)
  if (enqueued) startOfferPreparation(id)
  return Response.json({ success: true, jobId: id }, { status: 202 })
}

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
    if ((action?.action === "refresh_pdf" || action?.action === "delete_pdf" || action?.action === "recreate_offer") && !(await canAdmin(user))) {
      return Response.json({ success: false, error: "Keine Berechtigung." }, { status: 403 })
    }
    let result
    switch (action?.action) {
      case "accept_email_data":
        result = await acceptEmailOfferData(action.emailFingerprint, action.data, logo)
        break
      case "prepare_email_offers":
        return await acceptPreparation({
          kind: "email_drafts", fingerprint: action.emailFingerprint, revision: action.revision, modes: action.modes,
        })
      case "dispatch_email_offers":
        result = await dispatchEmailOffers(action.emailFingerprint, action.quoteIds, {
          kind: "send", previewId: action.previewId, body: action.body, subject: action.subject,
        })
        break
      case "preview_email_offers":
        result = await dispatchEmailOffers(action.emailFingerprint, action.quoteIds, { kind: "preview" })
        break
      case "delete_pdf":
        result = await processEmailOfferPdf(action.quoteId, action.action)
        break
      case "recreate_offer":
        return await acceptPreparation({ kind: "recreate_sevdesk_offer", quoteId: action.quoteId, expectedOrderId: action.expectedOrderId })
      case "refresh_pdf":
      case "prepare":
      case "reimport":
        return await acceptPreparation({ kind: "manual_action", quoteId: action.quoteId, action: action.action })
      case "send":
        result = await processManualOffer(action.quoteId, action.action, action.previewId, action.message)
        break
      case "preview":
      case "reject":
      case "sync":
        result = await processManualOffer(action.quoteId, action.action)
        break
      default: {
        const input = manualSubmissionSchema.safeParse(payload)
        if (!input.success) return Response.json({ success: false, error: formatZodError(input.error) }, { status: 422 })
        const useLogo = input.data.config.druck && input.data.config.druckArt !== "vollflaechig"
        const image = useLogo && logo ? await readOfferLogo(logo) : null
        if (image && "error" in image) return Response.json({ success: false, error: image.error }, { status: 422 })
        return await acceptPreparation({
          kind: "manual", input: input.data, logo: image && logo
            ? { name: logo.name, png: image.buffer.toString("base64") } : undefined,
        })
      }
    }
    return Response.json(result, { status: result.success ? 200 : 422 })
  } catch (error) {
    console.error("Manual offer request failed:", error)
    return Response.json({ success: false, error: "Die Verarbeitung ist fehlgeschlagen. Bitte erneut versuchen." }, { status: 500 })
  }
}
