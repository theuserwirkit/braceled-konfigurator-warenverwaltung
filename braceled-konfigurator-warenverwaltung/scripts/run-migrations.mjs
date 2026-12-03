#!/usr/bin/env node
/**
 * Führt SQL-Migrationsdateien gegen Neon aus (ohne psql).
 */
import { readFileSync } from "fs"
import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { Pool } from "@neondatabase/serverless"

const __dirname = dirname(fileURLToPath(import.meta.url))

function getDatabaseUrl() {
  return (
    process.env.NEON_DATABASE_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL
  )
}

async function runFile(pool, filePath) {
  const content = readFileSync(filePath, "utf8")
  console.log(`→ ${filePath}`)
  await pool.query(content)
}

async function main() {
  const url = getDatabaseUrl()
  if (!url) {
    console.error("Keine DB-URL gesetzt (DATABASE_URL / POSTGRES_URL / NEON_DATABASE_URL)")
    process.exit(1)
  }

  const pool = new Pool({ connectionString: url })
  const migrationDir = join(__dirname, "migration")

  try {
    await runFile(pool, join(migrationDir, "01-schema.sql"))
    await runFile(pool, join(migrationDir, "02-konfigurator.sql"))
    await runFile(pool, join(migrationDir, "03-n8n-api.sql"))
    await runFile(pool, join(migrationDir, "04-quote-lifecycle.sql"))
    await runFile(pool, join(migrationDir, "05-lead-contact.sql"))
    await runFile(pool, join(migrationDir, "06-konfigurator-logos.sql"))
    await runFile(pool, join(migrationDir, "07-base-station-typ.sql"))
    await runFile(pool, join(migrationDir, "08-groups-kanalanzahl.sql"))
    await runFile(pool, join(migrationDir, "09-fulfillment-email-templates.sql"))
    await runFile(pool, join(migrationDir, "10-offer-pdf.sql"))
    await runFile(pool, join(migrationDir, "11-lead-consent-doi.sql"))
    await runFile(pool, join(migrationDir, "12-sevdesk-offer.sql"))
    await runFile(pool, join(migrationDir, "13-email-templates-v2.sql"))
    await runFile(pool, join(migrationDir, "14-versand-dienstleister.sql"))
    await runFile(pool, join(migrationDir, "15-email-templates-du.sql"))
    await runFile(pool, join(migrationDir, "16-users-auth.sql"))
    await runFile(pool, join(migrationDir, "17-email-templates-angebot.sql"))
    await runFile(pool, join(migrationDir, "18-fulfillment-comments.sql"))
    await runFile(pool, join(migrationDir, "19-booking-items-nullable-group.sql"))
    await runFile(pool, join(migrationDir, "20-bases-seriennummer.sql"))
    await runFile(pool, join(migrationDir, "21-packing-docs-printed.sql"))
    await runFile(pool, join(migrationDir, "22-global-cc-email.sql"))
    await runFile(pool, join(migrationDir, "23-sku-lot-unique.sql"))
    await runFile(pool, join(migrationDir, "24-quote-request-versions.sql"))
    await runFile(pool, join(migrationDir, "25-quote-version-offer-pdf.sql"))
    await runFile(pool, join(migrationDir, "26-email-auftrags-nr-feedback.sql"))
    await runFile(pool, join(migrationDir, "27-email-auftrags-nr-freigabe.sql"))
    await runFile(pool, join(migrationDir, "28-email-quote-cancelled.sql"))
    await runFile(pool, join(migrationDir, "29-quote-archived-at.sql"))
    await runFile(pool, join(migrationDir, "30-quote-angebot-annahme.sql"))
    await runFile(pool, join(migrationDir, "31-kpi-kosten-inventur.sql"))
    await runFile(pool, join(migrationDir, "32-manual-offer-delivery.sql"))
    await runFile(pool, join(migrationDir, "33-email-offer-intake.sql"))
    await runFile(pool, join(migrationDir, "34-email-offer-inbox.sql"))
    await runFile(pool, join(migrationDir, "35-email-offer-source.sql"))
    await runFile(pool, join(migrationDir, "36-email-offer-dispatch.sql"))
    await runFile(pool, join(migrationDir, "37-manual-offer-draft-review.sql"))
    await runFile(pool, join(migrationDir, "38-email-dispatch-message.sql"))
    await runFile(pool, join(migrationDir, "39-offer-preparation-jobs.sql"))
    await runFile(pool, join(migrationDir, "40-offer-pdf-changed-at.sql"))
    await runFile(pool, join(migrationDir, "41-order-invoice-review.sql"))
    await runFile(pool, join(migrationDir, "42-order-workflow.sql"))
    await runFile(pool, join(migrationDir, "43-stripe-payment-receipt.sql"))
    await runFile(pool, join(migrationDir, "44-email-intake-archive.sql"))
    await runFile(pool, join(migrationDir, "45-order-packing-checks.sql"))
    await runFile(pool, join(migrationDir, "46-customer-email-copy.sql"))
    await runFile(pool, join(migrationDir, "47-rental-return-positions.sql"))
    await runFile(pool, join(migrationDir, "48-quote-reservation-and-payments.sql"))
    await runFile(pool, join(migrationDir, "49-quote-logo-ownership.sql"))
    await runFile(pool, join(migrationDir, "50-invoice-delivery-revision.sql"))
    await runFile(pool, join(migrationDir, "51-order-print-required.sql"))
    await runFile(pool, join(migrationDir, "52-email-offer-clarification-notes.sql"))
    await runFile(pool, join(migrationDir, "53-customer-order-documents.sql"))
    await runFile(pool, join(migrationDir, "54-preserve-print-proof-feedback.sql"))
    await runFile(pool, join(migrationDir, "55-offer-unlock-attempts.sql"))
    console.log("Migration abgeschlossen.")
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error("Migration fehlgeschlagen:", err.message)
  process.exit(1)
})
