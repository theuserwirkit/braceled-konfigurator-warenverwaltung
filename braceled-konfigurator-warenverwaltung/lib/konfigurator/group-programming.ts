import { MAX_PHYSICAL_GROUPS } from "@/lib/konfigurator/kanalanzahl"

export type InventoryGroupPool = {
  groupId: number
  name: string
  kanalanzahl: number
  frei: number
}

export type GroupSlotAssignment = {
  slot: number
  benoetigt: number
  zuteilungen: Array<{ groupId: number; name: string; anzahl: number }>
}

export type GroupProgrammingAvailability = {
  verfuegbar: boolean
  slots: GroupSlotAssignment[]
  fehlendeSlots: number[]
  hinweis?: string
  inventory: InventoryGroupPool[]
  physischeGruppen: number
  maxPhysischeGruppen: number
}

function countDistinctGroups(slots: GroupSlotAssignment[]): number {
  const ids = new Set<number>()
  for (const slot of slots) {
    for (const z of slot.zuteilungen) ids.add(z.groupId)
  }
  return ids.size
}

/**
 * Ordnet pro Anfragegruppe (AG) Bänder aus physischen Lagergruppen (PG) zu.
 * Exklusiv: jede PG gehört höchstens einer AG.
 * Max. {@link MAX_PHYSICAL_GROUPS} physische Lagergruppen pro Anfragegruppe.
 */
export function allocateGroupProgramming(
  gruppenGroessen: number[],
  inventory: InventoryGroupPool[],
  maxPgsPerAg: number = MAX_PHYSICAL_GROUPS,
): GroupProgrammingAvailability {
  const empty: GroupProgrammingAvailability = {
    verfuegbar: false,
    slots: [],
    fehlendeSlots: gruppenGroessen.map((_, i) => i + 1),
    inventory,
    physischeGruppen: 0,
    maxPhysischeGruppen: maxPgsPerAg,
  }

  if (inventory.length === 0) {
    return { ...empty, hinweis: "Keine passenden Leuchtgruppen im Bestand." }
  }

  const remaining = inventory.map((g) => ({ ...g }))
  const slots: GroupSlotAssignment[] = gruppenGroessen.map((benoetigt, index) => ({
    slot: index + 1,
    benoetigt,
    zuteilungen: [],
  }))
  const fehlendeSlots: number[] = []

  const order = gruppenGroessen
    .map((benoetigt, index) => ({ benoetigt, index }))
    .sort((a, b) => b.benoetigt - a.benoetigt || a.index - b.index)

  for (const { index, benoetigt } of order) {
    if (benoetigt <= 0) continue

    let left = benoetigt
    const zuteilungen: GroupSlotAssignment["zuteilungen"] = []
    let pgsUsed = 0

    while (left > 0 && pgsUsed < maxPgsPerAg && remaining.length > 0) {
      remaining.sort((a, b) => b.frei - a.frei || a.groupId - b.groupId)
      const pool = remaining[0]
      if (pool.frei <= 0) {
        remaining.shift()
        continue
      }
      const take = Math.min(left, pool.frei)
      left -= take
      zuteilungen.push({ groupId: pool.groupId, name: pool.name, anzahl: take })
      remaining.shift()
      pgsUsed++
    }

    slots[index] = { slot: index + 1, benoetigt, zuteilungen }
    if (left > 0) fehlendeSlots.push(index + 1)
  }

  fehlendeSlots.sort((a, b) => a - b)
  const physischeGruppen = countDistinctGroups(slots)
  const verfuegbar = fehlendeSlots.length === 0

  if (verfuegbar) {
    return {
      verfuegbar: true,
      slots,
      fehlendeSlots: [],
      inventory,
      physischeGruppen,
      maxPhysischeGruppen: maxPgsPerAg,
    }
  }

  return {
    verfuegbar: false,
    slots,
    fehlendeSlots,
    inventory,
    physischeGruppen,
    maxPhysischeGruppen: maxPgsPerAg,
    hinweis: `Für Gruppe(n) ${fehlendeSlots.join(", ")} reicht der Bestand nicht aus (max. ${maxPgsPerAg} physische Lagergruppen pro Anfragegruppe, exklusiv).`,
  }
}
