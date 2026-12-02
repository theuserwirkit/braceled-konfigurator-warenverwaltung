import { EMAIL_INFO } from "@/lib/contact-emails"

const BRACELED_SIGNATURE = [
  "Viele Grüße",
  "Dein LED Armband-Team",
  "BraceLED | Wristlink | LED-Leuchtarmband",
  "",
  "www.braceled-led-armband.com",
  "www.led-leuchtarmbaender.com",
  "",
  "Wirkung Digital GmbH",
  "Hildegard von Bingen Str 1 | 61273 Wehrheim",
  EMAIL_INFO,
  "0800 WIRKUNG (+49 800 9475 864)",
].join("\n")

export const BRACELED_EMAIL_FOOTER = `Bitte nicht auf diese E-Mail antworten.\n\n${BRACELED_SIGNATURE}`

const LEGACY_SIGN_OFF = /(?:^|\n)(?:Viele Grüße|Mit freundlichen Grüßen),?[ \t]*\n(?:Dein|Ihr) (?:WIRKUNG|BraceLED)-Team[ \t]*$/iu
const LEGACY_NO_REPLY = /(?:^|\n)Bitte nicht auf diese E-Mail antworten\.(?: Fragen bitte an tech@wirkung-digital\.de\.?)?[ \t]*$/iu

export function stripBraceledEmailFooter(body: string): string {
  let text = body.replace(/\r\n?/g, "\n").trim()
  // Shipped templates placed the no-reply line both before and after the sign-off.
  for (;;) {
    const trimmed = text.endsWith(BRACELED_SIGNATURE)
      ? text.slice(0, -BRACELED_SIGNATURE.length).trimEnd()
      : text.replace(LEGACY_SIGN_OFF, "").replace(LEGACY_NO_REPLY, "").trimEnd()
    if (trimmed === text) return text
    text = trimmed
  }
}

export function withBraceledEmailFooter(body: string): string {
  return [stripBraceledEmailFooter(body), BRACELED_EMAIL_FOOTER].filter(Boolean).join("\n\n")
}
