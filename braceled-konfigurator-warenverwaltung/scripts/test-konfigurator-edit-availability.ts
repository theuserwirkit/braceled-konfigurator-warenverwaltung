import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import type { SqlRow, TxQuery } from "../lib/db"
import { checkStationAvailability } from "../lib/konfigurator/station-availability"
import { publicQuoteConfigSchema } from "../lib/api-schemas"
import { mergeCustomerEditConfig } from "../lib/konfigurator/quote-customer-edit"
import type { QuoteConfig } from "../lib/konfigurator/types"

type Device = { id: number; eligible: boolean; quantity: number }
type Rental = { baseId: number; bookingId: number }

function stationFixture(devices: Device[], occupied: Rental[] = []) {
  const calls: Array<{ sql: string; args: unknown[] }> = []
  const query: TxQuery = async (sql, args = []): Promise<SqlRow[]> => {
    calls.push({ sql, args })
    const ids = args[0] as number[] | undefined
    if (sql.includes("AS eligible")) return devices.map((device) => ({ ...device, kanalanzahl: 40 }))
    if (sql.includes("FROM system_settings")) return []
    if (sql.includes("AS received")) return devices.filter((device) => ids?.includes(device.id)).map((device) => ({
      base_id: device.id, received: device.quantity,
    }))
    if (sql.includes("SELECT id AS base_id")) return (ids ?? []).map((id) => ({ base_id: id }))
    if (sql.includes("AS item_id")) return occupied.filter(({ baseId }) => ids?.includes(baseId)).map(({ baseId, bookingId }) => ({
      base_id: baseId, item_id: baseId, booking_id: bookingId, status: "ANFRAGE", quantity: 1,
      departure: "2040-06-02T00:00:00Z", planned_return: "2040-06-03T00:00:00Z",
    }))
    if (sql.includes("AS return_booking_id")) return []
    throw new Error("Unbekannte Testabfrage")
  }
  return { query, calls }
}

async function main() {
  const config = {
    station: "pro", stationModus: "kauf", produkt: "armband", kanalanzahl: 40,
    repeaterBasisstation: true, von: "2040-06-02", bis: "2040-06-03",
  }
  const fixture = stationFixture([
    { id: 1, eligible: true, quantity: 3 },
    { id: 2, eligible: true, quantity: 1 },
    { id: 3, eligible: true, quantity: 1 },
    { id: 4, eligible: false, quantity: 1 },
    { id: 5, eligible: false, quantity: 1 },
  ], [{ baseId: 2, bookingId: 42 }, { baseId: 3, bookingId: 43 }])

  const blocked = await checkStationAvailability(config, { query: fixture.query })
  assert.equal(blocked.frei, 1, "Ein Seriengerät zählt auch bei alter Menge 3 nur einmal")
  assert.equal(blocked.verfuegbar, false, "PRO mit Repeater braucht zwei freie Geräte")
  assert.equal(blocked.fehlt, 1)
  assert.equal(blocked.bestand, 3, "Geräte ohne eindeutige Seriennummer sind unbrauchbar")

  const ownReservation = await checkStationAvailability(config, { query: fixture.query, excludeBookingId: 42 })
  assert.equal(ownReservation.verfuegbar, true)
  assert.equal(ownReservation.frei, 2, "Die eigene Mietbasis wird frei gerechnet, die fremde bleibt reserviert")
  assert.equal(ownReservation.stressLevel, "yellow", "Genau die benötigte Stückzahl ist knapp")
  const candidateQuery = fixture.calls.find(({ sql }) => sql.includes("AS eligible"))
  assert.deepEqual(candidateQuery?.args, ["pro", [40]])
  assert.match(candidateQuery?.sql ?? "", /b\.kanalanzahl = ANY\(\$2::int\[\]\)/)
  assert.match(candidateQuery?.sql ?? "", /LOWER\(BTRIM\(other\.seriennummer\)\)/)
  assert.equal((await checkStationAvailability({ ...config, von: undefined }, { query: fixture.query })).verfuegbar, false,
    "PRO bleibt auch mit älterer stationModus=kauf eine Mietstation")

  const legacy = stationFixture([])
  const manual = await checkStationAvailability({ station: "eco", stationModus: "kauf" }, { query: legacy.query })
  assert.equal(manual.stressLabel, "Controller manuell prüfen")
  assert.equal(manual.bestand, null)
  assert.equal(manual.verfuegbar, false)

  const textile = stationFixture([{ id: 9, eligible: true, quantity: 1 }])
  await checkStationAvailability({ station: "eco", modus: "kauf", produkt: "textilband", kanalanzahl: 80 }, { query: textile.query, excludeBookingId: 42 })
  assert.deepEqual(textile.calls[0].args, ["eco", [40]], "Textilband bleibt beim 40-Kanal-Stamm")
  assert.deepEqual(textile.calls.find(({ sql }) => sql.includes("AS received"))?.args, [[9], 42, 42],
    "Der Kaufvergleich rechnet auch bei der eigenen Verkaufsbuchung nur diese Positionen heraus")

  const standard: QuoteConfig = {
    produkt: "textilband", modus: "kauf", menge: 100, gruppen: 2, gruppenGroessen: [50, 50],
    druck: false, station: "pro", stationModus: "miete", lieferzeit: "standard", land: "DE",
  }
  const approved: QuoteConfig = { ...standard, staffFineGroups: true, gruppen: 3, gruppenGroessen: [30, 30, 40] }
  assert.equal(publicQuoteConfigSchema.parse(approved).staffFineGroups, undefined)
  assert.equal(mergeCustomerEditConfig(standard, approved).staffFineGroups, undefined)
  const edited = mergeCustomerEditConfig(approved, { ...standard, menge: 200, druckTextilband: true })
  assert.equal(edited.staffFineGroups, true)
  assert.equal(edited.menge, 100)
  assert.equal(edited.gruppen, 3)
  assert.deepEqual(edited.gruppenGroessen, [30, 30, 40])
  assert.equal(edited.druckTextilband, true)

  // Route wiring checks: the comparison key comes from the same authorized
  // quote for every edit preview and for the availability saved with a version.
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
  const session = source("../app/api/konfigurator/session/route.ts")
  assert.match(session, /const access = await getCustomerEditAccess\(editToken\)[\s\S]*excludeBookingId = access\.quote\.booking_id/)
  assert.match(session, /checkProductAvailability\(\{[\s\S]*?\}, stockContext\)/)
  assert.match(session, /checkStationAvailability\(config, stockContext\)/)
  assert.match(session, /checkGroupProgrammingAvailability\(\{[\s\S]*?\}, stockContext\)/)
  assert.doesNotMatch(session.split("const sessionBodySchema")[1].split("export async")[0], /booking_id|excludeBookingId/)
  const access = source("../lib/konfigurator/customer-edit-access.ts")
  assert.match(access, /CASE WHEN b\.status = 'ANFRAGE' THEN b\.id END AS booking_id/)
  assert.match(access, /if \(booking_confirmed\) \{\s*return \{ status: 409,/)
  const update = source("../app/api/konfigurator/update/[token]/route.ts")
  assert.match(update, /getCustomerEditAccess\(token\)[\s\S]*checkProductAvailability\(\{[\s\S]*?excludeBookingId: quote\.booking_id/)
  console.log("OK – Eigene Reservierung in der Bearbeitung, PRO-Repeater, eindeutige Seriennummern und Versionsampel")
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
