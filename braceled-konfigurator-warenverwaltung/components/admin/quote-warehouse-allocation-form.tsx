"use client"

import { useEffect, useMemo, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { confirmQuoteReservation } from "@/lib/actions/quote-booking"
import { useToast } from "@/hooks/use-toast"
import {
  saveQuoteMaterialAllocations,
  type QuoteStationInfo,
  type QuoteWarehouseBaseOption,
} from "@/lib/actions/quote-warehouse"
import {
  suggestBandAllocation,
  type BandAllocationLine,
  type BandBatchPool,
} from "@/lib/konfigurator/band-allocation"
import { formatGroupDisplayLabel } from "@/lib/konfigurator/leuchtgruppen"
import {
  isBaseStationTyp,
  STATION_TYP_LABELS,
  type BaseStationTyp,
} from "@/lib/konfigurator/station-types"
import { modusAnzeige } from "@/lib/konfigurator/product-info"
import type { BookingWithRelations } from "@/lib/types"
import { formatDate } from "@/lib/utils/date"
import { getBookingTypeLabel } from "@/lib/utils/booking"
import { Loader2, Package, Plus, Trash2 } from "lucide-react"

type QuoteWarehouseAllocationFormProps = {
  quoteId: number
  requiredMenge: number
  booking: BookingWithRelations | null
  mode?: "allocation" | "reservation"
  bandBatchPools: BandBatchPool[]
  stationInfo: QuoteStationInfo | null
  availableBases: QuoteWarehouseBaseOption[]
  onSuccess: () => void
}

function getPool(
  bandBatchPools: BandBatchPool[],
  groupId: number,
  batchId: number,
): BandBatchPool | undefined {
  return bandBatchPools.find((p) => p.groupId === groupId && p.batchId === batchId)
}

export function QuoteWarehouseAllocationForm({
  quoteId,
  requiredMenge,
  booking,
  mode = "allocation",
  bandBatchPools,
  stationInfo,
  availableBases,
  onSuccess,
}: QuoteWarehouseAllocationFormProps) {
  const router = useRouter()
  const { toast } = useToast()
  const [loading, setLoading] = useState(false)

  const currentAllocations = useMemo(() => {
    return (booking?.items ?? [])
      .filter((item) => item.group_id != null)
      .map((item) => ({
        groupId: item.group_id as number,
        batchId: item.batch_id as number,
        anzahl: item.anzahl || 0,
        groupName: item.group?.name || "",
        batchCode: item.batch?.code || "",
      }))
  }, [booking?.items])

  const [rows, setRows] = useState<BandAllocationLine[]>([])

  const [baseIds, setBaseIds] = useState<number[]>(() => Array.from(new Set(
    (booking?.items ?? []).flatMap((item) => item.base_id != null ? [item.base_id] : []),
  )))

  useEffect(() => {
    if (currentAllocations.length > 0 && currentAllocations.every((row) => row.batchId)) {
      setRows(currentAllocations)
      return
    }
    const suggestion = suggestBandAllocation(requiredMenge, bandBatchPools)
    if (suggestion.length > 0) setRows(suggestion)
  }, [currentAllocations, requiredMenge, bandBatchPools])

  const assignedTotal = rows.reduce((sum, row) => sum + (Number(row.anzahl) || 0), 0)
  const sumOk = assignedTotal === requiredMenge
  const reserving = mode === "reservation"
  const requiredBases = reserving ? 0 : (stationInfo?.requiredBases ?? 0)
  const needsBase = requiredBases > 0
  const basesOk = baseIds.length === requiredBases &&
    baseIds.every((id) => availableBases.some((base) => base.id === id && base.verfuegbar >= 1))

  const applySuggestion = () => {
    setRows(suggestBandAllocation(requiredMenge, bandBatchPools))
  }

  const updateRow = (index: number, patch: Partial<BandAllocationLine>) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const addRow = () => {
    const firstPool = bandBatchPools[0]
    if (!firstPool) return
    setRows((prev) => [
      ...prev,
      {
        groupId: firstPool.groupId,
        batchId: firstPool.batchId,
        anzahl: Math.max(0, requiredMenge - assignedTotal),
        groupName: firstPool.groupName,
        batchCode: firstPool.batchCode,
      },
    ])
  }

  const removeRow = (index: number) => {
    setRows((prev) => prev.filter((_, i) => i !== index))
  }

  const poolLabel = (groupId: number, batchId: number) => {
    const pool = getPool(bandBatchPools, groupId, batchId)
    return pool
      ? `${formatGroupDisplayLabel(pool.groupName)} · ${pool.batchCode}`
      : "–"
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (loading || !sumOk || rows.length === 0) return

    if (!basesOk) return

    setLoading(true)
    try {
      const bands = rows.map((row) => ({
        groupId: row.groupId,
        batchId: row.batchId,
        anzahl: Number(row.anzahl),
      }))
      const result = reserving ? await confirmQuoteReservation(quoteId, bands)
        : await saveQuoteMaterialAllocations(quoteId, { bands, baseIds, expectedItems: booking?.items })

      if (!result.success) {
        toast({
          title: "Fehler",
          description: result.error || "Zuweisung konnte nicht gespeichert werden.",
          variant: "destructive",
        })
        return
      }

      toast({
        title: "Gespeichert",
        description: reserving ? "Die bestätigten Gruppen sind reserviert." : "Die Materialzuweisung wurde gespeichert.",
      })
      router.refresh()
      onSuccess()
    } catch {
      toast({
        title: "Fehler",
        description: "Ein unerwarteter Fehler ist aufgetreten.",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const stationLabel =
    stationInfo && isBaseStationTyp(stationInfo.station)
      ? STATION_TYP_LABELS[stationInfo.station as BaseStationTyp]
      : stationInfo?.station

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6 py-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 rounded-lg border bg-muted/30 p-4 text-sm">
        {booking && <div>
          <span className="text-muted-foreground">Buchungstyp</span>
          <p className="font-medium">{getBookingTypeLabel(booking.booking_type)}</p>
        </div>}
        <div>
          <span className="text-muted-foreground">Auftragsmenge</span>
          <p className="font-medium font-mono">{requiredMenge} Bänder</p>
        </div>
        {booking?.customer?.name && (
          <div>
            <span className="text-muted-foreground">Kunde</span>
            <p className="font-medium">{booking.customer.name}</p>
          </div>
        )}
        {booking?.datum_ausgabe && (
          <div>
            <span className="text-muted-foreground">Zeitraum</span>
            <p className="font-medium">
              {formatDate(booking.datum_ausgabe)}
              {booking.datum_rueckgabe_geplant
                ? ` – ${formatDate(booking.datum_rueckgabe_geplant)}`
                : ""}
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Package className="h-5 w-5 text-wristlink-cyan" />
            Leuchtgruppen <span className="text-destructive">*</span>
          </Label>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={applySuggestion}
              disabled={loading}
              className="border-2 border-wristlink-cyan/30 hover:border-wristlink-cyan hover:bg-wristlink-cyan/10"
            >
              Vorschlag übernehmen
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addRow}
              disabled={loading}
              className="gap-2 border-2 border-wristlink-cyan/30 hover:border-wristlink-cyan hover:bg-wristlink-cyan/10"
            >
              <Plus className="h-4 w-4" />
              Zeile hinzufügen
            </Button>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          Summe muss exakt <span className="font-mono">{requiredMenge}</span> ergeben. Aufteilung
          frei wählbar über mehrere Chargen.
        </p>

        <div className="flex flex-col gap-3">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Keine Chargen mit Bestand verfügbar.</p>
          ) : (
            rows.map((row, index) => {
              const pool = getPool(bandBatchPools, row.groupId, row.batchId)
              const verfuegbar = pool?.verfuegbar ?? 0
              const overAllocated = row.anzahl > verfuegbar

              return (
                <Card
                  key={`alloc-${index}`}
                  className={`p-5 border-2 transition-all shadow-sm hover:shadow-md ${
                    overAllocated
                      ? "border-amber-400 hover:border-amber-500"
                      : "hover:border-wristlink-cyan/30"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-5">
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-2">
                          <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                            Leuchtgruppe · Charge {index + 1}
                          </Label>
                          <Select
                            value={`${row.groupId}:${row.batchId}`}
                            onValueChange={(value) => {
                              const [g, b] = value.split(":").map(Number)
                              const p = getPool(bandBatchPools, g, b)
                              updateRow(index, {
                                groupId: g,
                                batchId: b,
                                groupName: p?.groupName || "",
                                batchCode: p?.batchCode || "",
                              })
                            }}
                            disabled={loading}
                          >
                            <SelectTrigger className="h-11 border-2 hover:border-wristlink-cyan/50 transition-colors">
                              <SelectValue placeholder="Gruppe · Charge" />
                            </SelectTrigger>
                            <SelectContent>
                              {bandBatchPools.map((p) => (
                                <SelectItem
                                  key={`${p.groupId}-${p.batchId}`}
                                  value={`${p.groupId}:${p.batchId}`}
                                >
                                  {poolLabel(p.groupId, p.batchId)} (frei {p.verfuegbar})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="flex flex-col gap-2">
                          <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                            Anzahl Bänder
                          </Label>
                          <Input
                            type="number"
                            min={1}
                            value={row.anzahl}
                            onChange={(e) =>
                              updateRow(index, { anzahl: Number(e.target.value) || 0 })
                            }
                            disabled={loading}
                            className="h-11 border-2 hover:border-wristlink-cyan/50 transition-colors"
                          />
                        </div>
                      </div>

                      {pool && (
                        <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700">
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
                                Verfügbar
                              </span>
                              <span
                                className={`text-sm font-semibold ${
                                  verfuegbar >= row.anzahl
                                    ? "text-green-600 dark:text-green-500"
                                    : "text-red-600 dark:text-red-500"
                                }`}
                              >
                                {verfuegbar} Stück
                              </span>
                            </div>
                            {pool.inVermietung > 0 && (
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-amber-600 dark:text-amber-500">
                                  In Vermietung
                                </span>
                                <span className="text-sm font-semibold text-amber-600 dark:text-amber-500">
                                  {pool.inVermietung} Stück
                                </span>
                              </div>
                            )}
                            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-700">
                              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
                                Gesamt
                              </span>
                              <span className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                                {pool.gesamtsumme} Stück
                              </span>
                            </div>
                            {overAllocated && (
                              <p className="text-sm text-amber-700 dark:text-amber-400 font-medium pt-1">
                                Zu wenig Bestand für diese Menge
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {rows.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeRow(index)}
                        disabled={loading}
                        className="mt-6 text-destructive hover:text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </Card>
              )
            })
          )}
        </div>

        <p
          className={`text-sm ${sumOk ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}`}
        >
          Summe: <span className="font-mono">{assignedTotal}</span> / {requiredMenge}
        </p>
      </div>

      {needsBase && (
        <div className="flex flex-col gap-3">
          <Label className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Package className="h-5 w-5 text-wristlink-purple" />
            Basis-Station <span className="text-destructive">*</span>
          </Label>

          {stationInfo && stationLabel && (
            <p className="text-xs text-muted-foreground">
              {stationLabel} · {modusAnzeige(stationInfo.stationModus)}
              {stationInfo.station === "pro" && stationInfo.gruppen > 0
                ? ` · ${stationInfo.gruppen} Gruppe(n)`
                : ""}
            </p>
          )}

          <p className="text-sm text-muted-foreground">
            {baseIds.length} / {requiredBases} ausgewählt
          </p>
          {availableBases.length === 0 ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Für Produkt und Auftragszeitraum stehen keine passenden Basis-Stationen zur Auswahl.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {availableBases.map((base) => {
                const selected = baseIds.includes(base.id)
                return (
                  <Label key={base.id} className="flex items-start gap-3 rounded-lg border p-3">
                    <Checkbox
                      checked={selected}
                      disabled={loading || (!selected && (base.verfuegbar < 1 || baseIds.length >= requiredBases))}
                      onCheckedChange={(checked) => setBaseIds((previous) =>
                        checked === true ? [...previous, base.id] : previous.filter((id) => id !== base.id)
                      )}
                    />
                    <span className="space-y-1">
                      <span className="block font-medium">{base.bezeichnung} · SN {base.seriennummer}</span>
                      <span className="block text-xs text-muted-foreground">
                        {base.kanalanzahl} CH · {base.verfuegbar >= 1 ? "verfügbar" : "belegt"}
                      </span>
                    </span>
                  </Label>
                )
              })}
            </div>
          )}
          {baseIds.some((id) => !availableBases.some((base) => base.id === id)) && (
            <Button type="button" variant="outline" onClick={() =>
              setBaseIds((previous) => previous.filter((id) => availableBases.some((base) => base.id === id)))}>
              Unpassende bisherige Geräte abwählen
            </Button>
          )}
        </div>
      )}

      <div className="flex justify-end gap-3 pt-6 border-t">
        <Button
          type="submit"
          disabled={
            loading ||
            !sumOk ||
            rows.length === 0 ||
            !basesOk
          }
          size="lg"
          className="min-w-[240px] h-12 bg-gradient-to-r from-wristlink-cyan to-wristlink-purple hover:from-wristlink-cyan/90 hover:to-wristlink-purple/90 text-white font-semibold shadow-lg hover:shadow-xl transition-all"
        >
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {loading ? "Wird gespeichert…" : "Zuweisung speichern"}
        </Button>
      </div>
    </form>
  )
}
