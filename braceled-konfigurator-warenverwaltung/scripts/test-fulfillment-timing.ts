import {
  compareFulfillmentUrgency,
  getAnlieferungDeadlineForPacking,
  getFulfillmentDueDate,
  getFulfillmentTiming,
  getVersandDeadlineForPacking,
} from "../lib/konfigurator/fulfillment-timing"
import { buildLogisticsTimeline } from "../lib/konfigurator/logistics-timeline"
import type { QuoteRequest } from "../lib/konfigurator/types"
import { addWorkdays } from "../lib/utils/date"

let failed = 0

function assert(name: string, condition: boolean) {
  if (!condition) {
    console.error(`FAIL: ${name}`)
    failed++
  } else {
    console.log(`OK: ${name}`)
  }
}

function makeQuote(partial: Partial<QuoteRequest>): QuoteRequest {
  return {
    id: 1,
    lead_id: 1,
    public_token: "t",
    config_json: {
      produkt: "armband",
      modus: "miete",
      menge: 100,
      druck: false,
      gruppen: 0,
      station: "keine",
      stationModus: "miete",
      lieferzeit: "standard",
      land: "DE",
      von: "2026-08-01",
      bis: "2026-08-03",
    },
    price_snapshot_json: {},
    status: "paid",
    source: "konfigurator",
    booking_id: 1,
    stripe_checkout_session_id: null,
    stripe_payment_link_url: null,
    rejection_reason: null,
    external_ref: null,
    notes: null,
    submitted_at: "2026-06-01",
    approved_at: "2026-06-02",
    paid_at: "2026-06-10",
    expires_at: null,
    cancelled_at: null,
    fulfillment_status: "angenommen",
    tracking_number: null,
    versand_dienstleister: null,
    payment_method: "bank_transfer",
    payment_note: null,
    return_booking_id: null,
    offer_pdf_filename: null,
    sevdesk_order_id: null,
    sevdesk_order_number: null,
    packing_docs_printed_at: null,
    archived_at: null,
    created_at: "2026-06-01",
    ...partial,
  }
}

const due = getFulfillmentDueDate(makeQuote({}))
assert(
  "Anlieferung 2 Werktage vor Event",
  due?.toISOString().slice(0, 10) === "2026-07-30",
)

const anlieferung = getAnlieferungDeadlineForPacking(makeQuote({}))
assert(
  "Pack-Anlieferung 2 Werktage vor Event",
  anlieferung?.toISOString().slice(0, 10) === "2026-07-30",
)

const versand = getVersandDeadlineForPacking(makeQuote({}))
assert(
  "Pack-Versand 2 Werktage vor Anlieferung",
  versand?.toISOString().slice(0, 10) === "2026-07-28",
)

const flexAnlieferung = getAnlieferungDeadlineForPacking(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      flexRueckgabe: true,
      lieferart: "flex",
    },
  }),
)
assert(
  "Pack-Flex-Anlieferung 5 Werktage vor Event",
  flexAnlieferung?.toISOString().slice(0, 10) === "2026-07-27",
)

const flexVersand = getVersandDeadlineForPacking(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      flexRueckgabe: true,
      lieferart: "flex",
    },
  }),
)
assert(
  "Pack-Flex-Versand 2 Werktage vor Flex-Anlieferung",
  flexVersand?.toISOString().slice(0, 10) === "2026-07-23",
)

const kurierAnlieferung = getAnlieferungDeadlineForPacking(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      lieferpaket: "eil",
      lieferzeit: "hyperexpress",
      lieferart: "overnight",
    },
  }),
)
assert(
  "Pack-Kurier-Anlieferung 1 Werktag vor Event",
  kurierAnlieferung?.toISOString().slice(0, 10) === "2026-07-31",
)

const kurierVersand = getVersandDeadlineForPacking(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      lieferpaket: "eil",
      lieferzeit: "hyperexpress",
      lieferart: "overnight",
    },
  }),
)
assert(
  "Pack-Kurier-Versand 1 Werktag vor Anlieferung",
  kurierVersand?.toISOString().slice(0, 10) === "2026-07-30",
)

const overdue = getFulfillmentTiming(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      von: "2026-07-10",
    },
    fulfillment_status: "vorbereitet",
  }),
  new Date("2026-07-09T10:00:00"),
)
assert("Überfällig erkannt", overdue.urgency === "overdue")
assert("Überfällig-Label", overdue.label.includes("Überfällig"))

const eil = getFulfillmentDueDate(
  makeQuote({
    config_json: {
      ...makeQuote({}).config_json,
      lieferpaket: "eil",
      lieferzeit: "hyperexpress",
    },
    paid_at: "2026-07-08",
  }),
)
assert("Eilauftrag mit Event: Admin-Fälligkeit 2 Tage nach Zahlung", eil?.toISOString().slice(0, 10) === "2026-07-10")

const baseConfig = makeQuote({}).config_json
const { von: _von, bis: _bis, ...configOhneEvent } = baseConfig
const eilOhneEvent = getFulfillmentDueDate(makeQuote({
  config_json: { ...configOhneEvent, lieferpaket: "eil" },
  paid_at: "2026-07-08",
}))
assert("Eilauftrag ohne Event: 2 Tage nach Zahlung", eilOhneEvent?.toISOString().slice(0, 10) === "2026-07-10")

for (const lieferpaket of ["regulaer", "express"] as const) {
  const config = { ...baseConfig, von: "2027-02-09", bis: "2027-02-09", lieferpaket }
  const quote = makeQuote({ config_json: config })
  const from = new Date("2026-12-03T12:00:00")
  const ankunft = buildLogisticsTimeline(config, from).find((step) => step.id === "ankunft")?.date
  assert(`${lieferpaket}: Dienstagsevent, Anlieferung Freitag in Kundenansicht, Packliste und Admin`,
    [ankunft, getAnlieferungDeadlineForPacking(quote), getFulfillmentDueDate(quote)]
      .every((date) => date?.toISOString().slice(0, 10) === "2027-02-05"),
  )
}

const flexConfig = { ...baseConfig, von: "2027-02-09", bis: "2027-02-09", flexRueckgabe: true }
const flexQuote = makeQuote({ config_json: flexConfig })
const flexAnkunft = buildLogisticsTimeline(flexConfig).find((step) => step.id === "ankunft")?.date
assert("Flex mit fünf Werktagen in Kundenansicht, Packliste und Admin",
  [flexAnkunft, getAnlieferungDeadlineForPacking(flexQuote), getFulfillmentDueDate(flexQuote)]
    .every((date) => date?.toISOString().slice(0, 10) === "2027-02-02"),
)

const beispielEvent = { ...baseConfig, von: "2027-01-15", bis: "2027-01-15" }
const beispiele = [
  { lieferpaket: "regulaer", flexRueckgabe: false, ankunft: "13.01.2027" },
  { lieferpaket: "express", flexRueckgabe: false, ankunft: "13.01.2027" },
  { lieferpaket: "regulaer", flexRueckgabe: true, ankunft: "08.01.2027" },
  { lieferpaket: "express", flexRueckgabe: true, ankunft: "08.01.2027" },
  { lieferpaket: "eil", flexRueckgabe: false, ankunft: "14.01.2027" },
] as const
for (const { lieferpaket, flexRueckgabe, ankunft } of beispiele) {
  const config = { ...beispielEvent, lieferpaket, flexRueckgabe }
  const plan = buildLogisticsTimeline(config)
  const plannedArrival = plan.find((step) => step.id === "ankunft")
  const packingArrival = getAnlieferungDeadlineForPacking(makeQuote({ config_json: config }))
  assert(`${lieferpaket}${flexRueckgabe ? " mit Flex" : ""}: Anlieferung ${ankunft} für Event am 15.01.2027`,
    plannedArrival?.dateLabel === ankunft && plannedArrival.date?.getTime() === packingArrival?.getTime(),
  )
}

const noVon = makeQuote({
  config_json: {
    ...configOhneEvent,
    lieferpaket: "regulaer",
    lieferzeit: "standard",
  },
  paid_at: "2026-06-10",
})
const expectedNoVon = addWorkdays(new Date("2026-06-10T12:00:00"), 24)
  .toISOString()
  .slice(0, 10)
const dueNoVon = getFulfillmentDueDate(noVon)
const anlieferungNoVon = getAnlieferungDeadlineForPacking(noVon)
assert(
  "Ohne Event: Anker + 24 WT (Due)",
  dueNoVon?.toISOString().slice(0, 10) === expectedNoVon,
)
assert(
  "Ohne Event: Anker + 24 WT (Anlieferung)",
  anlieferungNoVon?.toISOString().slice(0, 10) === expectedNoVon,
)

const sorted = [
  makeQuote({ id: 1, config_json: { ...makeQuote({}).config_json, von: "2026-09-01" } }),
  makeQuote({ id: 2, config_json: { ...makeQuote({}).config_json, von: "2026-07-15" } }),
].sort(compareFulfillmentUrgency)
assert("Dringender Auftrag zuerst", sorted[0]?.id === 2)

// Neon liefert timestamptz oft als Date-Objekt statt ISO-String
const neonDateQuote = makeQuote({
  config_json: {
    ...configOhneEvent,
    lieferpaket: "regulaer",
    lieferzeit: "standard",
  },
  paid_at: new Date("2026-06-10T15:30:00.000Z") as unknown as string,
  submitted_at: new Date("2026-06-01T09:00:00.000Z") as unknown as string,
})
let neonDateOk = false
try {
  const dueNeon = getFulfillmentDueDate(neonDateQuote)
  const timingNeon = getFulfillmentTiming(neonDateQuote, new Date("2026-06-15T10:00:00"))
  neonDateOk =
    dueNeon?.toISOString().slice(0, 10) === expectedNoVon &&
    timingNeon.urgency !== "unknown"
} catch {
  neonDateOk = false
}
assert("Neon-Date paid_at/submitted_at akzeptieren", neonDateOk)

if (failed > 0) {
  console.error(`\n${failed} Test(s) fehlgeschlagen`)
  process.exit(1)
}

console.log("\nAlle Fulfillment-Timing-Tests bestanden.")
