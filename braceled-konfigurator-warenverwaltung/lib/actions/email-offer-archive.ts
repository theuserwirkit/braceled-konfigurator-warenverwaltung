"use server"

import { requireRole } from "@/lib/auth"
import { setEmailOfferArchived } from "@/lib/konfigurator/email-offer-intake"

export async function updateEmailOfferArchive(fingerprint: string, archived: boolean) {
  await requireRole(["ADMIN"])
  if (typeof fingerprint !== "string" || typeof archived !== "boolean") {
    return { success: false, error: "Ungültige Archivaktion." }
  }
  return setEmailOfferArchived(fingerprint, archived)
}
