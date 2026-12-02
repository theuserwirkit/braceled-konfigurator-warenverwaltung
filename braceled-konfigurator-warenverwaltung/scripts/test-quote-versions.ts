import { buildChangeSummary, mergeCustomerEditConfig } from "../lib/konfigurator/quote-customer-edit"
import { mapStressToAvailabilityLevel } from "../lib/konfigurator/quote-customer-edit"
import { createShowScene } from "../lib/konfigurator/show-design"
import { canCustomerEditQuote } from "../lib/konfigurator/quote-status"
import type { QuoteConfig } from "../lib/konfigurator/types"

const base: QuoteConfig = {
  produkt: "armband",
  modus: "miete",
  menge: 500,
  von: "2026-09-12",
  bis: "2026-09-14",
  druck: true,
  druckArt: "logo",
  logoId: "abc",
  lieferpaket: "regulaer",
  flexRueckgabe: false,
  gruppen: 0,
  station: "keine",
  stationModus: "miete",
  lieferzeit: "standard",
  land: "DE",
  kontaktName: "Max",
  kontaktPlz: "10115",
  techniker: false,
}

let failed = 0
function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error("FAIL:", msg)
    failed++
  } else {
    console.log("OK:", msg)
  }
}

const patched = { ...base, menge: 600, flexRueckgabe: true, von: "2099-01-01", kontaktName: "Hacker" }
const merged = mergeCustomerEditConfig(base, patched)
assert(merged.von === "2026-09-12", "von locked")
assert(merged.bis === "2026-09-14", "bis locked")
assert(merged.kontaktName === "Max", "kontakt locked")
assert(merged.menge === 600, "menge editable")
assert(merged.flexRueckgabe === true, "flex editable")

const previousNoVon = { ...base }
delete previousNoVon.von
const hacked = { ...previousNoVon, von: "2099-01-01" }
const mergedNoVon = mergeCustomerEditConfig(previousNoVon, hacked)
assert(mergedNoVon.von === undefined, "missing von on previous clears hacked incoming von")

const withGruppen: QuoteConfig = {
  ...base,
  station: "pro",
  gruppen: 2,
  gruppenGroessen: [250, 250],
}
const gruppenPatch = {
  ...withGruppen,
  gruppen: 4,
  gruppenGroessen: [100, 100, 150, 150],
  station: "eco" as const,
  menge: 600,
}
const mergedGruppen = mergeCustomerEditConfig(withGruppen, gruppenPatch)
assert(mergedGruppen.gruppen === 4, "gruppen editable")
assert(
  JSON.stringify(mergedGruppen.gruppenGroessen) === JSON.stringify([100, 100, 150, 150]),
  "gruppenGroessen editable",
)
assert(mergedGruppen.station === "pro", "station still locked")
assert(mergedGruppen.menge === 600, "menge still editable")

const summaryGruppen = buildChangeSummary(withGruppen, mergedGruppen)
assert(summaryGruppen.includes("Gruppen 2→4"), "summary mentions Gruppen count")

const onlySplit = mergeCustomerEditConfig(withGruppen, {
  ...withGruppen,
  gruppenGroessen: [200, 300],
})
const summarySplit = buildChangeSummary(withGruppen, onlySplit)
assert(summarySplit.includes("Gruppenaufteilung"), "summary mentions Verteilung")

const summary = buildChangeSummary(base, merged)
assert(summary.includes("Menge"), "summary mentions Menge")
assert(summary.includes("Flex"), "summary mentions Flex")

const show = {
  version: 1 as const,
  name: "Sommerlicht",
  scenes: [createShowScene("wave", 10)],
  placement: { size: 37, horizontal: 0, vertical: 0 },
}
const quoteWithShow: QuoteConfig = {
  ...base, station: "pro", menge: 500, gruppen: 10, kanalanzahl: 40, showDesign: show,
}
const eleven = mergeCustomerEditConfig(quoteWithShow, {
  ...quoteWithShow, menge: 550, gruppen: 11, showDesign: undefined,
})
assert(eleven.kanalanzahl === 80, "11 Gruppen wählen serverseitig verbindlich 80 CH")
assert(eleven.showDesign?.scenes[0].commands.length === 11, "Show aus früherer Version bleibt beim Merge erhalten")
const lockedChannel = mergeCustomerEditConfig(quoteWithShow, { ...quoteWithShow, kanalanzahl: 80 })
assert(lockedChannel.kanalanzahl === 40, "unter 11 Gruppen bestimmt bisheriger Auftrag die Kanalzahl")

const reordered = {
  scenes: show.scenes.map(({ commands, seconds, mode, name }) => ({ commands, seconds, mode, name })),
  name: show.name,
  placement: { vertical: 0, size: 37, horizontal: 0 },
  version: show.version,
}
assert(buildChangeSummary(quoteWithShow, { ...quoteWithShow, showDesign: reordered }) === "Konfiguration angepasst", "Schlüsselreihenfolge aus JSONB erzeugt keinen Showdiff")
assert(buildChangeSummary(quoteWithShow, { ...quoteWithShow, showDesign: {
  ...show, name: "Abendlicht", scenes: [createShowScene("rainbow", 10)],
  placement: { ...show.placement, size: 45 },
} }) === "Showname · Show-Szenen · Logo-Platzierung", "Versionsdiff benennt jede Änderung an der Show")

const editable = { status: "approved" as const, accepted_at: null, payment_received_at: null, archived_at: null }
assert(canCustomerEditQuote(editable), "Freigegebener offener Auftrag ist änderbar")
assert(!canCustomerEditQuote({ ...editable, accepted_at: "2027-01-01" }), "Annahme sperrt Kundenänderung")
assert(!canCustomerEditQuote({ ...editable, payment_received_at: "2027-01-01" }), "Erfasste Zahlung sperrt Kundenänderung")
assert(!canCustomerEditQuote({ ...editable, archived_at: "2027-01-01" }), "Archivierung sperrt Kundenänderung")
assert(!canCustomerEditQuote({ ...editable, status: "payment_pending" }), "Warten auf Zahlung sperrt Kundenänderung")

assert(mapStressToAvailabilityLevel("green") === "green", "map green")
assert(mapStressToAvailabilityLevel("yellow") === "yellow", "map yellow")
assert(mapStressToAvailabilityLevel("red") === "red", "map red")

if (failed) {
  console.error(`${failed} failed`)
  process.exit(1)
}
console.log("All passed")
