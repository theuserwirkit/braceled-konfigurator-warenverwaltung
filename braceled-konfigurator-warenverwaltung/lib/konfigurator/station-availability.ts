import { getDb, type TxQuery } from "@/lib/db"
import { readRentalAvailability, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"
import { computeStationStress } from "@/lib/konfigurator/group-allocation"
import type { AvailabilityStressLevel } from "@/lib/konfigurator/availability-stress"
import { isBaseStationTyp, type BaseStationTyp } from "@/lib/konfigurator/station-types"
import { normalizeKanalanzahl } from "@/lib/konfigurator/kanalanzahl"
import { requiredStationCount, warehouseStationMode } from "@/lib/konfigurator/warehouse-material"

export type StationAvailability = {
  verfuegbar: boolean
  frei: number | null
  bestand: number | null
  belegt: number | null
  fehlt: number
  hinweis?: string
  stressLevel: AvailabilityStressLevel
  stressScore: number
  stressLabel: string
}

function parseDate(value: string): Date {
  return new Date(`${value.slice(0, 10)}T00:00:00`)
}

export async function getEligibleStationBasesByChannel(station: string, channels: readonly number[], query?: TxQuery) {
  const type = station.trim().toLowerCase()
  if (!isBaseStationTyp(type) || type === "keine") return new Map<number, StationCatalog>()
  const bases = await (query ?? getDb().query)(`
    SELECT b.id, b.kanalanzahl, NULLIF(BTRIM(b.seriennummer), '') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM bases other WHERE other.id <> b.id
        AND LOWER(BTRIM(other.seriennummer)) = LOWER(BTRIM(b.seriennummer))
    ) AS eligible
    FROM bases b WHERE LOWER(b.station_typ) = $1 AND b.kanalanzahl = ANY($2::int[])
    ORDER BY b.id
  `, [type, channels])
  const catalogs = new Map<number, StationCatalog>()
  for (const base of bases) {
    const channel = Number(base.kanalanzahl)
    const entry = catalogs.get(channel) ?? { baseIds: [], catalogued: true }
    if (base.eligible === true) entry.baseIds.push(Number(base.id))
    catalogs.set(channel, entry)
  }
  return catalogs
}

type StationCatalog = { baseIds: number[]; catalogued: boolean }

export async function getEligibleStationBases(station: string, kanalanzahl: number, query?: TxQuery) {
  return (await getEligibleStationBasesByChannel(station, [kanalanzahl], query)).get(kanalanzahl)
    ?? { baseIds: [], catalogued: false }
}

export async function checkStationAvailability(input: {
  station: string
  stationModus?: string
  modus?: string
  produkt?: string
  kanalanzahl?: number
  repeaterBasisstation?: boolean
  von?: string
  bis?: string
}, { excludeBookingId, query, snapshot }: {
  excludeBookingId?: number
  query?: TxQuery
  snapshot?: {
    catalog: StationCatalog
    balances: (baseIds: number[], from: Date, to: Date, permanent: boolean) => Awaited<ReturnType<typeof readRentalAvailability>>
  }
} = {}): Promise<StationAvailability> {
  const station = (input.station || "keine").trim().toLowerCase()
  const benoetigt = requiredStationCount({ station, repeaterBasisstation: input.repeaterBasisstation })
  if (!benoetigt) {
    return {
      verfuegbar: true, frei: null, bestand: null, belegt: null, fehlt: 0,
      hinweis: "Keine Basis-Station gewählt",
      stressLevel: "green", stressScore: 18, stressLabel: "Keine Basis-Station benötigt",
    }
  }

  const mode = warehouseStationMode({ station, stationModus: input.stationModus ?? "", modus: input.modus ?? "miete" })
  const from = mode === "kauf" ? new Date() : parseDate(input.von ?? "")
  const to = mode === "kauf" ? STOCK_FOREVER : parseDate(input.bis || input.von || "")
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to < from) {
    const stats = { verfuegbar: false, frei: 0, bestand: 0, belegt: 0 }
    return {
      ...stats, fehlt: benoetigt, hinweis: "Für die Mietstation wird ein gültiger Eventzeitraum benötigt.",
      ...computeStationStress(stats),
    }
  }

  const kanalanzahl = input.produkt === "textilband" ? 40 : normalizeKanalanzahl(input.kanalanzahl)
  const { baseIds, catalogued } = snapshot?.catalog ?? await getEligibleStationBases(station, kanalanzahl, query)
  if (!catalogued && benoetigt === 1) {
    return {
      verfuegbar: false, frei: null, bestand: null, belegt: null, fehlt: benoetigt,
      hinweis: `Kein ${station.toUpperCase()}-Controller hinterlegt. Die Verfügbarkeit wird manuell geprüft.`,
      stressLevel: "yellow", stressScore: 52, stressLabel: "Controller manuell prüfen",
    }
  }

  const permanent = mode === "kauf"
  const balances = !baseIds.length ? [] : snapshot
    ? snapshot.balances(baseIds, from, to, permanent)
    : await readRentalAvailability({ baseIds }, from, to, { excludeBookingId, query, permanent })
  // A serial number represents one device even if a legacy stock receipt recorded a greater quantity.
  const bestand = balances.filter((row) => row.gesamtsumme > 0).length
  const frei = balances.filter((row) => row.verfuegbar > 0).length
  const belegt = bestand - frei
  const verfuegbar = frei >= benoetigt
  const stats = { verfuegbar, frei, bestand, belegt }
  return {
    ...stats,
    fehlt: Math.max(0, benoetigt - frei),
    hinweis: !verfuegbar && benoetigt === 2
      ? "Für PRO mit Repeater werden zwei verfügbare Basisstationen mit eindeutigen Seriennummern benötigt."
      : undefined,
    ...computeStationStress({ ...stats, benoetigt }),
  }
}

export type { BaseStationTyp }
