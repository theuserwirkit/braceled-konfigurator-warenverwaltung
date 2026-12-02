"use client"

import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { createBooking, getRentalReturnProgress } from "@/lib/actions/bookings"
import { formatGroupDisplayLabel } from "@/lib/konfigurator/leuchtgruppen"
import type { RentalReturnProgress, RentalReturnPosition } from "@/lib/rental-stock"
import type { BookingWithRelations } from "@/lib/types"

export function describeRentalPosition(position: RentalReturnPosition, booking: BookingWithRelations) {
  const item = booking.items.find(({ id }) => id === position.itemId)
  if (position.baseId != null) {
    return [item?.base?.bezeichnung || `Basis #${position.baseId}`, item?.base?.seriennummer].filter(Boolean).join(" · ")
  }
  const group = item?.group?.name ? formatGroupDisplayLabel(item.group.name) : `Gruppe #${position.groupId}`
  const batch = item?.batch?.code ? `Charge ${item.batch.code}` : position.batchId == null ? "Ohne Charge (Altbestand)" : `Charge #${position.batchId}`
  return `${group} · ${batch}`
}

export function RentalReturnForm({ booking, onSuccess }: { booking: BookingWithRelations; onSuccess: () => void }) {
  const [progress, setProgress] = useState<RentalReturnProgress | null>()
  const [requestId] = useState(() => crypto.randomUUID())
  const [values, setValues] = useState<Record<number, { anzahl: number; anzahlFehlt: number }>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    getRentalReturnProgress(booking.id).then((result) => {
      if (active) setProgress(result)
    }).catch(() => {
      if (active) setError("Die offenen Rückgabepositionen konnten nicht geladen werden.")
    })
    return () => { active = false }
  }, [booking.id])

  const positions = progress?.positions.filter(({ open }) => open > 0) ?? []
  const valid = positions.every(({ itemId, open }) => {
    const { anzahl, anzahlFehlt } = values[itemId] ?? { anzahl: 0, anzahlFehlt: 0 }
    return Number.isSafeInteger(anzahl) && Number.isSafeInteger(anzahlFehlt) &&
      anzahl >= 0 && anzahlFehlt >= 0 && anzahl + anzahlFehlt <= open
  })
  const returnItems = positions.flatMap(({ itemId }) => {
    const amounts = values[itemId]
    return amounts && amounts.anzahl + amounts.anzahlFehlt > 0 ? [{ rentalItemId: itemId, ...amounts }] : []
  })

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !valid || !returnItems.length) return
    setBusy(true)
    setError("")
    try {
      const result = await createBooking({
        bookingType: "MIETE_RUECKGABE", items: [], returnItems,
        referenceRentalId: booking.id, returnRequestId: requestId,
        expectedReturnBookingIds: progress?.returnBookingIds ?? [],
      })
      if (result.success) onSuccess()
      else setError(result.error)
    } catch {
      setError("Die Verbindung wurde unterbrochen. Sende die Rückgabe mit denselben Mengen erneut.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 pb-5">
      <p className="text-sm text-muted-foreground">
        Ausgabebuchung #{booking.id}{booking.customer?.name ? ` · ${booking.customer.name}` : ""}
      </p>
      {progress === undefined && !error && <p role="status">Offene Positionen werden geladen …</p>}
      {progress !== undefined && !positions.length && <p>Alle Mietpositionen sind bereits zurückgebucht.</p>}
      {Boolean(progress?.unresolvedReturns) && <p className="text-sm text-amber-700">Eine frühere Rückgabe ist nicht eindeutig zuordenbar. Bitte das Rückgabeprotokoll vor der neuen Buchung prüfen.</p>}
      {positions.map((position) => (
        <fieldset key={position.itemId} className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2" disabled={busy}>
          <legend className="px-2 text-sm font-medium">{describeRentalPosition(position, booking)}</legend>
          <p className="text-sm text-muted-foreground sm:col-span-2">Offen: {position.open} von {position.quantity}</p>
          {([
            ["anzahl", "Funktionierend"],
            ["anzahlFehlt", "Defekt oder verloren"],
          ] as const).map(([field, label]) => {
            const id = `${field}-${position.itemId}`
            return <div key={id} className="space-y-1">
              <Label htmlFor={id}>{label}</Label>
              <Input id={id} type="number" min={0} step={1} max={position.open} value={values[position.itemId]?.[field] ?? 0}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  setValues((current) => ({ ...current, [position.itemId]: { ...(current[position.itemId] ?? { anzahl: 0, anzahlFehlt: 0 }), [field]: value } }))
                }} />
            </div>
          })}
        </fieldset>
      ))}
      {!valid && <p role="alert" className="text-sm text-destructive">Die eingegebenen Mengen überschreiten mindestens eine offene Ausgabeposition.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {positions.length > 0 && <Button type="submit" disabled={busy || !valid || !returnItems.length}>
        {busy ? "Wird gebucht …" : "Rückgabe buchen"}
      </Button>}
    </form>
  )
}
