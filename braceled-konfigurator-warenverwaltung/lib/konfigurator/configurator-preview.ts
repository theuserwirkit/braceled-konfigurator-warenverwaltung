import "server-only"

import { checkProductAvailability, countPendingInquiries, type AvailabilityResponse } from "@/lib/actions/n8n-api"
import { readRentalAvailabilitySnapshot, STOCK_FOREVER } from "@/lib/actions/rental-stock-internal"
import { isWristlinkProdukt, resolveGroupsForProduct } from "@/lib/product-mapping"
import { rechnePreis } from "@/lib/pricing/preis-engine"
import { checkGroupProgrammingAvailability } from "./group-allocation"
import { normalizeGruppenGroessen } from "./gruppen-config"
import { normalizeKanalanzahl, resolveLagerKanalanzahl } from "./kanalanzahl"
import { getMandatoryKanalanzahl } from "./leuchtgruppen"
import { getFlexRentalWindow } from "./logistics-timeline"
import { checkStationAvailability, getEligibleStationBasesByChannel } from "./station-availability"
import type { QuoteConfig } from "./types"
import { requiredStationCount, warehouseStationMode } from "./warehouse-material"

export function publicProductAvailability({ bestand: _total, belegt: _booked, frei: _free, fehlt: _missing, ...availability }: AvailabilityResponse) {
  return availability
}

export async function getConfiguratorPreview(
  config: QuoteConfig,
  { edit, includeStock, excludeBookingId }: { edit: boolean; includeStock: boolean; excludeBookingId?: number },
) {
  const product = (config.produkt || "").toLowerCase()
  const mandatoryChannel = product === "armband" ? getMandatoryKanalanzahl(config.gruppen) : null
  const requestedChannel = resolveLagerKanalanzahl(product, mandatoryChannel ?? config.kanalanzahl)
  if (!includeStock) {
    return {
      price: rechnePreis(config),
      availability: null, stationAvailability: null, groupAvailability: null, kanalanzahl: requestedChannel,
    }
  }

  const start = new Date(`${config.von?.slice(0, 10) ?? ""}T00:00:00`)
  const end = new Date(`${(config.bis || config.von)?.slice(0, 10) ?? ""}T00:00:00`)
  const validWindow = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end >= start
  const station = (config.station || "keine").trim().toLowerCase()
  const needsStation = requiredStationCount({ station, repeaterBasisstation: config.repeaterBasisstation }) > 0
  const loadStation = needsStation && (validWindow || warehouseStationMode(config) === "kauf")
  const needsGroups = Boolean(config.von) && config.gruppen > 0 && station === "pro"
  const permanent = config.modus.toLowerCase() === "kauf"
  const minimumWindow = getFlexRentalWindow(config)
  const chooseChannel = !edit && product === "armband" && validWindow && mandatoryChannel == null
  const initialChannel = mandatoryChannel ?? requestedChannel ?? normalizeKanalanzahl(config.kanalanzahl)
  const channels = chooseChannel ? [40, 80] : [initialChannel]

  const [groups, catalogs, pendingInquiries] = await Promise.all([
    validWindow && isWristlinkProdukt(product)
      ? resolveGroupsForProduct(product, chooseChannel ? undefined : requestedChannel ?? undefined) : [],
    loadStation ? getEligibleStationBasesByChannel(station, channels) : new Map(),
    validWindow && isWristlinkProdukt(product) ? countPendingInquiries(product, config.von) : 0,
  ])
  const snapshot = await readRentalAvailabilitySnapshot({
    groupIds: groups.map((group) => group.id),
    baseIds: Array.from(catalogs.values()).flatMap(({ baseIds }) => baseIds),
  }, { excludeBookingId })

  async function checkChannel(channel: number) {
    const kanalanzahl = resolveLagerKanalanzahl(product, channel)
    const bandGroups = kanalanzahl == null ? groups : groups.filter((group) => Number(group.kanalanzahl) === kanalanzahl)
    const groupIds = bandGroups.map((group) => group.id)
    const from = permanent ? new Date() : start
    const to = permanent ? STOCK_FOREVER : end
    const bandBalances = validWindow ? snapshot.balances({ groupIds }, from, to, { permanent, minimumWindow }) : []

    const [availability, stationAvailability, groupAvailability] = await Promise.all([
      config.von ? checkProductAvailability({
        produkt: config.produkt, modus: config.modus, menge: config.menge, von: config.von, bis: config.bis, kanalanzahl,
      }, { snapshot: { groupIds, pendingInquiries, balances: bandBalances } }) : null,
      needsStation ? checkStationAvailability({ ...config, kanalanzahl: channel }, {
        snapshot: {
          catalog: catalogs.get(channel) ?? { baseIds: [], catalogued: false },
          balances: (baseIds, from, to, permanent) => snapshot.balances({ baseIds }, from, to, { permanent, minimumWindow }),
        },
      }) : null,
      needsGroups ? checkGroupProgrammingAvailability({
        von: config.von!, bis: config.bis, produkt: config.produkt, modus: config.modus, kanalanzahl: channel,
        gruppenGroessen: normalizeGruppenGroessen(config).slice(0, config.gruppen),
      }, {
        snapshot: {
          groups: bandGroups.filter((group) => Number(group.kanalanzahl) === channel)
            .map(({ id, name, kanalanzahl }) => ({ groupId: id, name, kanalanzahl })),
          balances: bandBalances,
        },
      }) : null,
    ])
    return { availability, stationAvailability, groupAvailability, kanalanzahl }
  }

  let stock = await checkChannel(channels[0])
  const available = ({ availability, stationAvailability, groupAvailability }: typeof stock) =>
    availability?.verfuegbar && stationAvailability?.verfuegbar !== false && groupAvailability?.verfuegbar !== false
  if (chooseChannel && !available(stock)) {
    const fallback = await checkChannel(80)
    if (available(fallback)) stock = fallback
  }
  return {
    ...stock,
    availability: stock.availability ? publicProductAvailability(stock.availability) : null,
    price: rechnePreis(config),
  }
}
