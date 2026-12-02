import "server-only"

import { randomUUID } from "crypto"
import { after } from "next/server"
import { revalidatePath } from "next/cache"
import { getDb, withInteractiveTransaction, type TxQuery } from "@/lib/db"
import {
  checkQuoteBandCapacity,
  createQuoteHoldBooking,
  ensureQuoteRentalBooking,
  ensureQuoteStations,
  finalizeQuoteBookingOnPayment,
  revalidateBookingPaths,
  releaseQuoteBooking,
} from "@/lib/actions/quote-booking-internal"
import { getOrCreateVerifiedLeadForEmail } from "@/lib/actions/leads-internal"
import { getLeadById } from "@/lib/actions/leads-internal"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import {
  sendCustomerAcceptedEmail,
  sendCustomerApprovedEmail,
  sendCustomerCancelledEmail,
  sendCustomerPaidEmail,
  sendCustomerRejectedEmail,
  sendCustomerSubmittedEmail,
  sendN8nApprovedOfferEmail,
  sendTeamOfferAcceptedNotification,
  sendTeamQuoteNotification,
} from "@/lib/konfigurator/email"
import {
  sendOfferAcceptedTelegramNotification,
  sendQuoteTelegramNotification,
  isTelegramConfigured,
} from "@/lib/konfigurator/telegram"
import {
  createCheckoutSessionForQuote,
  closeStripeCheckoutSession,
  getStripeCheckoutSession,
  getQuoteStripeAmountCents,
  isStripeConfigured,
} from "@/lib/konfigurator/stripe"
import {
  canPayOnline,
  computeOfferExpiry,
  isOfferAwaitingAcceptance,
  isOfferExpired,
} from "@/lib/konfigurator/angebot-annahme"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { canCustomerEditQuoteStatus } from "@/lib/konfigurator/quote-status"
import { mergeCustomerEditConfig, buildChangeSummary } from "@/lib/konfigurator/quote-customer-edit"
import {
  ensureInitialQuoteVersion,
  insertQuoteVersion,
  getNextVersionNumber,
  snapshotOfferPdfOntoLatestVersion,
} from "@/lib/konfigurator/quote-versions"
import type { AvailabilityStressLevel } from "@/lib/konfigurator/availability-stress"
import type {
  OfferPaymentMode,
  PaymentMethod,
  QuoteConfig,
  QuoteRequest,
  QuoteSource,
} from "@/lib/konfigurator/types"
import {
  getProbedruckLabel,
  normalizeProbedruckOption,
  usesArmbandLager,
} from "@/lib/konfigurator/product-info"
import { getLieferpaketLabel, normalizeLieferpaket } from "@/lib/konfigurator/lieferpaket"
import { resolveKanalanzahlForConfig } from "@/lib/konfigurator/resolve-kanalanzahl"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import { getRejectionMessage, type RejectionReasonId } from "@/lib/konfigurator/rejection-reasons"
import { priceSnapshotSchema, quoteConfigSchema, formatZodError } from "@/lib/api-schemas"
import { getQuoteOfferPdfForEmail } from "@/lib/actions/quote-offer-pdf-internal"
import { toSafeErrorMessage } from "@/lib/safe-error"
import { asIsoString } from "@/lib/utils/date"
import { isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { markSevdeskOfferAsEmailed } from "@/lib/konfigurator/sevdesk-offer"
import { requiresInvoiceReview } from "@/lib/konfigurator/invoice-review"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"
export function mapQuoteRow(row: Record<string, unknown>): QuoteRequest {
  const {
    offer_pdf_data: _pdf, offer_pdf_mime_type: _mime,
    manual_submission_id, offer_email_sent_at, sevdesk_sent_at, offer_draft_rejected_at, offer_pdf_changed_at,
    email_dispatch_message: _dispatchMessage, stripe_paid_session_id: _paidSession,
    stripe_payment_intent_id: _paymentIntent, email_dispatch_key: _dispatchKey, ...safeRow
  } = row
  return {
    ...safeRow,
    source: (row.source as QuoteSource) || "konfigurator",
    booking_id: (row.booking_id as number | null) ?? null,
    external_ref: (row.external_ref as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    submitted_at: asIsoString(row.submitted_at),
    approved_at: asIsoString(row.approved_at),
    offer_payment_mode: (row.offer_payment_mode as QuoteRequest["offer_payment_mode"]) ?? null,
    accepted_at: asIsoString(row.accepted_at),
    accepted_ip: (row.accepted_ip as string | null) ?? null,
    paid_at: asIsoString(row.paid_at),
    expires_at: asIsoString(row.expires_at),
    reservation_expires_at: asIsoString(row.reservation_expires_at),
    payment_follow_up_at: asIsoString(row.payment_follow_up_at),
    payment_received_at: asIsoString(row.payment_received_at),
    payment_booking_error: (row.payment_booking_error as string | null) ?? null,
    cancelled_at: asIsoString(row.cancelled_at),
    created_at: asIsoString(row.created_at) ?? (safeRow.created_at as string),
    updated_at: asIsoString(row.updated_at),
    packing_docs_printed_at: asIsoString(row.packing_docs_printed_at),
    archived_at: asIsoString(row.archived_at),
    druckkosten_netto: row.druckkosten_netto != null ? Number(row.druckkosten_netto) : null,
    fulfillment_status: (row.fulfillment_status as QuoteRequest["fulfillment_status"]) ?? null,
    tracking_number: (row.tracking_number as string | null) ?? null,
    versand_dienstleister: (row.versand_dienstleister as QuoteRequest["versand_dienstleister"]) ?? null,
    payment_method: (row.payment_method as QuoteRequest["payment_method"]) ?? null,
    payment_note: (row.payment_note as string | null) ?? null,
    return_booking_id: (row.return_booking_id as number | null) ?? null,
    offer_pdf_filename: (row.offer_pdf_filename as string | null) ?? null,
    sevdesk_order_id: (row.sevdesk_order_id as string | null) ?? null,
    sevdesk_order_number: (row.sevdesk_order_number as string | null) ?? null,
    manual_offer_delivery: manual_submission_id && !row.archived_at
      ? offer_email_sent_at
        ? (sevdesk_sent_at ? undefined : "email_sent")
        : row.offer_payment_mode && ["submitted", "approved"].includes(String(row.status))
          ? row.offer_pdf_filename && row.sevdesk_order_id
            ? "draft_ready"
            : offer_draft_rejected_at && !offer_pdf_changed_at && row.sevdesk_order_id ? "draft_rejected" : "pending"
          : undefined
      : undefined,
    config_json: typeof row.config_json === "string" ? JSON.parse(row.config_json) : row.config_json,
    price_snapshot_json:
      typeof row.price_snapshot_json === "string"
        ? JSON.parse(row.price_snapshot_json)
        : row.price_snapshot_json,
  } as QuoteRequest
}

function configSummary(config: QuoteConfig): string {
  const lines: string[] = []
  if (config.kontaktName) lines.push(`Ansprechpartner: ${config.kontaktName}`)
  if (config.kontaktFirma) lines.push(`Firma: ${config.kontaktFirma}`)
  if (config.kontaktTelefon) lines.push(`Telefon: ${config.kontaktTelefon}`)
  const adresse = formatKontaktAdresse(config)
  if (adresse) lines.push(`Adresse: ${adresse}`)
  if (config.szenario) lines.push(`Event: ${config.szenario}`)
  if (config.von) {
    lines.push(`Eventzeitraum: ${config.von} – ${config.bis || config.von}`)
  }
  if (config.technikerAdresse) {
    lines.push(`Eventadresse: ${config.technikerAdresse}`)
  }
  lines.push(
    `Produkt: ${config.produkt}`,
    `Modus: ${config.modus}`,
    `Menge: ${config.menge}`,
  )
  if (config.produkt === "armband" && config.variante) {
    lines.push(`Variante: ${config.variante}`)
  }
  if (usesArmbandLager(config.produkt) && config.kanalanzahl) {
    lines.push(`Kanalanzahl: ${config.kanalanzahl} CH`)
  }
  if (config.druckTextilband) {
    lines.push("Textilband-Bedruckung: ja")
  }
  if (config.modus === "miete" && config.von) {
    lines.push(`Zeitraum: ${config.von} – ${config.bis || config.von}`)
  }
  lines.push(
    `Druck: ${
      config.druck
        ? config.druckArt === "vollflaechig"
          ? "vollflächig"
          : "Logo-Druck"
        : "nein"
    }`,
    config.logoId ? `Logo: ${config.logoId}` : "",
    `Probedruck: ${getProbedruckLabel(normalizeProbedruckOption(config)) ?? "nein"}`,
    `Lieferpaket: ${getLieferpaketLabel(normalizeLieferpaket(config))}`,
    `Flex-Rückgabe: ${config.flexRueckgabe || config.flex ? "ja" : "nein"}`,
    `Lieferland: Deutschland`,
    `Gruppen: ${config.gruppen ?? 0}`,
    (config.gruppen ?? 0) > 0
      ? `Gruppengrößen: ${normalizeGruppenGroessen(config).map((n, i) => `G${i + 1}: ${n}`).join(", ")}`
      : "",
    `Basis-Station: ${config.station}${config.station !== "keine" ? ` (${config.stationModus || config.modus})` : ""}`,
  )
  if (config.techniker) {
    lines.push(
      `Techniker: ${config.technikerTage} Tag(e)`,
      `Eventadresse: ${config.technikerAdresse || "–"}`,
      `Fahrt: ${config.technikerKm ?? 0} km`,
    )
    if (config.technikerSteuerpult === "mitbuchen") {
      lines.push("Licht-Steuerpult für LED Armbänder")
    } else if (config.technikerSteuerpult === "vorhanden") {
      lines.push("Licht-Steuerpult: über Eventtechnik vorhanden")
    }
  }
  if (config.vorprogrammiertZusenden) {
    lines.push("Vorprogrammiert zusenden: ja (bis 8 Szenen inkl. Steuerpult)")
  }
  if (config.repeaterBasisstation) {
    lines.push("Repeater-Basisstation: gewünscht (Info, 0 €, keine Lagerbuchung)")
  }
  return lines.join("\n")
}

async function notifyTeamAboutQuote(
  quoteId: number,
  email: string,
  config: QuoteConfig,
  price: { gesamt_netto: number; gesamt_brutto: number },
  source: QuoteSource = "konfigurator",
) {
  const adminUrl = `${getAppBaseUrl()}/warenverwaltung/auftraege/${quoteId}`
  const notificationTasks: Array<{ name: string; task: Promise<unknown> }> = [
    {
      name: "team-email",
      task: sendTeamQuoteNotification({
        quoteId,
        email,
        configSummary: configSummary(config),
        totalNetto: price.gesamt_netto,
        totalBrutto: price.gesamt_brutto,
        adminUrl,
      }),
    },
  ]
  if (isTelegramConfigured()) {
    notificationTasks.push({
      name: "telegram",
      task: sendQuoteTelegramNotification({
        quoteId,
        email,
        summary: configSummary(config),
        totalNetto: price.gesamt_netto,
        totalBrutto: price.gesamt_brutto,
        source,
      }),
    })
  }

  const settled = await Promise.allSettled(notificationTasks.map((entry) => entry.task))
  settled.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error(`Quote notification ${notificationTasks[index].name} failed:`, result.reason)
    }
  })
}

export async function createQuoteWithHold(input: {
  leadId: number
  config: QuoteConfig
  price: ReturnType<typeof rechnePreis>
  source: QuoteSource
  externalRef?: string
  notes?: string
  sendCustomerEmail?: boolean
  skipNotifications?: boolean
  manualSubmission?: { id: string; paymentMode: OfferPaymentMode }
}): Promise<{ success: boolean; error?: string; quoteId?: number; publicToken?: string }> {
  const publicToken = randomUUID()
  const config = {
    ...input.config,
    produkt: String(input.config.produkt).trim().toLowerCase(),
    modus: String(input.config.modus).trim().toLowerCase(),
  }
  const lead = await getLeadById(input.leadId)
  const quoteId = await withInteractiveTransaction(async (query) => {
    const [inserted] = await query(`INSERT INTO quote_requests (
      lead_id, public_token, config_json, price_snapshot_json, status, source,
      external_ref, notes, submitted_at, manual_submission_id, offer_payment_mode
    ) VALUES ($1, $2, $3::jsonb, $4::jsonb, 'submitted', $5, $6, $7, NOW(), $8, $9)
    RETURNING id`, [
      input.leadId, publicToken, JSON.stringify(config), JSON.stringify(input.price), input.source,
      input.externalRef || null, input.notes || null, input.manualSubmission?.id ?? null,
      input.manualSubmission?.paymentMode ?? null,
    ])
    const id = Number(inserted.id)
    await ensureInitialQuoteVersion({
      quoteRequestId: id,
      config,
      price: input.price as unknown as Record<string, unknown>,
      changedBy: input.source === "manual" ? "admin" : "customer",
    }, query)

    const hold = await createQuoteHoldBooking(id, config, lead?.email, query, { leadId: input.leadId })
    if (!hold.success) {
      await query(`UPDATE quote_requests
        SET notes = concat_ws(chr(10), notes, $2::text), updated_at = NOW() WHERE id = $1`,
      [id, `[System] Hold bei Anfrage: ${hold.error || "Hold fehlgeschlagen"}`])
    } else if (hold.bookingId) {
      await query(`UPDATE quote_requests SET booking_id = $2,
        reservation_expires_at = NOW() + INTERVAL '48 hours', updated_at = NOW() WHERE id = $1`, [id, hold.bookingId])
    }
    return id
  })
  revalidateBookingPaths()

  const notificationTasks: Array<{ name: string; task: Promise<unknown> }> = []

  if (input.sendCustomerEmail && lead) {
    const offerUrl = `${getAppBaseUrl()}/angebot/${publicToken}`
    notificationTasks.push({
      name: "customer-submitted-email",
      task: sendCustomerSubmittedEmail({ email: lead.email, quoteId, offerUrl }),
    })
  }

  if (lead && !input.skipNotifications) {
    const priceNotify = {
      gesamt_netto: Number((input.price as { gesamt_netto?: number }).gesamt_netto) || 0,
      gesamt_brutto: Number((input.price as { gesamt_brutto?: number }).gesamt_brutto) || 0,
    }
    notificationTasks.push({
      name: "team-notifications",
      task: notifyTeamAboutQuote(quoteId, lead.email, config, priceNotify, input.source),
    })
  }

  if (notificationTasks.length > 0) {
    const settled = await Promise.allSettled(notificationTasks.map((entry) => entry.task))
    settled.forEach((result, index) => {
      if (result.status === "rejected") {
        console.error(`Quote notification ${notificationTasks[index].name} failed:`, result.reason)
      }
    })
  }

  revalidatePath("/warenverwaltung/auftraege")
  return { success: true, quoteId, publicToken }
}

export type ExternalQuoteInput = {
  email: string
  config: QuoteConfig
  price_snapshot?: Record<string, unknown>
  external_ref?: string
  notes?: string
  skip_notifications?: boolean
}

export async function createExternalQuoteRequest(
  input: ExternalQuoteInput,
): Promise<{ success: boolean; error?: string; quoteId?: number }> {
  const configResult = quoteConfigSchema.safeParse(input.config)
  if (!configResult.success) {
    return { success: false, error: `Ungültige Konfiguration: ${formatZodError(configResult.error)}` }
  }

  const config = configResult.data as QuoteConfig
  const computed = rechnePreis(config)
  if (!computed.gueltig) return { success: false, error: computed.fehler.join("; ") }
  if (config.modus === "miete" && !config.von) {
    return { success: false, error: "Mietzeitraum (von) ist erforderlich" }
  }
  if (config.bis && (!config.von || config.bis < config.von)) {
    return { success: false, error: "Das Eventende liegt vor dem Beginn oder der Beginn fehlt." }
  }

  const supplied = priceSnapshotSchema.safeParse(input.price_snapshot ?? {})
  if (!supplied.success) return { success: false, error: `Ungültiger price_snapshot: ${formatZodError(supplied.error)}` }
  const price = { ...computed, ...supplied.data, gueltig: true as const }
  if (![price.gesamt_netto, price.gesamt_brutto].every((amount) => Number.isFinite(amount) && amount >= 0)) {
    return { success: false, error: "Netto- und Bruttosumme müssen gültig sein." }
  }

  if (usesArmbandLager(config.produkt)) config.kanalanzahl = await resolveKanalanzahlForConfig(config)
  const lead = await getOrCreateVerifiedLeadForEmail(input.email)
  return createQuoteWithHold({
    leadId: lead.id,
    config,
    price,
    source: "n8n_email",
    externalRef: input.external_ref,
    notes: input.notes,
    sendCustomerEmail: false,
    skipNotifications: input.skip_notifications ?? false,
  })
}

export async function getQuoteByIdInternal(id: number, lockQuery?: TxQuery): Promise<QuoteRequest | null> {
  const query = lockQuery ?? getDb().query
  const rows = await query(`
    SELECT qr.id, qr.lead_id, qr.public_token, qr.config_json, qr.price_snapshot_json,
      qr.status, qr.source, qr.booking_id, qr.stripe_checkout_session_id, qr.stripe_payment_link_url,
      qr.stripe_event_id, qr.rejection_reason, qr.external_ref, qr.notes, qr.submitted_at, qr.approved_at,
      qr.offer_payment_mode, qr.accepted_at, qr.accepted_ip, qr.paid_at, qr.expires_at, qr.cancelled_at,
      qr.reservation_expires_at, qr.payment_follow_up_at, qr.payment_received_at, qr.payment_booking_error,
      qr.fulfillment_status, qr.tracking_number, qr.versand_dienstleister, qr.payment_method, qr.payment_note,
      qr.return_booking_id, qr.offer_pdf_filename, qr.sevdesk_order_id, qr.sevdesk_order_number,
      qr.manual_submission_id, qr.offer_email_sent_at, qr.sevdesk_sent_at, qr.offer_draft_rejected_at, qr.offer_pdf_changed_at,
      qr.packing_docs_printed_at, qr.archived_at, qr.druckkosten_netto, qr.created_at, qr.updated_at,
      l.email AS lead_email
    FROM quote_requests qr
    JOIN leads l ON l.id = qr.lead_id
    WHERE qr.id = $1
    ${lockQuery ? "FOR UPDATE OF qr" : ""}
  `, [id])
  return rows.length ? mapQuoteRow(rows[0]) : null
}

export async function updateQuoteByPublicToken(input: {
  publicToken: string
  incomingConfig: QuoteConfig
  availabilityLevel: AvailabilityStressLevel
  availabilityLabel?: string | null
}): Promise<{ success: boolean; error?: string; quoteId?: number }> {
  try {
    const [row] = await getDb()`SELECT id, stripe_checkout_session_id, payment_received_at, status
      FROM quote_requests WHERE public_token = ${input.publicToken}`
    if (!row) return { success: false, error: "Anfrage nicht gefunden" }
    if (row.payment_received_at || !canCustomerEditQuoteStatus(row.status)) {
      return { success: false, error: "Änderung in diesem Status nicht möglich" }
    }
    if (row.stripe_checkout_session_id && !(await closeStripeCheckoutSession(row.stripe_checkout_session_id))) {
      return { success: false, error: "Die Stripe-Zahlung wird bereits verarbeitet." }
    }

    const edit = await withInteractiveTransaction(async (query) => {
      const quote = await getQuoteByIdInternal(Number(row.id), query)
      if (!quote || quote.archived_at || quote.payment_received_at || !canCustomerEditQuoteStatus(quote.status) ||
        quote.stripe_checkout_session_id !== row.stripe_checkout_session_id) {
        return { success: false, error: "Der Auftragsstatus hat sich geändert. Bitte versuche es erneut." } as const
      }
      const previous = quote.config_json
      const merged = mergeCustomerEditConfig(previous, input.incomingConfig)
      const price = rechnePreis(merged)
      if (!price.gueltig) return { success: false, error: price.fehler.join("; ") } as const

      await ensureInitialQuoteVersion({
        quoteRequestId: quote.id, config: previous, price: quote.price_snapshot_json, changedBy: "system",
      }, query)
      await snapshotOfferPdfOntoLatestVersion(quote.id, query)
      const versionNumber = await getNextVersionNumber(quote.id, query)
      const changeSummary = buildChangeSummary(previous, merged)
      await insertQuoteVersion({
        quoteRequestId: quote.id, versionNumber, config: merged, price: price as unknown as Record<string, unknown>,
        availabilityLevel: input.availabilityLevel, availabilityLabel: input.availabilityLabel,
        changedBy: "customer", changeSummary,
      }, query)
      await releaseQuoteBooking(quote.booking_id, query)
      const hold = await createQuoteHoldBooking(quote.id, merged, quote.lead_email, query, { leadId: quote.lead_id })
      const warning = hold.success ? null : `[System] Hold nach Kundenänderung: ${hold.error || "Hold fehlgeschlagen"}`
      await query(`UPDATE quote_requests SET
        config_json = $2::jsonb, price_snapshot_json = $3::jsonb, status = 'submitted',
        approved_at = NULL, offer_payment_mode = NULL, accepted_at = NULL, accepted_ip = NULL, expires_at = NULL,
        payment_follow_up_at = NULL, stripe_checkout_session_id = NULL, stripe_payment_link_url = NULL,
        offer_pdf_filename = NULL, offer_pdf_data = NULL, offer_pdf_mime_type = NULL,
        booking_id = $4, reservation_expires_at = CASE WHEN $4::int IS NULL THEN NULL ELSE NOW() + INTERVAL '48 hours' END,
        notes = CASE WHEN $5::text IS NULL THEN notes ELSE concat_ws(chr(10), notes, $5) END, updated_at = NOW()
        WHERE id = $1`, [quote.id, JSON.stringify(merged), JSON.stringify(price), hold.bookingId ?? null, warning])
      return { success: true, quote, price, changeSummary } as const
    })
    if (!edit.success) return edit
    const { quote, price, changeSummary } = edit
    if (quote.lead_email && isTelegramConfigured()) {
      void sendQuoteTelegramNotification({
        quoteId: quote.id, email: quote.lead_email, summary: `Kundenänderung: ${changeSummary}`,
        totalNetto: Number(price.gesamt_netto) || 0, totalBrutto: Number(price.gesamt_brutto) || 0, source: quote.source,
      }).catch((err) => console.error("Telegram customer-edit notify failed", err))
    }
    revalidateBookingPaths()
    revalidatePath(`/angebot/${input.publicToken}`)
    return { success: true, quoteId: quote.id }
  } catch (e) {
    return { success: false, error: toSafeErrorMessage(e, "updateQuoteByPublicToken") }
  }
}


export async function sendApprovalCustomerEmail(params: {
  quoteId: number
  email: string
  quote: QuoteRequest
  paymentMode: OfferPaymentMode
  idempotencyKey?: string
  message?: OrderEmailMessage
}) {
  const pdf = await getQuoteOfferPdfForEmail(params.quoteId)
  if (params.idempotencyKey && !pdf) {
    return { success: false, error: "Angebots-PDF fehlt" }
  }
  return sendCustomerApprovedEmail({
    email: params.email,
    quote: params.quote,
    paymentMode: params.paymentMode,
    attachments: pdf ? [{ filename: pdf.filename, content: pdf.data }] : undefined,
    idempotencyKey: params.idempotencyKey,
    message: params.message,
  })
}

function scheduleApprovalCustomerEmail(params: Parameters<typeof sendApprovalCustomerEmail>[0]) {
  after(async () => {
    try {
      const mailResult = await sendApprovalCustomerEmail(params)
      if (!mailResult.success) {
        console.error("Approval email failed:", mailResult.error)
      } else {
        await getDb()`UPDATE quote_requests SET offer_email_sent_at = NOW(), email_dispatch_message = ${params.message ? JSON.stringify(params.message) : null}
          WHERE id = ${params.quoteId}`
      }
    } catch (e) {
      console.error("Approval email failed:", e)
    }
  })
}

function scheduleN8nApprovedOfferEmail(params: { email: string; offerText: string }) {
  after(async () => {
    try {
      await sendN8nApprovedOfferEmail(params)
    } catch (e) {
      console.error("n8n offer email failed:", e)
    }
  })
}

export async function revalidateAvailability(quote: QuoteRequest, query?: TxQuery): Promise<string | null> {
  const capacity = await checkQuoteBandCapacity(quote.config_json, {
    query, excludeBookingId: quote.booking_id ?? undefined,
  })
  if (capacity.available) return ensureQuoteStations(quote.config_json, query, { bookingId: quote.booking_id ?? undefined })
  return String(quote.config_json.modus).toLowerCase() === "kauf"
    ? `Beschaffungsfall: Nur ${capacity.free} verkaufbare Stück in passenden Chargen. Bitte Bestand oder Beschaffung klären.`
    : `Nicht mehr verfügbar. Frei: ${capacity.free}`
}

export async function ensureQuoteReservation(
  quoteId: number,
  query: TxQuery,
  options?: { alternativeBookingId?: number },
) {
  const quote = await getQuoteByIdInternal(quoteId, query)
  if (!quote || quote.archived_at || quote.payment_received_at ||
      !["submitted", "approved", "payment_pending"].includes(quote.status)) {
    return { success: false, error: "Für diesen Auftrag kann keine Reservierung erstellt werden." }
  }
  if (String(quote.config_json.modus).toLowerCase() === "miete") {
    const result = await ensureQuoteRentalBooking(quote, query)
    if (result.bookingId && quote.status === "submitted") {
      await query(`UPDATE quote_requests SET reservation_expires_at = CASE WHEN booking_id = $2::int AND $3 THEN
        COALESCE(reservation_expires_at, NOW() + INTERVAL '48 hours') ELSE NOW() + INTERVAL '48 hours' END
        WHERE id = $1`, [quoteId, result.bookingId, quote.booking_id === result.bookingId])
    }
    return result
  }
  const error = await revalidateAvailability({ ...quote, booking_id: options?.alternativeBookingId ?? quote.booking_id }, query)
  return error ? { success: false, error } : { success: true }
}

async function approveForwardedEmailOffer(quote: QuoteRequest, email: string, paymentMode: OfferPaymentMode, message?: OrderEmailMessage) {
  const orderId = quote.sevdesk_order_id
  if (!orderId || !quote.offer_pdf_filename) {
    return { success: false, error: "Das sevDesk-Angebots-PDF muss vor der Freigabe fertig sein." }
  }

  const expiresAt = computeOfferExpiry().toISOString()
  try {
    const approved = await withInteractiveTransaction(async (query) => {
      const current = await getQuoteByIdInternal(quote.id, query)
      if (!current || current.status !== "submitted" || current.archived_at || current.updated_at !== quote.updated_at) {
        return { success: false, error: "Status oder Angebots-PDF hat sich geändert." }
      }
      const reserved = await ensureQuoteReservation(quote.id, query)
      if (!reserved.success) return reserved
      const [updated] = await query(`
        UPDATE quote_requests SET status = 'approved', approved_at = NOW(), offer_payment_mode = $2,
          expires_at = $3, reservation_expires_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'submitted' AND archived_at IS NULL
          AND sevdesk_order_id = $4 AND offer_pdf_filename = $5 AND offer_pdf_data IS NOT NULL
          AND email_dispatch_key IS NULL
        RETURNING id
      `, [quote.id, paymentMode, expiresAt, orderId, quote.offer_pdf_filename])
      if (!updated) return { success: false, error: "Status oder Angebots-PDF hat sich geändert." }

      const mail = await sendApprovalCustomerEmail({
        quoteId: quote.id, email, paymentMode,
        quote: { ...quote, status: "approved", offer_payment_mode: paymentMode, expires_at: expiresAt },
        idempotencyKey: `braceled-forwarded-offer/${quote.id}/${orderId}`,
        message,
      })
      if (!mail.success) throw new Error("Angebotsmail konnte nicht versendet werden.")
      await query("UPDATE quote_requests SET offer_email_sent_at = NOW(), email_dispatch_message = $2 WHERE id = $1", [quote.id, message ? JSON.stringify(message) : null])
      return { success: true }
    })
    if (!approved.success) return approved
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "approveForwardedEmailOffer") }
  }

  after(async () => {
    try {
      await markSevdeskOfferAsEmailed(orderId)
      const sql = getDb()
      await sql`UPDATE quote_requests SET sevdesk_sent_at = NOW() WHERE id = ${quote.id}`
    } catch {
      console.error("sevDesk-Versandstatus konnte nicht aktualisiert werden:", quote.id)
    }
  })
  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
  return { success: true }
}

export async function approveQuoteRequest(
  quoteId: number,
  options?: { skipStripe?: boolean; deferCustomerEmail?: boolean; offerExpiresAt?: string; message?: OrderEmailMessage },
): Promise<{ success: boolean; error?: string }> {
  try {
    const quote = await getQuoteByIdInternal(quoteId)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
    if (quote.status !== "submitted") {
      return { success: false, error: `Status ${quote.status} kann nicht freigegeben werden` }
    }
    if (quote.manual_offer_delivery && !options?.deferCustomerEmail) {
      return { success: false, error: "Bitte den Angebotsentwurf am Auftrag prüfen und zum Versand freigeben." }
    }

    const lead = await getLeadById(quote.lead_id)
    if (!lead) return { success: false, error: "Lead nicht gefunden" }

    const paymentMode: OfferPaymentMode = !options?.skipStripe && isStripeConfigured() ? "stripe" : "manual"
    if (quote.source === "n8n_email" && isForwardedEmailReference(quote.external_ref)) {
      return approveForwardedEmailOffer(quote, lead.email, paymentMode, options?.message)
    }
    const legacy = quote.source === "n8n_email"
    const expiresAt = options?.offerExpiresAt ?? computeOfferExpiry().toISOString()
    const approval = await withInteractiveTransaction(async (query) => {
      const current = await getQuoteByIdInternal(quoteId, query)
      if (!current || current.status !== "submitted" || current.archived_at ||
          current.updated_at !== quote.updated_at ||
          (current.manual_offer_delivery && !options?.deferCustomerEmail)) {
        return { success: false, error: "Anfrage oder Entwurf hat sich geändert. Bitte versuche es erneut." }
      }
      const reserved = await ensureQuoteReservation(quoteId, query)
      if (!reserved.success) return reserved
      await query(`UPDATE quote_requests SET
        status = 'approved', approved_at = NOW(), offer_payment_mode = $2,
        accepted_at = NULL, accepted_ip = NULL, expires_at = $3, reservation_expires_at = NULL,
        stripe_checkout_session_id = NULL, stripe_payment_link_url = NULL, updated_at = NOW()
        WHERE id = $1`, [quoteId, legacy ? null : paymentMode, expiresAt])
      return { success: true }
    })
    if (!approval.success) return approval
    revalidateBookingPaths()
    if (legacy) {
      if (quote.notes) scheduleN8nApprovedOfferEmail({ email: lead.email, offerText: quote.notes })
      revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
      return { success: true }
    }

    if (!options?.deferCustomerEmail) scheduleApprovalCustomerEmail({
      quoteId,
      email: lead.email,
      quote: {
        ...quote,
        status: "approved",
        offer_payment_mode: paymentMode,
        expires_at: expiresAt,
      },
      paymentMode,
      message: options?.message,
    })

    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    return { success: true }
  } catch (e) {
    return {
      success: false,
      error: toSafeErrorMessage(e, "approveQuoteRequest"),
    }
  }
}

function scheduleOfferAcceptedNotifications(params: {
  quote: QuoteRequest
  email: string
  paymentMode: OfferPaymentMode
}) {
  const { quote, email, paymentMode } = params
  after(async () => {
    const results = await Promise.allSettled([
      sendCustomerAcceptedEmail({ email, quote, paymentMode }),
      sendTeamOfferAcceptedNotification({ quote, email, paymentMode }),
      isTelegramConfigured()
        ? sendOfferAcceptedTelegramNotification({
            quoteId: quote.id,
            auftragsNr: formatAuftragsNr(quote),
            email,
            kunde: [quote.config_json.kontaktName, quote.config_json.kontaktFirma]
              .filter(Boolean)
              .join(" · "),
            totalBrutto: Number((quote.price_snapshot_json as { gesamt_brutto?: number }).gesamt_brutto) || 0,
            paymentMode,
          })
        : Promise.resolve(),
    ])
    for (const r of results) {
      if (r.status === "rejected") console.error("Offer-accepted notification failed:", r.reason)
      else if (r.value && typeof r.value === "object" && "success" in r.value && !r.value.success) {
        console.error("Offer-accepted email failed:", r.value.error)
      }
    }
  })
}

export async function acceptQuoteByPublicToken(input: {
  publicToken: string
  ip: string | null
}): Promise<{ success: boolean; error?: string }> {
  try {
    const [row] = await getDb()`SELECT id, external_ref, email_dispatch_key FROM quote_requests WHERE public_token = ${input.publicToken}`
    if (!row) return { success: false, error: "Angebot nicht gefunden" }

    const acceptance = await withInteractiveTransaction(async (query) => {
      const isAlternative = row.email_dispatch_key && isForwardedEmailReference(row.external_ref)
      if (isAlternative) {
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [row.external_ref])
      }
      const [dispatch] = await query("SELECT email_dispatch_key, external_ref FROM quote_requests WHERE id = $1 FOR UPDATE", [row.id])
      if (!dispatch || dispatch.email_dispatch_key !== row.email_dispatch_key || dispatch.external_ref !== row.external_ref) {
        return { success: false, error: "Dieses Angebot hat sich geändert. Bitte versuche es erneut." } as const
      }

      const quote = await getQuoteByIdInternal(Number(row.id), query)
      if (!quote || quote.archived_at || quote.payment_received_at || isOfferExpired(quote) ||
        !isOfferAwaitingAcceptance(quote) || !quote.offer_payment_mode) {
        return { success: false, error: "Dieses Angebot kann nicht (mehr) angenommen werden." } as const
      }
      const siblings = isAlternative ? await query(`SELECT id, booking_id, status, accepted_at, payment_received_at
        FROM quote_requests WHERE external_ref = $1 AND email_dispatch_key = $2 AND id <> $3
        ORDER BY id FOR UPDATE`, [row.external_ref, row.email_dispatch_key, quote.id]) : []
      if (siblings.some((sibling) => sibling.accepted_at || sibling.payment_received_at || sibling.status === "paid")) {
        return { success: false, error: "Du hast die andere Variante dieses Angebots bereits angenommen." } as const
      }

      const alternativeBookingId = String(quote.config_json.modus).toLowerCase() === "kauf"
        ? siblings.find((sibling) => sibling.status === "approved" && sibling.booking_id)?.booking_id
        : undefined
      const hold = await ensureQuoteReservation(quote.id, query, { alternativeBookingId })
      if (!hold.success) return { success: false, error: hold.error || "Die Reservierung konnte nicht bestätigt werden." } as const

      const paymentMode = quote.offer_payment_mode
      const expiresAt = paymentMode === "stripe" ? computeOfferExpiry().toISOString() : null
      const [updated] = await query(`UPDATE quote_requests SET status = 'payment_pending',
        accepted_at = NOW(), accepted_ip = $2, expires_at = $3, reservation_expires_at = NULL,
        payment_follow_up_at = CASE WHEN $4 = 'manual' THEN NOW() + INTERVAL '14 days' ELSE NULL END,
        updated_at = NOW()
        WHERE id = $1 RETURNING accepted_at`, [quote.id, input.ip, expiresAt, paymentMode])

      for (const alternative of siblings.filter((sibling) => ["submitted", "approved", "payment_pending"].includes(sibling.status))) {
        await releaseQuoteBooking(alternative.booking_id, query)
        await query(`UPDATE quote_requests SET status = 'cancelled', booking_id = NULL, reservation_expires_at = NULL,
          cancelled_at = NOW(), rejection_reason = 'Andere Angebotsvariante angenommen', updated_at = NOW()
          WHERE id = $1`, [alternative.id])
      }
      return { success: true, quote, paymentMode, expiresAt, acceptedAt: asIsoString(updated.accepted_at) } as const
    })
    if (!acceptance.success) return acceptance
    const { quote, paymentMode, expiresAt, acceptedAt } = acceptance
    if (quote.lead_email) {
      scheduleOfferAcceptedNotifications({
        quote: { ...quote, status: "payment_pending", accepted_at: acceptedAt, expires_at: expiresAt },
        email: quote.lead_email,
        paymentMode,
      })
    }

    revalidateBookingPaths()
    revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
    revalidatePath(`/angebot/${input.publicToken}`)
    return { success: true }
  } catch (e) {
    return { success: false, error: toSafeErrorMessage(e, "acceptQuoteByPublicToken") }
  }
}

/** Liefert eine gültige Stripe-Checkout-URL; erzeugt bei Bedarf eine neue Session. */
export async function getCheckoutUrlForQuote(
  quote: QuoteRequest,
): Promise<{ url?: string; error?: string }> {
  if (!canPayOnline(quote)) return { error: "Für dieses Angebot ist keine Online-Zahlung möglich." }
  if (!isStripeConfigured()) return { error: "Online-Zahlung ist derzeit nicht verfügbar." }

  try {
    if (quote.stripe_checkout_session_id) {
      const session = await getStripeCheckoutSession(quote.stripe_checkout_session_id)
      if (session.status === "complete") return { error: "Diese Zahlung wird bereits verarbeitet." }
      if (session.status === "open" && session.url && !isOfferExpired(quote)) return { url: session.url }
    }

    const lead = await getLeadById(quote.lead_id)
    if (!lead) return { error: "Kunde nicht gefunden" }
    if (isOfferExpired(quote)) return { error: "Dieses Angebot ist leider abgelaufen." }
    const checkout = await createCheckoutSessionForQuote(quote, lead.email, {
      name: lead.name,
      firma: lead.firma,
    })
    const sql = getDb()
    const updated = await sql`
      UPDATE quote_requests SET
        stripe_checkout_session_id = ${checkout.sessionId},
        stripe_payment_link_url = ${checkout.url},
        updated_at = NOW()
      WHERE id = ${quote.id} AND status = 'payment_pending' AND payment_received_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
        AND stripe_checkout_session_id IS NOT DISTINCT FROM ${quote.stripe_checkout_session_id}
      RETURNING id
    `
    if (updated.length === 0) {
      await closeStripeCheckoutSession(checkout.sessionId)
      return { error: "Das Angebot wurde zwischenzeitlich geändert. Bitte Seite neu laden." }
    }
    return { url: checkout.url }
  } catch (e) {
    return { error: toSafeErrorMessage(e, "createCheckoutSessionForQuote") }
  }
}

export async function rejectQuoteRequest(
  quoteId: number,
  reasonId: RejectionReasonId = "nicht_lieferbar",
): Promise<{ success: boolean; error?: string }> {
  const reasonMessage = getRejectionMessage(reasonId)
  const result = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.status !== "submitted" || quote.payment_received_at) {
      return { success: false, error: "Diese Anfrage kann nicht abgelehnt werden." } as const
    }
    await releaseQuoteBooking(quote.booking_id, query)
    await query(`UPDATE quote_requests SET status = 'rejected', rejection_reason = $2,
      booking_id = NULL, reservation_expires_at = NULL, updated_at = NOW() WHERE id = $1`, [quoteId, reasonMessage])
    return { success: true, quote } as const
  })
  if (!result.success) return result

  const { quote } = result
  if (quote.lead_email) {
    try {
      await sendCustomerRejectedEmail({ email: quote.lead_email, quote, reason: reasonMessage })
    } catch (error) {
      console.error("Rejection email failed:", error)
    }
  }
  revalidateBookingPaths()
  revalidatePath(`/angebot/${quote.public_token}`)
  return { success: true }
}

function scheduleCancelledCustomerEmail(params: {
  email: string
  quote: QuoteRequest
  reason?: string
}) {
  after(async () => {
    try {
      const mailResult = await sendCustomerCancelledEmail(params)
      if (!mailResult.success) {
        console.error("Cancellation email failed:", mailResult.error)
      }
    } catch (e) {
      console.error("Cancellation email failed:", e)
    }
  })
}

export async function cancelQuoteRequest(
  quoteId: number,
  reason?: string,
): Promise<{ success: boolean; error?: string }> {
  const before = await getQuoteByIdInternal(quoteId)
  if (!before) return { success: false, error: "Anfrage nicht gefunden" }
  const cancellable = ["submitted", "payment_pending", "approved"]
  if (before.payment_received_at || !cancellable.includes(before.status)) {
    return { success: false, error: "Dieser Auftrag kann nicht storniert werden." }
  }
  if (before.stripe_checkout_session_id && !(await closeStripeCheckoutSession(before.stripe_checkout_session_id))) {
    return { success: false, error: "Stripe verarbeitet bereits eine Zahlung für diesen Auftrag." }
  }

  const cancelReason = reason || "Manuell storniert"
  const result = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.payment_received_at || !cancellable.includes(quote.status) ||
        quote.stripe_checkout_session_id !== before.stripe_checkout_session_id) return null
    await releaseQuoteBooking(quote.booking_id, query)
    await query(`UPDATE quote_requests SET status = 'cancelled', rejection_reason = $2,
      booking_id = NULL, reservation_expires_at = NULL, payment_follow_up_at = NULL,
      cancelled_at = NOW(), updated_at = NOW() WHERE id = $1`, [quoteId, cancelReason])
    return quote
  })
  if (!result) return { success: false, error: "Der Auftragsstatus hat sich geändert. Bitte versuche es erneut." }
  if (result.lead_email) {
    scheduleCancelledCustomerEmail({
      email: result.lead_email,
      quote: { ...result, status: "cancelled", rejection_reason: cancelReason },
      reason: cancelReason,
    })
  }
  revalidateBookingPaths()
  revalidatePath(`/angebot/${result.public_token}`)
  return { success: true }
}

export type VerifiedStripePayment = {
  sessionId: string
  paymentIntentId: string | null
  amountCents: number | null
  currency: string | null
}

export async function processPaidQuote(
  quoteId: number | null,
  stripeEventId: string,
  payment: VerifiedStripePayment,
): Promise<{ success: boolean; error?: string; alreadyProcessed?: boolean }> {
  const receipt = await withInteractiveTransaction(async (query) => {
    const quote = quoteId == null ? null : await getQuoteByIdInternal(quoteId, query)
    const [existing] = await query("SELECT event_id FROM stripe_webhook_events WHERE event_id = $1", [stripeEventId])

    const [previous] = quote ? await query(
      "SELECT stripe_paid_session_id, stripe_payment_intent_id FROM quote_requests WHERE id = $1", [quote.id],
    ) : []
    const samePayment = previous?.stripe_paid_session_id === payment.sessionId &&
      previous?.stripe_payment_intent_id === payment.paymentIntentId
    if (existing) return {
      accepted: Boolean(quote?.payment_received_at && quote.status !== "paid" && samePayment),
      alreadyProcessed: true,
    }
    const usableAmount = Number.isSafeInteger(payment.amountCents) && Number(payment.amountCents) > 0
    const reason = !quote ? "Kein Auftrag für die Stripe-Zahlung gefunden." :
      ((quote.payment_received_at || quote.status === "paid") && !(samePayment ||
        (quote.status === "paid" && quote.payment_method === "stripe" && quote.stripe_checkout_session_id === payment.sessionId)))
        ? "Es gibt bereits einen anderen Zahlungseingang zu diesem Auftrag." :
      quote.stripe_checkout_session_id !== payment.sessionId ? "Die Stripe-Zahlung gehört zu einem anderen Checkout dieses Auftrags." :
      !["payment_pending", "paid"].includes(quote.status) || !quote.accepted_at || quote.offer_payment_mode !== "stripe"
        ? "Der Auftrag befand sich nicht mehr in der Stripe-Zahlungsphase." :
      !usableAmount || payment.amountCents !== getQuoteStripeAmountCents(quote) || payment.currency !== "eur" || !payment.paymentIntentId
        ? "Betrag, Währung oder Zahlungsreferenz weichen vom Angebot ab." : null

    if (reason) {
      await query(`INSERT INTO quote_stripe_payment_reviews (event_id, quote_id, session_id, amount_cents, currency, reason)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id) DO NOTHING`,
      [stripeEventId, quote?.id ?? null, payment.sessionId, usableAmount ? payment.amountCents : null, payment.currency, reason])
      if (quote && !quote.payment_received_at && quote.status !== "paid") {
        await query("UPDATE quote_requests SET payment_booking_error = $2, updated_at = NOW() WHERE id = $1", [quote.id, reason])
      }
    } else if (quote && quote.status !== "paid" && !quote.payment_received_at) {
      await query(`UPDATE quote_requests SET payment_received_at = NOW(), payment_method = 'stripe',
        stripe_paid_session_id = $2, stripe_payment_intent_id = $3, stripe_event_id = $4, updated_at = NOW()
        WHERE id = $1`, [quote.id, payment.sessionId, payment.paymentIntentId, stripeEventId])
    }

    await query("INSERT INTO stripe_webhook_events (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING", [stripeEventId])
    return { accepted: !reason && quote?.status !== "paid", alreadyProcessed: !reason && quote?.status === "paid" }
  })
  if (!receipt.accepted || quoteId == null) {
    return { success: true, alreadyProcessed: receipt.alreadyProcessed }
  }
  try {
    await finalizeQuoteAsPaid(quoteId, { paymentMethod: "stripe", stripeEventId })
  } catch (error) {
    const message = toSafeErrorMessage(error, "processPaidQuote")
    await getDb()`UPDATE quote_requests SET payment_booking_error = ${message}, updated_at = NOW()
      WHERE id = ${quoteId} AND payment_received_at IS NOT NULL AND status <> 'paid'`
  }
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return { success: true }
}

export async function finalizeQuoteAsPaid(
  quoteId: number,
  options: {
    paymentMethod: PaymentMethod
    paymentNote?: string
    stripeEventId?: string
    sendMail?: boolean
    message?: OrderEmailMessage
    allowMissingSaleStock?: boolean
    requireReviewedInvoice?: boolean
  },
): Promise<{ success: boolean; error?: string; alreadyProcessed?: boolean; stockUnavailable?: boolean }> {
  const before = options.paymentMethod === "stripe" ? null : await getQuoteByIdInternal(quoteId)
  if (before && !before.payment_received_at && before.stripe_checkout_session_id &&
    !(await closeStripeCheckoutSession(before.stripe_checkout_session_id))) {
    return { success: false, error: "Stripe verarbeitet bereits eine Zahlung für diesen Auftrag." }
  }

  // Ablaufjob und Zahlung sperren dieselbe Auftragszeile. Buchung, Zahlung und
  // Fulfillment-Eintrag werden gemeinsam geschrieben, bevor die Sperre frei wird.
  const settlement = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" } as const
    if (quote.status === "paid") return { success: true, alreadyProcessed: true } as const
    if (quote.status !== "payment_pending" && quote.status !== "approved") {
      return { success: false, error: `Status ${quote.status} kann nicht als bezahlt markiert werden` } as const
    }
    if (before && (quote.stripe_checkout_session_id !== before.stripe_checkout_session_id || quote.payment_received_at)) {
      return { success: false, error: "Der Checkout oder Zahlungseingang hat sich geändert. Bitte neu laden." } as const
    }
    if (options.paymentMethod === "stripe" && (!quote.payment_received_at || quote.payment_method !== "stripe")) {
      return { success: false, error: "Der bestätigte Stripe-Zahlungseingang fehlt." } as const
    }
    if (options.requireReviewedInvoice && requiresInvoiceReview(quote) && !(await getOrderInvoiceReview(quote, query))?.reviewedAt) {
      return { success: false, error: "Bitte zuerst die sevdesk-Rechnung abrufen und die Rechnungsprüfung bestätigen." } as const
    }

    const lead = await getLeadById(quote.lead_id)
    const bookingResult = await finalizeQuoteBookingOnPayment(quoteId, {
      ...quote,
      paid_at: quote.payment_received_at || new Date().toISOString(),
      fulfillment_status: "angenommen",
    }, {
      leadId: quote.lead_id,
      leadEmail: lead?.email,
      leadName: lead?.name,
      leadFirma: lead?.firma,
      query,
    })

    const stockPending = !bookingResult.success && bookingResult.stockUnavailable === true &&
      options.allowMissingSaleStock === true && options.paymentMethod !== "stripe"
    if (!bookingResult.success && !stockPending) {
      console.error(`Booking finalization failed for quote #${quoteId}:`, bookingResult.error)
      await query(`
        UPDATE quote_requests SET
          payment_booking_error = $2, updated_at = NOW()
        WHERE id = $1
      `, [quoteId, bookingResult.error ?? "Die Lagerbuchung ist fehlgeschlagen."])
      return {
        success: false,
        error: bookingResult.error ?? "Die Lagerbuchung ist fehlgeschlagen.",
        stockUnavailable: bookingResult.stockUnavailable,
      } as const
    }

    await query(`
      UPDATE quote_requests SET
        status = 'paid', paid_at = COALESCE(payment_received_at, NOW()),
        payment_received_at = COALESCE(payment_received_at, NOW()), payment_method = $2, payment_note = $3,
        reservation_expires_at = NULL, payment_follow_up_at = NULL, payment_booking_error = NULL,
        stripe_event_id = COALESCE(stripe_event_id, $4), fulfillment_status = $5::text, updated_at = NOW(),
        notes = CASE WHEN $5::text IS NULL THEN COALESCE(notes || E'\n', '') || 'Geldeingang bestätigt, Verkaufsbuchung offen.' ELSE notes END
      WHERE id = $1
    `, [quoteId, options.paymentMethod, options.paymentNote?.trim() || null, options.stripeEventId || null, stockPending ? null : "angenommen"])

    if (stockPending) return { success: true, lead, fulfillmentEventId: undefined, stockPending } as const

    const insertedEvent = await query(`
      INSERT INTO quote_fulfillment_events (
        quote_id, from_status, to_status, comment, mail_sent, mail_subject, created_by
      ) VALUES ($1, NULL, 'angenommen', 'Zahlung eingegangen', false, NULL, $2)
      RETURNING id
    `, [quoteId, options.paymentMethod === "stripe" ? "stripe" : "admin"])
    return { success: true, lead, fulfillmentEventId: insertedEvent[0]?.id as number | undefined, stockPending } as const
  })

  if (!("lead" in settlement)) return settlement
  const { lead, fulfillmentEventId, stockPending } = settlement
  revalidateBookingPaths()
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)

  const sql = getDb()
  const shouldSendMail = options.sendMail ?? true
  let mailSent = false

  if (shouldSendMail && lead) {
    try {
      const paidQuote = await getQuoteByIdInternal(quoteId)
      if (!paidQuote) return { success: true }
      const pdf = await getQuoteOfferPdfForEmail(quoteId)
      const mailResult = await sendCustomerPaidEmail({
        email: lead.email,
        quote: paidQuote,
        paymentNote: options.paymentNote,
        message: options.message,
        stockPending,
        attachments: pdf ? [{ filename: pdf.filename, content: pdf.data }] : undefined,
      })
      mailSent = mailResult.success
      if (!mailResult.success) {
        console.error("Paid email failed:", mailResult.error)
      }
    } catch (e) {
      console.error("Paid email failed:", e)
    }
  }

  if (mailSent && fulfillmentEventId) {
    await sql`
      UPDATE quote_fulfillment_events SET
        mail_sent = true,
        mail_subject = ${options.message?.subject ?? "Zahlung eingegangen"}
      WHERE id = ${fulfillmentEventId}
    `
  }

  revalidatePath("/warenverwaltung/auftraege")
  revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  return { success: true }
}

export async function finalizeOutstandingSaleBooking(quoteId: number) {
  const result = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote || quote.archived_at || quote.status !== "paid" || quote.config_json.modus !== "kauf") {
      return { success: false, error: "Für diesen Auftrag ist keine offene Verkaufsbuchung vorhanden." }
    }
    if (quote.booking_id) return { success: true }
    const lead = await getLeadById(quote.lead_id)
    const booking = await finalizeQuoteBookingOnPayment(quoteId, { ...quote, fulfillment_status: "angenommen" }, {
      query, leadId: quote.lead_id, leadEmail: lead?.email, leadName: lead?.name, leadFirma: lead?.firma,
    })
    if (!booking.success || !booking.bookingId) return { success: false, error: booking.error ?? "Verkaufsbuchung fehlgeschlagen." }
    await query("UPDATE quote_requests SET fulfillment_status = 'angenommen', updated_at = NOW() WHERE id = $1", [quoteId])
    await query(`
      INSERT INTO quote_fulfillment_events (quote_id, from_status, to_status, comment, mail_sent, created_by)
      VALUES ($1, NULL, 'angenommen', 'Verkaufsbuchung nach Geldeingang zugeordnet', false, 'admin')
    `, [quoteId])
    return { success: true }
  })
  if (result.success) {
    revalidateBookingPaths()
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
  }
  return result
}

