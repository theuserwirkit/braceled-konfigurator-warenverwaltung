import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { usesArmbandLager } from "@/lib/konfigurator/product-info"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
function src(rel: string) {
  return readFileSync(join(root, rel), "utf8")
}
function assert(c: unknown, m: string) {
  if (!c) throw new Error(m)
}

const submit = src("app/api/konfigurator/submit/route.ts")
const warenverwaltung = src("app/warenverwaltung/page.tsx")
const bookingSchema = src("lib/api-schemas.ts")

// Beide Lagerprodukte durchlaufen die gemeinsame serverseitige Kanalauflösung.
assert(usesArmbandLager("armband"), "Nylon-Armband muss über das Armbandlager laufen")
assert(usesArmbandLager("textilband"), "Textilband muss über das Armbandlager laufen")
assert(
  !submit.includes("kanalanzahlSchonGesetzt"),
  "submit/route.ts darf keinen kanalanzahlSchonGesetzt Trust-Pfad enthalten",
)
assert(
  /resolveKanalanzahlForConfig\s*\(/.test(submit),
  "submit/route.ts muss resolveKanalanzahlForConfig aufrufen",
)
assert(
  /usesArmbandLager\s*\(\s*rawConfig\.produkt\s*\)\s*\?\s*await\s+resolveKanalanzahlForConfig\s*\(\s*rawConfig\s*\)/.test(
    submit,
  ),
  "submit/route.ts muss die Kanalanzahl für Nylon und Textil serverseitig auflösen",
)
assert(
  /kanalanzahl\s*!=\s*null\s*\?\s*\{\s*\.\.\.rawConfig,\s*kanalanzahl\s*\}/.test(submit) &&
    /submitQuoteRequest\s*\(\s*config\s*,/.test(submit),
  "submit/route.ts muss die Anfrage mit der serverseitig aufgelösten Kanalanzahl speichern",
)

// Ops-Rollen: echte canEdit/canAdmin statt Hardcode
assert(
  /from\s+["']@\/lib\/auth["']/.test(warenverwaltung) &&
    /canEdit/.test(warenverwaltung) &&
    /canAdmin/.test(warenverwaltung),
  "warenverwaltung/page.tsx muss canEdit und canAdmin aus @/lib/auth importieren/nutzen",
)
assert(
  !/userCanEdit\s*=\s*true/.test(warenverwaltung),
  "warenverwaltung/page.tsx darf userCanEdit nicht hardcoden (= true)",
)
assert(
  !/userCanAdmin\s*=\s*true/.test(warenverwaltung),
  "warenverwaltung/page.tsx darf userCanAdmin nicht hardcoden (= true)",
)

// Booking-API: kanalanzahl im Schema (optional)
assert(
  /bookingRequestSchema\s*=\s*z\.object\(\{[\s\S]*?kanalanzahl[\s\S]*?\}\)/.test(bookingSchema),
  "bookingRequestSchema muss optionales kanalanzahl-Feld enthalten",
)

console.log("OK – submit/roles hardening contracts")
