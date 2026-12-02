"use client"

import { useEffect, useState } from "react"
import { OfferPreparationProgress } from "@/components/admin/offer-preparation-progress"
import { waitForOfferPreparation } from "@/lib/konfigurator/staff-offer-request"

export function PendingEmailImport({ id }: { id: string }) {
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void waitForOfferPreparation(id, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result) window.location.reload()
      else setUnavailable(true)
    }).catch(() => {
      if (!controller.signal.aborted) setUnavailable(true)
    })
    return () => controller.abort()
  }, [id])

  if (unavailable) {
    return <p className="text-sm text-muted-foreground" role="status">Importstatus gerade nicht erreichbar. Bitte lade die Seite erneut.</p>
  }

  return <OfferPreparationProgress message="Die Anfrage wird im Hintergrund importiert …" />
}
