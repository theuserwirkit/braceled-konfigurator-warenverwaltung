"use client"

import { useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { EMAIL_OFFER_MODES, EMAIL_OFFER_MODE_LABELS, type EmailOfferMode } from "@/lib/konfigurator/email-offer-draft"
import { formatEur } from "@/lib/pricing/preis-engine"

type ModeOption = { mode: EmailOfferMode; total?: number; errors?: string[] }

export function EmailOfferDraftDialog({ disabled, options, reviseModes, suggestedMode, onCreate }: {
  disabled: boolean
  options: ModeOption[]
  reviseModes: EmailOfferMode[]
  suggestedMode?: EmailOfferMode | null
  onCreate: (modes: EmailOfferMode[], onQueued: () => void) => Promise<string | undefined>
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<EmailOfferMode[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const revising = reviseModes.length > 0
  const selectedModes = selected.filter((mode) => options.some((option) => option.mode === mode && option.total != null))

  function changeOpen(next: boolean) {
    if (pending) return
    if (next) {
      setError("")
      const valid = options.filter((option) => option.total != null)
      const suggested = valid.find((option) => option.mode === suggestedMode)
      setSelected(suggested ? [suggested.mode] : valid.length === 1 ? [valid[0].mode] : [])
    }
    setOpen(next)
  }

  async function create() {
    if (pending || selectedModes.length === 0) return
    setPending(true)
    setError("")
    try {
      const problem = await onCreate(selectedModes, () => setOpen(false))
      if (problem) setError(problem)
      else setOpen(false)
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" disabled={disabled || options.length === 0}>{revising ? "Angebotsentwürfe aktualisieren" : "Angebotsentwurf erstellen"}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Angebotsentwürfe auswählen</DialogTitle>
          <DialogDescription>{revising ? "Die ausgewählten Entwürfe erhalten ein PDF mit den akzeptierten Daten."
            : "Jedes ausgewählte Angebot erhält einen eigenen sevDesk-Entwurf mit PDF."}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {EMAIL_OFFER_MODES.map((mode) => {
            const option = options.find((entry) => entry.mode === mode)
            return (
              <label key={mode} className="flex items-start gap-3 rounded-lg border p-3">
                <input type="checkbox" className="mt-1" checked={selectedModes.includes(mode)}
                  disabled={pending || option?.total == null}
                  onChange={(event) => setSelected((current) => event.target.checked
                    ? [...current, mode] : current.filter((entry) => entry !== mode))} />
                <span className="grid gap-1">
                  <span className="text-sm font-medium">{EMAIL_OFFER_MODE_LABELS[mode]}</span>
                  <span className="text-sm text-muted-foreground">
                    {!option ? "Angebot vorhanden" : option.total == null ? option.errors?.join(" · ") : formatEur(option.total) + " netto"}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => changeOpen(false)}>Schließen</Button>
          <Button type="button" disabled={pending || !selectedModes.length} onClick={create}>
            {pending && <Loader2 className="size-4 animate-spin" />}
            {revising ? "Ausgewählte Entwürfe aktualisieren" : selectedModes.length === 2 ? "Beide Entwürfe erstellen" : "Entwurf erstellen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
