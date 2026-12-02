import type { DispatchPreview } from "./email-offer-dispatch"
import type { EmailOfferMode } from "./email-offer-draft"
import type { ManualOfferResult } from "./manual-offer"

type OfferResult = ManualOfferResult & {
  revision?: string
  results?: (ManualOfferResult & { mode: EmailOfferMode })[]
  syncPending?: boolean
  dispatchPreview?: DispatchPreview
  previewChanged?: boolean
}

export async function submitOffer(payload: object, logo?: File, onQueued?: () => void): Promise<OfferResult> {
  const body = new FormData()
  body.set("payload", JSON.stringify(payload))
  if (logo?.size) body.set("logo", logo)
  const response = await fetch("/api/admin/auftraege", {
    method: "POST", body, headers: { "x-braceled-staff": "1" },
  })
  const result = await response.json() as OfferResult & { jobId?: string }
  if (response.status === 202 && result.jobId) {
    onQueued?.()
    return await waitForOfferPreparation(result.jobId) ?? {
      success: false, error: "Die Angebotsvorbereitung läuft weiter. Bitte prüfe später die Auftragsübersicht.",
    }
  }
  return result
}

export async function waitForOfferPreparation(jobId: string, signal?: AbortSignal): Promise<OfferResult | null> {
  const endpoint = `/api/admin/auftraege/vorbereitung/${jobId}`
  const deadline = Date.now() + 10 * 60_000
  let delay = 1_000
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    const response = await fetch(endpoint, { cache: "no-store", signal })
    if (!response.ok) throw new Error("Status der Angebotsvorbereitung ist nicht erreichbar.")
    const job = await response.json() as { status: string; result: OfferResult | null }
    if (job.result && (job.status === "succeeded" || job.status === "failed")) return job.result
    await new Promise((resolve) => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, 8_000)
  }
  return null
}
