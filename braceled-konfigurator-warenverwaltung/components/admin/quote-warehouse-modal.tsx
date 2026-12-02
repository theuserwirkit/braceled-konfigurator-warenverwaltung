"use client"

import { useEffect, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { X } from "lucide-react"
import { QuoteWarehouseAllocationForm } from "@/components/admin/quote-warehouse-allocation-form"
import { getQuoteWarehouseAllocationOptions } from "@/lib/actions/quote-warehouse"

export type QuoteWarehouseModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  quoteId: number
  mode?: "allocation" | "reservation"
}

export function QuoteWarehouseModal({
  open,
  onOpenChange,
  quoteId,
  mode = "allocation",
}: QuoteWarehouseModalProps) {
  const [options, setOptions] = useState<Awaited<ReturnType<typeof getQuoteWarehouseAllocationOptions>>>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open) return
    let active = true
    void getQuoteWarehouseAllocationOptions(quoteId, mode).then(
      (data) => { if (active) setOptions(data) },
      () => { if (active) setOptions(null) },
    )
    return () => { active = false }
  }, [open, quoteId, attempt, mode])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90dvh] flex-col overflow-hidden border-0 p-0 shadow-2xl sm:max-w-6xl"
        showCloseButton={false}
      >
        <DialogHeader className="relative rounded-t-lg bg-gradient-to-r from-wristlink-navy via-wristlink-purple to-wristlink-cyan py-4 pl-4 pr-14 text-left sm:py-6 sm:pl-8">
          <DialogTitle className="text-xl font-bold text-white sm:text-2xl">
            {mode === "reservation" ? "Lagerreservierung prüfen" : "Material zuweisen"} · Auftrag #{quoteId}
          </DialogTitle>
          <DialogDescription className="text-white/80">
            {mode === "reservation"
              ? "Prüfe die vorgeschlagenen Gruppen und Chargen. Du kannst die Aufteilung vor der Reservierung ändern."
              : "Leuchtgruppen, Chargen und Basisstation für diesen Auftrag zuweisen."}
          </DialogDescription>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-4 right-4 text-white hover:text-white hover:bg-white/20 rounded-full h-8 w-8"
            onClick={() => onOpenChange(false)}
          >
            <X className="h-5 w-5" />
            <span className="sr-only">Schließen</span>
          </Button>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-8">
          {options ? (
            <QuoteWarehouseAllocationForm
              quoteId={quoteId}
              mode={mode}
              {...options}
              onSuccess={() => onOpenChange(false)}
            />
          ) : options === null ? (
            <div className="space-y-3">
              <p role="alert">Lagerbestand konnte nicht geladen werden.</p>
              <Button variant="outline" onClick={() => {
                setOptions(undefined)
                setAttempt((value) => value + 1)
              }}>Erneut versuchen</Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">Lagerbestand wird geladen …</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
