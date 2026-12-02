"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { saveOfferDecision } from "@/lib/actions/offer-decision"
import { parseAcceptedGrossPrice } from "@/lib/konfigurator/offer-acceptance-price"

export function OfferDecision({ quoteId, stripe }: {
  quoteId: number
  stripe: boolean
}) {
  const router = useRouter()
  const [declining, setDeclining] = useState(false)
  const [price, setPrice] = useState("")
  const [reason, setReason] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const grossCents = parseAcceptedGrossPrice(price)
  const validPrice = grossCents !== null && (!stripe || grossCents >= 50)

  return (
    <form className="space-y-3 rounded-md border p-3 sm:p-4" onSubmit={async (event) => {
      event.preventDefault()
      const decision = declining && reason.trim()
        ? { kind: "decline" as const, reason }
        : !declining && validPrice && grossCents !== null
          ? { kind: "accept" as const, grossCents }
          : null
      if (pending || !decision) return
      setPending(true)
      setError("")
      try {
        const result = await saveOfferDecision(quoteId, decision)
        if (result.success) router.refresh()
        else setError(result.error || "Die Entscheidung konnte nicht gespeichert werden.")
      } catch {
        setError("Die Entscheidung konnte nicht gespeichert werden. Bitte versuche es erneut.")
      } finally {
        setPending(false)
      }
    }}>
      {declining ? (
        <label className="grid gap-1.5 text-sm font-medium">
          Absagegrund
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={3} required disabled={pending} />
          <span className="font-normal text-muted-foreground">Beim Speichern wird die Lagerreservierung freigegeben.</span>
        </label>
      ) : (
        <label className="grid w-full max-w-xs gap-1.5 text-sm font-medium">
          Vereinbarte Gesamtsumme brutto in €
          <Input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" maxLength={14} required disabled={pending} />
        </label>
      )}
      {!declining && price && !validPrice && <p className="text-sm text-destructive">
        {stripe && grossCents !== null ? "Für Stripe beträgt der Mindestbetrag 0,50 €." : "Bitte einen gültigen Betrag in Euro eingeben."}
      </p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={declining ? "destructive" : "default"} disabled={pending || (declining ? !reason.trim() : !validPrice)}>
          {pending ? "Wird gespeichert …" : declining ? "Absage speichern" : "Annahme speichern"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => {
          setDeclining(!declining)
          setError("")
        }}>{declining ? "Zurück zur Annahme" : "Absage erfassen"}</Button>
      </div>
    </form>
  )
}
