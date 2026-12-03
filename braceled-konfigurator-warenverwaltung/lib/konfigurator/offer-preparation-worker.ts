import "server-only"

import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { after } from "next/server"
import { getDb } from "@/lib/db"
import { importForwardedEmail } from "./email-offer-intake"
import { EMAIL_OFFER_INBOX, forwardedEmailReference } from "./email-offer-reference"
import { createAcceptedEmailOfferDrafts, createManualOfferDraft, processEmailOfferPdf, processManualOffer } from "./manual-offer"
import { prepareConfiguratorQuoteDraft } from "./sevdesk-draft"
import type { OfferPreparation } from "./offer-preparation-jobs"

const maxAttempts = 3

async function execute(job: OfferPreparation, jobId: string, leaseToken: string) {
  switch (job.kind) {
    case "configurator":
      return prepareConfiguratorQuoteDraft(job.quoteId, job.version)
    case "manual":
      return createManualOfferDraft(job.input, job.logo
        ? new File([Buffer.from(job.logo.png, "base64")], job.logo.name, { type: "image/png" })
        : null)
    case "manual_action":
      return job.action === "refresh_pdf"
        ? processEmailOfferPdf(job.quoteId, job.action)
        : processManualOffer(job.quoteId, job.action)
    case "recreate_sevdesk_offer":
      return processEmailOfferPdf(job.quoteId, "recreate_offer", {
        expectedOrderId: job.expectedOrderId,
        reservedOrderNumber: job.reservedOrderNumber,
        reserveOrderNumber: async (number) => {
          const [stored] = await getDb()`
            UPDATE offer_preparation_jobs
            SET payload = payload || jsonb_build_object('reservedOrderNumber', ${number}::text)
            WHERE id = ${jobId} AND lease_token = ${leaseToken} AND status = 'running'
            RETURNING id
          `
          if (!stored) throw new Error("Die sevDesk-Angebotsnummer konnte nicht für diesen Auftrag reserviert werden.")
        },
      })
    case "email_drafts": {
      const result = await createAcceptedEmailOfferDrafts(job.fingerprint, job.revision, job.modes)
      if (result.results?.some((draft) => draft.retryable)) return { ...result, retryable: true }
      return result
    }
    case "email_import": {
      const result = await importForwardedEmail(job.input)
      if (result.status === "busy") {
        return { success: false, retryable: true, reasons: ["Die E-Mail-Anfrage wird bereits bearbeitet."] }
      }
      return { ...result, success: result.status !== "error", retryable: result.status === "error" }
    }
  }
}

export function startOfferPreparation(id: string) {
  after(async () => {
    try {
      await runOfferPreparation(id)
    } catch (error) {
      console.error("Offer preparation worker failed:", id, error instanceof Error ? error.name : "Unknown error")
    }
  })
}

export async function runOfferPreparationBatch() {
  const results = await Promise.allSettled(Array.from({ length: 3 }, () => runOfferPreparation()))
  const jobs = results.map((result) => result.status === "fulfilled" ? result.value : "worker_error")
  return { ok: !jobs.includes("worker_error"), jobs }
}

export async function runOfferPreparation(id?: string) {
  const sql = getDb()
  const token = randomUUID()
  const [claimed] = await sql`
    WITH due AS (
      SELECT id FROM offer_preparation_jobs
      WHERE (${id ?? null}::uuid IS NULL OR id = ${id ?? null}::uuid)
        AND available_at <= NOW()
        AND (status = 'queued' OR (status = 'running' AND lease_until <= NOW()))
      ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE offer_preparation_jobs AS job SET status = 'running', lease_token = ${token},
      lease_until = NOW() + INTERVAL '4 minutes', attempts = attempts + 1
    FROM due WHERE job.id = due.id RETURNING job.id, job.payload, job.attempts
  `
  if (!claimed) return "idle"
  const job = claimed.payload as OfferPreparation
  let result
  try {
    result = await execute(job, claimed.id, token)
  } catch (error) {
    console.error("Offer preparation failed:", claimed.id, error instanceof Error ? error.name : "Unknown error")
    result = { success: false, retryable: true, error: "Die Angebotsvorbereitung ist fehlgeschlagen. Bitte erneut versuchen." }
  }
  const retry = !result.success && "retryable" in result && result.retryable && claimed.attempts < maxAttempts
  const status = result.success ? "succeeded" : retry ? "queued" : "failed"
  const externalRef = job.kind === "email_import" ? forwardedEmailReference(job.input.fingerprint) : null
  const quoteId = "quoteId" in result ? result.quoteId ?? null : null
  const intakeStatus = externalRef && status === "failed" ? "error"
    : externalRef && status === "succeeded" && "status" in result ? result.status : null
  const reasons = "reasons" in result ? result.reasons ?? []
    : intakeStatus === "error" ? ["Angebot oder PDF konnte nicht fertiggestellt werden. Der Import kann wiederholt werden."] : []
  // Enqueue locks the intake before updating its job. Settle in the same
  // order so an import replay cannot deadlock with a finishing worker.
  await sql`
    WITH locked_intake AS MATERIALIZED (
      SELECT external_ref FROM email_offer_intakes WHERE external_ref = ${externalRef} FOR UPDATE
    ), settled AS (
      UPDATE offer_preparation_jobs SET status = ${status}, lease_token = NULL, lease_until = NULL,
        available_at = NOW() + (${claimed.attempts} * INTERVAL '15 seconds'),
        payload = CASE WHEN ${status} = 'queued' OR ${job.kind === "recreate_sevdesk_offer" && status === "failed"}
          THEN payload ELSE NULL END,
        result = CASE WHEN ${status} = 'queued' THEN NULL ELSE ${JSON.stringify(result)}::jsonb END
      WHERE id = ${claimed.id} AND lease_token = ${token}
        AND (SELECT COUNT(*) FROM locked_intake) <= 1
      RETURNING id
    )
    UPDATE email_offer_intakes SET status = ${intakeStatus}, reasons = ${reasons},
      quote_id = COALESCE(${quoteId}, quote_id), updated_at = NOW()
    WHERE external_ref = ${externalRef} AND status = 'preparing' AND ${intakeStatus}::text IS NOT NULL
      AND EXISTS (SELECT 1 FROM settled)
  `
  if (job.kind === "configurator") revalidatePath(`/warenverwaltung/auftraege/${job.quoteId}`)
  if (intakeStatus && job.kind === "email_import") {
    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(EMAIL_OFFER_INBOX)
    revalidatePath(`${EMAIL_OFFER_INBOX}/${job.input.fingerprint}`)
    if (quoteId) revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  }
  return status
}
