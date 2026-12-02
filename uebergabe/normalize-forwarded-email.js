const { createHash } = require("crypto")

const addressPattern = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i

function address(value) {
  const raw = typeof value === "string" ? value : value?.value?.[0]?.address ?? value?.text ?? ""
  const match = (raw.match(/<([^<>]+)>\s*$/)?.[1] ?? raw).trim().toLowerCase()
  return match.length <= 255 && addressPattern.test(match) ? match : null
}

function getHeader(message, name) {
  const lower = name.toLowerCase()
  const payload = message.payload?.headers ?? []
  return message[lower] ?? message[name] ?? message.headers?.[lower] ??
    payload.find((header) => header.name.toLowerCase() === lower)?.value
}

function plainText(message) {
  const plain = message.text || message.textPlain
  if (typeof plain === "string" && plain.trim()) return plain
  const html = typeof message.html === "string" ? message.html : message.textHtml
  if (typeof html !== "string") return ""
  return html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\b[^>]*>|<\/(?:div|p|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:nbsp|lt|gt|quot|amp|#39);/gi, (entity) =>
      ({ "&nbsp;": " ", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&", "&#39;": "'" })[entity.toLowerCase()],
    )
}

function sentDay(value) {
  const raw = String(value ?? "").toLowerCase()
  const germanMonths = [
    "januar|jan", "februar|feb", "märz|mär|maerz|mrz", "april|apr", "mai", "juni|jun",
    "juli|jul", "august|aug", "september|sept|sep", "oktober|okt", "november|nov", "dezember|dez",
  ]
  const written = raw.match(/\b(\d{1,2})\.?\s+([\p{L}]+)\.?\s+(\d{4})\b/u)
  if (written) {
    const month = germanMonths.findIndex((options) => options.split("|").includes(written[2]))
    if (month >= 0) return [written[3], String(month + 1).padStart(2, "0"), written[1].padStart(2, "0")].join("-")
  }
  const timestamp = Date.parse(raw)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : raw
}

function parseForward(message, settings) {
  const outerSender = address(getHeader(message, "From"))
  const isTeamAddress = (email) => settings.forwarders.includes(email) ||
    settings.forwarderDomains.includes(email.split("@").at(-1))
  if (!outerSender || !isTeamAddress(outerSender) || !settings.mailbox) return null
  const recipients = [getHeader(message, "To"), getHeader(message, "Delivered-To")]
    .flatMap((value) => typeof value === "string" ? value.split(",") : value?.value ?? [])
    .map((value) => address(value?.address ?? value))
  if (!recipients.includes(settings.mailbox)) return null

  const source = plainText(message).replace(/\r\n?/g, "\n").replace(/\u0000/g, "")
  const originalLines = source.split("\n")
  const lines = originalLines
    .map((line) => line.replace(/^\s*(?:>\s*)+/, "").trimEnd())
  const outerSubject = String(getHeader(message, "Subject") ?? "").slice(0, 500)
  const firstHeader = /^(?:from|von|de|da):\s*(.+)$/i
  const forwardMarker = /^(?:[-_ ]*(?:forwarded message|weitergeleitete nachricht|original message|urspr[uü]ngliche nachricht)[-_ ]*|(?:begin forwarded message|weitergeleitete nachricht):)\s*$/i
  let fromIndex = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (!firstHeader.test(lines[index].trim())) continue
    const before = lines.slice(Math.max(0, index - 4), index).filter((line) => line.trim()).at(-1) ?? ""
    if (forwardMarker.test(before.trim()) || /^(?:fwd?|wg|rv)\s*:/i.test(outerSubject)) {
      fromIndex = index
      break
    }
  }

  const fallback = [getHeader(message, "Message-ID"), message.id, outerSubject, lines.join("\n")]
    .find((value) => typeof value === "string" && value.trim())
  const fingerprint = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
  const review = (reason) => ({
    fingerprint: fingerprint(["forward", fallback]), email: null, subject: outerSubject,
    body: lines.join("\n").trim().slice(0, 40_000), sourceText: source.trim().slice(0, 80_000), review: [reason],
  })
  if (fromIndex < 0) return review("Die Originalnachricht mit Absender ist in der Weiterleitung nicht erkennbar.")

  const headers = {}
  let index = fromIndex
  const aliases = {
    from: "from", von: "from", de: "from", da: "from",
    date: "date", datum: "date", gesendet: "date", sent: "date", fecha: "date",
    subject: "subject", betreff: "subject", asunto: "subject", to: "to", an: "to", cc: "cc",
    "message-id": "id", "reply-to": "replyTo", "antwort an": "replyTo",
  }
  for (; index < Math.min(lines.length, fromIndex + 18); index += 1) {
    const line = lines[index].trim()
    const entry = line.match(/^([\p{L}-]+(?: [\p{L}-]+)?):\s*(.*)$/u)
    const key = entry && aliases[entry[1].toLowerCase()]
    if (!key || Object.hasOwn(headers, key)) break
    headers[key] = entry[2]
  }

  const email = address(headers.from)
  if (!email || !headers.subject || (!headers.date && !headers.id) || email === settings.mailbox) {
    return review("Die ursprüngliche Kundenadresse oder der vollständige Originalkopf fehlt.")
  }
  const body = lines.slice(index).join("\n").trim()
  const subject = headers.subject.slice(0, 500)
  const originalKey = headers.id?.match(/^<([^<>\s]+)>$/)?.[1]
  return {
    fingerprint: fingerprint(originalKey
      ? ["message-id", email, originalKey]
      : ["original", email, subject, sentDay(headers.date), body.replace(/\s+/g, " ")]),
    email, subject, body: body.slice(0, 40_000),
    sourceText: originalLines.slice(index).join("\n").trim().slice(0, 80_000),
    review: body ? [] : ["Die Originalnachricht enthält keinen lesbaren Text."],
  }
}
