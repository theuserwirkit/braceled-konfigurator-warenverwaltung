"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"

export function LegacyOfferEditButton({ token }: { token: string }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function openEditor() {
    setPending(true)
    setError(null)
    try {
      const encodedToken = encodeURIComponent(token)
      const response = await fetch(`/api/angebot/${encodedToken}/unlock`, { method: "POST" })
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        setError(data?.error || "Die Anfrage konnte nicht zur Bearbeitung geöffnet werden.")
        return
      }
      router.push(`/konfigurator?edit=${encodedToken}`)
    } catch {
      setError("Die Anfrage konnte nicht zur Bearbeitung geöffnet werden.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" className="w-full" disabled={pending} onClick={openEditor}>
        <Pencil className="mr-2 h-4 w-4" />
        Anfrage ändern
      </Button>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  )
}
