import assert from "node:assert/strict"
import { ANGEBOT_ACCESS_MAX_AGE, createAngebotAccessCookie, verifyAngebotAccessCookie } from "../lib/konfigurator/angebot-access"

process.env.LEAD_SESSION_SECRET = "fixture-only-offer-access-key"
const token = "9f5233d0-4092-4e1b-95f5-89618f9abd04"
const now = Date.UTC(2027, 0, 1)
const cookie = createAngebotAccessCookie(token, "12345", now)

assert.ok(verifyAngebotAccessCookie(cookie, token, "12345", now))
assert.ok(!verifyAngebotAccessCookie(cookie, token, "12346", now))
assert.ok(!verifyAngebotAccessCookie(cookie, "9f5233d0-4092-4e1b-95f5-89618f9abd05", "12345", now))
assert.ok(!verifyAngebotAccessCookie(cookie, token, "12345", now + ANGEBOT_ACCESS_MAX_AGE * 1000))
assert.ok(!verifyAngebotAccessCookie("obsolete-cookie", token, "12345", now))
console.log("OK – PLZ-Freigabe ist an Auftrag, Postleitzahl und Ablauf gebunden")
