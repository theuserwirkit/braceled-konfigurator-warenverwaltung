"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { adminRetryStripeWarehouse } from "@/lib/actions/quotes"

export function QuotePaymentWarehouseNotice({ quoteId, error, canManage }: {
  quoteId: number
  error?: string | null
  canManage: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [failure, setFailure] = useState<string | null>(null)

  function retry() {
    setFailure(null)
    startTransition(async () => {
      try {
        const result = await adminRetryStripeWarehouse(quoteId)
        if (!result.success) setFailure(result.error || "Die Lagerbuchung konnte nicht abgeschlossen werden.")
      } catch {
        setFailure("Die Lagerbuchung konnte nicht abgeschlossen werden.")
      } finally {
        router.refresh()
      }
    })
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/40 bg-amber-400/5 p-3" aria-busy={pending}>
      <div>
        <p className="font-medium">Bezahlt · Lager klären</p>
        <p className="text-sm text-muted-foreground">{failure || error || "Die Lagerbuchung für diesen Zahlungseingang ist offen."}</p>
      </div>
      {canManage && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={retry}>
        Lagerbuchung erneut versuchen
      </Button>}
    </div>
  )
}
