import type { VerificationTarget } from "@/lib/konfigurator/verification-target"
import { Resend } from "resend"
import { EMAIL_KONFIGURATOR, RESEND_FROM_DEFAULT } from "@/lib/contact-emails"
import { buildEmailBodies } from "@/lib/konfigurator/email-html"
import { withBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { getEmailTemplateByKey } from "@/lib/konfigurator/email-template-store"
import {
  buildQuoteTemplateVars,
  formatAblehnungsgrundBlock,
  appendCustomerCommentToEmail,
  renderTemplateText,
  type TemplateVars,
} from "@/lib/konfigurator/email-template-render"
import { getGlobalCcEmail, resolveCcRecipients } from "@/lib/konfigurator/email-settings"
import { formatAuftragsNr } from "@/lib/konfigurator/quote-reference"
import type { OfferPaymentMode, QuoteRequest, VersandDienstleister } from "@/lib/konfigurator/types"
import { pendingStockPaymentMessage, type OrderEmailMessage } from "./order-email"

function getResend() {
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error("RESEND_API_KEY nicht gesetzt")
  return new Resend(key)
}

function getFromEmail(): string {
  return process.env.RESEND_FROM_EMAIL || RESEND_FROM_DEFAULT
}

function getTeamEmail(): string {
  return process.env.TEAM_NOTIFICATION_EMAIL || EMAIL_KONFIGURATOR
}

function buildEmailContent(text: string) {
  return buildEmailBodies(text)
}

export type EmailAttachment = {
  filename: string
  content: Buffer
}

export async function sendTemplatedEmail(params: {
  email: string
  subject: string
  text: string
  attachments?: EmailAttachment[]
  idempotencyKey?: string
}): Promise<{ success: boolean; error?: string }> {
  try {
    const resend = getResend()
    const globalCc = await getGlobalCcEmail()
    const cc = resolveCcRecipients(params.email, globalCc)
    const { error } = await resend.emails.send({
      from: getFromEmail(),
      to: params.email,
      ...(cc ? { cc } : {}),
      subject: params.subject,
      ...buildEmailContent(params.text),
      attachments: params.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
      })),
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined)
    if (error) throw new Error(error.message)
    return { success: true }
  } catch (e) {
    console.error("Email send failed:", e)
    return { success: false, error: e instanceof Error ? e.message : "E-Mail fehlgeschlagen" }
  }
}

export async function sendFromTemplateKey(params: {
  templateKey: string
  email: string
  quote: QuoteRequest
  extraVars?: TemplateVars
  attachments?: EmailAttachment[]
  idempotencyKey?: string
}): Promise<{ success: boolean; error?: string }> {
  const template = await getEmailTemplateByKey(params.templateKey)
  if (!template) {
    return { success: false, error: `Template ${params.templateKey} nicht gefunden` }
  }
  const vars = buildQuoteTemplateVars(params.quote, params.email, params.extraVars)
  return sendTemplatedEmail({
    email: params.email,
    subject: renderTemplateText(template.subject, vars),
    attachments: params.attachments,
    idempotencyKey: params.idempotencyKey,
    text: renderTemplateText(template.body, vars),
  })
}

export async function renderEmailPreview(params: {
  templateKey: string
  quote: QuoteRequest
  leadEmail: string
  extraVars?: TemplateVars
}): Promise<{ subject: string; body: string } | null> {
  const template = await getEmailTemplateByKey(params.templateKey)
  if (!template) return null
  const vars = buildQuoteTemplateVars(params.quote, params.leadEmail, params.extraVars)
  return {
    subject: renderTemplateText(template.subject, vars),
    body: withBraceledEmailFooter(renderTemplateText(template.body, vars)),
  }
}

export async function sendVerificationEmail(email: string, token: string, target: VerificationTarget) {
  const verifyUrl = new URL("/konfigurator/verify", getAppBaseUrl())
  verifyUrl.searchParams.set("token", token)
  if (target === "designer") verifyUrl.searchParams.set("target", target)
  const destination = target === "designer" ? "BraceLED Armband-Designer" : "WIRKUNG Wristlink Konfigurator"
  const apiKey = process.env.RESEND_API_KEY

  if (!apiKey) {
    if (process.env.NODE_ENV !== "production") {
      console.warn("[DEV] RESEND_API_KEY fehlt – Bestätigungslink:", verifyUrl.href)
      return
    }
    throw new Error("RESEND_API_KEY nicht gesetzt")
  }

  const body = `Hallo,

du hast den Zugang zum ${destination} angefragt. Bestätige bitte deine E-Mail-Adresse über diesen Link:

${verifyUrl}

Der Link ist 24 Stunden gültig. Danach kannst du deine Konfiguration erstellen und eine Anfrage an uns senden. Falls du den Zugang nicht angefragt hast, kannst du diese Nachricht ignorieren.`
  const result = await sendTemplatedEmail({
    email,
    subject: "Bestätige deine E-Mail-Adresse für BraceLED",
    text: body,
  })

  if (!result.success) {
    throw new Error(result.error || "E-Mail-Versand fehlgeschlagen")
  }
}

export async function sendTeamQuoteNotification(params: {
  quoteId: number
  email: string
  configSummary: string
  totalNetto: number
  totalBrutto: number
  adminUrl: string
}) {
  const body = `Neue Angebotsanfrage über den Konfigurator (B2B):

Anfrage-ID: ${params.quoteId}
Kunde: ${params.email}

${params.configSummary}

Gesamt netto: ${params.totalNetto.toFixed(2)} EUR
Zahlungsbetrag (inkl. 19 % MwSt.): ${params.totalBrutto.toFixed(2)} EUR

Freigabe im Admin-Bereich:
${params.adminUrl}`
  await sendTemplatedEmail({
    email: getTeamEmail(),
    subject: `Neuer Konfigurator-Auftrag #${params.quoteId}`,
    text: body,
  })
}

export async function sendCustomerApprovedEmail(params: {
  email: string
  quote: QuoteRequest
  paymentMode: OfferPaymentMode
  attachments?: EmailAttachment[]
  idempotencyKey?: string
  message?: OrderEmailMessage
}): Promise<{ success: boolean; error?: string }> {
  if (params.message) return sendTemplatedEmail({
    email: params.email, subject: params.message.subject, text: params.message.body,
    attachments: params.attachments, idempotencyKey: params.idempotencyKey,
  })
  return sendFromTemplateKey({
    templateKey: params.paymentMode === "stripe" ? "quote_approved_stripe" : "quote_approved_manual",
    email: params.email,
    quote: params.quote,
    attachments: params.attachments,
    idempotencyKey: params.idempotencyKey,
  })
}

export async function sendCustomerAcceptedEmail(params: {
  email: string
  quote: QuoteRequest
  paymentMode: OfferPaymentMode
}): Promise<{ success: boolean; error?: string }> {
  return sendFromTemplateKey({
    templateKey: params.paymentMode === "stripe" ? "quote_accepted_stripe" : "quote_accepted_manual",
    email: params.email,
    quote: params.quote,
  })
}

export async function sendTeamOfferAcceptedNotification(params: {
  quote: QuoteRequest
  email: string
  paymentMode: OfferPaymentMode
}) {
  const price = params.quote.price_snapshot_json as { gesamt_netto?: number; gesamt_brutto?: number }
  const config = params.quote.config_json
  const auftragsNr = formatAuftragsNr(params.quote)
  const body = `Der Kunde hat das Angebot ${auftragsNr} angenommen (AGB bestätigt).

Kunde: ${[config.kontaktName, config.kontaktFirma].filter(Boolean).join(" · ") || "–"}
E-Mail: ${params.email}
Gesamt netto: ${(price.gesamt_netto || 0).toFixed(2)} EUR
Zahlungsbetrag (inkl. 19 % MwSt.): ${(price.gesamt_brutto || 0).toFixed(2)} EUR
Zahlungsart: ${params.paymentMode === "stripe" ? "Stripe (online)" : "Rechnung – bitte jetzt Rechnung senden"}

Auftrag öffnen:
${getAppBaseUrl()}/warenverwaltung/auftraege/${params.quote.id}`
  return sendTemplatedEmail({
    email: getTeamEmail(),
    subject: `Angebot angenommen: ${auftragsNr}`,
    text: body,
  })
}

export async function sendCustomerRejectedEmail(params: {
  email: string
  quote: QuoteRequest
  reason?: string
}) {
  const result = await sendFromTemplateKey({
    templateKey: "quote_rejected",
    email: params.email,
    quote: params.quote,
    extraVars: {
      ablehnungsgrund: formatAblehnungsgrundBlock(params.reason),
    },
  })
  if (!result.success) throw new Error(result.error || "Ablehnungs-Mail fehlgeschlagen")
}

export async function sendCustomerCancelledEmail(params: {
  email: string
  quote: QuoteRequest
  reason?: string
}): Promise<{ success: boolean; error?: string }> {
  return sendFromTemplateKey({
    templateKey: "quote_cancelled",
    email: params.email,
    quote: params.quote,
    extraVars: {
      ablehnungsgrund: formatAblehnungsgrundBlock(params.reason),
    },
  })
}

export async function sendCustomerPaidEmail(params: {
  email: string
  quote: QuoteRequest
  paymentNote?: string
  attachments?: EmailAttachment[]
  message?: OrderEmailMessage
  stockPending?: boolean
}): Promise<{ success: boolean; error?: string }> {
  if (params.message) return sendTemplatedEmail({ email: params.email, subject: params.message.subject, text: params.message.body, attachments: params.attachments })
  if (params.stockPending) {
    const message = pendingStockPaymentMessage(params.paymentNote)
    return sendTemplatedEmail({ email: params.email, subject: message.subject, text: message.body, attachments: params.attachments })
  }
  return sendFromTemplateKey({
    templateKey: "quote_paid",
    email: params.email,
    quote: params.quote,
    attachments: params.attachments,
    extraVars: {
      zahlungsnotiz: params.paymentNote?.trim()
        ? `Hinweis: ${params.paymentNote.trim()}\n\n`
        : "",
    },
  })
}

export async function sendN8nApprovedOfferEmail(params: { email: string; offerText: string }) {
  return sendTemplatedEmail({
    email: params.email,
    subject: "Dein Angebot für BraceLED LED-Armbänder",
    text: params.offerText,
  })
}

export async function sendCustomerSubmittedEmail(params: {
  email: string
  quoteId: number
  offerUrl: string
}) {
  const body = `Hallo,

vielen Dank für deine Anfrage #${params.quoteId}. Wir prüfen jetzt deine Konfiguration, den gewünschten Termin und die Verfügbarkeit der LED-Armbänder. Sobald das Angebot vorliegt, informieren wir dich per E-Mail.

Den aktuellen Stand deiner Anfrage findest du hier. Für den Zugang brauchst du die Postleitzahl deiner Firmenadresse:
${params.offerUrl}
`
  return sendTemplatedEmail({
    email: params.email,
    subject: `Deine BraceLED-Anfrage #${params.quoteId} ist eingegangen`,
    text: body,
  })
}

export async function sendFulfillmentStepEmail(params: {
  email: string
  quote: QuoteRequest
  templateKey: string
  comment?: string
  trackingNumber?: string
  versandDienstleister?: VersandDienstleister
  customSubject?: string
  customBody?: string
}) {
  let subject: string
  let text: string

  if (params.customSubject?.trim() && params.customBody?.trim()) {
    subject = params.customSubject.trim()
    text = params.customBody.trim()
  } else {
    const template = await getEmailTemplateByKey(params.templateKey)
    if (!template) {
      return { success: false, error: `Template ${params.templateKey} nicht gefunden` }
    }
    const vars = buildQuoteTemplateVars(params.quote, params.email, {
      tracking_nr: params.trackingNumber || params.quote.tracking_number || "",
      versand_dienstleister:
        params.versandDienstleister || params.quote.versand_dienstleister || "",
    })
    subject = renderTemplateText(template.subject, vars)
    text = renderTemplateText(template.body, vars)
  }

  text = appendCustomerCommentToEmail(text, params.comment)

  return sendTemplatedEmail({
    email: params.email,
    subject,
    text,
  })
}
