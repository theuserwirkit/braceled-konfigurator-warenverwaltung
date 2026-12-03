"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Loader2, Lock } from "lucide-react"
import { getBillingPostalCodeRules, isBillingPostalCode } from "@/lib/konfigurator/billing-country"

export function AngebotPlzGate({
  token,
  quoteId,
  billingCountry,
}: {
  token: string
  quoteId: number
  billingCountry: string
}) {
  const router = useRouter()
  const [plz, setPlz] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const postalCode = getBillingPostalCodeRules(billingCountry)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)

    try {
      const res = await fetch(`/api/angebot/${token}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plz: plz.trim() }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || "Zugang nicht möglich")
        return
      }
      router.refresh()
    } catch {
      setError("Netzwerkfehler – bitte erneut versuchen")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-background to-muted/30 flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <Lock className="h-6 w-6 text-primary" />
          </div>
          <CardTitle>Dein Auftragsstatus</CardTitle>
          <CardDescription>
            Auftrag #{quoteId} – bitte gib die Postleitzahl deiner Firmenadresse ein, um
            Angebot und Status einzusehen.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="plz">Postleitzahl</Label>
              <Input
                id="plz"
                inputMode={postalCode.inputMode}
                pattern={postalCode.pattern}
                maxLength={postalCode.maxLength}
                placeholder={postalCode.example ? `z. B. ${postalCode.example}` : undefined}
                value={plz}
                onChange={(e) => setPlz(e.target.value)}
                autoComplete="postal-code"
                required
              />
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={loading || !isBillingPostalCode(plz, billingCountry)}>
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Wird geprüft…
                </>
              ) : (
                "Status anzeigen"
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
