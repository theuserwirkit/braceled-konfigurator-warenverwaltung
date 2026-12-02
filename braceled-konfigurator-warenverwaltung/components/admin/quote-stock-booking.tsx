"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { adminFinalizeOutstandingSaleBooking } from "@/lib/actions/quotes"

export function QuoteStockBooking({ quoteId, canManage }: { quoteId: number; canManage: boolean }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  async function retry() {
    setPending(true)
    setError("")
    try {
      const result = await adminFinalizeOutstandingSaleBooking(quoteId)
      if (result.success) router.refresh()
      else setError(result.error ?? "Die Verkaufsbuchung ist weiterhin offen.")
    } catch {
      setError("Die Verkaufsbuchung konnte nicht geprüft werden. Bitte erneut versuchen.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:bg-amber-950/30">
      <p className="font-medium">Geldeingang bestätigt. Die Verkaufsbuchung ist offen.</p>
      <p>Buche unter <Link className="font-medium underline" href="/warenverwaltung/buchungen">Buchungen</Link> einen Zugang für die passende Produktgruppe. Beim erneuten Versuch ordnet Wristlink eine Charge mit ausreichendem Bestand automatisch zu.</p>
      {canManage && <Button type="button" variant="outline" disabled={pending} onClick={() => void retry()}>
        {pending ? "Zuordnung läuft …" : "Verkaufsbuchung erneut versuchen"}
      </Button>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}
