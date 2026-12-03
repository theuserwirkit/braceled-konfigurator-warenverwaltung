"use client"

import { useState, useEffect } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { BookingForm } from "./booking-form"
import { RentalReturnForm } from "./rental-return-form"
import { useRouter } from "next/navigation"
import type { BookingFormOptions, BookingWithRelations, BookingType } from "@/lib/types"
import { Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"

interface BookingModalProps {
  prefilledBooking?: BookingWithRelations | null
  prefilledBookingType?: BookingType | null
  dialogTitle?: string
  onBookingCreated?: (bookingId: number) => void
  onClose?: () => void
}

export function BookingModal({
  prefilledBooking,
  prefilledBookingType,
  dialogTitle,
  onBookingCreated,
  onClose,
}: BookingModalProps) {
  const [open, setOpen] = useState(false)
  const router = useRouter()

  useEffect(() => {
    if (prefilledBooking || prefilledBookingType) {
      setOpen(true)
    }
  }, [prefilledBooking, prefilledBookingType])

  const handleSuccess = () => {
    setOpen(false)
    if (onClose) onClose()
    router.refresh()
  }

  const handleOpenChange = (newOpen: boolean) => {
    setOpen(newOpen)
    if (!newOpen && onClose) {
      onClose()
    }
  }

  const getDialogTitle = () => {
    if (dialogTitle) return dialogTitle
    if (prefilledBooking) return "Rückgabe erstellen"
    if (prefilledBookingType === "ZUGANG") return "Zugang buchen"
    if (prefilledBookingType === "MIETE_AUSGABE") return "Vermietung buchen"
    if (prefilledBookingType === "VERKAUF") return "Verkauf buchen"
    return "Neue Buchung"
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-6xl max-h-[90vh] overflow-hidden flex flex-col border-0 shadow-2xl p-0"
        showCloseButton={false}
      >
        <DialogHeader className="pb-6 bg-gradient-to-r from-wristlink-navy via-wristlink-purple to-wristlink-cyan px-8 pt-6 rounded-t-lg relative">
          <DialogTitle className="text-2xl font-bold text-white">{getDialogTitle()}</DialogTitle>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-4 right-4 text-white hover:text-white hover:bg-white/20 rounded-full h-8 w-8"
            onClick={() => handleOpenChange(false)}
          >
            <X className="h-5 w-5" />
            <span className="sr-only">Schließen</span>
          </Button>
        </DialogHeader>
        <div className="overflow-y-auto flex-1 px-8 py-4">
          {prefilledBooking
            ? <RentalReturnForm booking={prefilledBooking} onSuccess={handleSuccess} />
            : <BookingFormWithOptions
                onSuccess={handleSuccess}
                onBookingCreated={onBookingCreated}
                prefilledBookingType={prefilledBookingType}
              />}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function BookingFormWithOptions({ onSuccess, onBookingCreated, prefilledBookingType }: {
  onSuccess: () => void
  onBookingCreated?: BookingModalProps["onBookingCreated"]
  prefilledBookingType?: BookingModalProps["prefilledBookingType"]
}) {
  const [options, setOptions] = useState<BookingFormOptions>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const query = prefilledBookingType ? `?bookingType=${prefilledBookingType}` : ""
    async function loadOptions() {
      try {
        const response = await fetch(`/api/admin/buchungen/form-options${query}`, {
          cache: "no-store", signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (!response.ok) {
          setError(response.status === 401 ? "Die Sitzung ist abgelaufen. Bitte erneut anmelden."
            : response.status === 403 ? "Für eine neue Buchung fehlt die Berechtigung."
            : "Die Buchungsdaten konnten nicht geladen werden.")
          return
        }
        const data = await response.json() as BookingFormOptions
        if (!controller.signal.aborted) setOptions(data)
      } catch {
        if (!controller.signal.aborted) setError("Die Buchungsdaten konnten nicht geladen werden.")
      }
    }
    void loadOptions()
    return () => controller.abort()
  }, [attempt, prefilledBookingType])

  if (error) return (
    <div className="space-y-3 py-4">
      <p role="alert" className="text-sm text-destructive">{error}</p>
      <Button variant="outline" onClick={() => {
        setError("")
        setAttempt((previous) => previous + 1)
      }}>Erneut versuchen</Button>
    </div>
  )

  if (!options) return (
    <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Buchungsdaten werden geladen …
    </p>
  )

  return <BookingForm {...options} onSuccess={onSuccess}
    onBookingCreated={onBookingCreated} prefilledBookingType={prefilledBookingType} />
}
