import "server-only"

import { acquireResourceLocks, getDb, withInteractiveTransaction, type SqlRow, type TxQuery } from "@/lib/db"
import { readBandBalances, readRentalAvailability } from "@/lib/actions/rental-stock-internal"
import { createBookingInternal, revalidateWarehouseBookings } from "@/lib/actions/bookings-internal"
import {
  computeAvailabilityStress,
  daysUntilEvent,
  LONG_LEAD_MONTHS,
  monthsUntilEvent,
  type AvailabilityStressLevel,
} from "@/lib/konfigurator/availability-stress"
import { resolveLagerKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import type { RentalWindow } from "@/lib/rental-stock"
import {
  isWristlinkProdukt,
  resolveGroupsForProduct,
  usesArmbandLager,
} from "@/lib/product-mapping"
import type { BookingStatus } from "@/lib/types"

export type AvailabilityRequest = {
  produkt: string
  modus: string
  menge: number
  von?: string
  bis?: string
  lieferzeit?: string
  missing_fields?: string[]
  [key: string]: unknown
}

export type AvailabilityResponse = AvailabilityRequest & {
  bestand: number | null
  belegt: number | null
  frei: number | null
  verfuegbar: boolean
  fehlt: number
  hinweis?: string
  standDatum: string
  monthsUntilEvent: number | null
  langfristig: boolean
  pendingInquiries: number
  stressLevel: AvailabilityStressLevel
  stressScore: number
  stressLabel: string
}

export type N8nBookingRequest = {
  produkt: string
  modus: string
  menge: number
  von: string
  bis?: string
  kanalanzahl?: number
  kunde_name?: string
  kunde_email?: string
  leadId?: number
  event?: string
  status?: BookingStatus
}

function parseDate(value: string): Date {
  return new Date(`${value.slice(0, 10)}T00:00:00`)
}

type BandCapacity = { groupId: number | null; batchId: number | null; verfuegbar: number }

export function allocateAvailableBands(rows: BandCapacity[], quantity: number) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null
  let remaining = quantity
  const items: { groupId: number; batchId: number; anzahl: number }[] = []
  const candidates = rows
    .filter((row): row is BandCapacity & { groupId: number; batchId: number } =>
      row.groupId != null && row.batchId != null && row.verfuegbar > 0)
    .sort((a, b) => b.verfuegbar - a.verfuegbar || a.groupId - b.groupId || a.batchId - b.batchId)

  for (const { groupId, batchId, verfuegbar } of candidates) {
    if (remaining === 0) break
    const anzahl = Math.min(remaining, verfuegbar)
    items.push({ groupId, batchId, anzahl })
    remaining -= anzahl
  }
  return remaining === 0 ? items : null
}

async function readProductAvailability(
  groupIds: number[],
  modus: string,
  ausgabedatum: Date,
  rueckgabedatum: Date,
  excludeBookingId?: number,
): Promise<BandAvailabilityRows> {
  return modus === "kauf" ? readBandBalances(groupIds, { excludeBookingId }) :
    readRentalAvailability({ groupIds }, ausgabedatum, rueckgabedatum, { excludeBookingId })
}

type BandAvailabilityRows = Array<Pick<Awaited<ReturnType<typeof readRentalAvailability>>[number],
  "groupId" | "batchId" | "gesamtsumme" | "inVermietung" | "verfuegbar">>

function sumBandAvailability(rows: BandAvailabilityRows) {
  const allocatable = rows.filter(({ groupId, batchId }) => groupId != null && batchId != null)
  return allocatable.reduce((pool, row) => ({
    bestand: pool.bestand + row.gesamtsumme,
    belegt: pool.belegt + row.inVermietung,
    frei: pool.frei + row.verfuegbar,
  }), { bestand: 0, belegt: 0, frei: 0 })
}

export async function countPendingInquiries(produkt: string, von?: string): Promise<number> {
  const sql = getDb()
  if (von) {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM quote_requests
      WHERE status IN ('submitted', 'payment_pending', 'approved')
        AND config_json->>'produkt' = ${produkt}
        AND archived_at IS NULL
        AND LEFT(config_json->>'von', 10)
          BETWEEN TO_CHAR(${von.slice(0, 10)}::date - INTERVAL '45 days', 'YYYY-MM-DD')
              AND TO_CHAR(${von.slice(0, 10)}::date + INTERVAL '45 days', 'YYYY-MM-DD')
    `
    return Number(rows[0]?.cnt ?? 0)
  }

  const rows = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM quote_requests
    WHERE status IN ('submitted', 'payment_pending', 'approved')
      AND config_json->>'produkt' = ${produkt}
  `
  return Number(rows[0]?.cnt ?? 0)
}

function finalizeAvailability(
  input: AvailabilityRequest,
  pool: { bestand: number; belegt: number; frei: number },
  opts: {
    von?: string
    bis?: string
    hinweis?: string
    pendingInquiries: number
  },
): AvailabilityResponse {
  const menge = Number(input.menge)
  const months = opts.von ? monthsUntilEvent(opts.von) : null
  const days = opts.von ? daysUntilEvent(opts.von) : null
  const langfristig = months !== null && months >= LONG_LEAD_MONTHS
  const poolVerfuegbar = pool.frei >= menge
  const verfuegbar = langfristig || poolVerfuegbar
  const stress = computeAvailabilityStress({
    verfuegbar,
    frei: pool.frei,
    menge,
    bestand: pool.bestand,
    belegt: pool.belegt,
    pendingInquiries: opts.pendingInquiries,
    monthsUntilEvent: months,
    daysUntilEvent: days,
    langfristig,
  })

  let hinweis = opts.hinweis
  if (langfristig && !poolVerfuegbar) {
    hinweis =
      "Aktuell knapp auf Lager – mit über 4 Monaten Vorlauf voraussichtlich realisierbar."
  }

  return {
    ...input,
    von: opts.von,
    bis: opts.bis,
    bestand: pool.bestand,
    belegt: pool.belegt,
    frei: pool.frei,
    verfuegbar,
    fehlt: verfuegbar ? 0 : Math.max(0, menge - pool.frei),
    hinweis,
    standDatum: new Date().toISOString(),
    monthsUntilEvent: months,
    langfristig,
    pendingInquiries: opts.pendingInquiries,
    ...stress,
  }
}

export async function checkProductAvailability(
  input: AvailabilityRequest,
  { excludeBookingId, snapshot }: {
    excludeBookingId?: number
    snapshot?: { groupIds: number[]; pendingInquiries: number; balances: BandAvailabilityRows }
  } = {},
): Promise<AvailabilityResponse> {
  const modus = String(input.modus || "").toLowerCase()
  const menge = Number(input.menge)
  const von = input.von || (input.datum_von as string | undefined)
  const bis = input.bis || (input.datum_bis as string | undefined) || von

  if (!von || !bis || !Number.isFinite(parseDate(von).getTime()) || !Number.isFinite(parseDate(bis).getTime()) || parseDate(bis) < parseDate(von)) {
    return {
      ...input,
      bestand: 0,
      belegt: 0,
      frei: 0,
      verfuegbar: false,
      fehlt: menge,
      hinweis: "Kein gültiger Eventzeitraum angegeben",
      standDatum: new Date().toISOString(),
      monthsUntilEvent: null,
      langfristig: false,
      pendingInquiries: 0,
      stressLevel: "red",
      stressScore: 85,
      stressLabel: "Angespannt",
    }
  }

  const produkt = String(input.produkt || "").toLowerCase()
  if (!isWristlinkProdukt(produkt)) {
    return {
      ...input,
      von,
      bis,
      bestand: 0,
      belegt: 0,
      frei: 0,
      verfuegbar: false,
      fehlt: menge,
      hinweis: `Unbekanntes Produkt: ${input.produkt}`,
      standDatum: new Date().toISOString(),
      monthsUntilEvent: monthsUntilEvent(von),
      langfristig: false,
      pendingInquiries: 0,
      stressLevel: "red",
      stressScore: 85,
      stressLabel: "Angespannt",
    }
  }

  const kanalanzahl = resolveLagerKanalanzahl(produkt, input.kanalanzahl)

  const groupIds = snapshot?.groupIds ?? (await resolveGroupsForProduct(produkt, kanalanzahl)).map(({ id }) => id)
  if (groupIds.length === 0) {
    return {
      ...input,
      von,
      bis,
      bestand: 0,
      belegt: 0,
      frei: 0,
      verfuegbar: false,
      fehlt: menge,
      hinweis:
        usesArmbandLager(produkt) && kanalanzahl
          ? `Keine Leuchtgruppen mit ${kanalanzahl} CH für '${produkt}' gefunden`
          : `Keine Gruppen für Produkt '${produkt}' gefunden`,
      standDatum: new Date().toISOString(),
      monthsUntilEvent: monthsUntilEvent(von),
      langfristig: monthsUntilEvent(von) >= LONG_LEAD_MONTHS,
      pendingInquiries: 0,
      stressLevel: "red",
      stressScore: 85,
      stressLabel: "Angespannt",
    }
  }

  const [pendingInquiries, balances] = snapshot
    ? [snapshot.pendingInquiries, snapshot.balances]
    : await Promise.all([
      countPendingInquiries(produkt, von),
      readProductAvailability(groupIds, modus, parseDate(von), parseDate(bis), excludeBookingId),
    ])
  const pool = sumBandAvailability(balances)

  const modusLabel = modus === "kauf" ? "Kauf" : "Miete"
  const poolName =
    produkt === "textilband"
      ? "LED-Textilarmband-Lager"
      : produkt === "armband"
        ? "LED-Armband-Lager (Nylon)"
        : produkt
  return finalizeAvailability(input, pool, {
    von,
    bis,
    pendingInquiries,
    hinweis:
      modus === "kauf"
        ? `${modusLabel}: Verfügbarkeit im ${poolName} für Lieferung zum Eventtermin`
        : `Geprüft gegen ${poolName} (nicht mit anderen Produkten verrechnet)`,
  })
}

export async function resolveBookingCustomer(
  query: TxQuery,
  identity: { leadId?: number; email?: string; name?: string },
): Promise<number | undefined> {
  const email = identity.email?.trim().toLowerCase()
  if (email) await acquireResourceLocks(query, [`customer-email:${email}`])
  if (identity.leadId) {
    // Andere Aufträge dürfen dieselbe Lead-Zeile gleichzeitig per Fremdschlüssel referenzieren.
    const [lead] = await query("SELECT customer_id FROM leads WHERE id = $1 FOR NO KEY UPDATE", [identity.leadId])
    if (lead?.customer_id != null) return Number(lead.customer_id)
  }
  if (!email) return undefined

  const [existing] = await query("SELECT id FROM customers WHERE LOWER(TRIM(email)) = $1 ORDER BY id LIMIT 1", [email])
  const [customer] = existing ? [existing] : await query(
    "INSERT INTO customers (name, email) VALUES ($1, $2) RETURNING id",
    [identity.name?.trim() || email, email],
  )
  const customerId = Number(customer.id)
  if (identity.leadId) {
    await query("UPDATE leads SET customer_id = $1 WHERE id = $2", [customerId, identity.leadId])
  }
  return customerId
}

export async function createN8nBooking(
  input: N8nBookingRequest,
  transactionQuery?: TxQuery,
  minimumWindow?: RentalWindow,
): Promise<{ success: true; data: SqlRow } | { success: false; error: string }> {
  if (String(input.modus || "").trim().toLowerCase() !== "miete") {
    return { success: false, error: "Buchungs-API unterstützt nur modus=miete" }
  }
  const produkt = String(input.produkt || "").trim().toLowerCase()
  if (!isWristlinkProdukt(produkt)) {
    return { success: false, error: `Unbekanntes Produkt: ${input.produkt}` }
  }
  const menge = Number(input.menge)
  if (!Number.isSafeInteger(menge) || menge <= 0) {
    return { success: false, error: "Ungültige Menge" }
  }
  const ausgabe = parseDate(input.von)
  const rueckgabe = parseDate(input.bis || input.von)
  if (!Number.isFinite(ausgabe.getTime()) || !Number.isFinite(rueckgabe.getTime()) || rueckgabe < ausgabe) {
    return { success: false, error: "Bitte einen gültigen Mietzeitraum angeben." }
  }

  const kanalanzahl = resolveLagerKanalanzahl(produkt, input.kanalanzahl)
  const groups = await resolveGroupsForProduct(produkt, kanalanzahl)
  const groupIds = groups.map(({ id }) => id)
  const write = async (query: TxQuery) => {
    const read = () => readRentalAvailability({ groupIds }, ausgabe, rueckgabe, { query, minimumWindow })
    const candidates = await read()
    await acquireResourceLocks(query, candidates.flatMap(({ groupId, batchId }) =>
      groupId == null || batchId == null ? [] : [`band:${groupId}:${batchId}`]))
    const locked = new Set(candidates.map(({ groupId, batchId }) => `${groupId}:${batchId}`))
    const rows = (await read()).filter(({ groupId, batchId }) => locked.has(`${groupId}:${batchId}`))
    const items = allocateAvailableBands(rows, menge)
    if (!items) {
      const frei = rows.reduce((total, row) => total + (row.batchId == null ? 0 : row.verfuegbar), 0)
      return { success: false, error: `Nicht genügend verfügbar. Frei: ${frei}, angefordert: ${menge}` } as const
    }
    const customerId = await resolveBookingCustomer(query, {
      leadId: input.leadId, email: input.kunde_email, name: input.kunde_name,
    })
    return createBookingInternal({
      bookingType: "MIETE_AUSGABE",
      status: input.status || "BESTAETIGT",
      customerId,
      customerName: input.kunde_name,
      datumAusgabe: ausgabe,
      datumRueckgabeGeplant: rueckgabe,
      bemerkung: input.event ? `n8n: ${input.event}` : "n8n: automatische Reservierung",
      items,
    }, query, minimumWindow)
  }

  if (transactionQuery) return write(transactionQuery)
  try {
    const result = await withInteractiveTransaction(write)
    if (result.success) revalidateWarehouseBookings()
    return result
  } catch {
    return { success: false, error: "Mietbuchung konnte nicht angelegt werden." }
  }
}
