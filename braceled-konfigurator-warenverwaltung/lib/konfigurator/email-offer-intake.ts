import "server-only"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction } from "@/lib/db"
import { checkProductAvailability } from "@/lib/actions/n8n-api"
import { createQuoteHoldBooking, linkQuoteToBooking } from "@/lib/actions/quote-booking-internal"
import { getOrCreateVerifiedLeadForEmail } from "@/lib/actions/leads-internal"
import { createQuoteWithHold, getQuoteByIdInternal } from "@/lib/quotes-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { PROBEDRUCK_OPTION_VALUES } from "./product-info"
import type { AcceptedEmailOfferData } from "./email-offer-draft"
import { EMAIL_OFFER_INBOX, emailFingerprintPattern, forwardedEmailReference } from "./email-offer-reference"
import { applyLieferpaket, isFlexRueckgabeAllowed, isLieferpaketAllowed, workdaysUntilEvent } from "./lieferpaket"
import { checkGroupProgrammingAvailability } from "./group-allocation"
import { gruppenVerteilungGueltig, normalizeGruppenGroessen } from "./gruppen-config"
import { resolveKanalanzahlForConfig } from "./resolve-kanalanzahl"
import { checkStationAvailability } from "./station-availability"
import { ensureInitialQuoteVersion } from "./quote-versions"
import {
  createSevdeskOrderForQuote,
  downloadSevdeskOfferPdf,
  findSevdeskOffer,
  getNextSevdeskOfferNumber,
} from "./sevdesk-offer"
import type { QuoteConfig, QuoteRequest } from "./types"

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
    land: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullish(),
    kontaktName: optionalText(200),
    kontaktFirma: optionalText(200),
    kontaktTelefon: optionalText(50),
    kontaktStrasse: optionalText(300),
    kontaktPlz: optionalText(10),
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
  }),
})

type ForwardedEmail = z.infer<typeof forwardedEmailSchema>
type IntakeStatus = "preparing" | "needs_review" | "ready" | "error"

export type EmailOfferFields = ForwardedEmail["config"]

type EmailOfferIntake = {
  subject: string
  source_text: string | null
  accepted_data: AcceptedEmailOfferData | null
  customer_email: string | null
  reasons: string[]
  external_ref: string
  status: IntakeStatus
  extracted_config: EmailOfferFields
  review_closed_at: string | null
  created_at: string
}

export type LinkedOffer = {
  id: number
  modus: "kauf" | "miete"
  sevdesk_order_number: string | null
  has_pdf: boolean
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

const reviewFilter = `review_closed_at IS NULL AND (
  status IN ('needs_review', 'error') OR (status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes')
)`
const closedFilter = "review_closed_at IS NOT NULL OR status = 'ready'"

export type OrderEmailIntake = Pick<EmailOfferIntake,
  "subject" | "customer_email" | "external_ref" | "extracted_config" | "created_at" | "status" | "review_closed_at"
> & { has_quote: boolean; data_accepted: boolean }

export async function listOrderEmailIntakes() {
  const sql = getDb()
  return await sql`
    SELECT intake.subject, intake.customer_email, intake.external_ref, intake.extracted_config,
      intake.created_at, intake.review_closed_at, intake.accepted_data IS NOT NULL AS data_accepted,
      CASE WHEN intake.status = 'preparing' AND intake.updated_at < NOW() - INTERVAL '3 minutes'
        THEN 'error' ELSE intake.status END AS status,
      EXISTS (
        SELECT 1 FROM quote_requests AS quote
        WHERE quote.external_ref = intake.external_ref AND quote.source IN ('manual', 'n8n_email')
          AND quote.status <> 'draft'
      ) AS has_quote
    FROM email_offer_intakes AS intake
    ORDER BY intake.created_at DESC, intake.external_ref
  ` as OrderEmailIntake[]
}

export async function listEmailOfferIntakes(closed: boolean, offset: number, limit: number) {
  return await getDb().query(`
    SELECT intake.*, (
      SELECT COUNT(*)::int FROM quote_requests AS quote
      WHERE quote.external_ref = intake.external_ref AND quote.source IN ('manual', 'n8n_email')
        AND quote.archived_at IS NULL AND quote.status NOT IN ('cancelled', 'expired')
    ) AS offer_count
    FROM (
      SELECT subject, customer_email, external_ref, extracted_config, created_at, status
      FROM email_offer_intakes WHERE ${closed ? closedFilter : reviewFilter}
      ORDER BY created_at DESC, external_ref LIMIT $1 OFFSET $2
    ) AS intake
    ORDER BY created_at DESC, external_ref
  `, [limit, offset]) as (
    Pick<EmailOfferIntake, "subject" | "customer_email" | "external_ref" | "extracted_config" | "created_at" | "status"> &
    { offer_count: number }
  )[]
}

export async function getEmailOfferIntake(fingerprint: string) {
  if (!emailFingerprintPattern.test(fingerprint)) return null
  const reference = forwardedEmailReference(fingerprint)
  const sql = getDb()
  const [[intake], offers] = await Promise.all([
    sql`
      SELECT subject, source_text, accepted_data, customer_email, external_ref, extracted_config, created_at, review_closed_at,
        CASE WHEN status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes'
          THEN ARRAY['Der letzte Import wurde unterbrochen.'] ELSE reasons END AS reasons,
        CASE WHEN status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes'
          THEN 'error' ELSE status END AS status
      FROM email_offer_intakes WHERE external_ref = ${reference}
    `,
    sql`
      SELECT qr.id, qr.config_json->>'modus' AS modus, qr.sevdesk_order_number,
        qr.offer_pdf_filename IS NOT NULL AND qr.sevdesk_order_id IS NOT NULL AND qr.offer_pdf_data IS NOT NULL AS has_pdf,
        qr.status, l.email AS recipient, qr.email_dispatch_key, qr.manual_submission_id AS manual_request_id,
        COALESCE(qr.config_json->>'druck' = 'true', false) AS has_print,
        (qr.source = 'manual' AND qr.status = 'submitted' AND qr.booking_id IS NULL
          AND qr.offer_email_sent_at IS NULL AND qr.email_dispatch_key IS NULL AND qr.manual_submission_id IS NOT NULL
          AND qr.sevdesk_order_id IS NOT NULL) AS revisable,
        (qr.config_json->>'modus' = 'miete' AND qr.status = 'submitted' AND qr.booking_id IS NULL) AS rental_hold_pending,
        (qr.offer_email_sent_at IS NOT NULL OR (qr.source = 'n8n_email' AND qr.email_dispatch_key IS NULL
          AND qr.status IN ('approved', 'payment_pending', 'paid'))) AS email_sent,
        qr.sevdesk_sent_at IS NOT NULL AS sevdesk_synced
      FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
      WHERE qr.external_ref = ${reference} AND qr.source IN ('manual', 'n8n_email')
        AND qr.archived_at IS NULL AND (qr.status NOT IN ('cancelled', 'expired') OR qr.email_dispatch_key IS NOT NULL)
      ORDER BY qr.id
    `,
  ])
  if (!intake) return null
  const draftRequestIds = (intake.accepted_data as AcceptedEmailOfferData | null)?.requestIds
  return {
    ...(intake as EmailOfferIntake),
    offers: offers.map((offer) => ({
      ...offer,
      revise_pending: Boolean(offer.manual_request_id && !offer.email_sent && draftRequestIds?.[offer.modus as "miete" | "kauf"] &&
        draftRequestIds[offer.modus as "miete" | "kauf"] !== offer.manual_request_id),
    })) as LinkedOffer[],
  }
}

export async function setEmailOfferReviewClosed(fingerprint: string, closed: boolean) {
  if (!emailFingerprintPattern.test(fingerprint)) return
  const reference = forwardedEmailReference(fingerprint)
  await withInteractiveTransaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [reference])
    await query(`
      UPDATE email_offer_intakes SET review_closed_at = CASE WHEN $2 THEN COALESCE(review_closed_at, NOW()) ELSE NULL END
      WHERE external_ref = $1 AND status <> 'ready'
    `, [reference, closed])
  })
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(EMAIL_OFFER_INBOX)
  revalidatePath(`${EMAIL_OFFER_INBOX}/${fingerprint}`)
}

export async function retryEmailOfferIntake(externalRef: string) {
  const sql = getDb()
  const [row] = await sql`
    SELECT subject, customer_email, extracted_config
    FROM email_offer_intakes WHERE external_ref = ${externalRef}
      AND review_closed_at IS NULL
      AND (status = 'error' OR (status = 'preparing' AND updated_at < NOW() - INTERVAL '3 minutes'))
  `
  if (!row) return
  const input = forwardedEmailSchema.safeParse({
    fingerprint: externalRef.split(":").at(-1),
    subject: row.subject,
    email: row.customer_email,
    config: row.extracted_config,
  })
  if (input.success) await importForwardedEmail(input.data)
}

function configurationFromEmail(input: ForwardedEmail): { config: QuoteConfig } | { reasons: string[] } {
  const raw = input.config
  const { produkt, modus, menge, land } = raw
  const reasons = [...input.review]
  if (!input.email) reasons.push("Die ursprüngliche Kundenadresse fehlt.")
  if (!produkt) reasons.push("Das gewünschte LED-Armband ist unklar.")
  if (!modus) reasons.push("Kauf oder Miete klären.")
  if (!menge) reasons.push("Stückzahl klären.")
  if (land && land !== "DE") reasons.push("Lieferung außerhalb Deutschlands manuell kalkulieren.")
  if ((modus === "miete" || raw.stationModus === "miete" || raw.station === "pro") && !raw.von) {
    reasons.push("Eventtermin für die Mietanfrage klären.")
  }
  if (raw.bis && (!raw.von || raw.bis < raw.von)) reasons.push("Eventzeitraum prüfen.")

  const lieferpaket = raw.lieferpaket ?? "regulaer"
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
      kontaktOrt: raw.kontaktOrt || undefined,
      technikerAdresse: raw.veranstaltungsort || undefined,
      szenario: raw.szenario || undefined,
      variante: raw.variante ?? "standard",
      von: raw.von ?? undefined,
      bis: raw.bis ?? raw.von ?? undefined,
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

async function prepareEmailOfferPdf(quote: QuoteRequest) {
  if (quote.sevdesk_order_id && quote.offer_pdf_filename) return

  const sql = getDb()
  const orderId = quote.sevdesk_order_id ?? await withInteractiveTransaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtextextended('braceled-sevdesk-offer-number', 0))")
    let orderNumber = quote.sevdesk_order_number
    let order
    if (orderNumber) {
      const existing = await findSevdeskOffer(orderNumber, quote.id)
      if (existing.order) {
        order = { orderId: String(existing.order.id), orderNumber: existing.order.orderNumber }
      } else if (existing.numberTaken) {
        orderNumber = null
      }
    }
    if (!order) {
      orderNumber ??= await getNextSevdeskOfferNumber()
      // Die Nummer bleibt auch dann gespeichert, wenn sevDesk antwortet, die Antwort aber hier nicht ankommt.
      await sql`UPDATE quote_requests SET sevdesk_order_number = ${orderNumber} WHERE id = ${quote.id}`
      order = await createSevdeskOrderForQuote(quote, orderNumber)
    }
    await sql`
      UPDATE quote_requests SET sevdesk_order_id = ${order.orderId}, sevdesk_order_number = ${order.orderNumber}
      WHERE id = ${quote.id}
    `
    return order.orderId
  })
  const pdf = await downloadSevdeskOfferPdf(orderId, true)
  await sql`
    UPDATE quote_requests SET offer_pdf_filename = ${pdf.filename}, offer_pdf_data = ${pdf.pdfBuffer},
      offer_pdf_mime_type = 'application/pdf', updated_at = NOW()
    WHERE id = ${quote.id}
  `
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
    const sourceText = input.sourceText || null
    if (existingIntake && sourceText) {
      // Attach the mail on a replay even if an offer already exists or review has finished.
      await sql`
        UPDATE email_offer_intakes SET source_text = ${sourceText}
        WHERE external_ref = ${externalRef} AND source_text IS NULL
      `
      revalidatePath(`${EMAIL_OFFER_INBOX}/${input.fingerprint}`)
    }
    if (existingIntake?.status === "ready") return { status: "ready" as const, quoteId: existingIntake.quote_id as number | null }
    if (existingIntake?.review_closed_at || existingIntake?.data_accepted) return { status: "needs_review" as const }

    if (existingIntake) {
      const [manualDraft] = await sql`
        SELECT id FROM quote_requests WHERE source = 'manual' AND external_ref = ${externalRef}
          AND archived_at IS NULL AND status NOT IN ('cancelled', 'expired') LIMIT 1
      `
      if (manualDraft) return { status: "needs_review" as const, quoteId: Number(manualDraft.id) }
    }

    await sql`
      INSERT INTO email_offer_intakes (external_ref, subject, customer_email, extracted_config, source_text)
      VALUES (${externalRef}, ${input.subject}, ${input.email ?? null}, ${JSON.stringify(input.config)}, ${sourceText})
      ON CONFLICT (external_ref) DO UPDATE SET subject = EXCLUDED.subject, customer_email = EXCLUDED.customer_email,
        extracted_config = EXCLUDED.extracted_config, status = 'preparing', updated_at = NOW()
    `

    let quoteId: number | undefined
    async function finish(status: IntakeStatus, reasons: string[] = []) {
      await sql`
        UPDATE email_offer_intakes SET status = ${status}, reasons = ${reasons},
          quote_id = ${quoteId ?? null}, updated_at = NOW()
        WHERE external_ref = ${externalRef}
      `
      revalidatePath("/warenverwaltung/auftraege")
      revalidatePath(EMAIL_OFFER_INBOX)
      revalidatePath(`${EMAIL_OFFER_INBOX}/${input.fingerprint}`)
      if (quoteId) revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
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
        const [savedHold] = await sql`
          SELECT id FROM bookings WHERE bemerkung = ${`n8n: Auftrag #${quote.id}`}
            AND status = 'ANFRAGE' AND booking_type = 'MIETE_AUSGABE' LIMIT 1
        `
        const hold = savedHold
          ? { success: true, bookingId: Number(savedHold.id) }
          : await createQuoteHoldBooking(quote.id, quote.config_json, quote.lead_email ?? undefined)
        if (!hold.success || !hold.bookingId) {
          return finish("needs_review", [hold.error || "Für die Miete konnte kein Bestand vorgemerkt werden."])
        }
        await linkQuoteToBooking(quote.id, hold.bookingId)
      }
      await prepareEmailOfferPdf(quote)
      return finish("ready")
    } catch (error) {
      console.error("Forwarded email offer failed:", quoteId, error instanceof Error ? error.name : "Unknown error")
      return finish("error", ["Angebot oder PDF konnte nicht fertiggestellt werden. Der Import kann wiederholt werden."])
    }
  })
}
