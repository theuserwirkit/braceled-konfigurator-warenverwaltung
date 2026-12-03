"use client"

import { useId, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MAX_LOGO_BYTES, MAX_LOGO_SIZE_MB } from "@/lib/konfigurator/logo-upload"

const CUSTOMER_DOCUMENT_LIMIT = 4_000_000

export function ArtworkUpload({ endpoint, logo, className }: { endpoint: string; logo: boolean; className?: string }) {
  const id = useId()
  const router = useRouter()
  const limit = logo ? MAX_LOGO_BYTES : CUSTOMER_DOCUMENT_LIMIT
  const maxMb = logo ? MAX_LOGO_SIZE_MB : 4
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    const file = form.get("file")
    if (!(file instanceof File) || !file.size || file.size > limit) {
      setError(`Bitte wähle eine Datei bis ${maxMb} MB.`)
      return
    }
    setPending(true)
    setError("")
    try {
      const response = await fetch(endpoint, { method: "POST", body: form })
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        setError(result?.error || "Deine Druckdaten konnten nicht gespeichert werden.")
        if (response.status === 409) router.refresh()
        return
      }
      setOpen(false)
      router.refresh()
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!pending) { setOpen(value); setError("") } }}>
      <DialogTrigger asChild><Button type="button" className={className}>Druckdaten hochladen</Button></DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Druckdaten einreichen</DialogTitle>
          <DialogDescription>{logo ? "Wähle dein Logo als PNG mit transparentem Hintergrund." : "Dateiformate: PDF, PNG, JPG oder WebP."} Maximal {maxMb} MB.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={upload}>
          <Label htmlFor={id}>Druckdatei</Label>
          <Input id={id} type="file" name="file" accept={logo ? ".png" : ".pdf,.png,.jpg,.jpeg,.webp"} required disabled={pending} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={pending}>{pending ? "Wird hochgeladen …" : "Datei hochladen"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
