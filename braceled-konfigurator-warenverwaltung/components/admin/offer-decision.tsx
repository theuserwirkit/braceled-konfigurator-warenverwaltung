"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { saveOfferDecision } from "@/lib/actions/offer-decision"
import { parseAcceptedGrossPrice } from "@/lib/konfigurator/offer-acceptance-price"

export function OfferDecision({ quoteId, offerGrossCents, stripe }: {
  quoteId: number
  offerGrossCents: number | null
  stripe: boolean
}) {
  const router = useRouter()
  const [dialog, setDialog] = useState<"accept" | "decline" | null>(null)
  const [price, setPrice] = useState("")
  const [reason, setReason] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const grossCents = parseAcceptedGrossPrice(price)
  const validPrice = grossCents !== null && (!stripe || grossCents >= 50)
  const accepting = dialog === "accept"

  function open(kind: "accept" | "decline") {
    setError("")
    setPrice(offerGrossCents === null ? "" : (offerGrossCents / 100).toFixed(2).replace(".", ","))
    setReason("")
    setDialog(kind)
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => open("accept")}>Annehmen</Button>
        <Button type="button" variant="outline" onClick={() => open("decline")}>Absage erfassen</Button>
      </div>
      <Dialog open={dialog !== null} onOpenChange={(open) => {
        if (!open && !pending) setDialog(null)
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{accepting ? "Angebot annehmen" : "Absage erfassen"}</DialogTitle>
            <DialogDescription>{accepting
              ? "Bestätige den mit dem Kunden vereinbarten Gesamtpreis."
              : "Der Grund wird im Auftrag gespeichert. Die Lagerreservierung wird freigegeben."}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={async (event) => {
            event.preventDefault()
            if (pending || !dialog || (accepting ? !validPrice : !reason.trim())) return
            setPending(true)
            setError("")
            try {
              const result = await saveOfferDecision(quoteId, accepting && grossCents !== null
                ? { kind: "accept", grossCents }
                : { kind: "decline", reason })
              if (result.success) {
                setDialog(null)
                router.refresh()
              } else {
                setError(result.error || "Die Entscheidung konnte nicht gespeichert werden.")
              }
            } catch {
              setError("Die Entscheidung konnte nicht gespeichert werden. Bitte versuche es erneut.")
            } finally {
              setPending(false)
            }
          }}>
            {accepting ? (
              <label className="grid gap-1.5 text-sm font-medium">
                Gesamtpreis brutto in €
                <Input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" maxLength={14} required disabled={pending} />
              </label>
            ) : (
              <label className="grid gap-1.5 text-sm font-medium">
                Absagegrund
                <Textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} rows={4} required disabled={pending} />
              </label>
            )}
            {accepting && price && !validPrice && <p className="text-sm text-destructive">
              {stripe && grossCents !== null ? "Für Stripe beträgt der Mindestbetrag 0,50 €." : "Bitte einen gültigen Betrag in Euro eingeben."}
            </p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setDialog(null)}>Schließen</Button>
              <Button type="submit" variant={accepting ? "default" : "destructive"} disabled={pending || (accepting ? !validPrice : !reason.trim())}>
                {pending ? "Wird gespeichert …" : accepting ? "Annahme speichern" : "Absage speichern"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
