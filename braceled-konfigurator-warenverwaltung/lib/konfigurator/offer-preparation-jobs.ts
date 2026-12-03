import "server-only"

import { randomUUID } from "node:crypto"
import { getDb } from "@/lib/db"
import type { ForwardedEmail } from "./email-offer-intake"
import type { EmailOfferMode } from "./email-offer-draft"
import { forwardedEmailReference } from "./email-offer-reference"
import type { ManualOfferSubmission } from "./manual-offer"

export type BackgroundOfferAction = "prepare" | "reimport" | "refresh_pdf"

export type OfferPreparation =
  | { kind: "configurator"; quoteId: number; version: number }
  | { kind: "manual"; input: ManualOfferSubmission; logo?: { name: string; png: string } }
  | { kind: "manual_action"; quoteId: number; action: BackgroundOfferAction }
  | { kind: "recreate_sevdesk_offer"; quoteId: number; expectedOrderId: string; reservedOrderNumber?: string }
  | { kind: "email_drafts"; fingerprint: string; revision: string; modes: EmailOfferMode[] }
  | { kind: "email_import"; input: ForwardedEmail }

export async function enqueueOfferPreparation(
  job: Exclude<OfferPreparation, { kind: "email_import" }>,
) {
  const dedupeKey = job.kind === "manual" ? `manual:${job.input.requestId}`
    : job.kind === "configurator" ? `configurator:${job.quoteId}:${job.version}`
    : job.kind === "manual_action" ? `manual_action:${job.quoteId}:${job.action}`
    : job.kind === "recreate_sevdesk_offer" ? `recreate_sevdesk_offer:${job.quoteId}:${job.expectedOrderId}`
    : `email_drafts:${job.fingerprint}:${job.revision}:${[...job.modes].sort().join(",")}`
  const isRecreation = job.kind === "recreate_sevdesk_offer"
  const adminOnly = isRecreation || job.kind === "email_drafts" || job.kind === "configurator" ||
    (job.kind === "manual" && Boolean(job.input.emailFingerprint)) ||
    (job.kind === "manual_action" && job.action === "refresh_pdf")
  const [row] = await getDb()`
    INSERT INTO offer_preparation_jobs (id, dedupe_key, payload, admin_only)
    VALUES (${randomUUID()}, ${dedupeKey}, ${JSON.stringify(job)}, ${adminOnly})
    ON CONFLICT (dedupe_key) DO UPDATE SET
      payload = CASE WHEN ${isRecreation} THEN COALESCE(offer_preparation_jobs.payload, EXCLUDED.payload) ELSE EXCLUDED.payload END,
      status = 'queued', result = NULL, attempts = 0, available_at = NOW()
    WHERE offer_preparation_jobs.status = 'failed' OR
      (${job.kind === "manual_action"} AND offer_preparation_jobs.status = 'succeeded')
    RETURNING id
  `
  if (row) return { id: String(row.id), enqueued: true }
  const [existing] = await getDb()`SELECT id FROM offer_preparation_jobs WHERE dedupe_key = ${dedupeKey}`
  return { id: String(existing.id), enqueued: false }
}

export async function enqueueEmailImport(input: ForwardedEmail) {
  const externalRef = forwardedEmailReference(input.fingerprint)
  const job: OfferPreparation = { kind: "email_import", input: { ...input, sourceText: undefined } }
  // An intake and its work item become visible together. A replay may supply the
  // original text even after the intake has passed into staff review.
  const [row] = await getDb()`
    WITH intake AS (
      INSERT INTO email_offer_intakes (external_ref, subject, customer_email, extracted_config, source_text)
      VALUES (${externalRef}, ${input.subject}, ${input.email ?? null}, ${JSON.stringify(input.config)}, ${input.sourceText || null})
      ON CONFLICT (external_ref) DO UPDATE SET
        source_text = COALESCE(email_offer_intakes.source_text, EXCLUDED.source_text),
        status = CASE WHEN email_offer_intakes.review_closed_at IS NULL AND email_offer_intakes.accepted_data IS NULL
          AND (email_offer_intakes.status = 'error' OR (email_offer_intakes.status = 'needs_review' AND
            ROW(email_offer_intakes.subject, email_offer_intakes.customer_email, email_offer_intakes.extracted_config)
              IS DISTINCT FROM ROW(EXCLUDED.subject, EXCLUDED.customer_email, EXCLUDED.extracted_config)))
          THEN 'preparing' ELSE email_offer_intakes.status END
      RETURNING status, quote_id, reasons, review_closed_at, accepted_data
    ), enqueued AS (
      INSERT INTO offer_preparation_jobs (id, dedupe_key, payload, admin_only)
      SELECT ${randomUUID()}::uuid, ${"email_import:" + externalRef}, ${JSON.stringify(job)}::jsonb, TRUE
      FROM intake WHERE status = 'preparing' AND review_closed_at IS NULL AND accepted_data IS NULL
      ON CONFLICT (dedupe_key) DO UPDATE SET
        payload = EXCLUDED.payload, status = 'queued', result = NULL, attempts = 0, available_at = NOW()
      WHERE offer_preparation_jobs.status = 'failed'
        OR (offer_preparation_jobs.status = 'succeeded' AND offer_preparation_jobs.result->>'status' = 'needs_review')
      RETURNING id
    )
    SELECT status, quote_id, reasons, review_closed_at, accepted_data IS NOT NULL AS data_accepted,
      (SELECT id FROM enqueued) AS enqueued_job_id
    FROM intake
  `
  if (row.status === "ready") return { status: "ready" as const, quoteId: row.quote_id as number | null }
  if (row.review_closed_at || row.data_accepted || row.status === "needs_review") {
    return { status: "needs_review" as const, quoteId: row.quote_id as number | null, reasons: row.reasons as string[] }
  }
  return { status: "preparing" as const, jobId: row.enqueued_job_id as string | null }
}

export async function getOfferPreparation(id: string) {
  const [row] = await getDb()`
    SELECT status, result, admin_only FROM offer_preparation_jobs WHERE id = ${id}
  `
  return row ? { status: row.status as string, result: row.result as unknown, adminOnly: Boolean(row.admin_only) } : null
}
