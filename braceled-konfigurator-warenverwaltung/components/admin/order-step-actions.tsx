"use client"

import { useState, type ComponentProps, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { OrderMailForm } from "@/components/admin/order-mail-form"
import { previewOrderProofMail, updateOrderOperations } from "@/lib/actions/order-operations"
import type { OrderEmailMessage } from "@/lib/konfigurator/order-email"
import type { OrderOperations, PrintProof } from "@/lib/konfigurator/order-workflow"
import { getVersandDienstleisterLabel, VERSAND_DIENSTLEISTER_OPTIONS } from "@/lib/konfigurator/versand-dienstleister"
import { formatDateTime } from "@/lib/utils/date"

type Result = { success: boolean; error?: string }

export function OrderStepAction({ children, action, disabled, variant }: {
  children: ReactNode
  action: () => Promise<Result>
  disabled?: boolean
  variant?: ComponentProps<typeof Button>["variant"]
}) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button type="button" variant={variant} disabled={pending || disabled} onClick={async () => {
          setPending(true)
          setError("")
          try {
            const result = await action()
            if (result.success) router.refresh()
            else setError(result.error || "Die Aktion ist fehlgeschlagen.")
          } catch {
            setError("Die Aktion ist fehlgeschlagen. Bitte versuche es erneut.")
          } finally {
            setPending(false)
          }
        }}>{pending ? "Wird gespeichert …" : children}</Button>
      </div>
    </div>
  )
}

export function OrderProofStep({ quoteId, customer, proof, history = [], artworkFilename, editable }: {
  quoteId: number
  customer: string
  proof: PrintProof | null
  history?: PrintProof[]
  artworkFilename?: string | null
  editable: boolean
}) {
  const [image, setImage] = useState<File | null>(null)
  const [draft, setDraft] = useState<OrderEmailMessage | null>(null)
  const url = `/api/admin/quotes/${quoteId}/proof`

  return (
    <div className="space-y-4">
      {artworkFilename && <a className="text-sm underline" href={`/api/admin/quotes/${quoteId}/artwork`}>Druckdaten herunterladen · {artworkFilename}</a>}
      {proof && <>
        {/* The photo is served by an authenticated route. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`${url}?v=${proof.id}`} alt="Aktuelles Foto des Probedrucks" className="max-h-80 max-w-full rounded-lg object-contain" />
        {proof.publishedAt && !proof.sentAt && <p className="text-sm">Im Kundenportal bereitgestellt am {formatDateTime(proof.publishedAt)}.</p>}
        {proof.rejectedAt && <p className="text-sm text-destructive">Abgelehnt am {formatDateTime(proof.rejectedAt)}. Bitte ein neues Foto bereitstellen.</p>}
        {proof.approvedAt && <p className="text-sm">Freigegeben am {formatDateTime(proof.approvedAt)}.</p>}
        {proof.sentAt && !proof.approvedAt && <p className="text-sm">Zur Freigabe versendet am {formatDateTime(proof.sentAt)}.</p>}
        {proof.comment && !proof.feedback?.some((entry) => entry.message) && <div className="rounded-md border p-3 text-sm">
          <p className="font-medium">Kommentar des Kunden</p>
          <p className="whitespace-pre-wrap break-words">{proof.comment}</p>
        </div>}
        {proof.feedback?.slice().reverse().map((entry) => <div key={entry.id} className="rounded-md border p-3 text-sm">
          <p className="font-medium">{entry.action === "reject" ? "Abgelehnt" : entry.action === "approve" ? "Freigegeben" : "Kommentar des Kunden"} · {formatDateTime(entry.createdAt)}</p>
          {entry.message && <p className="whitespace-pre-wrap break-words">{entry.message}</p>}
        </div>)}
      </>}
      {history.length > 0 && <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Frühere Proof-Versionen</summary>
        <ul className="mt-2 space-y-3">{history.map((revision) => <li key={revision.id}>
          <a className="underline" href={`${url}?v=${revision.id}`} target="_blank" rel="noreferrer">Version {revision.version} · Foto öffnen</a>
          <p>{revision.approvedAt ? "Freigegeben" : revision.rejectedAt ? "Abgelehnt" : "Ersetzt"}</p>
          {revision.feedback?.some((entry) => entry.message)
            ? revision.feedback.filter((entry) => entry.message).map((entry) => <p key={entry.id} className="whitespace-pre-wrap break-words">{entry.message}</p>)
            : revision.comment && <p className="whitespace-pre-wrap break-words">{revision.comment}</p>}
        </li>)}</ul>
      </details>}
      {editable && proof && !proof.publishedAt && !proof.sentAt && <OrderStepAction action={async () => {
        const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json", "x-braceled-staff": "1" }, body: JSON.stringify({ proofId: proof.id }) })
        return response.ok ? { success: true } : { success: false, error: (await response.json().catch(() => null))?.error || "Das Foto konnte nicht bereitgestellt werden." }
      }}>Im Kundenportal bereitstellen</OrderStepAction>}
      {editable && proof && !proof.sentAt && !proof.rejectedAt && !proof.approvedAt && (
        <div className="space-y-3">
          <p className="text-sm">Du kannst zusätzlich eine Freigabe-Mail mit dem Foto vorbereiten.</p>
          {draft ? (
            <OrderMailForm quoteId={quoteId} draft={draft} attachment="BraceLED-Probedruck.jpg" label="Probedruck-Mail senden"
              send={(message, reviewedRecipients) => updateOrderOperations(quoteId, { kind: "proof_mail", proofId: proof.id, message, reviewedRecipients })} />
          ) : <OrderStepAction disabled={!customer} action={async () => {
            const message = await previewOrderProofMail(quoteId, proof.id)
            if (!message) return { success: false, error: "Für dieses Foto ist keine Mailvorschau verfügbar. Bitte lade den Auftrag neu." }
            setDraft(message)
            return { success: true }
          }}>Freigabe-Mail vorbereiten</OrderStepAction>}
        </div>
      )}
      {editable && <>
        <label className="grid gap-1 text-sm font-medium">
          {proof ? "Neues Probedruckfoto" : "Probedruckfoto"}
          <Input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setImage(event.target.files?.[0] ?? null)} />
        </label>
        {image && <OrderStepAction action={async () => {
          const body = new FormData()
          body.set("image", image)
          const response = await fetch(url, { method: "POST", headers: { "x-braceled-staff": "1" }, body })
          if (!response.ok) return { success: false, error: (await response.json().catch(() => null))?.error || "Upload fehlgeschlagen." }
          setImage(null)
          setDraft(null)
          return { success: true }
        }}>Foto speichern</OrderStepAction>}
      </>}
    </div>
  )
}

export function OrderShippingStep({ quoteId, operations, carrier, tracking, ordered, handedOver, readyToHandOver, mailed, editable, canOrder }: {
  quoteId: number
  operations: OrderOperations | null
  carrier: string | null
  tracking: string | null
  ordered: boolean
  handedOver: boolean
  readyToHandOver: boolean
  mailed: boolean
  editable: boolean
  canOrder: boolean
}) {
  const [service, setService] = useState(carrier || "")
  const [number, setNumber] = useState(tracking || "")
  const [pickupDate, setPickupDate] = useState(operations?.pickupDate ?? "")
  const [editing, setEditing] = useState(false)

  const [savedShipping, setSavedShipping] = useState<{ service: string; tracking: string; pickupDate: string; ordered: boolean } | null>(null)
  const isOrdered = ordered || Boolean(savedShipping?.ordered)
  const savedCarrier = savedShipping ? savedShipping.service : carrier
  const savedTracking = savedShipping ? savedShipping.tracking : tracking
  const savedPickup = savedShipping ? savedShipping.pickupDate : operations?.pickupDate
  const canEditShipping = editable && !mailed && !handedOver
  const draftChanged = service !== savedCarrier || number.trim() !== (savedTracking ?? "") || pickupDate !== (savedPickup ?? "")

  async function save(kind: "shipping" | "shipping_prepare") {
    const result = await updateOrderOperations(quoteId, { kind, carrier: service, tracking: number, pickupDate })
    if (result.success) {
      setSavedShipping({ service, tracking: number.trim(), pickupDate, ordered: kind === "shipping" })
      setEditing(false)
    }
    return result
  }

  return (
    <div className="space-y-4">
      {(isOrdered || savedCarrier) && <dl className="grid gap-1 rounded-lg border p-3 text-sm">
        <div><dt className="inline font-medium">Versand </dt><dd className="inline">{handedOver ? "Übergeben" : isOrdered ? "Beauftragt" : "Vorbereitet"}</dd></div>
        <div><dt className="inline font-medium">Dienstleister </dt><dd className="inline">{getVersandDienstleisterLabel(savedCarrier)}</dd></div>
        <div><dt className="inline font-medium">Tracking </dt><dd className="inline">{savedTracking || "Noch offen"}</dd></div>
        {savedPickup && <div><dt className="inline font-medium">Abholdatum </dt><dd className="inline">{savedPickup}</dd></div>}
      </dl>}
      {canEditShipping && isOrdered && <Button type="button" variant="outline" onClick={() => setEditing(!editing)}>
        {editing ? "Bearbeitung schließen" : "Versanddaten bearbeiten"}
      </Button>}
      {canEditShipping && (!isOrdered || editing) && <>
        {!isOrdered && <p className="text-sm text-muted-foreground">
          Versanddaten können vorab intern gespeichert werden. Die Versandbeauftragung wird nach dem Packen bestätigt.
        </p>}
        <div className="grid gap-3 md:grid-cols-3">
          <label className="grid gap-1 text-sm font-medium">Dienstleister
            <select className="border-input h-9 rounded-md border bg-background px-2" value={service} onChange={(event) => setService(event.target.value)}>
              <option value="">Bitte auswählen</option>
              {VERSAND_DIENSTLEISTER_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Trackingnummer (optional bei Beauftragung)
            <Input value={number} maxLength={200} onChange={(event) => setNumber(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">Abholdatum
            <Input type="date" value={pickupDate} onChange={(event) => setPickupDate(event.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          {!isOrdered && <OrderStepAction variant={canOrder ? "outline" : "default"} disabled={!service || !draftChanged} action={() => save("shipping_prepare")}>
            Versanddaten vorbereiten
          </OrderStepAction>}
          {(canOrder || isOrdered) && <OrderStepAction disabled={!service} action={() => save("shipping")}>
            {isOrdered ? "Versanddaten aktualisieren" : "Versand als beauftragt erfassen"}
          </OrderStepAction>}
        </div>
      </>}
      {isOrdered && !editing && <>
        {mailed ? <p className="text-sm">Tracking-Mail gesendet.</p> : editable && savedTracking && <OrderMailForm
          quoteId={quoteId}
          draft={{
            subject: handedOver ? "Deine BraceLED-Sendung ist unterwegs" : "Sendungsverfolgung für deinen BraceLED-Auftrag",
            body: `Hallo,\n\n${handedOver ? "wir haben deine LED-Armbänder an den Versanddienstleister übergeben." : "wir haben den Versand deiner LED-Armbänder beauftragt."}\n\nVersanddienstleister: ${getVersandDienstleisterLabel(savedCarrier)}\nSendungsnummer: ${savedTracking}\n\nMit der Sendungsnummer kannst du den Zustellstatus beim Versanddienstleister abrufen. Die erste Meldung erscheint in der Regel nach dem ersten Scan.`,
          }}
          send={(message, reviewedRecipients) => updateOrderOperations(quoteId, { kind: "shipping_mail", message, reviewedRecipients })}
        />}
        {editable && !handedOver && (readyToHandOver && savedTracking ?
          <OrderStepAction action={() => updateOrderOperations(quoteId, { kind: "handover" })}>Übergabe an Dienstleister bestätigen</OrderStepAction>
          : <p className="text-sm text-muted-foreground">{!savedTracking ? "Für die Übergabe fehlt die Trackingnummer." : "Die Übergabe ist nach Abschluss des Drucks verfügbar."}</p>)}
      </>}
    </div>
  )
}
