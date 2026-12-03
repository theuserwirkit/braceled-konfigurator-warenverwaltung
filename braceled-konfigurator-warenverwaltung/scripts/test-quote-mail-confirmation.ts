import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const root = fileURLToPath(new URL("..", import.meta.url))
const requireModule = createRequire(import.meta.url)

function loadWithStubs(path: string, stubs: Record<string, unknown> = {}) {
  const fullPath = resolve(root, path)
  const { outputText } = ts.transpileModule(readFileSync(fullPath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  const requireStub = (name: string) => {
    if (Object.hasOwn(stubs, name)) return stubs[name]
    if (name.startsWith("node:") || name === "zod") return requireModule(name)
    return {}
  }
  new Function("require", "exports", "process", outputText)(
    requireStub, exports, { env: { RESEND_API_KEY: "test-mail-provider-stub" } },
  )
  return exports
}

async function main() {
  const deliveries: { to: string; cc?: string[]; subject: string; text: string }[] = []
  let cc = "team@example.com"
  let providerError = false
  let templateRevision = 1
  const email = loadWithStubs("lib/konfigurator/email.ts", {
    resend: {
      Resend: class {
        emails = {
          send: async (message: typeof deliveries[number]) => {
            if (providerError) return { error: { message: "simulated failure" } }
            deliveries.push(message)
            return { error: null }
          },
        }
      },
    },
    "@/lib/contact-emails": { RESEND_FROM_DEFAULT: "from@example.com" },
    "@/lib/konfigurator/email-settings": {
      getGlobalCcEmail: async () => cc,
      resolveCcRecipients: (to: string, globalCc: string) => to === globalCc ? undefined : [globalCc],
    },
    "@/lib/konfigurator/email-html": { buildEmailBodies: (text: string) => ({ text, html: text }) },
    "@/lib/konfigurator/email-footer": { withBraceledEmailFooter: (body: string) => body },
    "@/lib/konfigurator/email-template-store": {
      getEmailTemplateByKey: async (key: string) => ({ subject: key, body: `Reason {{ablehnungsgrund}} · ${templateRevision}` }),
    },
    "@/lib/konfigurator/email-template-render": {
      buildQuoteTemplateVars: (_quote: unknown, _email: string, vars: Record<string, string>) => vars,
      renderTemplateText: (text: string, vars?: Record<string, string>) =>
        text.replace("{{ablehnungsgrund}}", vars?.ablehnungsgrund ?? ""),
    },
  }) as typeof import("../lib/konfigurator/email")

  const initial = {
    id: 1, lead_id: 2, booking_id: 3, lead_email: "buyer@example.com", source: "konfigurator",
    status: "submitted", config_json: {}, price_snapshot_json: {}, created_at: "2026-01-01",
  }
  let row: typeof initial & { archived_at?: string; rejection_reason?: string; payment_received_at?: string; payment_method?: string; booking_id: number | null }
  let reservationsReleased = 0
  let stripeClosed = 0
  let paymentBookings = 0

  function reset(status = "submitted") {
    row = { ...initial, status }
    reservationsReleased = 0
    paymentBookings = 0
    deliveries.length = 0
  }
  reset()

  async function query(statement: string, params: unknown[] = []) {
    if (statement.includes("JOIN leads l")) return [{ ...row }]
    if (/UPDATE quote_requests SET\s+status = 'paid'/.test(statement)) {
      row = { ...row, status: "paid", payment_method: String(params[1]) }
      return []
    }
    if (statement.includes("INSERT INTO quote_fulfillment_events")) return []
    if (statement.includes("UPDATE quote_requests SET status")) {
      row = { ...row, status: String(params[1]), rejection_reason: String(params[2]) }
      return []
    }
    throw new Error(`Unexpected SQL: ${statement}`)
  }
  const database = {
    getDb: () => Object.assign(async (sql: TemplateStringsArray) => {
      assert.match(sql.join("?"), /SET archived_at = COALESCE/)
      row.archived_at = "2026-01-02"
      return [{ id: row.id }]
    }, { query }),
    withInteractiveTransaction: async (callback: (queryFn: typeof query) => Promise<unknown>) => {
      const before = { ...row }
      const releasedBefore = reservationsReleased
      try {
        return await callback(query)
      } catch (error) {
        row = before
        reservationsReleased = releasedBefore
        throw error
      }
    },
  }

  const reasons = loadWithStubs("lib/konfigurator/rejection-reasons.ts")
  const internal = loadWithStubs("lib/quotes-internal.ts", {
    "@/lib/db": database,
    "next/cache": { revalidatePath() {} },
    "@/lib/konfigurator/email": email,
    "@/lib/actions/quote-booking-internal": {
      revalidateBookingPaths() {},
      finalizeQuoteBookingOnPayment: async () => { paymentBookings++; return { success: true } },
      releaseQuoteBooking: async (id: number | null) => { if (id) reservationsReleased++ },
    },
    "@/lib/utils/date": { asIsoString: (value: string | null) => value ?? null },
    "@/lib/konfigurator/rejection-reasons": reasons,
    "@/lib/konfigurator/email-template-render": { formatAblehnungsgrundBlock: (reason: string) => reason },
    "@/lib/actions/leads-internal": { getLeadById: async () => ({ email: row.lead_email }) },
    "@/lib/konfigurator/stripe": {
      isStripeConfigured: () => true,
      closeStripeCheckoutSession: async () => { stripeClosed++; return true },
    },
    "@/lib/konfigurator/stripe-offer-fee": {
      getOfferDraftPaymentError: () => null,
      readLateStripeLink: () => null,
    },
    "@/lib/konfigurator/angebot-annahme": { computeOfferExpiry: () => new Date("2099-01-01") },
    "@/lib/actions/quote-offer-pdf-internal": {
      getQuoteOfferPdfForEmail: async () => ({ data: Buffer.from("fixture-offer"), filename: "angebot.pdf" }),
    },
    "@/lib/safe-error": { toSafeErrorMessage: (error: Error) => error.message },
  }) as typeof import("../lib/quotes-internal")

  const actions = loadWithStubs("lib/actions/quotes.ts", {
    "@/lib/db": database,
    "next/cache": { revalidatePath() {} },
    react: { cache: (fn: unknown) => fn },
    "@/lib/auth": { requireRole: async () => ({ id: 1 }) },
    "@/lib/quotes-internal": internal,
    "@/lib/konfigurator/order-email": loadWithStubs("lib/konfigurator/order-email.ts"),
    "@/lib/konfigurator/rejection-reasons": reasons,
  }) as typeof import("../lib/actions/quotes")

  for (const status of ["submitted", "approved", "payment_pending"]) {
    reset(status)
    assert.equal((await actions.archiveQuote(1)).success, true)
    assert.equal((await actions.archiveQuote(1)).success, true)
    assert.equal(row.status, "cancelled")
    assert.equal(reservationsReleased, 1)
    assert.equal(deliveries.length, 0)
  }

  reset("paid")
  assert.equal((await actions.archiveQuote(1)).success, true)
  assert.equal(row.status, "paid")
  assert.equal(reservationsReleased, 0)
  assert.equal(deliveries.length, 0)

  const cancel = { kind: "cancel" } as const
  const reject = { kind: "reject", reasonId: "nicht_lieferbar" } as const
  for (const action of [cancel, reject]) {
    reset()
    assert.equal((await actions.adminCloseQuote(1, action)).success, true)
    assert.equal(reservationsReleased, 1)
    assert.equal(deliveries.length, 0)

    reset()
    const preview = await actions.previewQuoteClosureEmail(1, action)
    assert.ok(preview)
    assert.equal(row.status, "submitted")
    assert.equal(deliveries.length, 0)
    assert.equal((await actions.adminCloseQuote(1, action, { previewId: "" })).success, false)
    assert.equal(row.status, "submitted")
    assert.equal((await actions.adminCloseQuote(1, action, preview)).success, true)
    assert.equal(row.status, action.kind === "reject" ? "rejected" : "cancelled")
    assert.equal(deliveries.length, 1)
    assert.deepEqual(deliveries[0].cc, preview.recipients.cc)
    assert.equal(deliveries[0].to, preview.recipients.to)
    assert.equal(deliveries[0].subject, preview.subject)
    assert.equal(deliveries[0].text, preview.body)
    assert.equal((await actions.adminCloseQuote(1, action, preview)).success, false)
    assert.equal(deliveries.length, 1)
  }

  reset()
  const original = await actions.previewQuoteClosureEmail(1, reject)
  assert.ok(original)
  cc = "different@example.com"
  assert.equal((await actions.adminCloseQuote(1, reject, original)).success, false)
  cc = "team@example.com"
  templateRevision++
  assert.equal((await actions.adminCloseQuote(1, reject, original)).success, false)
  templateRevision--
  assert.equal((await actions.adminCloseQuote(1, { ...reject, reasonId: "zeitraum_belegt" }, original)).success, false)
  row.lead_email = "different-buyer@example.com"
  assert.equal((await actions.adminCloseQuote(1, reject, original)).success, false)
  row.lead_email = initial.lead_email
  assert.equal(row.status, "submitted")
  assert.equal(deliveries.length, 0)
  assert.equal(reservationsReleased, 0)

  providerError = true
  const originalConsoleError = console.error
  try {
    console.error = () => {}
    assert.equal((await actions.adminCloseQuote(1, reject, original)).success, false)
  } finally {
    console.error = originalConsoleError
  }
  assert.equal(row.status, "submitted")
  assert.equal(reservationsReleased, 0)
  providerError = false

  const paymentStarted = { ...row, status: "payment_pending", stripe_checkout_session_id: "cs_test" }
  row = paymentStarted
  assert.equal((await actions.adminCloseQuote(1, cancel, original)).success, false)
  assert.equal(stripeClosed, 0)
  assert.equal((await actions.adminCloseQuote(1, cancel)).success, true)
  assert.equal(stripeClosed, 1)
  assert.equal(deliveries.length, 0)

  reset("approved")
  assert.equal((await internal.recordStaffOfferDecline(1, "Kunde hat per Telefon abgesagt")).success, true)
  assert.equal(deliveries.length, 0)

  reset("payment_pending")
  assert.equal((await actions.adminMarkQuotePaid(1)).success, true)
  assert.equal(row.status, "paid")
  assert.equal(paymentBookings, 1)
  assert.equal(deliveries.length, 0)

  reset("payment_pending")
  row = { ...row, payment_received_at: "2026-01-02", payment_method: "stripe" }
  assert.equal((await internal.retryStripeWarehouse(1)).success, true)
  assert.equal(row.status, "paid")
  assert.equal(paymentBookings, 1)
  assert.equal(deliveries.length, 0)

  reset()
  assert.equal((await internal.approveQuoteRequest(1)).success, false)
  assert.equal((await actions.adminApproveQuote(1, {
    previewId: "c".repeat(64), message: { subject: "Ungeprüfte Mail", body: "Test" },
  })).success, false)
  assert.equal(row.status, "submitted")
  assert.equal(deliveries.length, 0)

  const mail = { email: "buyer@example.com", subject: "Prüfung", text: "Test" }
  assert.equal((await email.sendTemplatedEmail({
    ...mail, reviewedRecipients: { to: mail.email, cc: ["wrong@example.com"] },
  })).success, false)
  assert.equal(deliveries.length, 0)
  console.log("OK – Archivierung, Absage, Storno und Ablehnung; Vorschau, Bestätigung, veraltete Empfänger/Vorlagen, Doppelversand, Maildienstfehler, stille Zahlungsbuchung und Angebotsfreigabe ohne Vorschau")
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
