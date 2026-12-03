"use server"

import { z } from "zod"
import { requireRole } from "@/lib/auth"
import { setEmailOfferClarificationNotes, setEmailOfferReviewClosed } from "@/lib/konfigurator/email-offer-intake"
import { emailFingerprintPattern } from "@/lib/konfigurator/email-offer-reference"

const notesSchema = z.string().max(8_000).refine((value) => !value.includes("\u0000"))
const clarificationSchema = z.object({
  fingerprint: z.string().regex(emailFingerprintPattern),
  notes: notesSchema,
  previous: notesSchema.nullable(),
})

export async function updateEmailOfferReviewStatus(fingerprint: string, closed: boolean) {
  await requireRole(["ADMIN"])
  if (typeof fingerprint !== "string" || !emailFingerprintPattern.test(fingerprint) || typeof closed !== "boolean") {
    return { success: false, error: "Bitte prüfe die E-Mail-Anfrage." } as const
  }
  return setEmailOfferReviewClosed(fingerprint, closed)
}

export async function saveEmailOfferClarificationNotes(fingerprint: string, notes: string, previous: string | null) {
  await requireRole(["ADMIN"])
  const parsed = clarificationSchema.safeParse({ fingerprint, notes, previous })
  if (!parsed.success) return { success: false, error: "Bitte prüfe die Notiz. Es sind bis zu 8.000 Zeichen möglich." } as const
  return setEmailOfferClarificationNotes(parsed.data.fingerprint, parsed.data.notes.trim(), parsed.data.previous)
}
