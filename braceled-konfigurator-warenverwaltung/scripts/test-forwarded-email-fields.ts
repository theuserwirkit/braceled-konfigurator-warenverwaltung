import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { recoverForwardedEmailFields } from "../lib/konfigurator/forwarded-email-fields"

const normalize = readFileSync(new URL("../../uebergabe/normalize-forwarded-email.js", import.meta.url), "utf8")
const settings = { mailbox: "inbox@example.test", forwarders: ["team@example.test"], forwarderDomains: [] }
const text = [
  "100 led bänder", "kaufen", "Bedruckt", "DMX Basis", "20.01.27", "kunde+test@example.test",
  "", "Muster GmbH", "Mia Muster", "Teststraße 1", "61273 Wehrheim",
].join("\n")
const message = { from: "team@example.test", to: settings.mailbox, subject: "Anfrage", text }
const parse = (mail: typeof message) => runInNewContext(
  normalize + "\nparseForward(message, settings)",
  { require: () => ({ createHash }), message: mail, settings },
)

const compact = parse(message)
assert.equal(compact.email, null)
assert.equal(compact.body, text)
const recovered = recoverForwardedEmailFields({}, compact.email, compact.sourceText, [
  ...compact.review, "Die ursprüngliche Kundenadresse fehlt.", "Das gewünschte LED-Armband ist unklar.",
  "Kauf oder Miete klären.", "Stückzahl klären.",
])
assert.deepEqual(recovered.config, {
  produkt: "armband", menge: 100, modus: "kauf", druck: true, station: "pro", stationModus: "miete",
  von: "2027-01-20", bis: "2027-01-20", eventEndDerived: true, kontaktFirma: "Muster GmbH", kontaktName: "Mia Muster",
  kontaktStrasse: "Teststraße 1", kontaktPlz: "61273", kontaktOrt: "Wehrheim", kontaktLand: undefined,
})
assert.equal(recovered.suggestedEmail, "kunde+test@example.test")
assert.equal(recovered.reasons.length, 2)
assert.equal(recovered.reasons[0], compact.review[0])
assert.match(recovered.reasons[1], /Angebotsversand prüfen/)

const withOriginal = parse({
  ...message,
  subject: "WG: Anfrage",
  text: "Von: Kundin <original@example.test>\nBetreff: Anfrage\nDatum: 1. Dezember 2026\n\n" + text,
})
assert.equal(withOriginal.email, "original@example.test")
assert.equal(withOriginal.body, text)
assert.equal(recoverForwardedEmailFields({}, withOriginal.email, text, []).suggestedEmail, undefined)
assert.equal(parse({ ...message, from: "unknown@example.test" }), null)

const explicitRange = (bis: string) => recoverForwardedEmailFields({ von: "2027-01-20", bis }, withOriginal.email, text, []).config
assert.equal(explicitRange("2027-01-22").bis, "2027-01-22")
assert.equal(explicitRange("2027-01-22").eventEndDerived, undefined)
assert.equal(explicitRange("2027-01-19").bis, "2027-01-19")
assert.equal(explicitRange("2027-01-19").eventEndDerived, undefined)

const ambiguous = recoverForwardedEmailFields({}, null, text + "\nzweitadresse@example.test", [...compact.review])
assert.equal(ambiguous.suggestedEmail, undefined)
assert.equal(recoverForwardedEmailFields({ menge: 200, druck: false }, null, text, [...compact.review]).config.menge, 200)
assert.equal(recoverForwardedEmailFields({ druck: false }, null, text, [...compact.review]).config.druck, false)

console.log("OK – Stichpunkt-Mail ohne Originalkopf, Datenübernahme und Empfängerprüfung")
