"use client"

import { useId, useState, type FormEvent } from "react"
import { saveEmailOfferClarificationNotes } from "@/lib/actions/email-offer-clarification"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

export function EmailOfferClarificationNotes({ fingerprint, initialNotes }: {
  fingerprint: string
  initialNotes: string | null
}) {
  const notesId = useId()
  const [savedNotes, setSavedNotes] = useState(initialNotes)
  const [notes, setNotes] = useState(initialNotes ?? "")
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [error, setError] = useState("")
  const dirty = notes.trim() !== (savedNotes ?? "")

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || !dirty) return
    setSubmitting(true)
    setError("")
    setFeedback("")
    try {
      const result = await saveEmailOfferClarificationNotes(fingerprint, notes, savedNotes)
      if (!result.success) {
        setError(result.error)
        return
      }
      setSavedNotes(result.notes)
      setNotes(result.notes ?? "")
      setFeedback("Notiz gespeichert.")
    } catch {
      setError("Die Notiz konnte nicht gespeichert werden. Bitte versuche es erneut.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="space-y-2" onSubmit={save}>
      <div className="grid gap-1.5">
        <label htmlFor={notesId} className="text-sm font-medium">Interne Notiz zu den Rückfragen</label>
        <Textarea id={notesId} value={notes} onChange={(event) => {
          setNotes(event.target.value)
          setFeedback("")
        }} disabled={submitting} maxLength={8_000} rows={4} />
      </div>
      <p className="text-xs text-muted-foreground">Nur intern sichtbar.</p>
      <Button type="submit" size="sm" variant="outline" disabled={!dirty || submitting}>
        {submitting ? "Wird gespeichert …" : "Notiz speichern"}
      </Button>
      {feedback && <p role="status" className="text-sm text-muted-foreground">{feedback}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  )
}
