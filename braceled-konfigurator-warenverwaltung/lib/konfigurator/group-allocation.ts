import type { AvailabilityStressLevel } from "@/lib/konfigurator/availability-stress"
import { getAvailabilityForGroupBatchesByDateRange } from "@/lib/actions/bookings"
import {
  isWristlinkProdukt,
  resolveGroupsForProduct,
  type WristlinkProdukt,
} from "@/lib/product-mapping"
import {
  MAX_PHYSICAL_GROUPS,
  normalizeKanalanzahl,
} from "@/lib/konfigurator/kanalanzahl"

import {
  allocateGroupProgramming,
  type GroupProgrammingAvailability,
  type InventoryGroupPool,
} from "@/lib/konfigurator/group-programming"

export { allocateGroupProgramming } from "@/lib/konfigurator/group-programming"
export type { GroupProgrammingAvailability, GroupSlotAssignment, InventoryGroupPool } from "@/lib/konfigurator/group-programming"

function parseDate(value: string): Date {
  return new Date(`${value.slice(0, 10)}T00:00:00`)
}

export async function getInventoryGroupPools(
  von: string,
  bis: string,
  kanalanzahl?: number,
  produkt: WristlinkProdukt = "armband",
): Promise<InventoryGroupPool[]> {
  const ch = kanalanzahl != null ? normalizeKanalanzahl(kanalanzahl) : 40
  const groups = await resolveGroupsForProduct(produkt, ch)
  const ausgabe = parseDate(von)
  const rueckgabe = parseDate(bis)
  const stats = await getAvailabilityForGroupBatchesByDateRange(
    groups.map((group) => group.id),
    ausgabe,
    rueckgabe,
  )
  const freiByGroup = new Map<number, number>()
  for (const row of stats) {
    freiByGroup.set(row.groupId, (freiByGroup.get(row.groupId) || 0) + row.verfuegbar)
  }
  const pools: InventoryGroupPool[] = []

  for (const group of groups) {
    const frei = freiByGroup.get(group.id) || 0
    if (frei <= 0) continue
    pools.push({
      groupId: group.id,
      name: group.name,
      kanalanzahl: group.kanalanzahl,
      frei,
    })
  }

  return pools.sort((a, b) => b.frei - a.frei)
}

export async function checkGroupProgrammingAvailability(input: {
  von: string
  bis?: string
  gruppenGroessen: number[]
  kanalanzahl?: number
  produkt?: string
}): Promise<GroupProgrammingAvailability> {
  const bis = input.bis || input.von
  const sizes = input.gruppenGroessen
  const kanalanzahl = normalizeKanalanzahl(input.kanalanzahl)
  const produkt: WristlinkProdukt =
    input.produkt && isWristlinkProdukt(input.produkt) ? input.produkt : "armband"

  if (sizes.length === 0 || sizes.every((n) => n <= 0)) {
    return {
      verfuegbar: true,
      slots: [],
      fehlendeSlots: [],
      inventory: [],
      physischeGruppen: 0,
      maxPhysischeGruppen: MAX_PHYSICAL_GROUPS,
    }
  }

  const inventory = await getInventoryGroupPools(input.von, bis, kanalanzahl, produkt)
  return allocateGroupProgramming(sizes, inventory)
}

export function computeStationStress(input: {
  verfuegbar: boolean
  frei: number | null
  bestand: number | null
  belegt: number | null
}): { stressLevel: AvailabilityStressLevel; stressScore: number; stressLabel: string } {
  if (!input.verfuegbar) {
    return { stressLevel: "red", stressScore: 82, stressLabel: "Controller nicht verfügbar" }
  }
  const free = input.frei ?? 1
  const stock = input.bestand ?? free
  const occupancy = stock > 0 && input.belegt != null ? input.belegt / stock : 0
  if (free <= 1 || occupancy >= 0.75) {
    return { stressLevel: "yellow", stressScore: 52, stressLabel: "Controller knapp" }
  }
  return { stressLevel: "green", stressScore: 18, stressLabel: "Controller verfügbar" }
}
