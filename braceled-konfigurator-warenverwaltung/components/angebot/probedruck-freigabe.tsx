"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Textarea } from "@/components/ui/textarea"
import type { PrintProof } from "@/lib/konfigurator/order-workflow"

export function ProbedruckFreigabe({ token, proof, readOnly }: { token: string; proof: PrintProof; readOnly: boolean }) {
  const router = useRouter()
  const [comment, setComment] = useState("")
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [error, setError] = useState("")
  const url = `/api/angebot/${encodeURIComponent(token)}/proof`

  useEffect(() => {
    if (window.location.hash === "#probedruck") document.getElementById("probedruck")?.scrollIntoView()
  }, [])

  async function submit(approve: boolean) {
    setPending(true)
    setFeedback("")
    setError("")
    try {
      const result = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: proof.id, approve, comment }),
      })
      if (result.ok) {
        setComment("")
        setFeedback(approve ? "Probedruck freigegeben." : "Kommentar gesendet.")
        router.refresh()
      } else {
        const payload = await result.json().catch(() => null)
        setError(payload?.error || "Deine Antwort konnte nicht gespeichert werden.")
      }
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  return (
    <Card id="probedruck" className="scroll-mt-6 border-primary/40">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Dein Probedruck</CardTitle>
        <Badge variant={proof.approvedAt ? "secondary" : "outline"}>
          {proof.approvedAt ? "Freigegeben" : readOnly ? "Zur Ansicht" : proof.comment ? "Kommentar eingegangen" : "Deine Freigabe ist offen"}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* The photo needs the customer's access cookie. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${url}?v=${proof.id}`} alt="Foto deines Probedrucks" className="max-h-96 max-w-full rounded-lg object-contain" />
        {proof.comment && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">Dein letzter Kommentar · {proof.comment}</p>}
        {!proof.approvedAt && !readOnly && <>
          <p className="text-sm">Prüfe Motiv und Position auf dem Foto. Nach deiner Freigabe beginnen wir mit dem Seriendruck.</p>
          <label className="grid gap-1 text-sm font-medium">
            Kommentar
            <Textarea value={comment} disabled={pending} maxLength={2000} onChange={(event) => setComment(event.target.value)} />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending || !comment.trim()} onClick={() => void submit(false)}>Kommentar senden</Button>
            <Button type="button" disabled={pending} onClick={() => void submit(true)}>Probedruck freigeben</Button>
          </div>
        </>}
        {feedback && <p role="status" className="text-sm">{feedback}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  )
}
