"use client"

import { useState } from "react"
import { Package, Printer, Check, Loader2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { buildPackingSheetData, type PackingSheetData, type PackingSheetQuote } from "@/lib/konfigurator/packing-sheet"
import type { QuoteFulfillmentEvent } from "@/lib/konfigurator/types"
import type { BookingWithRelations } from "@/lib/types"
import { QuoteBagLabels } from "@/components/print/quote-bag-labels"
import { QuotePackingChecklist } from "@/components/print/quote-packing-checklist"
import { QuoteWarehouseOverview } from "@/components/print/quote-warehouse-overview"

type QuotePackingPrintModalProps = {
  quoteId: number
  quoteStatus: string
  canPrint: boolean
  packingSheetData?: PackingSheetData | null
  quote?: PackingSheetQuote
  primaryBooking?: BookingWithRelations | null
  events?: QuoteFulfillmentEvent[]
  /** Vollständige Materialzuweisung – nötig für „Druck erledigt“. */
  allocationReady?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  showTrigger?: boolean
  triggerClassName?: string
  triggerLabel?: string
  triggerVariant?: "default" | "outline" | "ghost"
  onConfirmPrint?: () => void
  confirmingPrint?: boolean
}

const PRINT_TABS = [
  { value: "labels", label: "Tüten-Labels" },
  { value: "checkliste", label: "Checkliste" },
  { value: "uebersicht", label: "Übersicht" },
] as const

type PrintTab = (typeof PRINT_TABS)[number]["value"]

function PrintTabPanel({
  tab,
  data,
  quoteId,
}: {
  tab: PrintTab
  data: PackingSheetData
  quoteId: number
}) {
  return (
    <div className="space-y-4">
      <div className="mx-auto max-h-[640px] w-full max-w-[640px] overflow-auto rounded-lg border bg-white shadow-md">
        <div className="bg-white p-2 text-black">
          {tab === "labels" && <QuoteBagLabels data={data} />}
          {tab === "checkliste" && <QuotePackingChecklist data={data} />}
          {tab === "uebersicht" && <QuoteWarehouseOverview data={data} />}
        </div>
      </div>
      <Button asChild className="flex w-full items-center gap-2">
        <a href={`/warenverwaltung/auftraege/${quoteId}/druck/${tab}?autoprint=1`} target="_blank" rel="noopener noreferrer">
          <Printer className="h-4 w-4" />
          Drucken
        </a>
      </Button>
    </div>
  )
}

export function QuotePackingPrintModal({
  quoteId,
  quoteStatus,
  canPrint,
  packingSheetData,
  quote,
  primaryBooking = null,
  events,
  allocationReady = true,
  open: controlledOpen,
  onOpenChange,
  showTrigger = true,
  triggerClassName,
  triggerLabel = "Lagerunterlagen",
  triggerVariant = "outline",
  onConfirmPrint,
  confirmingPrint = false,
}: QuotePackingPrintModalProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : internalOpen

  function setOpen(next: boolean) {
    if (!isControlled) setInternalOpen(next)
    onOpenChange?.(next)
  }

  if (quoteStatus !== "paid") return null
  const data = open && quote ? buildPackingSheetData(quote, { primaryBooking }, events) : packingSheetData

  const dialogBody = (
    <DialogContent className="flex max-h-[92vh] w-[min(100vw-2rem,42rem)] flex-col gap-4 overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Package className="h-5 w-5" />
          Lagerunterlagen drucken
        </DialogTitle>
      </DialogHeader>

      {!allocationReady && (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Vorschau und Druck sind möglich. Für „Druck erledigt“ bitte zuerst Leuchtgruppen,
          Chargen und Basis-Station vollständig zuweisen.
        </p>
      )}

      {!data ? (
        <p className="text-sm text-destructive">
          Packdaten konnten nicht geladen werden. Seite neu laden und erneut versuchen.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Labels: Thermodrucker A6 (105 × 148 mm). Checkliste: A4. Skalierung 100 %.
          </p>

          <Tabs defaultValue="checkliste">
            <TabsList className="w-full">
              {PRINT_TABS.map((tab) => (
                <TabsTrigger key={tab.value} value={tab.value} className="flex-1 text-xs sm:text-sm">
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>

            {PRINT_TABS.map((tab) => (
              <TabsContent key={tab.value} value={tab.value} className="mt-4">
                <PrintTabPanel tab={tab.value} data={data} quoteId={quoteId} />
              </TabsContent>
            ))}

            {onConfirmPrint && (
              <Button
                type="button"
                variant="secondary"
                className="mt-2 w-full gap-2"
                onClick={onConfirmPrint}
                disabled={confirmingPrint || !allocationReady}
                title={
                  allocationReady ? undefined : "Erst nach vollständiger Materialzuweisung"
                }
              >
                {confirmingPrint ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Druck erledigt – weiter zum Packen
              </Button>
            )}
          </Tabs>
        </>
      )}
    </DialogContent>
  )

  if (!showTrigger) {
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        {dialogBody}
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant={triggerVariant}
          size={triggerClassName ? "default" : "sm"}
          className={triggerClassName ?? "flex items-center gap-2"}
          disabled={!canPrint}
        >
          <Package className="h-4 w-4" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      {dialogBody}
    </Dialog>
  )
}
