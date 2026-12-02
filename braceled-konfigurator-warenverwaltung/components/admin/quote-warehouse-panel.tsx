"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useToast } from "@/hooks/use-toast"
import { ensureQuoteBooking } from "@/lib/actions/quote-booking"
import type { QuoteStationInfo } from "@/lib/actions/quote-warehouse"
import { modusAnzeige } from "@/lib/konfigurator/product-info"
import { formatGroupDisplayLabel } from "@/lib/konfigurator/leuchtgruppen"
import {
  isBaseStationTyp,
  STATION_TYP_LABELS,
  type BaseStationTyp,
} from "@/lib/konfigurator/station-types"
import { isFulfillmentComplete } from "@/lib/konfigurator/fulfillment-status"
import { ACTIVE_STATUSES } from "@/lib/konfigurator/quote-status"
import type { FulfillmentStatus, QuoteStatus } from "@/lib/konfigurator/types"
import { rentalStockKey, type RentalReturnProgress } from "@/lib/rental-stock"
import type { BookingStatus, BookingWithRelations } from "@/lib/types"
import { formatDate } from "@/lib/utils/date"
import { getBookingTypeColor, getBookingTypeLabel } from "@/lib/utils/booking"
import { ExternalLink, FileText, Package, RotateCcw } from "lucide-react"

const BookingModal = dynamic(() => import("@/components/booking/booking-modal").then((module) => module.BookingModal))
const QuoteWarehouseModal = dynamic(() => import("@/components/admin/quote-warehouse-modal").then((module) => module.QuoteWarehouseModal))

const STATUS_META: Record<BookingStatus, { label: string; className: string }> = {
  ANFRAGE: {
    label: "Anfrage",
    className:
      "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300",
  },
  BESTAETIGT: {
    label: "Bestätigt",
    className:
      "bg-green-100 text-green-700 border-green-300 dark:bg-green-900/40 dark:text-green-300",
  },
  STORNIERT: {
    label: "Storniert",
    className:
      "bg-red-100 text-red-700 border-red-300 dark:bg-red-900/40 dark:text-red-300",
  },
}

export interface QuoteWarehousePanelProps {
  quoteId: number
  quoteStatus: QuoteStatus
  modus: string
  requiredMenge: number
  hasDruck?: boolean
  canPrint?: boolean
  allocationReady?: boolean
  fulfillmentStatus: FulfillmentStatus | null
  bookingId?: number | null
  eventVon?: string | null
  warehouseData: {
    primaryBooking: BookingWithRelations | null
    returnProgress: RentalReturnProgress | null
    returnRequired: boolean
    stationInfo: QuoteStationInfo | null
  }
  variant?: "reference" | "workflow"
  embedded?: boolean
  canChangeAllocation?: boolean
  section?: "return"
}

function isActiveQuoteStatus(status: QuoteStatus): boolean {
  return ACTIVE_STATUSES.includes(status) || status === "paid"
}

function shouldShowPanel(props: QuoteWarehousePanelProps): boolean {
  const { modus, quoteStatus, warehouseData, bookingId, eventVon } = props
  const { primaryBooking } = warehouseData

  if (primaryBooking) return true
  if (bookingId != null && !primaryBooking) return true
  if (modus === "miete" && Boolean(eventVon) && isActiveQuoteStatus(quoteStatus)) return true
  if (modus === "kauf" && quoteStatus === "paid" && !primaryBooking) return true

  return false
}

function PrimaryBookingSection({
  quoteId,
  quoteStatus,
  booking,
  variant = "reference",
  canChangeAllocation = true,
}: {
  quoteId: number
  quoteStatus: QuoteStatus
  booking: BookingWithRelations
  variant?: "reference" | "workflow"
  canChangeAllocation?: boolean
}) {
  const [openPacking, setOpenPacking] = useState(false)
  const isEditable =
    canChangeAllocation && ["submitted", "approved", "payment_pending", "paid"].includes(quoteStatus)
  const bandItems = booking.items.filter((item) => item.group_id != null)
  const status = (booking.status as BookingStatus) || "BESTAETIGT"

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={getBookingTypeColor(booking.booking_type)}>
            {getBookingTypeLabel(booking.booking_type)}
          </Badge>
          {booking.booking_type === "MIETE_AUSGABE" && (
            <span className="text-xs text-muted-foreground">
              {booking.datum_ausgabe && <>Ausgabe: {formatDate(booking.datum_ausgabe)}</>}
              {booking.datum_rueckgabe_geplant && (
                <> · Rückgabe geplant: {formatDate(booking.datum_rueckgabe_geplant)}</>
              )}
            </span>
          )}
        </div>
        <Button asChild variant="ghost" size="sm" className="h-8 text-xs">
          <Link href={`/warenverwaltung/buchungen?highlight=${booking.id}`}>
            Im Protokoll
            <ExternalLink className="ml-1 h-3 w-3" />
          </Link>
        </Button>
      </div>

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Leuchtgruppe</TableHead>
              <TableHead>Charge</TableHead>
              <TableHead className="text-right">Anzahl</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {bandItems.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground text-sm">
                  Keine Positionen
                </TableCell>
              </TableRow>
            ) : (
              bandItems.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">
                        {item.group?.name ? formatGroupDisplayLabel(item.group.name) : "–"}
                      </span>
                      {item.batch?.funktionsumfang && (
                        <span className="text-xs text-muted-foreground">
                          {item.batch.funktionsumfang}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {item.batch?.code ? (
                      <span className="font-mono text-xs">{item.batch.code}</span>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono">{item.anzahl}</TableCell>
                  <TableCell>
                    <span
                      className={`inline-flex items-center px-2 py-1 rounded-md border text-xs font-medium ${STATUS_META[status]?.className}`}
                    >
                      {STATUS_META[status]?.label}
                    </span>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {isEditable && variant === "workflow" && (
        <div className="border-t pt-4 space-y-2">
          <Button
            onClick={() => setOpenPacking(true)}
            className="gap-2 bg-gradient-to-r from-wristlink-cyan to-wristlink-purple hover:from-wristlink-cyan/90 hover:to-wristlink-purple/90 text-white font-semibold shadow-md"
          >
            <Package className="h-4 w-4" />
            Material zuweisen
          </Button>
          {openPacking && <QuoteWarehouseModal
            open={openPacking}
            onOpenChange={setOpenPacking}
            quoteId={quoteId}
          />}
        </div>
      )}

      {isEditable && variant === "reference" && (
        <div className="border-t pt-3">
          <Button variant="outline" size="sm" onClick={() => setOpenPacking(true)}>
            Zuweisung ändern
          </Button>
          {openPacking && <QuoteWarehouseModal
            open={openPacking}
            onOpenChange={setOpenPacking}
            quoteId={quoteId}
          />}
        </div>
      )}
    </div>
  )
}

function getAllocationReadiness(
  primaryBooking: BookingWithRelations | null,
  stationInfo: QuoteStationInfo | null,
  requiredMenge: number,
) {
  const bandItems = primaryBooking?.items.filter((item) => item.group_id != null) ?? []
  const bandAllocationComplete =
    bandItems.length > 0 &&
    bandItems.every((item) => item.group_id != null && item.batch_id != null) &&
    bandItems.reduce((sum, item) => sum + (item.anzahl || 0), 0) === requiredMenge
  const baseItems = primaryBooking?.items.filter((item) => item.base_id) ?? []
  const baseAllocationComplete =
    baseItems.length > 0 &&
    baseItems.some((item) => (item.anzahl_basen ?? item.anzahl ?? 0) >= 1)
  const needsBase = stationInfo != null
  const allocationComplete = bandAllocationComplete && (!needsBase || baseAllocationComplete)

  return {
    bandAllocationComplete,
    baseAllocationComplete,
    needsBase,
    allocationComplete,
  }
}

function FulfillmentReadinessHint({
  quoteStatus,
  fulfillmentStatus,
  hasDruck,
  primaryBooking,
  stationInfo,
  requiredMenge,
}: {
  quoteStatus: QuoteStatus
  fulfillmentStatus: FulfillmentStatus | null
  hasDruck: boolean
  primaryBooking: BookingWithRelations | null
  stationInfo: QuoteStationInfo | null
  requiredMenge: number
}) {
  const fulfillmentActive =
    quoteStatus === "paid" &&
    fulfillmentStatus != null &&
    !isFulfillmentComplete(fulfillmentStatus, hasDruck)

  if (!fulfillmentActive) return null

  const hasBooking = primaryBooking != null
  const { bandAllocationComplete, baseAllocationComplete, needsBase } = getAllocationReadiness(
    primaryBooking,
    stationInfo,
    requiredMenge,
  )

  function CheckItem({ ok, label }: { ok: boolean; label: string }) {
    return (
      <span className={ok ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}>
        {ok ? "✓" : "✗"} {label}
      </span>
    )
  }

  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground border-b pb-3">
      <CheckItem ok={hasBooking} label="Buchung verknüpft" />
      <CheckItem ok={bandAllocationComplete} label="Leuchtgruppe + Charge" />
      {needsBase && <CheckItem ok={baseAllocationComplete} label="Basis" />}
    </div>
  )
}

function StationBasesSection({
  stationInfo,
  primaryBooking,
}: {
  stationInfo: QuoteStationInfo | null
  primaryBooking: BookingWithRelations | null
}) {
  const baseItems = primaryBooking?.items.filter((item) => item.base_id) ?? []
  const shouldShow = stationInfo != null || baseItems.length > 0
  if (!shouldShow) return null

  const stationLabel =
    stationInfo && isBaseStationTyp(stationInfo.station)
      ? STATION_TYP_LABELS[stationInfo.station as BaseStationTyp]
      : stationInfo?.station

  return (
    <div className="space-y-3 border-t pt-4">
      <h4 className="text-sm font-semibold">Station & Basen</h4>

      {stationInfo && stationLabel && (
        <div className="space-y-1 text-sm">
          <p>
            <span className="font-medium">{stationLabel}</span>
            {" · "}
            {modusAnzeige(stationInfo.stationModus)}
          </p>
          {stationInfo.station === "pro" && stationInfo.gruppen > 0 && (
            <p className="text-muted-foreground">
              {stationInfo.gruppen} Gruppe{stationInfo.gruppen === 1 ? "" : "n"}
              {stationInfo.baenderProGruppe > 0
                ? ` × ${stationInfo.baenderProGruppe} Bänder`
                : ""}
            </p>
          )}
        </div>
      )}

      {baseItems.length > 0 ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Basis-Station</TableHead>
                <TableHead>Seriennummer</TableHead>
                <TableHead>Hersteller</TableHead>
                <TableHead className="text-right">Anzahl</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {baseItems.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.base?.bezeichnung || "–"}</TableCell>
                  <TableCell className="font-mono text-xs">{item.base?.seriennummer || "–"}</TableCell>
                  <TableCell>{item.base?.hersteller || "–"}</TableCell>
                  <TableCell className="text-right font-mono">
                    {item.anzahl_basen ?? item.anzahl ?? 0}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : stationInfo && primaryBooking ? (
        <p className="text-sm text-muted-foreground">
          Basis-Station über „Material zuweisen“ zuordnen.
        </p>
      ) : stationInfo && !primaryBooking ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Zuerst Buchung anlegen (siehe oben), dann Basis-Station zuweisen.
        </p>
      ) : stationInfo ? (
        <p className="text-sm text-muted-foreground">
          Basis-Station im Auftrag gebucht — Zuweisung bei Packen
        </p>
      ) : null}
    </div>
  )
}

function ReturnSection({
  quoteId,
  quoteStatus,
  primaryBooking,
  progress,
}: {
  quoteId: number
  quoteStatus: QuoteStatus
  primaryBooking: BookingWithRelations | null
  progress: RentalReturnProgress | null
}) {
  const [showReturnDialog, setShowReturnDialog] = useState(false)
  const positions = progress?.positions ?? []
  const canCaptureReturn = Boolean(primaryBooking && quoteStatus === "paid" && positions.some((position) => position.open > 0))
  const items = new Map(primaryBooking?.items.map((item) => [
    rentalStockKey({ groupId: item.group_id, batchId: item.batch_id, baseId: item.base_id ?? null }), item,
  ]))

  return (
    <section id="lager-rueckgabe" tabIndex={-1} className="space-y-3 border-t pt-4 scroll-mt-24">
      <h4 className="text-sm font-semibold">Rückgabe</h4>
      {positions.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Material</TableHead>
              <TableHead className="text-right">Intakt</TableHead>
              <TableHead className="text-right">Defekt / Verlust</TableHead>
              <TableHead className="text-right">Offen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {positions.map((position) => {
              const key = rentalStockKey(position)
              const item = items.get(key)
              return (
                <TableRow key={key}>
                  <TableCell>
                    {item?.base?.bezeichnung ?? (item?.group ? formatGroupDisplayLabel(item.group.name) : "Material")}
                    {item?.base?.seriennummer && <span className="block text-xs text-muted-foreground">{item.base.seriennummer}</span>}
                    {item?.batch?.code && <span className="block text-xs text-muted-foreground">Charge {item.batch.code}</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{position.returned}</TableCell>
                  <TableCell className="text-right tabular-nums">{position.damaged}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{position.open} / {position.rented}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : <p className="text-sm text-muted-foreground">Für die Rückgabe muss zuerst Mietmaterial zugewiesen sein.</p>}

      {canCaptureReturn && <Button onClick={() => setShowReturnDialog(true)} className="gap-2">
        <RotateCcw className="h-4 w-4" />
        Rückgabe erfassen
      </Button>}
      {progress && progress.returnBookingIds.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {progress.returnBookingIds.map((id) => (
            <Button key={id} asChild variant="outline" size="sm">
              <Link href={`/protocol/${id}`} target="_blank" rel="noopener noreferrer" className="gap-2">
                <FileText className="h-4 w-4" /> Rückgabeprotokoll #{id}
              </Link>
            </Button>
          ))}
        </div>
      )}
      {showReturnDialog && (
        <BookingModal
          prefilledBooking={primaryBooking}
          dialogTitle={`Rückgabe erfassen – Auftrag #${quoteId}`}
          onClose={() => setShowReturnDialog(false)}
        />
      )}
    </section>
  )
}

function MissingBookingState({
  quoteId,
  modus,
  quoteStatus,
}: {
  quoteId: number
  modus: string
  quoteStatus: QuoteStatus
}) {
  const router = useRouter()
  const { toast } = useToast()
  const [isPending, startTransition] = useTransition()

  const canRetry =
    quoteStatus === "paid" ||
    (modus === "miete" && isActiveQuoteStatus(quoteStatus))

  const handleRetry = () => {
    startTransition(async () => {
      const result = await ensureQuoteBooking(quoteId)
      if (result.success) {
        toast({
          title: "Buchung angelegt",
          description: result.bookingId
            ? `Buchung #${result.bookingId} wurde verknüpft.`
            : "Buchung wurde verknüpft.",
        })
        router.refresh()
      } else {
        toast({
          title: "Buchung fehlgeschlagen",
          description: result.error || "Unbekannter Fehler",
          variant: "destructive",
        })
      }
    })
  }

  if (modus === "miete" && quoteStatus === "submitted") {
    return (
      <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/80 p-3 dark:border-amber-800 dark:bg-amber-950/20">
        <p className="text-sm text-amber-900 dark:text-amber-200">
          Keine Miet-Reservierung verknüpft. Ohne Reservierung erscheint der Auftrag nicht im
          Kalender und nicht unter Buchungen.
        </p>
        <Button size="sm" variant="outline" onClick={handleRetry} disabled={isPending}>
          {isPending ? "Wird angelegt…" : "Reservierung jetzt anlegen"}
        </Button>
      </div>
    )
  }

  if (modus === "kauf" && quoteStatus === "paid") {
    return (
      <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/80 p-3 dark:border-amber-800 dark:bg-amber-950/20">
        <p className="text-sm text-amber-900 dark:text-amber-200">
          <strong>Verkaufsbuchung fehlt.</strong> Bei der Zahlung konnte keine Bestandsbuchung
          angelegt werden (z. B. noch kein Zugang im Bestand). Ohne Buchung können Charge und
          Basis-Station nicht zugewiesen werden.
        </p>
        <p className="text-xs text-muted-foreground">
          Hinweis: Dies ist ein <strong>Kauf</strong>-Auftrag. Eine Miet-Reservierung (Status
          „Anfrage“) gibt es nur bei Produktmodus Miete — nicht bei Kauf mit gemieteter
          Basis-Station.
        </p>
        {canRetry && (
          <Button size="sm" onClick={handleRetry} disabled={isPending}>
            {isPending ? "Wird angelegt…" : "Verkaufsbuchung jetzt anlegen"}
          </Button>
        )}
      </div>
    )
  }

  if (modus === "miete" && isActiveQuoteStatus(quoteStatus)) {
    return (
      <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/80 p-3 dark:border-amber-800 dark:bg-amber-950/20">
        <p className="text-sm text-amber-900 dark:text-amber-200">
          Noch keine Miet-Buchung verknüpft.
        </p>
        {canRetry && (
          <Button size="sm" variant="outline" onClick={handleRetry} disabled={isPending}>
            {isPending ? "Wird angelegt…" : "Miet-Buchung jetzt anlegen"}
          </Button>
        )}
      </div>
    )
  }

  return <p className="text-sm text-muted-foreground">Noch keine Buchung verknüpft.</p>
}

function EmptyWarehouseState({
  modus,
  quoteStatus,
}: {
  modus: string
  quoteStatus: QuoteStatus
}) {
  if (modus === "miete" && quoteStatus === "submitted") {
    return (
      <p className="text-sm text-muted-foreground">
        Reservierung wird normalerweise beim Absenden angelegt.
      </p>
    )
  }

  if (modus === "kauf" && quoteStatus !== "paid") {
    return (
      <p className="text-sm text-muted-foreground">
        Verkaufsbuchung wird bei Zahlung angelegt.
      </p>
    )
  }

  return <p className="text-sm text-muted-foreground">Noch keine Buchung verknüpft.</p>
}

export function QuoteWarehousePanel(props: QuoteWarehousePanelProps) {
  const {
    quoteId,
    quoteStatus,
    modus,
    requiredMenge,
    hasDruck = false,
    fulfillmentStatus,
    warehouseData,
    variant = "reference",
    embedded = false,
  } = props
  const { primaryBooking, returnProgress, returnRequired, stationInfo } =
    warehouseData

  if (props.section === "return") return <ReturnSection
    quoteId={quoteId} quoteStatus={quoteStatus}
    primaryBooking={primaryBooking} progress={returnProgress}
  />

  if (!shouldShowPanel(props)) {
    if (embedded) {
      return (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Noch keine Buchung verknüpft. Reservierung wird bei Freigabe bzw. Zahlung angelegt.
        </p>
      )
    }
    return null
  }

  const body = (
    <div className="space-y-4">
      {!embedded && (
        <FulfillmentReadinessHint
          quoteStatus={quoteStatus}
          fulfillmentStatus={fulfillmentStatus}
          hasDruck={hasDruck}
          primaryBooking={primaryBooking}
          stationInfo={stationInfo}
          requiredMenge={requiredMenge}
        />
      )}

      {primaryBooking ? (
        <div className="space-y-1">
          {!embedded && <h4 className="text-sm font-semibold">Ausgabe / Reservierung</h4>}
          <PrimaryBookingSection
            quoteId={quoteId}
            quoteStatus={quoteStatus}
            booking={primaryBooking}
            variant={embedded ? "workflow" : variant}
            canChangeAllocation={props.canChangeAllocation}
          />
        </div>
      ) : quoteStatus === "paid" ||
        (modus === "miete" && isActiveQuoteStatus(quoteStatus)) ? (
        <MissingBookingState quoteId={quoteId} modus={modus} quoteStatus={quoteStatus} />
      ) : (
        <EmptyWarehouseState modus={modus} quoteStatus={quoteStatus} />
      )}

      <StationBasesSection stationInfo={stationInfo} primaryBooking={primaryBooking} />

      {returnRequired && !embedded && (
        <ReturnSection
          quoteId={quoteId}
          quoteStatus={quoteStatus}
          primaryBooking={primaryBooking}
          progress={returnProgress}
        />
      )}
    </div>
  )

  if (embedded) return body

  return (
    <Card id="lager-bestand">
      <CardHeader>
        <CardTitle>Lager & Bestand</CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  )
}
