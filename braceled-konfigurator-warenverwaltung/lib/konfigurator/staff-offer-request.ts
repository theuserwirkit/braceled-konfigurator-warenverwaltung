import type { DispatchPreview } from "./email-offer-dispatch"
import type { ManualOfferResult } from "./manual-offer"

type OfferResult = ManualOfferResult & {
  revision?: string
  syncPending?: boolean
  dispatchPreview?: DispatchPreview
  previewChanged?: boolean
}

export async function submitOffer(payload: object, logo?: File): Promise<OfferResult> {
  const body = new FormData()
  body.set("payload", JSON.stringify(payload))
  if (logo?.size) body.set("logo", logo)
  const response = await fetch("/api/admin/auftraege", {
    method: "POST", body, headers: { "x-braceled-staff": "1" },
  })
  return response.json()
}
