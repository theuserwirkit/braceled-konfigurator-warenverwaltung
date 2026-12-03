import "server-only"

import { z } from "zod"
import { MAX_BILLING_POSTAL_CODE_LENGTH, normalizeBillingCountry } from "./billing-country"
import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { getOrCreateVerifiedLeadForEmail } from "@/lib/actions/leads-internal"
import { createQuoteWithHold, ensureQuoteReservation, getQuoteByIdInternal } from "@/lib/quotes-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { getDeliveryCountryShipping, PROBEDRUCK_OPTION_VALUES } from "./product-info"
import { EMAIL_OFFER_MODE_LABELS, type AcceptedEmailOfferData } from "./email-offer-draft"
import { EMAIL_OFFER_INBOX, emailFingerprintPattern, forwardedEmailReference } from "./email-offer-reference"
import { applyLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, workdaysUntilEvent } from "./lieferpaket"
import { checkGroupProgrammingAvailability } from "./group-allocation"
import { gruppenVerteilungGueltig, normalizeGruppenGroessen } from "./gruppen-config"
import { resolveKanalanzahlForConfig } from "./resolve-kanalanzahl"
import { checkStationAvailability } from "./station-availability"
import { ensureInitialQuoteVersion } from "./quote-versions"
import { buildOfferHeader } from "./sevdesk-offer"
import { prepareSevdeskDraft, SevdeskCreationPending } from "./sevdesk-draft"
import type { QuoteConfig, QuoteRequest } from "./types"
import { withDefaultEventEnd } from "./event-period"

const optionalText = (max: number) => z.string().trim().max(max).nullish()

export const forwardedEmailSchema = z.object({
  fingerprint: z.string().regex(emailFingerprintPattern),
  email: z.string().trim().toLowerCase().max(255).pipe(z.email()).nullish(),
  subject: z.string().trim().max(500),
  sourceText: z.string().max(80_000).transform((text) => text.replace(/\u0000/g, "").trim()).nullish(),
  review: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
  config: z.object({
    produkt: z.enum(["armband", "textilband"]).nullish(),
    modus: z.enum(["miete", "kauf"]).nullish(),
    menge: z.number().int().positive().nullish(),
    von: z.iso.date().nullish(),
    bis: z.iso.date().nullish(),
    eventEndDerived: z.literal(true).optional(),
    land: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullish(),
    kontaktName: optionalText(200),
    kontaktFirma: optionalText(200),
    kontaktTelefon: optionalText(50),
    kontaktStrasse: optionalText(300),
    kontaktPlz: optionalText(MAX_BILLING_POSTAL_CODE_LENGTH),
    kontaktLand: z.string().nullish().transform(normalizeBillingCountry),
    kontaktOrt: optionalText(200),
    veranstaltungsort: optionalText(500),
    szenario: optionalText(200),
    variante: z.enum(["standard", "premium"]).nullish(),
    station: z.enum(["keine", "eco", "pro"]).nullish(),
    stationModus: z.enum(["miete", "kauf"]).nullish(),
    gruppen: z.number().int().min(0).max(20).nullish(),
    gruppenGroessen: z.array(z.number().int().positive()).max(20).nullish(),
    druck: z.boolean().nullish(),
    druckTextilband: z.boolean().nullish(),
    druckArt: z.enum(["logo", "vollflaechig"]).nullish(),
    probedruckOption: z.enum(PROBEDRUCK_OPTION_VALUES).nullish(),
    lieferpaket: z.enum(["regulaer", "express", "eil"]).nullish(),
    flexRueckgabe: z.boolean().nullish(),
  }).transform(withDefaultEventEnd),
})

export type ForwardedEmail = z.infer<typeof forwardedEmailSchema>
type IntakeStatus = "preparing" | "needs_review" | "ready" | "error"

export type EmailOfferFields = z.input<typeof forwardedEmailSchema>["config"]

type EmailOfferIntake = {
  subject: string
  source_text: string | null
  accepted_data: AcceptedEmailOfferData | null
  clarification_notes: string | null
  customer_email: string | null
  reasons: string[]
  external_ref: string
  status: IntakeStatus
  extracted_config: EmailOfferFields
  review_closed_at: string | null
  archived_at: string | null
  offer_sent: boolean
  created_at: string
  active_job_id: string | null
}

export type LinkedOffer = {
  id: number
  modus: "kauf" | "miete"
  sevdesk_order_id: string | null
  sevdesk_order_number: string | null
  title: string
  has_pdf: boolean
  can_manage_pdf: boolean
  has_print: boolean
  rental_hold_pending: boolean
  revise_pending: boolean
  revisable: boolean
  manual_request_id: string | null
  status: QuoteRequest["status"]
  recipient: string
  email_dispatch_key: string | null
  email_sent: boolean
  sevdesk_synced: boolean
}

const importJobKey = "'email_import:' || intake.external_ref"
const activeImport = `SELECT job.id FROM offer_preparation_jobs AS job
  WHERE job.dedupe_key = ${importJobKey} AND job.status IN ('queued', 'running')`
const interruptedImport = `intake.status = 'preparing' AND intake.updated_at < NOW() - INTERVAL '3 minutes'
  AND NOT EXISTS (${activeImport})`
const linkedQuoteSent = "(qr.offer_email_sent_at IS NOT NULL OR qr.sevdesk_sent_at IS NOT NULL)"
const intakeOfferSent = `(intake.offer_sent_at IS NOT NULL OR EXISTS (
  SELECT 1 FROM quote_requests AS qr
  WHERE qr.external_ref = intake.external_ref AND qr.source IN ('manual', 'n8n_email') AND ${linkedQuoteSent}
))`
const intakeIsArchived = `(intake.archived_at IS NOT NULL OR ${intakeOfferSent})`

export type OrderEmailIntake = Pick<EmailOfferIntake,
  "subject" | "customer_email" | "external_ref" | "extracted_config" | "created_at" | "status" | "review_closed_at"
> & { has_quote: boolean; data_accepted: boolean }

export function getEmailIntakeStatusLabel(
  intake: Pick<EmailOfferIntake, "status" | "review_closed_at" | "archived_at" | "offer_sent">,
) {
  if (intake.offer_sent) return "Angebot versendet"
  if (intake.archived_at) return "Manuell archiviert"
  if (intake.status === "preparing") return "Im Import"
  if (intake.review_closed_at || intake.status === "ready") return "Rückfragen erledigt"
  return intake.status === "error" ? "Importfehler" : "Rückfragen offen"
}

export async function listOrderEmailIntakes() {
  const sql = getDb()
  return await sql.query(`
    SELECT intake.subject, intake.customer_email, intake.external_ref, intake.extracted_config,
      intake.created_at, intake.review_closed_at, intake.accepted_data IS NOT NULL AS data_accepted,
      CASE WHEN ${interruptedImport}
        THEN 'error' ELSE intake.status END AS status,
      EXISTS (
        SELECT 1 FROM quote_requests AS quote
        WHERE quote.external_ref = intake.external_ref AND quote.source IN ('manual', 'n8n_email')
          AND quote.status <> 'draft'
      ) AS has_quote
    FROM email_offer_intakes AS intake
    WHERE NOT ${intakeIsArchived}
    ORDER BY intake.created_at DESC, intake.external_ref
  `) as OrderEmailIntake[]
}

export async function listEmailOfferIntakes(archived: boolean, offset: number, limit: number) {
  return await getDb().query(`
    SELECT intake.*, (
      SELECT COUNT(*)::int FROM quote_requests AS quote
      WHERE quote.external_ref = intake.external_ref AND quote.source IN ('manual', 'n8n_email')
        AND ((quote.archived_at IS NULL AND quote.status NOT IN ('cancelled', 'expired'))
          OR quote.offer_email_sent_at IS NOT NULL OR quote.sevdesk_sent_at IS NOT NULL)
    ) AS offer_count
    FROM (
      SELECT subject, customer_email, external_ref, extracted_config, created_at, review_closed_at, archived_at,
        ${intakeOfferSent} AS offer_sent,
        CASE WHEN ${interruptedImport} THEN 'error' ELSE intake.status END AS status
      FROM email_offer_intakes AS intake WHERE ${archived ? intakeIsArchived : `NOT ${intakeIsArchived}`}
      ORDER BY created_at DESC, external_ref LIMIT $1 OFFSET $2
    ) AS intake
    ORDER BY created_at DESC, external_ref
  `, [limit, offset]) as (
    Pick<EmailOfferIntake, "subject" | "customer_email" | "external_ref" | "extracted_config" | "created_at" | "status" |
      "review_closed_at" | "archived_at" | "offer_sent"> &
    { offer_count: number }
  )[]
}

export async function getEmailOfferIntake(fingerprint: string) {
  if (!emailFingerprintPattern.test(fingerprint)) return null
  const reference = forwardedEmailReference(fingerprint)
  const sql = getDb()
  const [[intake], offers] = await Promise.all([
    sql.query(`
      SELECT (${activeImport}) AS active_job_id, subject, source_text, accepted_data, clarification_notes,
        customer_email, external_ref, extracted_config, created_at,
        review_closed_at, archived_at, ${intakeOfferSent} AS offer_sent,
        CASE WHEN ${interruptedImport}
          THEN ARRAY['Der letzte Import wurde unterbrochen.'] ELSE reasons END AS reasons,
        CASE WHEN ${interruptedImport}
          THEN 'error' ELSE status END AS status
      FROM email_offer_intakes AS intake WHERE external_ref = $1
    `, [reference]),
    sql`
      SELECT qr.id, qr.config_json->>'modus' AS modus, qr.config_json, qr.sevdesk_order_id, qr.sevdesk_order_number,
        qr.offer_pdf_filename IS NOT NULL AND qr.sevdesk_order_id IS NOT NULL AND qr.offer_pdf_data IS NOT NULL AS has_pdf,
        (qr.status = 'submitted' AND qr.archived_at IS NULL AND qr.sevdesk_order_id IS NOT NULL AND qr.offer_email_sent_at IS NULL
          AND qr.email_dispatch_key IS NULL AND (qr.offer_draft_rejected_at IS NULL OR qr.offer_pdf_changed_at IS NOT NULL
            OR (qr.offer_pdf_filename IS NOT NULL AND qr.offer_pdf_data IS NOT NULL))) AS can_manage_pdf,
        qr.status, l.email AS recipient, qr.email_dispatch_key, qr.manual_submission_id AS manual_request_id,
        COALESCE(qr.config_json->>'druck' = 'true' OR (
          qr.config_json->>'produkt' = 'textilband' AND qr.config_json->>'druckTextilband' = 'true'
        ), false) AS has_print,
        (qr.source = 'manual' AND qr.status = 'submitted' AND qr.archived_at IS NULL
          AND qr.offer_email_sent_at IS NULL AND qr.email_dispatch_key IS NULL AND qr.manual_submission_id IS NOT NULL
          AND qr.sevdesk_order_id IS NOT NULL) AS revisable,
        (qr.config_json->>'modus' = 'miete' AND qr.status = 'submitted' AND qr.booking_id IS NULL) AS rental_hold_pending,
        (qr.offer_email_sent_at IS NOT NULL OR qr.sevdesk_sent_at IS NOT NULL) AS email_sent,
        qr.sevdesk_sent_at IS NOT NULL AS sevdesk_synced
      FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
      WHERE qr.external_ref = ${reference} AND qr.source IN ('manual', 'n8n_email')
        AND ((qr.archived_at IS NULL AND (qr.status NOT IN ('cancelled', 'expired') OR qr.email_dispatch_key IS NOT NULL))
          OR qr.offer_email_sent_at IS NOT NULL OR qr.sevdesk_sent_at IS NOT NULL)
      ORDER BY qr.id
    `,
  ])
  if (!intake) return null
  const draftRequestIds = (intake.accepted_data as AcceptedEmailOfferData | null)?.requestIds
  return {
    ...(intake as EmailOfferIntake),
    offers: offers.map(({ config_json: config, ...offer }) => ({
      ...offer,
      title: typeof config?.menge === "number" ? buildOfferHeader(config) : EMAIL_OFFER_MODE_LABELS[offer.modus as "miete" | "kauf"] || "Angebot",
      revise_pending: Boolean(offer.manual_request_id && !offer.email_sent && draftRequestIds?.[offer.modus as "miete" | "kauf"] &&
        draftRequestIds[offer.modus as "miete" | "kauf"] !== offer.manual_request_id),
    })) as LinkedOffer[],
  }
}

export async function setEmailOfferReviewClosed(fingerprint: string, closed: boolean) {
  const reference = forwardedEmailReference(fingerprint)
  const updated = await withInteractiveTransaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [reference])
    const [intake] = await query(`
      UPDATE email_offer_intakes SET review_closed_at = CASE WHEN $2 THEN COALESCE(review_closed_at, NOW()) ELSE NULL END
      WHERE external_ref = $1 AND status <> 'ready'
      RETURNING review_closed_at
    `, [reference, closed])
    return intake
  })
  if (!updated) return { success: false, error: "Der Rückfragenstatus lässt sich nicht mehr ändern. Bitte lade die Seite neu." } as const
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(EMAIL_OFFER_INBOX)
  revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  return { success: true, closed: Boolean(updated.review_closed_at) } as const
}

export async function setEmailOfferClarificationNotes(fingerprint: string, notes: string, previous: string | null) {
  const [updated] = await getDb().query(`
    UPDATE email_offer_intakes SET clarification_notes = NULLIF($2, '')
    WHERE external_ref = $1 AND clarification_notes IS NOT DISTINCT FROM $3::text
    RETURNING clarification_notes
  `, [forwardedEmailReference(fingerprint), notes, previous])
  if (!updated) return { success: false, error: "Die Notiz wurde inzwischen geändert oder die Anfrage ist nicht mehr verfügbar. Sichere deinen Text und lade die Seite neu." } as const
  revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  return { success: true, notes: updated.clarification_notes as string | null } as const
}

export async function setEmailOfferArchived(fingerprint: string, archived: boolean) {
  if (!emailFingerprintPattern.test(fingerprint)) return { success: false, error: "E-Mail-Anfrage nicht gefunden." }
  const [changed] = await getDb().query(`
    UPDATE email_offer_intakes AS intake
    SET archived_at = CASE WHEN $2 THEN COALESCE(intake.archived_at, NOW()) ELSE NULL END
    WHERE intake.external_ref = $1 AND NOT ${intakeOfferSent}
    RETURNING intake.external_ref
  `, [forwardedEmailReference(fingerprint), archived])
  if (!changed) return { success: false, error: "Die Anfrage ist nicht verfügbar oder ihr Angebot wurde versendet." }

  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(EMAIL_OFFER_INBOX)
  revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
  return { success: true }
}

export async function getRetryEmailOfferInput(externalRef: string) {
  const sql = getDb()
  const [row] = await sql.query(`
    SELECT subject, customer_email, extracted_config
    FROM email_offer_intakes AS intake WHERE external_ref = $1
      AND review_closed_at IS NULL
      AND NOT ${intakeIsArchived}
      AND (status = 'error' OR (${interruptedImport}))
  `, [externalRef])
  if (!row) return
  const input = forwardedEmailSchema.safeParse({
    fingerprint: externalRef.split(":").at(-1),
    subject: row.subject,
    email: row.customer_email,
    config: row.extracted_config,
  })
  return input.success ? input.data : undefined
}

export function configurationFromEmail(input: ForwardedEmail): { config: QuoteConfig } | { reasons: string[] } {
  const raw = input.config
  const { produkt, modus, menge, land } = raw
  const lieferpaket = raw.lieferpaket ?? "regulaer"
  const reasons = [...input.review]
  if (!input.email) reasons.push("Die ursprüngliche Kundenadresse fehlt.")
  if (!produkt) reasons.push("Das gewünschte LED-Armband ist unklar.")
  if (!modus) reasons.push("Kauf oder Miete klären.")
  if (!menge) reasons.push("Stückzahl klären.")
  if (land && getDeliveryCountryShipping(land, lieferpaket)?.nachAbsprache !== false) {
    reasons.push("Lieferung außerhalb Deutschlands manuell kalkulieren.")
  }
  if ((modus === "miete" || raw.stationModus === "miete" || raw.station === "pro") && !raw.von) {
    reasons.push("Eventtermin für die Mietanfrage klären.")
  }
  if (raw.bis && (!raw.von || raw.bis < raw.von)) reasons.push("Eventzeitraum prüfen.")

  const days = raw.von ? workdaysUntilEvent(raw.von) : null
  if (days !== null && !isLieferpaketAllowed(lieferpaket, days)) {
    reasons.push("Das gewünschte Lieferpaket hat zu wenig Vorlauf.")
  }
  if (raw.flexRueckgabe && (days === null || !isFlexRueckgabeAllowed(days, lieferpaket))) {
    reasons.push("Termin und Lieferpaket für Flex-Rückgabe prüfen.")
  }
  if (raw.gruppenGroessen?.length && (
    raw.gruppenGroessen.length !== raw.gruppen || !gruppenVerteilungGueltig(raw.gruppenGroessen, menge ?? 0)
  )) {
    reasons.push("Gruppengrößen und Gesamtmenge passen nicht zusammen.")
  }
  if (reasons.length || !produkt || !modus || !menge) return { reasons }

  return {
    config: {
      produkt, modus, menge,
      land: land ?? "DE",
      kontaktName: raw.kontaktName || undefined,
      kontaktFirma: raw.kontaktFirma || undefined,
      kontaktTelefon: raw.kontaktTelefon || undefined,
      kontaktStrasse: raw.kontaktStrasse || undefined,
      kontaktPlz: raw.kontaktPlz || undefined,
      kontaktLand: raw.kontaktLand || undefined,
      kontaktOrt: raw.kontaktOrt || undefined,
      technikerAdresse: raw.veranstaltungsort || undefined,
      szenario: raw.szenario || undefined,
      variante: raw.variante ?? "standard",
      von: raw.von ?? undefined,
      bis: raw.bis ?? raw.von ?? undefined,
      eventEndDerived: raw.eventEndDerived,
      station: raw.station ?? "keine",
      stationModus: raw.stationModus ?? (raw.station === "pro" ? "miete" : modus),
      gruppen: raw.gruppen ?? 0,
      gruppenGroessen: raw.gruppenGroessen ?? undefined,
      druck: raw.druck ?? false,
      druckTextilband: raw.druckTextilband ?? false,
      druckArt: raw.druckArt ?? undefined,
      probedruckOption: raw.probedruckOption ?? "none",
      ...applyLieferpaket(lieferpaket, raw.flexRueckgabe ?? false),
    },
  }
}

async function getAvailabilityProblem(config: QuoteConfig) {
  if (!config.von) return null
  const [product, station, groups] = await Promise.all([
    checkProductAvailability({
      produkt: config.produkt, modus: config.modus, menge: config.menge,
      von: config.von, bis: config.bis, kanalanzahl: config.kanalanzahl,
    }),
    config.station === "keine" ? null : checkStationAvailability({
      station: config.station, stationModus: config.stationModus, kanalanzahl: config.kanalanzahl,
      von: config.von, bis: config.bis,
    }),
    config.gruppen === 0 ? null : checkGroupProgrammingAvailability({
      von: config.von, bis: config.bis, kanalanzahl: config.kanalanzahl,
      produkt: config.produkt, gruppenGroessen: normalizeGruppenGroessen(config),
    }),
  ])
  if (!product.verfuegbar) return "Der Bestand reicht zum gewünschten Termin nicht aus."
  if (station && (!station.verfuegbar || station.bestand == null)) return "Verfügbarkeit der Basisstation prüfen."
  if (groups && !groups.verfuegbar) return "Verfügbarkeit der gewünschten Gruppenprogrammierung prüfen."
  return null
}

export async function importForwardedEmail(input: ForwardedEmail) {
  const externalRef = forwardedEmailReference(input.fingerprint)
  const sql = getDb()
  return withInteractiveTransaction(async (query) => {
    const [lock] = await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [externalRef])
    if (!lock?.acquired) return { status: "busy" as const }

    const [existingIntake] = await sql`
      SELECT status, quote_id, review_closed_at, accepted_data IS NOT NULL AS data_accepted FROM email_offer_intakes WHERE external_ref = ${externalRef}
    `
    if (existingIntake?.status === "ready") return { status: "ready" as const, quoteId: existingIntake.quote_id as number | null }
    if (existingIntake?.status === "needs_review" || existingIntake?.review_closed_at || existingIntake?.data_accepted) return { status: "needs_review" as const }

    if (existingIntake) {
      const [manualDraft] = await sql`
        SELECT id FROM quote_requests WHERE source = 'manual' AND external_ref = ${externalRef}
          AND archived_at IS NULL AND status NOT IN ('cancelled', 'expired') LIMIT 1
      `
      if (manualDraft) return { status: "needs_review" as const, quoteId: Number(manualDraft.id) }
    }

    await sql`
      UPDATE email_offer_intakes SET subject = ${input.subject}, customer_email = ${input.email ?? null},
        extracted_config = ${JSON.stringify(input.config)}, updated_at = NOW()
      WHERE external_ref = ${externalRef}
    `

    let quoteId: number | undefined
    function finish(status: "ready" | "needs_review", reasons: string[] = []) {
      return { status, quoteId, reasons }
    }

    try {
      const [existingQuote] = await sql`
        SELECT id FROM quote_requests WHERE source = 'n8n_email' AND external_ref = ${externalRef}
      `
      quoteId = existingQuote ? Number(existingQuote.id) : undefined
      let quote = quoteId ? await getQuoteByIdInternal(quoteId) : null
      if (!quote) {
        const mapped = configurationFromEmail(input)
        if ("reasons" in mapped) return finish("needs_review", mapped.reasons)
        const config = mapped.config
        const price = rechnePreis(config)
        if (!price.gueltig) return finish("needs_review", price.fehler)
        config.kanalanzahl = await resolveKanalanzahlForConfig(config)
        const problem = await getAvailabilityProblem(config)
        if (problem) return finish("needs_review", [problem])

        const lead = await getOrCreateVerifiedLeadForEmail(input.email!)
        const result = await createQuoteWithHold({
          leadId: lead.id, config, price, source: "n8n_email", externalRef,
          notes: input.subject ? `Weitergeleitete Anfrage · ${input.subject}` : "Weitergeleitete Anfrage",
          sendCustomerEmail: false, skipNotifications: true,
        })
        quoteId = result.quoteId
        quote = quoteId ? await getQuoteByIdInternal(quoteId) : null
      }
      if (!quote) throw new Error("Anfrage konnte nicht geladen werden.")
      if (quote.archived_at || quote.status !== "submitted") {
        return finish(quote.offer_pdf_filename && quote.sevdesk_order_id ? "ready" : "needs_review",
          ["Der Vorgang wurde inzwischen bearbeitet."])
      }
      await ensureInitialQuoteVersion({
        quoteRequestId: quote.id, config: quote.config_json, price: quote.price_snapshot_json, changedBy: "customer",
      })
      if (quote.config_json.modus === "miete" && !quote.booking_id) {
        const hold = await withInteractiveTransaction((write) => ensureQuoteReservation(quote.id, write))
        if (!hold.success || !hold.bookingId) {
          return finish("needs_review", [hold.error || "Für die Miete konnte kein Bestand vorgemerkt werden."])
        }
      }
      await prepareSevdeskDraft(quote, query)
      return finish("ready")
    } catch (error) {
      console.error("Forwarded email offer failed:", quoteId, error instanceof Error ? error.name : "Unknown error")
      return { status: "error" as const, quoteId, reasons: [
        error instanceof SevdeskCreationPending ? error.message
          : "Angebot oder PDF konnte nicht fertiggestellt werden. Der Import kann wiederholt werden.",
      ] }
    }
  })
}
