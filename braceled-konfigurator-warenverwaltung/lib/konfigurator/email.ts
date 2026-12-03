import type { VerificationTarget } from "@/lib/konfigurator/verification-target"
import { Resend } from "resend"
import { RESEND_FROM_DEFAULT } from "@/lib/contact-emails"
import { buildEmailBodies } from "@/lib/konfigurator/email-html"
import { withBraceledEmailFooter } from "@/lib/konfigurator/email-footer"
import { getAppBaseUrl } from "@/lib/konfigurator/lead-auth"
import { getEmailTemplateByKey } from "@/lib/konfigurator/email-template-store"
import {
  buildQuoteTemplateVars,
  renderTemplateText,
  type TemplateVars,
} from "@/lib/konfigurator/email-template-render"
import { getGlobalCcEmail, resolveCcRecipients } from "@/lib/konfigurator/email-settings"
import type { QuoteRequest } from "@/lib/konfigurator/types"
import type { EmailRecipients } from "./order-email"

function getResend() {
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error("RESEND_API_KEY nicht gesetzt")
  return new Resend(key)
}

function getFromEmail(): string {
  return process.env.RESEND_FROM_EMAIL || RESEND_FROM_DEFAULT
}

export type EmailAttachment = {
  filename: string
  content: Buffer
}

type OutgoingEmail = {
  email: string
  subject: string
  text: string
  attachments?: EmailAttachment[]
  idempotencyKey?: string
}

export async function getEmailRecipients(to: string): Promise<EmailRecipients> {
  const cc = resolveCcRecipients(to, await getGlobalCcEmail()) ?? []
  return { to, cc }
}

export function sameEmailRecipients(reviewed: EmailRecipients | undefined, current: EmailRecipients): boolean {
  return reviewed?.to === current.to && Array.isArray(reviewed.cc) &&
    reviewed.cc.length === current.cc.length && reviewed.cc.every((value, index) => value === current.cc[index])
}

export async function sendTemplatedEmail(params: OutgoingEmail & { reviewedRecipients: EmailRecipients }) {
  const recipients = await getEmailRecipients(params.email)
  if (!sameEmailRecipients(params.reviewedRecipients, recipients)) {
    return { success: false, error: "Die Empfänger haben sich geändert. Bitte öffne die Mailvorschau erneut." }
  }
  return deliverEmail(params, recipients.cc)
}

async function deliverEmail(params: OutgoingEmail, cc: string[]): Promise<{ success: boolean; error?: string }> {
  try {
    const { error } = await getResend().emails.send({
      from: getFromEmail(),
      to: params.email,
      ...(cc.length ? { cc } : {}),
      subject: params.subject,
      ...buildEmailBodies(params.text),
      attachments: params.attachments?.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
      })),
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined)
    if (error) throw new Error(error.message)
    return { success: true }
  } catch (e) {
    console.error("Email send failed:", e)
    return { success: false, error: e instanceof Error ? e.message : "E-Mail fehlgeschlagen" }
  }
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
  const result = await deliverEmail({
    email,
    subject: "Bestätige deine E-Mail-Adresse für BraceLED",
    text: body,
  }, [])

  if (!result.success) {
    throw new Error(result.error || "E-Mail-Versand fehlgeschlagen")
  }
}
