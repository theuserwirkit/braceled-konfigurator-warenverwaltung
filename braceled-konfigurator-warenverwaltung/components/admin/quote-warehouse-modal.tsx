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
        className="max-w-6xl max-h-[90vh] overflow-hidden flex flex-col border-0 shadow-2xl p-0"
        showCloseButton={false}
      >
        <DialogHeader className="pb-6 bg-gradient-to-r from-wristlink-navy via-wristlink-purple to-wristlink-cyan px-8 pt-6 rounded-t-lg relative">
          <DialogTitle className="text-2xl font-bold text-white">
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
        <div className="overflow-y-auto flex-1 px-8 py-4">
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
