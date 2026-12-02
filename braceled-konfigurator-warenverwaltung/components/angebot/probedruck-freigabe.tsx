"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Textarea } from "@/components/ui/textarea"
import type { PrintProof } from "@/lib/konfigurator/order-workflow"

export function ProbedruckFreigabe({ token, proof }: { token: string; proof: PrintProof }) {
  const router = useRouter()
  const [comment, setComment] = useState("")
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [error, setError] = useState("")
  const url = `/api/angebot/${encodeURIComponent(token)}/proof`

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
    <Card id="probedruck" className="scroll-mt-6">
      <CardHeader><CardTitle>Dein Probedruck</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {/* The photo needs the customer's access cookie. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${url}?v=${proof.id}`} alt="Foto deines Probedrucks" className="max-h-96 max-w-full rounded-lg object-contain" />
        {proof.approvedAt ? <p className="font-medium">Du hast diesen Probedruck freigegeben.</p> : <>
          <p className="text-sm">Schau dir den Probedruck an. Gib ihn frei oder schreib uns, was geändert werden soll.</p>
          {proof.comment && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">Dein letzter Kommentar · {proof.comment}</p>}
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
