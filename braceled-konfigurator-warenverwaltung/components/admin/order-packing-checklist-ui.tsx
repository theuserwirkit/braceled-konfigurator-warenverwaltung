"use client"

import { useOptimistic, useState, useTransition } from "react"
import { OrderStepAction } from "@/components/admin/order-step-actions"
import { saveOrderPackingCheck } from "@/lib/actions/order-operations"
import { buildPackingSheetData, type PackingSheetQuote } from "@/lib/konfigurator/packing-sheet"
import { modusAnzeige } from "@/lib/konfigurator/product-info"
import type { QuoteFulfillmentEvent } from "@/lib/konfigurator/types"
import type { BookingWithRelations } from "@/lib/types"

const EMPTY_CHECKS: Record<string, true> = {}

export function OrderPackingChecklistUi({
  quote, primaryBooking, events, checkedItems = EMPTY_CHECKS, onComplete, completionLabel = "Als gepackt bestätigen",
}: {
  quote: PackingSheetQuote
  primaryBooking: BookingWithRelations | null
  events: QuoteFulfillmentEvent[]
  checkedItems?: Record<string, true>
  onComplete?: () => Promise<{ success: boolean; error?: string }>
  completionLabel?: string
}) {
  const data = buildPackingSheetData(quote, { primaryBooking }, events)
  const eventName = [data.kunde, data.eventLabel].filter(Boolean).join(" · ") || "–"
  const [checked, updateChecked] = useOptimistic(checkedItems, (current, update: { id: string; value: boolean }) => {
    const next = { ...current }
    if (update.value) next[update.id] = true
    else delete next[update.id]
    return next
  })
  const [saving, startSaving] = useTransition()
  const [error, setError] = useState("")

  const sections = [
    {
      title: "Packliste",
      rows: data.eventChecklistItems.map(({ gegenstand, menge, anmerkung }) => ({
        id: JSON.stringify(["material", gegenstand, menge, anmerkung]),
        label: gegenstand,
        quantity: menge,
        note: anmerkung,
      })),
    },
    {
      title: "Lager intern",
      rows: data.checklistAccessories.map((label) => ({
        id: JSON.stringify(["lager", label]), label, quantity: null, note: null,
      })),
    },
    {
      title: "Ausgangskontrolle",
      rows: [
        { id: "vollstaendigkeit", label: "Vollständigkeit", note: "Alle Artikel in der richtigen Menge verpackt.", quantity: null },
        { id: "funktionstest", label: "Funktionstest", note: "Controller auf Funktion geprüft.", quantity: null },
        { id: "verpackung", label: "Verpackung", note: "Alles sicher in Cases oder Kartonagen verstaut.", quantity: null },
      ],
    },
  ]
  const allRows = sections.flatMap(({ rows }) => rows)
  const checkedCount = allRows.filter(({ id }) => checked[id] === true).length

  function toggle(id: string, value: boolean) {
    setError("")
    startSaving(async () => {
      updateChecked({ id, value })
      try {
        const result = await saveOrderPackingCheck(quote.id, id, value)
        if (!result.success) setError(result.error ?? "Der Packlistenpunkt konnte nicht gespeichert werden.")
      } catch {
        setError("Der Packlistenpunkt konnte nicht gespeichert werden.")
      }
    })
  }

  return (
    <>
      <div className="space-y-5 rounded-lg border bg-muted/20 p-3 sm:p-4">
        <div className="space-y-1">
          <h3 className="font-semibold">Event-Checkliste & Packliste</h3>
          <p className="break-words text-sm text-muted-foreground">
            {eventName} · {data.menge}× {modusAnzeige(data.modus)} · {data.lieferpaket}
          </p>
          {(onComplete || checkedCount > 0) && (
            <p className="text-sm font-medium tabular-nums">{checkedCount} von {allRows.length} abgehakt</p>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>

        {sections.filter(({ rows }) => rows.length > 0).map(({ title, rows }) => (
          <section key={title} className="space-y-2" aria-label={title}>
            <h4 className="text-sm font-semibold">{title}</h4>
            <ul className="divide-y overflow-hidden rounded-md border bg-background">
              {rows.map(({ id, label, quantity, note }) => (
                <li key={id}>
                  <label className="flex min-h-12 cursor-pointer items-start gap-3 p-3 text-sm has-disabled:cursor-default has-checked:bg-muted/60">
                    <input type="checkbox" checked={checked[id] === true} disabled={!onComplete}
                      onChange={(event) => toggle(id, event.currentTarget.checked)}
                      className="mt-0.5 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <span className="break-words font-medium">{label}</span>
                        {quantity && <span className="shrink-0 font-medium tabular-nums">{quantity} Stück</span>}
                      </span>
                      {note && <span className="mt-0.5 block break-words text-muted-foreground">{note}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {onComplete && <OrderStepAction action={onComplete} disabled={saving}>{completionLabel}</OrderStepAction>}
    </>
  )
}
