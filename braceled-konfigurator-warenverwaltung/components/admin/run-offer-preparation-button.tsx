"use client"

import { useState } from "react"
import { Loader2, Play } from "lucide-react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import type { runOfferPreparationBatch } from "@/lib/konfigurator/offer-preparation-worker"

type BatchResult = Awaited<ReturnType<typeof runOfferPreparationBatch>>

export function RunOfferPreparationButton() {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")

  async function run() {
    setPending(true)
    setMessage("")
    setError("")
    try {
      const response = await fetch("/api/admin/auftraege/vorbereitung", {
        method: "POST",
        headers: { "x-braceled-staff": "1" },
      })
      const result = await response.json() as Partial<BatchResult> & { error?: string }
      const jobs = result.jobs ?? []
      const outcomes = [
        ["succeeded", "abgeschlossen"],
        ["queued", "für Wiederholung eingeplant"],
        ["failed", "fehlgeschlagen"],
      ].flatMap(([status, label]) => {
        const count = jobs.filter((job) => job === status).length
        return count ? [`${count} ${label}`] : []
      })
      if (outcomes.length) {
        setMessage(outcomes.join(" · "))
        router.refresh()
      } else if (response.ok) {
        setMessage("Keine fälligen Angebote in der Warteschlange.")
      }
      if (!response.ok) setError(result.error || "Die Angebotsverarbeitung ist teilweise fehlgeschlagen.")
    } catch {
      setError("Die Verarbeitung konnte nicht bestätigt werden. Bitte prüfe die Auftragsübersicht.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="grid gap-1">
      <Button type="button" variant="outline" disabled={pending} onClick={run} className="w-fit">
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Play aria-hidden="true" />}
        {pending ? "Angebote werden verarbeitet …" : "Offene Angebote jetzt verarbeiten"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">{message}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
