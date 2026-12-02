"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { updateEmailOfferArchive } from "@/lib/actions/email-offer-archive"

export function EmailIntakeArchiveButton({ fingerprint, archived }: { fingerprint: string; archived: boolean }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState("")

  function update() {
    setError("")
    startTransition(async () => {
      try {
        const result = await updateEmailOfferArchive(fingerprint, !archived)
        if (!result.success) setError(result.error || "Die Anfrage konnte nicht verschoben werden.")
        router.refresh()
      } catch {
        setError("Die Anfrage konnte nicht verschoben werden.")
      }
    })
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" size="sm" variant="outline" onClick={update} disabled={pending}>
        {archived ? "Wiederherstellen" : "Archivieren"}
      </Button>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  )
}
