/**
 * Tests für Produkt-Mapping und Verfügbarkeits-API-Logik (ohne DB).
 * Integrationstest optional mit WRISTLINK_API_URL + WRISTLINK_API_KEY.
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
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/availability`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      produkt: "armband",
      modus: "kauf",
      menge: 500,
      missing_fields: [],
    }),
  })
  assert(res.status === 200, `availability status ${res.status}`)
  const data = await res.json()
  assert(data.verfuegbar === true, "kauf immer verfuegbar")
  console.log("OK – GET/POST availability (Kauf)")
}

integrationTest()
  .then(() => {
    console.log("\nAlle Tests bestanden.")
  })
  .catch((err) => {
    console.error("\nFEHLER:", err.message)
    process.exit(1)
  })
