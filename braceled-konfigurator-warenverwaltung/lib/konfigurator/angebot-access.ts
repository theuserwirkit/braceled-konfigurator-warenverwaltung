import "server-only"

import { createHmac, timingSafeEqual } from "crypto"
import { cookies } from "next/headers"

export const ANGEBOT_ACCESS_COOKIE = "wristlink_angebot_access"
export const ANGEBOT_ACCESS_MAX_AGE = 60 * 60 * 24 * 30

// A-06: einmaliger Hinweis pro Prozess in Nicht-Production, siehe lib/auth-core.ts.
let warnedAngebotSecretFallbackInNonProduction = false

function getSecret(): string {
  const dedicated = process.env.LEAD_SESSION_SECRET
  if (process.env.NODE_ENV === "production") {
    if (!dedicated) {
      throw new Error("LEAD_SESSION_SECRET is required in production")
    }
    return dedicated
  }
  const secret = dedicated || process.env.WRISTLINK_PASSWORD
  if (!secret) throw new Error("LEAD_SESSION_SECRET or WRISTLINK_PASSWORD required")
  if (!dedicated && !warnedAngebotSecretFallbackInNonProduction) {
    warnedAngebotSecretFallbackInNonProduction = true
    console.warn(
      "[angebot-access] LEAD_SESSION_SECRET ist nicht gesetzt – Angebots-Zugriffstoken " +
        "fallen auf WRISTLINK_PASSWORD zurück und teilen sich damit ein Secret mit " +
        "weiteren Zwecken. Empfehlung: eigenes LEAD_SESSION_SECRET setzen.",
    )
  }
  return secret
}
function signAngebotToken(publicToken: string, plz: string, expiresAt: number): string {
  const signature = createHmac("sha256", getSecret())
    .update(JSON.stringify(["angebot-v2", publicToken, plz, expiresAt]))
    .digest("hex")
  return `v2:${expiresAt}:${signature}`
}

function timingSafeMatch(value: string, expected: string): boolean {
  try {
    const a = Buffer.from(value)
    const b = Buffer.from(expected)
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

export function verifyAngebotAccessCookie(cookieValue: string, publicToken: string, plz: string, now = Date.now()): boolean {
  const match = /^v2:(\d{1,12}):[a-f0-9]{64}$/.exec(cookieValue)
  if (!match) return false
  const expiresAt = Number(match[1])
  const nowSeconds = Math.floor(now / 1000)
  return expiresAt > nowSeconds && expiresAt <= nowSeconds + ANGEBOT_ACCESS_MAX_AGE &&
    timingSafeMatch(cookieValue, signAngebotToken(publicToken, plz, expiresAt))
}

export function createAngebotAccessCookie(publicToken: string, plz: string, now = Date.now()): string {
  return signAngebotToken(publicToken, plz, Math.floor(now / 1000) + ANGEBOT_ACCESS_MAX_AGE)
}

export async function hasAngebotAccess(publicToken: string, plz: string): Promise<boolean> {
  try {
    const cookieStore = await cookies()
    const cookie = cookieStore.get(ANGEBOT_ACCESS_COOKIE)
    if (!cookie?.value) return false
    return verifyAngebotAccessCookie(cookie.value, publicToken, plz)
  } catch {
    return false
  }
}

export async function setAngebotAccess(publicToken: string, plz: string) {
  const cookieStore = await cookies()
  cookieStore.set(ANGEBOT_ACCESS_COOKIE, createAngebotAccessCookie(publicToken, plz), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: ANGEBOT_ACCESS_MAX_AGE,
    path: "/", // nötig für Konfigurator-Edit und Update-API
  })
}
