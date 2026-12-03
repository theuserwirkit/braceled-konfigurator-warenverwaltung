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
  releaseQuoteBooking,
  validateSaleReservation,
  revalidateBookingPaths,
  reserveQuoteStock,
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
  isStripeConfigured,
  stripeCheckoutPaymentFailed,
} from "@/lib/konfigurator/stripe"
import { getQuotePaymentAmountCents, isSevdeskInvoiceCheckout, matchesStripeCheckoutPayment, QUOTE_PAYMENT_CURRENCY, type StripeCheckoutPayment } from "@/lib/konfigurator/quote-payment"
import { getOfferDraftPaymentError, readLateStripeLink } from "@/lib/konfigurator/stripe-offer-fee"
import {
  canPayOnline,
  computeOfferExpiry,
  canRecordStaffOfferDecision,
  isOfferAwaitingAcceptance,
  isOfferExpired,
} from "@/lib/konfigurator/angebot-annahme"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { canCustomerEditQuote } from "@/lib/konfigurator/quote-status"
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
  getDeliveryCountryShipping,
  normalizeProbedruckOption,
  usesArmbandLager,
} from "@/lib/konfigurator/product-info"
import { getLieferpaketLabel, normalizeLieferpaket } from "@/lib/konfigurator/lieferpaket"
import { resolveKanalanzahlForConfig } from "@/lib/konfigurator/resolve-kanalanzahl"
import { normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import { getRejectionMessage, type RejectionReasonId } from "@/lib/konfigurator/rejection-reasons"
import { priceSnapshotSchema, publicQuoteConfigSchema, formatZodError } from "@/lib/api-schemas"
import { getQuoteOfferPdfForEmail } from "@/lib/actions/quote-offer-pdf-internal"
import { toSafeErrorMessage } from "@/lib/safe-error"
import { asIsoString } from "@/lib/utils/date"
import { EMAIL_OFFER_INBOX, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { markSevdeskOfferAsEmailed } from "@/lib/konfigurator/sevdesk-offer"
import { getOrderInvoiceReview } from "@/lib/konfigurator/order-invoice"
import { grossCents } from "@/lib/konfigurator/invoice-review"
import type { StaffOfferAcceptance } from "@/lib/konfigurator/offer-acceptance-price"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"
export function mapQuoteRow(row: Record<string, unknown>): QuoteRequest {
  const {
    offer_pdf_data: _pdf, offer_pdf_mime_type: _mime,
    stripe_payment_intent_id: _intent, stripe_payment_amount_cents: _amount, stripe_invoice_id: _invoice,
    manual_submission_id, offer_email_sent_at, sevdesk_sent_at, offer_draft_rejected_at, offer_pdf_changed_at,
    email_dispatch_message: _dispatchMessage, email_dispatch_key: _dispatchKey, ...safeRow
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
    payment_received_at: asIsoString(row.payment_received_at),
    payment_booking_error: (row.payment_booking_error as string | null) ?? null,
    stripe_uses_sevdesk_invoice: (row.stripe_uses_sevdesk_invoice as boolean | null) ?? null,
    expires_at: asIsoString(row.expires_at),
    reservation_expires_at: asIsoString(row.reservation_expires_at),
    payment_follow_up_at: asIsoString(row.payment_follow_up_at),
    cancelled_at: asIsoString(row.cancelled_at),
    created_at: asIsoString(row.created_at) ?? (safeRow.created_at as string),
    updated_at: asIsoString(row.updated_at),
    packing_docs_printed_at: asIsoString(row.packing_docs_printed_at),
    print_required_at: asIsoString(row.print_required_at),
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
  const lieferpaket = normalizeLieferpaket(config)
  const deliveryCountry = getDeliveryCountryShipping(config.land, lieferpaket)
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
  if (config.modus === "miete" && config.von) {
    lines.push(`Zeitraum: ${config.von} – ${config.bis || config.von}`)
  }
  lines.push(
    `${config.produkt === "textilband" ? "LED-Element-Druck" : "Druck"}: ${
      config.druck
        ? config.druckArt === "vollflaechig"
          ? "vollflächig"
          : "Logo-Druck"
        : "nein"
    }`,
    config.logoId ? `Logo: ${config.logoId}` : "",
    `Probedruck: ${getProbedruckLabel(normalizeProbedruckOption(config)) ?? "nein"}`,
    config.produkt === "textilband" ? `Textilband-Druck: ${config.druckTextilband ? "ja" : "nein"}` : "",
    `Lieferpaket: ${getLieferpaketLabel(lieferpaket)}`,
    `Flex-Rückgabe: ${config.flexRueckgabe || config.flex ? "ja" : "nein"}`,
    `Lieferland: ${deliveryCountry?.label ?? config.land}`,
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
    lines.push("Repeater-Basisstation: Zweites Gerät erforderlich (0 €)")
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

async function scheduleConfiguratorDraft(quoteId: number, version: number) {
  try {
    const { enqueueOfferPreparation } = await import("@/lib/konfigurator/offer-preparation-jobs")
    const { startOfferPreparation } = await import("@/lib/konfigurator/offer-preparation-worker")
    const job = await enqueueOfferPreparation({ kind: "configurator", quoteId, version })
    if (job.enqueued) startOfferPreparation(job.id)
  } catch (error) {
    console.error("Could not schedule offer preparation", quoteId, error instanceof Error ? error.name : "unknown")
  }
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

    // Paired email offers share one alternative's stock until the customer chooses.
    const pairedPurchase = config.modus === "kauf" && isForwardedEmailReference(input.externalRef)
    const hold = pairedPurchase ? { success: true, bookingId: undefined, error: undefined } :
      await createQuoteHoldBooking(id, config, lead?.email, query, { leadId: input.leadId })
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
  if (input.source === "konfigurator") await scheduleConfiguratorDraft(quoteId, 1)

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
  const configResult = publicQuoteConfigSchema.safeParse(input.config)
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
  const { stripe_link: _untrustedStripeLink, ...suppliedPrice } = supplied.data
  const price = { ...computed, ...suppliedPrice, gueltig: true as const }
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

const QUOTE_PROJECTION = `qr.id, qr.lead_id, qr.public_token, qr.config_json, qr.price_snapshot_json,
      qr.status, qr.source, qr.booking_id, qr.stripe_checkout_session_id, qr.stripe_payment_link_url,
      qr.stripe_event_id, qr.rejection_reason, qr.external_ref, qr.notes, qr.submitted_at, qr.approved_at,
      qr.offer_payment_mode, qr.accepted_at, qr.accepted_ip, qr.paid_at, qr.expires_at, qr.cancelled_at,
      qr.payment_received_at,
      qr.reservation_expires_at, qr.payment_follow_up_at,
      qr.fulfillment_status, qr.tracking_number, qr.versand_dienstleister, qr.payment_method, qr.payment_note,
      qr.return_booking_id, qr.offer_pdf_filename, qr.sevdesk_order_id, qr.sevdesk_order_number,
      qr.manual_submission_id, qr.offer_email_sent_at, qr.sevdesk_sent_at, qr.offer_draft_rejected_at, qr.offer_pdf_changed_at,
      qr.packing_docs_printed_at, qr.archived_at, qr.druckkosten_netto, qr.created_at, qr.updated_at,
      l.email AS lead_email`

export async function getQuoteByIdInternal(id: number, lockQuery?: TxQuery): Promise<QuoteRequest | null> {
  const query = lockQuery ?? getDb().query
  const rows = await query(`
    SELECT ${QUOTE_PROJECTION}, qr.payment_booking_error, qr.stripe_uses_sevdesk_invoice, operations.print_required_at
    FROM quote_requests qr
    JOIN leads l ON l.id = qr.lead_id
    LEFT JOIN quote_order_operations operations ON operations.quote_id = qr.id
    WHERE qr.id = $1
    ${lockQuery ? "FOR UPDATE OF qr" : ""}
  `, [id])
  return rows.length ? mapQuoteRow(rows[0]) : null
}

export async function getQuoteByTokenInternal(token: string): Promise<QuoteRequest | null> {
  const rows = await getDb().query(`
    SELECT ${QUOTE_PROJECTION}, operations.print_required_at
    FROM quote_requests qr
    JOIN leads l ON l.id = qr.lead_id
    LEFT JOIN quote_order_operations operations ON operations.quote_id = qr.id
    WHERE qr.public_token = $1
    LIMIT 1
  `, [token])
  return rows.length ? mapQuoteRow(rows[0]) : null
}

export async function updateQuoteByPublicToken(input: {
  publicToken: string
  expectedUpdatedAt?: string | null
  incomingConfig: QuoteConfig
  availabilityLevel: AvailabilityStressLevel
  availabilityLabel?: string | null
}): Promise<{ success: boolean; error?: string; quoteId?: number }> {
  try {
    const quote = await getQuoteByTokenInternal(input.publicToken)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" }

    if (!canCustomerEditQuote(quote)) {
      return { success: false, error: "Änderung in diesem Status nicht möglich" }
    }

    const previous = quote.config_json
    const merged = mergeCustomerEditConfig(previous, input.incomingConfig)
    const price = rechnePreis(merged)
    if (!price.gueltig) {
      return { success: false, error: price.fehler.join("; ") }
    }
    const revision = await withInteractiveTransaction(async (query) => {
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`configurator-offer:${quote.id}`])
      const current = await getQuoteByIdInternal(quote.id, query)
      if (!current || !canCustomerEditQuote(current) ||
          (input.expectedUpdatedAt !== undefined && current.updated_at !== input.expectedUpdatedAt) ||
          current.stripe_checkout_session_id !== quote.stripe_checkout_session_id ||
          JSON.stringify(current.config_json) !== JSON.stringify(previous)) return null

      if (current.booking_id) {
        const [booking] = await query("SELECT status FROM bookings WHERE id = $1 FOR UPDATE", [current.booking_id])
        if (booking?.status === "BESTAETIGT") return null
      }

      if (current.stripe_checkout_session_id && !(await closeStripeCheckoutSession(current.stripe_checkout_session_id))) {
        return null
      }

      await ensureInitialQuoteVersion({
        quoteRequestId: quote.id, config: previous, price: quote.price_snapshot_json, changedBy: "system",
      }, query)
      await snapshotOfferPdfOntoLatestVersion(quote.id, query)
      const versionNumber = await getNextVersionNumber(quote.id, query)
      const changeSummary = buildChangeSummary(previous, merged)
      await insertQuoteVersion({
        quoteRequestId: quote.id, versionNumber, config: merged, price: price as unknown as Record<string, unknown>,
        availabilityLevel: input.availabilityLevel, availabilityLabel: input.availabilityLabel ?? null,
        changedBy: "customer", changeSummary,
      }, query)

      await releaseQuoteBooking(current.booking_id, query)
      await query(`
        UPDATE quote_requests SET config_json = $2, price_snapshot_json = $3, status = 'submitted',
          approved_at = NULL, offer_payment_mode = NULL, accepted_at = NULL, accepted_ip = NULL, expires_at = NULL,
          reservation_expires_at = NULL, payment_follow_up_at = NULL,
          offer_email_sent_at = NULL, email_dispatch_key = NULL, email_dispatch_started_at = NULL, email_dispatch_message = NULL,
          stripe_checkout_session_id = NULL, stripe_payment_link_url = NULL, sevdesk_order_id = NULL,
          sevdesk_order_number = NULL, sevdesk_create_started_at = NULL, offer_pdf_filename = NULL,
          offer_pdf_data = NULL, offer_pdf_mime_type = NULL, booking_id = NULL, updated_at = NOW(),
          sevdesk_sent_at = NULL, offer_draft_rejected_at = NULL, offer_pdf_changed_at = NULL
        WHERE id = $1
      `, [quote.id, JSON.stringify(merged), JSON.stringify(price)])
      if (!(merged.modus === "kauf" && isForwardedEmailReference(current.external_ref))) {
        const hold = await reserveQuoteStock(quote.id, undefined, query)
        if (!hold.success) {
          await query("UPDATE quote_requests SET notes = concat_ws(chr(10), notes, $2::text) WHERE id = $1",
            [quote.id, `[System] Reservierung nach Kundenänderung: ${hold.error || "nicht möglich"}`])
        }
      }
      return { versionNumber, changeSummary }
    })
    if (!revision) return { success: false, error: "Die Anfrage wurde inzwischen geändert oder der Status lässt keine Änderung zu." }
    const { versionNumber, changeSummary } = revision
    revalidateBookingPaths()
    if (quote.source === "konfigurator") await scheduleConfiguratorDraft(quote.id, versionNumber)

    if (quote.lead_email && isTelegramConfigured()) {
      void sendQuoteTelegramNotification({
        quoteId: quote.id,
        email: quote.lead_email,
        summary: `Kundenänderung: ${changeSummary}`,
        totalNetto: Number(price.gesamt_netto) || 0,
        totalBrutto: Number(price.gesamt_brutto) || 0,
        source: quote.source,
      }).catch((err) => console.error("Telegram customer-edit notify failed", err))
    }

    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`/angebot/${input.publicToken}`)
    return { success: true, quoteId: quote.id }
  } catch (e) {
    return {
      success: false,
      error: toSafeErrorMessage(e, "updateQuoteByPublicToken"),
    }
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

function scheduleN8nApprovedOfferEmail(params: { quoteId: number; email: string; offerText: string }) {
  after(async () => {
    try {
      const sent = await sendN8nApprovedOfferEmail(params)
      if (sent.success) {
        await getDb()`UPDATE quote_requests SET offer_email_sent_at = COALESCE(offer_email_sent_at, NOW()) WHERE id = ${params.quoteId}`
        revalidatePath("/warenverwaltung/auftraege")
        revalidatePath(EMAIL_OFFER_INBOX)
      } else {
        console.error("n8n offer email failed:", sent.error)
      }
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
  return quote.config_json.modus.toLowerCase() === "kauf"
    ? `Beschaffungsfall: Nur ${capacity.free} verkaufbare Stück in passenden Chargen. Bitte Bestand oder Beschaffung klären.`
    : `Nicht mehr verfügbar. Frei: ${capacity.free}`
}

export async function ensureQuoteReservation(
  quoteId: number,
  query: TxQuery,
  options?: { alternativeBookingId?: number },
): Promise<{ success: boolean; bookingId?: number; error?: string }> {
  const quote = await getQuoteByIdInternal(quoteId, query)
  if (!quote || quote.archived_at || quote.payment_received_at ||
      !["submitted", "approved", "payment_pending"].includes(quote.status)) {
    return { success: false, error: "Für diesen Auftrag kann keine Reservierung erstellt werden." }
  }
  if (quote.config_json.modus.toLowerCase() === "miete") {
    const result = await ensureQuoteRentalBooking(quote, query)
    if (result.bookingId && quote.status === "submitted") {
      await query(`UPDATE quote_requests SET reservation_expires_at = CASE WHEN $2::boolean THEN
        COALESCE(reservation_expires_at, NOW() + INTERVAL '48 hours')
        ELSE NOW() + INTERVAL '48 hours' END WHERE id = $1`, [quoteId, quote.booking_id === result.bookingId])
    }
    return result
  }

  if (options?.alternativeBookingId) {
    const error = await revalidateAvailability({ ...quote, booking_id: options.alternativeBookingId }, query)
    return error ? { success: false, error } : { success: true }
  }
  if (quote.booking_id) {
    const valid = await validateSaleReservation(quote, query)
    if (valid.success || !valid.stockUnavailable) return valid
  }
  const error = await revalidateAvailability(quote, query)
  if (error) return { success: false, error }
  const created = await reserveQuoteStock(quoteId, undefined, query)
  if (!created.success || !created.bookingId) return created
  return validateSaleReservation({ ...quote, booking_id: created.bookingId }, query)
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
      const reservation = await ensureQuoteReservation(quote.id, query)
      if (!reservation.success) return reservation
      const [updated] = await query(`
        UPDATE quote_requests SET status = 'approved', approved_at = NOW(), offer_payment_mode = $2,
          expires_at = $3, reservation_expires_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'submitted' AND archived_at IS NULL
          AND sevdesk_order_id = $4 AND offer_pdf_filename = $5 AND offer_pdf_data IS NOT NULL
          AND email_dispatch_key IS NULL AND offer_payment_mode IS NOT DISTINCT FROM $6
          AND price_snapshot_json = $7::jsonb
        RETURNING id
      `, [quote.id, paymentMode, expiresAt, orderId, quote.offer_pdf_filename, quote.offer_payment_mode,
        JSON.stringify(quote.price_snapshot_json)])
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
    revalidateBookingPaths()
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
  revalidatePath(EMAIL_OFFER_INBOX)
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

    const paymentMode: OfferPaymentMode = options?.skipStripe === undefined
      ? quote.offer_payment_mode ?? "manual"
      : options.skipStripe ? "manual" : "stripe"
    if (quote.source !== "n8n_email" || isForwardedEmailReference(quote.external_ref)) {
      const paymentError = getOfferDraftPaymentError(quote.price_snapshot_json, paymentMode, isStripeConfigured())
      if (paymentError) return { success: false, error: paymentError }
    }

    const lead = await getLeadById(quote.lead_id)
    if (!lead) return { success: false, error: "Lead nicht gefunden" }

    if (quote.source === "n8n_email" && isForwardedEmailReference(quote.external_ref)) {
      return approveForwardedEmailOffer(quote, lead.email, paymentMode, options?.message)
    }

    const legacy = quote.source === "n8n_email"
    const expiresAt = options?.offerExpiresAt ?? computeOfferExpiry().toISOString()

    if (!options?.deferCustomerEmail && quote.source === "konfigurator" && (!quote.offer_pdf_filename || !quote.sevdesk_order_id)) {
      return { success: false, error: "Bitte zuerst das sevdesk-Angebot und das PDF vorbereiten." }
    }

    const approved = await withInteractiveTransaction(async (query) => {
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`configurator-offer:${quoteId}`])
      const current = await getQuoteByIdInternal(quoteId, query)
      if (!current || current.status !== "submitted" || current.archived_at || current.updated_at !== quote.updated_at ||
          current.offer_pdf_filename !== quote.offer_pdf_filename || current.sevdesk_order_id !== quote.sevdesk_order_id ||
          current.offer_payment_mode !== quote.offer_payment_mode ||
          JSON.stringify(current.price_snapshot_json) !== JSON.stringify(quote.price_snapshot_json)) {
        return { success: false, error: "Der Auftrag oder das PDF wurde inzwischen geändert." }
      }
      const reservation = await ensureQuoteReservation(quoteId, query)
      if (!reservation.success) return reservation
      await query(`
        UPDATE quote_requests SET status = 'approved', approved_at = NOW(), offer_payment_mode = $2,
          accepted_at = NULL, accepted_ip = NULL, expires_at = $3, reservation_expires_at = NULL,
          stripe_checkout_session_id = NULL, stripe_payment_link_url = NULL, updated_at = NOW() WHERE id = $1
      `, [quoteId, legacy ? null : paymentMode, expiresAt])

      if (!legacy && !options?.deferCustomerEmail) {
        const mail = await sendApprovalCustomerEmail({
          quoteId, email: lead.email, quote: { ...current, booking_id: reservation.bookingId ?? current.booking_id,
            status: "approved", offer_payment_mode: paymentMode, expires_at: expiresAt },
          paymentMode, message: options?.message,
          idempotencyKey: current.sevdesk_order_id ? `braceled-configurator-offer/${quoteId}/${current.sevdesk_order_id}` : undefined,
        })
        if (!mail.success) throw new Error("Die Angebotsmail konnte nicht versendet werden.")
        await query("UPDATE quote_requests SET offer_email_sent_at = NOW(), email_dispatch_message = $2 WHERE id = $1",
          [quoteId, options?.message ? JSON.stringify(options.message) : null])
      }
      return { success: true }
    })
    if (!approved.success) return approved
    if (legacy && quote.notes) scheduleN8nApprovedOfferEmail({ quoteId, email: lead.email, offerText: quote.notes })
    revalidateBookingPaths()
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

class OfferAcceptanceConflict extends Error {}

async function acceptOffer(quoteId: number, decision: { ip: string | null; staff?: StaffOfferAcceptance }) {
  try {
    return await withInteractiveTransaction(async (query) => {
      const [identifier] = await query("SELECT email_dispatch_key, external_ref FROM quote_requests WHERE id = $1", [quoteId])
      const dispatchKey: string | null = identifier?.email_dispatch_key ?? null
      const reference: string | null = identifier?.external_ref ?? null
      const paired = dispatchKey && isForwardedEmailReference(reference)
      if (paired) await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [reference])

      const quote = await getQuoteByIdInternal(quoteId, query)
      if (!quote || quote.archived_at || quote.payment_received_at || isOfferExpired(quote)) return null
      const [dispatch] = await query("SELECT email_dispatch_key, external_ref, offer_email_sent_at FROM quote_requests WHERE id = $1", [quoteId])
      if (dispatch.email_dispatch_key !== dispatchKey || dispatch.external_ref !== reference ||
          (dispatchKey && !dispatch.offer_email_sent_at)) return null
      const { staff } = decision
      const eligible = staff ? canRecordStaffOfferDecision(quote) : isOfferAwaitingAcceptance(quote)
      if (!eligible) return null
      const paymentMode = quote.offer_payment_mode
      if (staff) {
        const offered = grossCents(quote.price_snapshot_json.gesamt_brutto)
        const version = (await getNextVersionNumber(quoteId, query)) - 1
        if (staff.offerGrossCents !== offered || staff.offerVersion !== version || staff.offerUpdatedAt !== (quote.updated_at ?? null)) {
          throw new OfferAcceptanceConflict("Das Angebot hat sich zwischenzeitlich geändert. Bitte lade die Seite neu und prüfe die aktuelle Summe.")
        }
        if (staff.grossCents === offered && staff.confirmedOfferGross !== true) {
          throw new OfferAcceptanceConflict("Bitte bestätige, dass die Angebotssumme dem Angebot entspricht.")
        }
        if (paymentMode === "stripe" && staff.grossCents < 50) {
          throw new OfferAcceptanceConflict("Für Stripe beträgt der Mindestbetrag 0,50 €.")
        }
      }

      const alternatives = paired ? await query(`SELECT id, booking_id, status, accepted_at, payment_received_at, public_token
        FROM quote_requests WHERE external_ref = $1 AND email_dispatch_key = $2 AND id <> $3
        ORDER BY id FOR UPDATE`, [reference, dispatchKey, quoteId]) : []
      if (alternatives.some((alternative) => alternative.accepted_at || alternative.payment_received_at || alternative.status === "paid")) {
        throw new OfferAcceptanceConflict("Die andere Variante dieses Angebots wurde bereits angenommen.")
      }
      const activeAlternatives = alternatives.filter((alternative) => alternative.status === "approved")
      for (const alternative of activeAlternatives) {
        if (alternative.booking_id !== quote.booking_id) await releaseQuoteBooking(alternative.booking_id, query)
      }

      const reservation = await ensureQuoteReservation(quoteId, query)
      if (!reservation.success) throw new OfferAcceptanceConflict(reservation.error || "Die Warenreservierung konnte nicht bestätigt werden.")

      const expiresAt = paymentMode === "stripe" ? computeOfferExpiry().toISOString() : null
      const [current] = await query(`UPDATE quote_requests SET status = 'payment_pending', accepted_at = NOW(), accepted_ip = $2,
        expires_at = $3, reservation_expires_at = NULL,
        payment_follow_up_at = CASE WHEN $6 = 'manual' THEN NOW() + INTERVAL '14 days' ELSE NULL END,
        updated_at = NOW(),
        price_snapshot_json = CASE WHEN $4::int IS NULL THEN price_snapshot_json
          ELSE price_snapshot_json || jsonb_build_object('accepted_gross_cents', $4::int) END
        WHERE id = $1 AND status = 'approved' AND accepted_at IS NULL
          AND payment_received_at IS NULL AND archived_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())
          AND email_dispatch_key IS NOT DISTINCT FROM $5::text
          AND (email_dispatch_key IS NULL OR offer_email_sent_at IS NOT NULL)
        RETURNING accepted_at, booking_id, payment_follow_up_at, price_snapshot_json`,
      [quoteId, decision.ip, expiresAt, staff?.grossCents ?? null, dispatchKey, paymentMode])
      if (!current) throw new OfferAcceptanceConflict("Das Angebot hat sich zwischenzeitlich geändert.")

      for (const alternative of activeAlternatives) {
        await query(`UPDATE quote_requests SET status = 'cancelled', booking_id = NULL, reservation_expires_at = NULL,
          cancelled_at = NOW(), expires_at = NULL, rejection_reason = 'Andere Angebotsvariante angenommen',
          updated_at = NOW() WHERE id = $1`, [alternative.id])
      }
      const acceptedQuote: QuoteRequest = {
        ...quote,
        status: "payment_pending",
        booking_id: current.booking_id,
        accepted_at: asIsoString(current.accepted_at),
        payment_follow_up_at: asIsoString(current.payment_follow_up_at),
        price_snapshot_json: current.price_snapshot_json,
        expires_at: expiresAt,
      }
      return { quote: acceptedQuote, paymentMode, alternativeIds: activeAlternatives.map((alternative) => Number(alternative.id)) }
    })
  } catch (error) {
    if (error instanceof OfferAcceptanceConflict) return { error: error.message }
    throw error
  }
}

function refreshAcceptedOffer(quote: Pick<QuoteRequest, "id" | "public_token">, alternativeIds: number[]) {
  revalidateBookingPaths()
  revalidatePath(`/warenverwaltung/auftraege/${quote.id}`)
  revalidatePath(`/angebot/${quote.public_token}`)
  for (const id of alternativeIds) revalidatePath(`/warenverwaltung/auftraege/${id}`)
}

export async function recordStaffOfferAcceptance(quoteId: number, staff: StaffOfferAcceptance) {
  try {
    const result = await acceptOffer(quoteId, { ip: null, staff })
    if (!result || "error" in result) return { success: false, error: result?.error ?? "Das Angebot ist nicht mehr zur Annahme offen." }
    refreshAcceptedOffer(result.quote, result.alternativeIds)
    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "recordStaffOfferAcceptance") }
  }
}

export async function acceptQuoteByPublicToken(input: {
  publicToken: string
  ip: string | null
}): Promise<{ success: boolean; error?: string }> {
  try {
    const quote = await getQuoteByTokenInternal(input.publicToken)
    if (!quote) return { success: false, error: "Angebot nicht gefunden" }

    if (isOfferExpired(quote)) {
      return { success: false, error: "Dieses Angebot ist leider abgelaufen." }
    }
    if (!isOfferAwaitingAcceptance(quote) || !quote.offer_payment_mode) {
      return { success: false, error: "Dieses Angebot kann nicht (mehr) angenommen werden." }
    }

    const result = await acceptOffer(quote.id, { ip: input.ip })
    if (!result || "error" in result) return { success: false, error: result?.error ?? "Dieses Angebot kann nicht (mehr) angenommen werden." }

    if (result.quote.lead_email && result.paymentMode) {
      scheduleOfferAcceptedNotifications({ quote: result.quote, email: result.quote.lead_email, paymentMode: result.paymentMode })
    }
    refreshAcceptedOffer(result.quote, result.alternativeIds)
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
      if (session.status === "complete" && !stripeCheckoutPaymentFailed(session)) {
        return { error: "Diese Zahlung wird bereits verarbeitet." }
      }
      if (session.status === "open") {
        if (session.url && !isOfferExpired(quote) && isSevdeskInvoiceCheckout(session) &&
            session.amount_total === getQuotePaymentAmountCents(quote) && session.currency === QUOTE_PAYMENT_CURRENCY) return { url: session.url }
        if (!(await closeStripeCheckoutSession(session.id))) {
          return { error: "Diese Zahlung wird bereits verarbeitet." }
        }
      }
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
      WHERE id = ${quote.id} AND status = 'payment_pending'
        AND payment_received_at IS NULL AND archived_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
        AND offer_payment_mode IS NOT DISTINCT FROM ${quote.offer_payment_mode}
        AND price_snapshot_json->'stripe_link' IS NOT DISTINCT FROM ${JSON.stringify(quote.price_snapshot_json.stripe_link) ?? null}::jsonb
        AND stripe_checkout_session_id IS NOT DISTINCT FROM ${quote.stripe_checkout_session_id}
      RETURNING id
    `
    if (updated.length === 0) {
      const current = await getQuoteByIdInternal(quote.id)
      if (current?.stripe_checkout_session_id === checkout.sessionId) {
        return canPayOnline(current)
          ? { url: checkout.url }
          : { error: "Diese Zahlung wird bereits verarbeitet." }
      }
      await closeStripeCheckoutSession(checkout.sessionId)
      return { error: "Das Angebot wurde zwischenzeitlich geändert. Bitte Seite neu laden." }
    }
    return { url: checkout.url }
  } catch (e) {
    return { error: toSafeErrorMessage(e, "createCheckoutSessionForQuote") }
  }
}

async function closeQuoteAndReleaseHold(
  id: number, status: "rejected" | "cancelled", reason: string, expected: string[],
) {
  const before = await getQuoteByIdInternal(id)
  if (!before || before.archived_at || before.payment_received_at || !expected.includes(before.status)) return false
  if (before.stripe_checkout_session_id && !(await closeStripeCheckoutSession(before.stripe_checkout_session_id))) return false
  const closed = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(id, query)
    if (!quote || quote.archived_at || quote.payment_received_at || !expected.includes(quote.status) ||
        quote.stripe_checkout_session_id !== before.stripe_checkout_session_id) return false
    await query(`
      UPDATE quote_requests SET status = $2::varchar, rejection_reason = $3, booking_id = NULL,
        reservation_expires_at = NULL, payment_follow_up_at = NULL,
        cancelled_at = CASE WHEN $2::varchar = 'cancelled' THEN NOW() ELSE cancelled_at END,
        updated_at = NOW() WHERE id = $1
    `, [id, status, reason])
    await releaseQuoteBooking(quote.booking_id, query)
    return true
  })
  if (closed) revalidateBookingPaths()
  return closed
}

export async function recordStaffOfferDecline(quoteId: number, reason: string) {
  try {
    const closed = await closeQuoteAndReleaseHold(quoteId, "cancelled", reason, ["approved"])
    if (!closed) return { success: false, error: "Das Angebot ist nicht mehr offen." }
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    return { success: true }
  } catch (error) {
    return { success: false, error: toSafeErrorMessage(error, "recordStaffOfferDecline") }
  }
}

export async function rejectQuoteRequest(
  quoteId: number,
  reasonId: RejectionReasonId = "nicht_lieferbar",
): Promise<{ success: boolean; error?: string }> {
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return { success: false, error: "Anfrage nicht gefunden" }
  if (quote.status !== "submitted") {
    return { success: false, error: `Status ${quote.status} kann nicht abgelehnt werden` }
  }

  const reasonMessage = getRejectionMessage(reasonId)
  const lead = await getLeadById(quote.lead_id)

  if (!(await closeQuoteAndReleaseHold(quote.id, "rejected", reasonMessage, ["submitted"]))) {
    return { success: false, error: "Der Auftrag wurde zwischenzeitlich geändert." }
  }

  if (lead) {
    try {
      await sendCustomerRejectedEmail({
        email: lead.email,
        quote,
        reason: reasonMessage,
      })
    } catch (e) {
      console.error("Rejection email failed:", e)
    }
  }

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
  const quote = await getQuoteByIdInternal(quoteId)
  if (!quote) return { success: false, error: "Anfrage nicht gefunden" }

  if (quote.payment_received_at) {
    return { success: false, error: "Für diesen Auftrag ist bereits ein Zahlungseingang erfasst." }
  }
  const cancellable = ["submitted", "payment_pending", "approved"]
  if (!cancellable.includes(quote.status)) {
    return { success: false, error: `Status ${quote.status} kann nicht storniert werden` }
  }

  const cancelReason = reason || "Manuell storniert"
  const lead = await getLeadById(quote.lead_id)

  if (!(await closeQuoteAndReleaseHold(quoteId, "cancelled", cancelReason, cancellable))) {
    return { success: false, error: "Der Auftrag wurde zwischenzeitlich geändert." }
  }

  if (lead) {
    scheduleCancelledCustomerEmail({
      email: lead.email,
      quote: { ...quote, status: "cancelled", rejection_reason: cancelReason },
      reason: cancelReason,
    })
  }

  revalidatePath("/warenverwaltung/auftraege")
  return { success: true }
}

/** Zahlungsbeleg und Lager buchen in eigenen Transaktionen. */
export async function processPaidQuote(
  quoteId: number,
  stripeEventId: string,
  stripePayment: StripeCheckoutPayment,
): Promise<{ success?: boolean; error?: string; alreadyProcessed?: boolean }> {
  const sql = getDb()

  const existing = await sql`
    SELECT event_id FROM stripe_webhook_events
    WHERE event_id = ${stripeEventId}
    LIMIT 1
  `
  if (existing.length > 0) return { alreadyProcessed: true }

  const receipt = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    let reviewReason: string | null = null
    if (!quote || !matchesStripeCheckoutPayment(quote, stripePayment)) {
      reviewReason = "Stripe-Checkout, Betrag oder Währung passen nicht zum Auftrag."
    } else if (quote.payment_received_at || quote.status === "paid") {
      const [registered] = await query("SELECT stripe_payment_intent_id FROM quote_requests WHERE id = $1", [quoteId])
      if (quote.payment_method !== "stripe" || (registered?.stripe_payment_intent_id &&
          registered.stripe_payment_intent_id !== stripePayment.paymentIntentId)) {
        reviewReason = "Dem Auftrag ist bereits eine andere Zahlung zugeordnet."
      } else {
        return { recorded: true } as const
      }
    } else if (quote.archived_at || !["approved", "payment_pending"].includes(quote.status)) {
      reviewReason = "Die Stripe-Zahlung muss dem Auftrag manuell zugeordnet werden."
    }

    if (reviewReason) {
      await query(`INSERT INTO quote_stripe_payment_reviews (event_id, quote_id, session_id, amount_cents, currency, reason)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id) DO NOTHING`,
      [stripeEventId, quote?.id ?? null, stripePayment.sessionId, stripePayment.amountCents, stripePayment.currency, reviewReason])
      if (quote && !quote.payment_received_at && quote.status !== "paid") {
        await query("UPDATE quote_requests SET payment_booking_error = $2, updated_at = NOW() WHERE id = $1", [quoteId, reviewReason])
      }
      await query("INSERT INTO stripe_webhook_events (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING", [stripeEventId])
      return { recorded: false } as const
    }
    await query(`
      UPDATE quote_requests SET payment_received_at = $2, payment_method = 'stripe',
        stripe_event_id = $3, stripe_payment_intent_id = $4, stripe_payment_amount_cents = $5,
        stripe_invoice_id = $6, stripe_uses_sevdesk_invoice = $7, updated_at = NOW()
      WHERE id = $1
    `, [
      quoteId, stripePayment.receivedAt, stripeEventId, stripePayment.paymentIntentId, stripePayment.amountCents,
      stripePayment.invoiceId, stripePayment.usesSevdeskInvoice,
    ])
    return { recorded: true } as const
  })
  if (!receipt.recorded) {
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    return { success: true }
  }

  const result = await retryStripeWarehouse(quoteId)
  if (!result.success) {
    return result
  }

  await sql`
    INSERT INTO stripe_webhook_events (event_id) VALUES (${stripeEventId})
    ON CONFLICT (event_id) DO NOTHING
  `

  if (result.alreadyProcessed) return { alreadyProcessed: true }
  return { success: true }
}

class StripeWarehouseError extends Error {}

export async function retryStripeWarehouse(quoteId: number) {
  try {
    return await finalizeQuoteAsPaid(quoteId, { paymentMethod: "stripe" })
  } catch (error) {
    const message = error instanceof StripeWarehouseError
      ? error.message
      : toSafeErrorMessage(error, "retryStripeWarehouse")
    const [order] = await getDb()`
      UPDATE quote_requests SET payment_booking_error = ${message}, updated_at = NOW()
      WHERE id = ${quoteId} AND payment_received_at IS NOT NULL AND payment_method = 'stripe'
        AND status IN ('approved', 'payment_pending')
      RETURNING public_token
    `
    if (!order) {
      const current = await getQuoteByIdInternal(quoteId)
      if (current?.status === "paid") return { success: true, alreadyProcessed: true }
      throw error
    }
    revalidatePath("/warenverwaltung/auftraege")
    revalidatePath(`/warenverwaltung/auftraege/${quoteId}`)
    revalidatePath(`/angebot/${order.public_token}`)
    return { success: false, error: message }
  }
}

export async function finalizeQuoteAsPaid(
  quoteId: number,
  options: {
    paymentMethod: PaymentMethod
    paymentNote?: string
    sendMail?: boolean
    message?: OrderEmailMessage
    allowMissingSaleStock?: boolean
    requireReviewedInvoice?: boolean
  },
): Promise<{ success: boolean; error?: string; alreadyProcessed?: boolean; stockUnavailable?: boolean }> {
  const fromStripe = options.paymentMethod === "stripe"
  const before = fromStripe ? null : await getQuoteByIdInternal(quoteId)
  if (before && before.status !== "paid" && !before.payment_received_at && before.stripe_checkout_session_id &&
      !(await closeStripeCheckoutSession(before.stripe_checkout_session_id))) {
    return { success: false, error: "Stripe verarbeitet bereits eine Zahlung für diesen Auftrag." }
  }
  const settlement = await withInteractiveTransaction(async (query) => {
    const quote = await getQuoteByIdInternal(quoteId, query)
    if (!quote) return { success: false, error: "Anfrage nicht gefunden" } as const
    if (quote.status === "paid") return { success: true, alreadyProcessed: true } as const
    if (quote.archived_at || (quote.status !== "payment_pending" && quote.status !== "approved")) {
      return { success: false, error: `Status ${quote.status} kann nicht als bezahlt markiert werden` } as const
    }
    if (fromStripe && (!quote.payment_received_at || quote.payment_method !== "stripe")) {
      return { success: false, error: "Für diesen Auftrag ist kein bestätigter Stripe-Zahlungseingang offen." } as const
    }
    if (!fromStripe && (quote.payment_received_at || before?.stripe_checkout_session_id !== quote.stripe_checkout_session_id)) {
      return { success: false, error: "Für diesen Auftrag wurde bereits ein Stripe-Zahlungsvorgang erfasst." } as const
    }
    if (options.requireReviewedInvoice && quote.offer_payment_mode && !quote.accepted_at) {
      return { success: false, error: "Der Kunde muss das Angebot zuerst annehmen." } as const
    }
    if (options.requireReviewedInvoice && quote.offer_payment_mode === "manual" && !(await getOrderInvoiceReview(quote, query))?.sentAt) {
      return { success: false, error: "Bitte zuerst die sevdesk-Rechnung prüfen und versenden." } as const
    }

    const lead = await getLeadById(quote.lead_id)
    const bookingResult = await finalizeQuoteBookingOnPayment(quoteId, {
      ...quote,
      paid_at: quote.payment_received_at ?? new Date().toISOString(),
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
      if (fromStripe) throw new StripeWarehouseError(bookingResult.error ?? "Die Lagerbuchung ist fehlgeschlagen.")
      console.error(`Booking finalization failed for quote #${quoteId}:`, bookingResult.error)
      await query(`
        UPDATE quote_requests SET
          notes = COALESCE(notes || E'\n', '') || $2,
          updated_at = NOW()
        WHERE id = $1
      `, [quoteId, `[System] Buchung fehlgeschlagen: ${bookingResult.error}`])
      return {
        success: false,
        error: bookingResult.error ?? "Die Lagerbuchung ist fehlgeschlagen.",
        stockUnavailable: bookingResult.stockUnavailable,
      } as const
    }

    const paidByTransferAfterLinkRelease = !fromStripe && Boolean(readLateStripeLink(quote.price_snapshot_json))
    await query(`
      UPDATE quote_requests SET
        status = 'paid', paid_at = COALESCE(payment_received_at, NOW()), payment_method = $2, payment_note = $3,
        payment_received_at = COALESCE(payment_received_at, NOW()),
        reservation_expires_at = NULL, payment_follow_up_at = NULL,
        offer_payment_mode = CASE WHEN $5 THEN 'manual' ELSE offer_payment_mode END,
        payment_booking_error = NULL, fulfillment_status = $4::text, updated_at = NOW(),
        notes = CASE WHEN $4::text IS NULL THEN COALESCE(notes || E'\n', '') || 'Geldeingang bestätigt, Verkaufsbuchung offen.' ELSE notes END
      WHERE id = $1
    `, [quoteId, options.paymentMethod, options.paymentNote?.trim() || null, stockPending ? null : "angenommen", paidByTransferAfterLinkRelease])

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

  if (mailSent) {
    await sql`
      INSERT INTO quote_order_operations (quote_id, payment_mail_sent_at) VALUES (${quoteId}, NOW())
      ON CONFLICT (quote_id) DO UPDATE SET payment_mail_sent_at = COALESCE(quote_order_operations.payment_mail_sent_at, NOW())
    `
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

