"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import type { PrintProof, PrintProofFeedback } from "@/lib/konfigurator/order-workflow"

type ProofAction = PrintProofFeedback["action"]
import { formatDateTime } from "@/lib/utils/date"

export function ProbedruckFreigabe({ token, proof, deadline, readOnly, className }: {
  token: string
  proof: PrintProof
  deadline?: string
  readOnly: boolean
  className?: string
}) {
  const router = useRouter()
  const messageId = useId()
  const attempt = useRef<{ action: ProofAction; message: string; id: string } | null>(null)
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<"comment" | "reject" | null>(null)
  const [message, setMessage] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [imageError, setImageError] = useState(false)
  const [imageReady, setImageReady] = useState(false)
  const endpoint = `/api/angebot/${encodeURIComponent(token)}/proof`
  const actionable = !readOnly && !proof.approvedAt && !proof.rejectedAt
  const proofStatus = proof.approvedAt ? "Freigegeben" : proof.rejectedAt ? "Abgelehnt" : "Freigabe offen"
  const history = proof.feedback?.filter((entry) => entry.message) ?? []

  useEffect(() => {
    if (window.location.hash === "#probedruck") setOpen(true)
  }, [])
  const primaryClass = "bg-[#5632ae] text-white hover:bg-[#6a40c4]"

  function setDialogOpen(next: boolean) {
    if (pending) return
    setOpen(next)
    if (!next) {
      setMode(null)
      setMessage("")
      setError("")
      setNotice("")
      setImageError(false)
      setImageReady(false)
    }
  }

  async function send(action: ProofAction) {
    if (!actionable || pending || !imageReady) return
    const text = action === "approve" ? "" : message.trim()
    if (action === "comment" && !text) {
      setError("Bitte gib einen Kommentar ein.")
      return
    }
    if (attempt.current?.action !== action || attempt.current.message !== text) {
      attempt.current = { action, message: text, id: crypto.randomUUID() }
    }
    setPending(true)
    setError("")
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: proof.id, requestId: attempt.current.id, action, comment: text }),
      })
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        setError(result?.error || "Die Änderung konnte nicht gespeichert werden.")
        if (response.status === 409) router.refresh()
        return
      }
      attempt.current = null
      setMode(null)
      setMessage("")
      if (action === "comment") setNotice("Kommentar gespeichert. Die Druckfreigabe steht weiter aus.")
      else setOpen(false)
      router.refresh()
    } catch {
      setError("Die Verbindung wurde unterbrochen. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  function showMessageForm(nextMode: "comment" | "reject") {
    setMode(nextMode)
    setMessage("")
    setError("")
    setNotice("")
  }

  function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode) void send(mode)
  }

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild><Button type="button" className={className}>Druckproof ansehen</Button></DialogTrigger>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-1.5rem)] overflow-y-auto p-4 sm:max-w-[870px] sm:p-6">
        <DialogClose aria-label="Druckproof schließen" className="absolute right-4 top-4 grid size-8 place-items-center rounded-lg border hover:bg-muted">
          <X className="size-4" aria-hidden="true" />
        </DialogClose>
        <DialogHeader className="pr-9 text-left">
          <DialogTitle className="text-xl sm:text-2xl">Druckproof · Version {proof.version}</DialogTitle>
          <DialogDescription>
            {actionable && deadline ? `Freigeben bis ${deadline}` : `${proofStatus}${proof.approvedAt || proof.rejectedAt ? ` am ${formatDateTime(proof.approvedAt ?? proof.rejectedAt)}` : ""}`}
          </DialogDescription>
        </DialogHeader>
        {imageError ? (
          <p role="alert" className="rounded-lg bg-muted p-4 text-sm">Das Foto konnte nicht geladen werden. Lade den Auftrag bitte erneut.</p>
        ) : (
          <img
            src={`${endpoint}?v=${proof.id}`}
            alt={`Foto des Druckproofs · Version ${proof.version}`}
            className="h-[min(52dvh,500px)] min-h-44 w-full rounded-lg bg-[#170f30] object-contain"
            onLoad={() => setImageReady(true)}
            onError={() => setImageError(true)}
          />
        )}
        {history.length > 0 && (
          <ul aria-label="Kommentare zu diesem Druckproof" className="space-y-2">
            {history.map((entry) => (
              <li key={entry.id} className="rounded-md bg-muted/60 px-3 py-2 text-sm">
                <span className="text-xs text-muted-foreground">{entry.action === "reject" ? "Änderungswunsch" : "Kommentar"} · {formatDateTime(entry.createdAt)}</span>
                <p className="whitespace-pre-wrap break-words">{entry.message}</p>
              </li>
            ))}
          </ul>
        )}
        {history.length === 0 && proof.comment && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">Dein letzter Kommentar · {proof.comment}</p>}
        {actionable && !imageError && (mode ? (
          <form onSubmit={submitMessage} className="space-y-2">
            <Label htmlFor={messageId}>{mode === "reject" ? "Änderungswunsch (optional)" : "Dein Kommentar"}</Label>
            <Textarea autoFocus id={messageId} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} disabled={pending} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className={primaryClass} disabled={pending}>{mode === "reject" ? "Ablehnung bestätigen" : "Kommentar speichern"}</Button>
              <Button type="button" variant="outline" disabled={pending} onClick={() => { setMode(null); setError("") }}>Zurück</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={primaryClass} disabled={pending || !imageReady} onClick={() => void send("approve")}>Druckproof freigeben</Button>
            <Button type="button" variant="outline" disabled={pending || !imageReady} onClick={() => showMessageForm("comment")}>Kommentar schreiben</Button>
            <Button type="button" variant="outline" className="text-destructive" disabled={pending || !imageReady} onClick={() => showMessageForm("reject")}>Druckproof ablehnen</Button>
          </div>
        ))}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      </DialogContent>
    </Dialog>
  )
}
