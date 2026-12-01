#!/usr/bin/env node
import { readFileSync } from "node:fs"
import { parseEnv } from "node:util"

for (const relativePath of [".env.local", ".env.production.local"]) {
  try {
    const data = readFileSync(new URL("../braceled-konfigurator-warenverwaltung/" + relativePath, import.meta.url), "utf8")
    for (const [key, value] of Object.entries(parseEnv(data))) process.env[key] ??= value
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}

const baseUrl = (process.env.N8N_BASE_URL || "https://wirkungdigital.app.n8n.cloud").replace(/\/$/, "")
const workflowId = process.env.N8N_WORKFLOW_ID || "gVl5dVqvTN61D4Fc"
const apiPath = "/api/v1/workflows/" + encodeURIComponent(workflowId)
const apiKey = process.env.N8N_API_KEY

async function api(method, body) {
  const response = await fetch(baseUrl + apiPath, {
    method,
    headers: { "X-N8N-API-KEY": apiKey, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error("n8n " + method + " → HTTP " + response.status)
  return response.json()
}

function existingCredential(workflow, nodeNames, type) {
  for (const name of nodeNames) {
    const credential = workflow.nodes.find((node) => node.name === name)?.credentials?.[type]
    if (credential?.id) return { id: credential.id, name: credential.name }
  }
  return null
}

try {
  if (!apiKey) throw new Error("N8N_API_KEY fehlt in der Prozessumgebung.")
  const current = await api("GET")
  const gmail = existingCredential(current, ["Gmail Trigger"], "gmailOAuth2")
  const wristlink = existingCredential(current, ["Anfrage anlegen", "Verfuegbarkeit API"], "httpHeaderAuth")
  const anthropic = existingCredential(current, ["KI: Klassifizieren"], "httpHeaderAuth")

  console.log("Workflow:", current.name, "| veröffentlicht:", Boolean(current.active))
  console.log("Gmail:", gmail?.name || "kein Gmail-OAuth im Trigger")
  console.log("Wristlink:", wristlink?.name || "kein gespeichertes Header-Credential")
  console.log("Anthropic:", anthropic?.name || "kein gespeichertes Header-Credential")

  if (process.argv.includes("--apply")) {
    if (!gmail || !wristlink || !anthropic) {
      throw new Error("Bitte die fehlenden Credentials im bestehenden n8n-Workflow auswählen.")
    }
    const mailbox = (process.env.N8N_FORWARD_TO || "").trim().toLowerCase()
    const forwarders = [...new Set((process.env.N8N_FORWARDERS || "").split(",")
      .map((value) => value.trim().toLowerCase()).filter(Boolean))]
    const forwarderDomains = [...new Set((process.env.N8N_FORWARDER_DOMAINS || "wirkung-digital.de").split(",")
      .map((value) => value.trim().toLowerCase()).filter(Boolean))]
    const addressPattern = /^[a-z0-9._+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i
    const domainPattern = /^[a-z0-9.-]+\.[a-z]{2,}$/i
    if (!addressPattern.test(mailbox) || !(forwarders.length || forwarderDomains.length) ||
        forwarders.some((value) => !addressPattern.test(value)) ||
        forwarderDomains.some((value) => !domainPattern.test(value))) {
      throw new Error("N8N_FORWARD_TO und erlaubte Absender oder Absender-Domains müssen gültig sein.")
    }

    const path = new URL("./wristlink-n8n-workflow.json", import.meta.url)
    const { nodes, connections, settings } = JSON.parse(readFileSync(path, "utf8"))
    const gmailNode = nodes.find((node) => node.name === "Gmail Trigger")
    const parseNode = nodes.find((node) => node.name === "Originalmail lesen")
    const kiNode = nodes.find((node) => node.name === "KI: Klassifizieren")
    const importNode = nodes.find((node) => node.name === "Anfrage anlegen")
    gmailNode.parameters.filters.q = "in:inbox to:" + mailbox + " {" +
      [...forwarders, ...forwarderDomains.map((domain) => "@" + domain)].map((entry) => "from:" + entry).join(" ") + "}"
    gmailNode.credentials = { gmailOAuth2: gmail }
    parseNode.parameters.jsCode = parseNode.parameters.jsCode.replace(
      'const mailboxSettings = {"mailbox":"","forwarders":[],"forwarderDomains":[]}',
      "const mailboxSettings = " + JSON.stringify({ mailbox, forwarders, forwarderDomains }),
    )
    kiNode.credentials = { httpHeaderAuth: anthropic }
    importNode.credentials = { httpHeaderAuth: wristlink }
    const host = (process.env.WRISTLINK_API_URL || "https://braceled-led-armband.com").replace(/\/$/, "")
    importNode.parameters.url = host + "/api/quote-requests/email"

    const saved = await api("PUT", { name: current.name, nodes, connections, settings })
    console.log("Workflow gespeichert:", saved.id, "| Version:", saved.versionId ?? "—")
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
