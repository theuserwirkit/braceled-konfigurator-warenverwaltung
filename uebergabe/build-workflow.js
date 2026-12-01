#!/usr/bin/env node

const fs = require("node:fs")
const path = require("node:path")

const workflowPath = path.join(__dirname, "wristlink-n8n-workflow.json")
const normalizer = fs.readFileSync(path.join(__dirname, "normalize-forwarded-email.js"), "utf8")
const system = fs.readFileSync(path.join(__dirname, "prompts", "extraktion-system.md"), "utf8").trim()

const parsedFields = [
  "kontaktName", "kontaktFirma", "kontaktTelefon", "kontaktStrasse", "kontaktPlz", "kontaktOrt",
  "szenario", "veranstaltungsort",
]

function parseExtraction(response, forward) {
  const review = [...forward.review]
  let extracted = {}
  if (forward.body) {
    try {
      const content = response.content?.find((entry) => entry.type === "text")?.text
      extracted = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))
      if (!extracted.config || typeof extracted.config !== "object" || !Array.isArray(extracted.review)) {
        throw new Error("Ungültiges Extraktionsformat")
      }
      review.push(...extracted.review.filter((entry) => typeof entry === "string" && entry.trim())
        .map((entry) => entry.trim().slice(0, 300)))
    } catch {
      extracted = {}
      review.push("Die Anfragedaten konnten nicht zuverlässig ausgelesen werden.")
    }
  }

  const raw = extracted.config ?? {}
  const enumFields = {
    produkt: ["armband", "textilband"], modus: ["miete", "kauf"], variante: ["standard", "premium"],
    station: ["keine", "eco", "pro"], stationModus: ["miete", "kauf"], druckArt: ["logo", "vollflaechig"],
    probedruckOption: ["none", "fotos", "versand"], lieferpaket: ["regulaer", "express", "eil"],
  }
  const limits = {
    kontaktName: 200, kontaktFirma: 200, kontaktTelefon: 50, kontaktStrasse: 300, kontaktPlz: 10,
    kontaktOrt: 200, szenario: 200, veranstaltungsort: 500,
  }
  const config = {}
  for (const [key, values] of Object.entries(enumFields)) {
    if (raw[key] == null) continue
    if (values.includes(raw[key])) config[key] = raw[key]
    else review.push("Bitte prüfen: " + key)
  }
  for (const key of parsedFields) {
    if (typeof raw[key] === "string" && raw[key].trim()) config[key] = raw[key].trim().slice(0, limits[key])
  }
  for (const key of ["von", "bis"]) {
    if (raw[key] == null) continue
    const value = raw[key]
    const timestamp = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? Date.parse(value + "T00:00:00Z") : NaN
    if (Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value) config[key] = value
    else review.push("Eventdatum prüfen.")
  }
  if (typeof raw.land === "string" && /^[A-Z]{2}$/.test(raw.land)) config.land = raw.land
  else if (raw.land != null) review.push("Lieferland prüfen.")
  if (Number.isSafeInteger(raw.menge) && raw.menge > 0) config.menge = raw.menge
  if (Number.isInteger(raw.gruppen) && raw.gruppen >= 0 && raw.gruppen <= 20) config.gruppen = raw.gruppen
  else if (raw.gruppen != null) review.push("Gruppenanzahl prüfen.")
  if (Array.isArray(raw.gruppenGroessen) && raw.gruppenGroessen.length <= 20 &&
      raw.gruppenGroessen.every((count) => Number.isSafeInteger(count) && count > 0)) {
    config.gruppenGroessen = raw.gruppenGroessen
  } else if (raw.gruppenGroessen != null) review.push("Gruppengrößen prüfen.")
  for (const key of ["druck", "druckTextilband", "flexRueckgabe"]) {
    if (typeof raw[key] === "boolean") config[key] = raw[key]
    else if (raw[key] != null) review.push("Bitte prüfen: " + key)
  }

  return {
    fingerprint: forward.fingerprint,
    email: forward.email,
    subject: forward.subject,
    sourceText: forward.sourceText,
    review: [...new Set(review)].slice(0, 12),
    config,
  }
}

const settingsMarker = 'const mailboxSettings = {"mailbox":"","forwarders":[],"forwarderDomains":[]}'

function code(id, name, position, jsCode, mode) {
  return { parameters: { mode, jsCode }, id, name, type: "n8n-nodes-base.code", typeVersion: 2, position }
}

function http(id, name, position, url, jsonBody, headers = {}, timeout = 30000) {
  return {
    parameters: {
      method: "POST",
      url,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendHeaders: Object.keys(headers).length > 0,
      headerParameters: { parameters: Object.entries(headers).map(([name, value]) => ({ name, value })) },
      sendBody: true,
      specifyBody: "json",
      jsonBody,
      options: { timeout },
    },
    id, name, type: "n8n-nodes-base.httpRequest", typeVersion: 4.2, position,
    retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
  }
}

const extractionNode = http(
  "KI_Klassifizieren", "KI: Klassifizieren", [720, -120], "https://api.anthropic.com/v1/messages",
  "={{ JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 1800, system: " + JSON.stringify(system) +
  ", messages: [{ role: 'user', content: JSON.stringify({ subject: $json.subject, message: $json.body }) }] }) }}",
  { "anthropic-version": "2023-06-01" },
)

const workflow = {
  name: "WIRKUNG Wristlink - Anfragen, Verfuegbarkeit & Angebote",
  nodes: [
    {
      parameters: {
        pollTimes: { item: [{ mode: "everyMinute" }] },
        simple: false,
        filters: { q: "in:inbox subject:__braceled_mailbox_not_configured__" },
      },
      id: "Gmail_Trigger", name: "Gmail Trigger", type: "n8n-nodes-base.gmailTrigger",
      typeVersion: 1.2, position: [0, 0],
    },
    code("Originalmail_lesen", "Originalmail lesen", [240, 0],
      normalizer + "\n" + settingsMarker + "\n" +
      "return $input.all().flatMap((item, index) => {\n" +
      "  const forward = parseForward(item.json, mailboxSettings);\n" +
      "  return forward ? [{ json: forward, pairedItem: { item: index } }] : [];\n" +
      "});",
      "runOnceForAllItems"),
    {
      parameters: {
        conditions: {
          options: { caseSensitive: true, typeValidation: "strict", version: 2 },
          conditions: [{ leftValue: "={{ $json.body }}", rightValue: "", operator: { type: "string", operation: "notEmpty", singleValue: true } }],
          combinator: "and",
        },
      },
      id: "IF_Originaltext", name: "IF: Originaltext", type: "n8n-nodes-base.if", typeVersion: 2.2,
      position: [480, 0],
    },
    { ...extractionNode, onError: "continueRegularOutput" },
    code("Felder_parsen", "Felder parsen", [960, -120],
      "const parsedFields = " + JSON.stringify(parsedFields) + ";\n" + parseExtraction.toString() +
      "\nreturn { json: parseExtraction($json, $('Originalmail lesen').item.json) };",
      "runOnceForEachItem"),
    code("Klärung", "Klärung erfassen", [720, 120],
      "const { fingerprint, email, subject, sourceText, review } = $json;\n" +
      "return { json: { fingerprint, email, subject, sourceText, review, config: {} } };",
      "runOnceForEachItem"),
    http("Anfrage_anlegen", "Anfrage anlegen", [1200, 0],
      "https://braceled-led-armband.com/api/quote-requests/email", "={{ JSON.stringify($json) }}", {}, 115000),
    {
      parameters: {
        content: "## Weitergeleitete LED-Armband-Anfragen\n\nGmail-Postfach, erlaubte Absender und Credentials in diesem Workflow konfigurieren. Erst nach dem Test veröffentlichen. Angebote und Kundenversand laufen in BraceLED.",
        width: 430, height: 180,
      },
      id: "Setup", name: "Setup", type: "n8n-nodes-base.stickyNote", typeVersion: 1, position: [0, -280],
    },
  ],
  connections: {},
  settings: {
    executionOrder: "v1", saveDataSuccessExecution: "none", saveDataErrorExecution: "all",
    saveManualExecutions: false, saveExecutionProgress: false,
  },
  active: false,
}

function connect(from, ...branches) {
  workflow.connections[from] = {
    main: branches.map((name) => [{ node: name, type: "main", index: 0 }]),
  }
}

connect("Gmail Trigger", "Originalmail lesen")
connect("Originalmail lesen", "IF: Originaltext")
connect("IF: Originaltext", "KI: Klassifizieren", "Klärung erfassen")
connect("KI: Klassifizieren", "Felder parsen")
connect("Felder parsen", "Anfrage anlegen")
connect("Klärung erfassen", "Anfrage anlegen")

fs.writeFileSync(workflowPath, JSON.stringify(workflow, null, 2) + "\n")
