/**
 * Tests für Produkt-Mapping und n8n-Workflow.
 * Integrationstest optional mit WRISTLINK_API_URL + WRISTLINK_API_KEY.
 * WRISTLINK_API_TEST_DATED_FIXTURE=1 prüft zusätzlich einen lokalen Armband-Bestand.
 *
 * Ausführen: node scripts/test-n8n-api.mjs
 */
import { readFileSync } from "fs"
import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { createRequire } from "node:module"

const __dirname = dirname(fileURLToPath(import.meta.url))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

// --- Inline-Kopie der reinen Mapping-Logik (kein TS-Import nötig) ---
const DEFAULT_PRODUCT_PATTERNS = {
  armband: ["armband"],
  zauberstab: ["zauberstab", "stab"],
  licht: ["licht"],
}

function groupMatchesPatterns(groupName, patterns) {
  const normalized = groupName.toLowerCase()
  return patterns.some((pattern) => normalized.includes(pattern.toLowerCase()))
}

function parseMappingJson(raw) {
  try {
    const parsed = JSON.parse(raw)
    const result = {}
    for (const produkt of ["armband", "zauberstab", "licht"]) {
      const patterns = parsed[produkt]
      if (!Array.isArray(patterns) || patterns.length === 0) return null
      result[produkt] = patterns.map(String)
    }
    return result
  } catch {
    return null
  }
}

console.log("=== Unit: Produkt-Mapping ===")

assert(groupMatchesPatterns("LED Armband Standard", DEFAULT_PRODUCT_PATTERNS.armband), "armband match")
assert(groupMatchesPatterns("Zauberstab Pro", DEFAULT_PRODUCT_PATTERNS.zauberstab), "zauberstab match")
assert(groupMatchesPatterns("Mini Licht", DEFAULT_PRODUCT_PATTERNS.licht), "licht match")
assert(!groupMatchesPatterns("Zauberstab", DEFAULT_PRODUCT_PATTERNS.armband), "no false armband")

const custom = parseMappingJson('{"armband":["band"],"zauberstab":["stab"],"licht":["light"]}')
assert(custom.armband[0] === "band", "custom mapping parse")

console.log("OK – Produkt-Mapping")

console.log("\n=== Unit: Workflow-Datei ===")
const workflowPath = join(__dirname, "../../uebergabe/wristlink-n8n-workflow.json")
const workflow = JSON.parse(readFileSync(workflowPath, "utf8"))
const node = (name) => workflow.nodes.find((entry) => entry.name === name)
assert(workflow.active === false, "Export bleibt bis zur Einrichtung inaktiv")
assert(node("Anfrage anlegen").parameters.url.endsWith("/api/quote-requests/email"), "E-Mail-Import-API")
assert(workflow.connections["Felder parsen"].main[0][0].node === "Anfrage anlegen", "Extraktion führt zum Import")
assert(workflow.connections["Klärung erfassen"].main[0][0].node === "Anfrage anlegen", "Klärfall führt zum Import")
assert(!workflow.nodes.some((entry) => ["n8n-nodes-base.gmail", "n8n-nodes-base.telegram"].includes(entry.type)),
  "n8n verschickt keine Kundenangebote")

const kiNode = node("KI: Klassifizieren")
assert(kiNode.parameters.jsonBody.includes("claude-sonnet-4-6"), "Extraktions-Prompt eingebettet")

console.log("OK – Workflow-Struktur")

console.log("\n=== Unit: Kundenadresse, Dubletten und KI-Daten ===")
const mailboxSettings = {
  mailbox: "team+angebote@example.com",
  forwarders: ["sales@example.com"],
  forwarderDomains: ["wirkung-digital.de"],
}
const normalize = new Function("require", "$input", node("Originalmail lesen").parameters.jsCode.replace(
  'const mailboxSettings = {"mailbox":"","forwarders":[],"forwarderDomains":[]}',
  "const mailboxSettings = " + JSON.stringify(mailboxSettings),
))
const mail = {
  id: "gmail-1",
  from: { value: [{ address: "sales@example.com" }] },
  to: { value: [{ address: mailboxSettings.mailbox }] },
  subject: "Fwd: 500 BraceLED-Armbänder",
  text: [
    "Bitte kalkulieren.", "", "---------- Forwarded message ---------",
    "From: Customer <client@example.org>", "Date: Tue, 1 Dec 2026 10:00:00 +0100",
    "Subject: 500 BraceLED-Armbänder", "To: sales@example.com", "",
    "Gerne würden wir 500 LED-Armbänder mieten.",
  ].join("\n"),
}
const outlookMail = {
  ...mail,
  id: "gmail-2",
  from: "Events <events@wirkung-digital.de>",
  subject: "WG: 500 BraceLED-Armbänder",
  text: [
    "Noch einmal weitergeleitet.", "", "_______________________", "Von: Customer <client@example.org>",
    "Gesendet: Dienstag, 1. Dezember 2026 um 10:00 Uhr", "An: sales@example.com",
    "Betreff: 500 BraceLED-Armbänder", "", "Gerne würden wir 500 LED-Armbänder mieten.",
  ].join("\n"),
}
const unreadableForward = { ...mail, id: "gmail-3", text: "Bitte ein Angebot machen." }
const output = normalize(createRequire(import.meta.url), {
  all: () => [
    mail, outlookMail, unreadableForward,
    { ...mail, from: "external@example.net" },
    { ...mail, from: "imposter@extern-wirkung-digital.de" },
  ]
    .map((json) => ({ json })),
})
assert(output.length === 3, "Fremde Absender werden ignoriert")
const [first, duplicate, unreadable] = output.map((entry) => entry.json)
assert(first.email === "client@example.org", "Kundenadresse stammt aus dem Originalkopf")
assert(first.sourceText === "Gerne würden wir 500 LED-Armbänder mieten.", "Originaltext ohne interne Weiterleitungsnotiz")
assert(unreadable.sourceText === unreadableForward.text, "Klärfälle behalten den empfangenen Mailtext")
const fallback = new Function("$json", node("Klärung erfassen").parameters.jsCode)
assert(fallback(unreadable).json.sourceText === unreadable.sourceText, "Klärfall übergibt den Mailtext an BraceLED")
assert(duplicate.fingerprint === first.fingerprint, "Gmail- und Outlook-Weiterleitung ergeben dieselbe Referenz")
assert(!unreadable.email && unreadable.review.length > 0, "Kein Rückgriff auf die interne Absenderadresse")

const extract = new Function("$json", "$", node("Felder parsen").parameters.jsCode)
const response = {
  content: [{ type: "text", text: JSON.stringify({
    config: { produkt: "armband", modus: "miete", menge: 500, von: "2027-04-17", price_snapshot: { gesamt_netto: 1 } },
    review: [], email: "fake@example.org", send: true,
  }) }],
}
const result = extract(response, () => ({ item: { json: first } })).json
assert(result.email === first.email && result.config.menge === 500, "Empfänger ist fest, gültige Menge wird übernommen")
assert(result.sourceText === first.sourceText, "Import übernimmt Originaltext aus Gmail, nicht aus der KI-Antwort")
assert(!Object.hasOwn(result.config, "price_snapshot") && !Object.hasOwn(result, "send"), "KI kann Preise und Versand nicht setzen")
const invalid = extract({ content: [{ type: "text", text: "kaputt" }] }, () => ({ item: { json: first } })).json
assert(invalid.review.length === 1 && !invalid.config.menge, "Kaputte KI-Antwort landet zur Klärung")
console.log("OK – Weiterleitungen und Extraktion")

async function integrationTest() {
  const baseUrl = process.env.WRISTLINK_API_URL
  const apiKey = process.env.WRISTLINK_API_KEY
  if (!baseUrl || !apiKey) {
    console.log("\n=== Integration: übersprungen (WRISTLINK_API_URL / WRISTLINK_API_KEY nicht gesetzt) ===")
    return
  }

  console.log("\n=== Integration: Verfügbarkeit API ===")
  async function checkAvailability(method, overrides = {}) {
    const url = new URL(`${baseUrl.replace(/\/$/, "")}/api/availability`)
    const input = { produkt: "armband", modus: "kauf", menge: 500, missing_fields: [], ...overrides }
    const headers = { Authorization: `Bearer ${apiKey}` }
    const init = { method, headers }
    if (method === "GET") {
      for (const [field, value] of Object.entries(input)) {
        for (const entry of Array.isArray(value) ? value : [value]) url.searchParams.append(field, entry)
      }
    } else {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(input)
    }
    const response = await fetch(url, init)
    assert(response.status === 200, `${method} availability status ${response.status}`)
    return response.json()
  }

  for (const method of ["GET", "POST"]) {
    const kauf = await checkAvailability(method, { missing_fields: ["von"] })
    assert(kauf.verfuegbar === true && kauf.fehlt === 0, `${method}: Kaufanfrage ohne Termin möglich`)
    assert(kauf.bestand === null && kauf.belegt === null && kauf.frei === null, `${method}: Kein Bestand bestätigt`)
    assert(kauf.stressLevel === "yellow" && kauf.hinweis.includes("ungeprüft"), `${method}: Bestand als ungeprüft gekennzeichnet`)
    assert(kauf.missing_fields.includes("von"), `${method}: Fehlende Felder für die Automation erhalten`)

    for (const [overrides, reason] of [
      [{ modus: "miete" }, "Miete braucht einen Termin"],
      [{ bis: "2027-01-20" }, "Enddatum ohne Beginn"],
      [{ datum_bis: "2027-01-20" }, "Legacy-Enddatum ohne Beginn"],
      [{ von: "ungültig" }, "Ungültiger Termin"],
      [{ von: "2027-01-20", bis: "2027-01-19" }, "Umgekehrter Zeitraum"],
      [{ produkt: "kein-produkt" }, "Unbekanntes Produkt"],
    ]) {
      const rejected = await checkAvailability(method, overrides)
      assert(rejected.verfuegbar === false, `${method}: ${reason}`)
    }
  }
  console.log("OK – GET/POST: Ungeprüfte Kaufanfrage und erforderliche Datumsangaben")

  if (process.env.WRISTLINK_API_TEST_DATED_FIXTURE === "1") {
    const dateInDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    const menge = 1_000_000_000
    for (const method of ["GET", "POST"]) {
      const nearDate = dateInDays(14)
      const near = await checkAvailability(method, { menge, von: nearDate })
      assert(Number.isFinite(near.frei) && near.frei > 0 && near.frei < menge &&
        near.verfuegbar === false && near.fehlt === menge - near.frei,
        `${method}: Kurzfristiger Kauf meldet den errechneten Fehlbestand`)
      const nearAlias = await checkAvailability(method, { menge, datum_von: nearDate })
      assert(nearAlias.von === nearDate && nearAlias.frei === near.frei && nearAlias.verfuegbar === false,
        `${method}: Legacy-Datumsname führt zu derselben Bestandsprüfung`)
      const far = await checkAvailability(method, { menge, von: dateInDays(180) })
      assert(Number.isFinite(far.frei) && far.frei < menge && far.verfuegbar === true && far.langfristig && far.hinweis.includes("Vorlauf"),
        `${method}: Langer Vorlauf erlaubt voraussichtliche Beschaffung trotz knappen Bestands`)
      const rental = await checkAvailability(method, { modus: "miete", menge: 1, von: nearDate, bis: dateInDays(16) })
      assert(rental.verfuegbar === true && rental.frei >= 1 && rental.fehlt === 0,
        `${method}: Miete mit gültigem Zeitraum wird gegen den Bestand geprüft`)
    }
    console.log("OK – GET/POST: Bestand bei kurzfristigem Kauf und Beschaffung bei langem Vorlauf")
  }
}

integrationTest()
  .then(() => {
    console.log("\nAlle Tests bestanden.")
  })
  .catch((err) => {
    console.error("\nFEHLER:", err.message)
    process.exit(1)
  })
