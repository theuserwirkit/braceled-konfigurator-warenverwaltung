"use client"

import { createContext, useContext, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { updateEmailOfferReviewStatus } from "@/lib/actions/email-offer-clarification"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

const ReviewStatusContext = createContext<{ closed: boolean; setClosed: (closed: boolean) => void } | null>(null)

export function EmailOfferReviewStatusProvider({ initialClosed, children }: { initialClosed: boolean; children: ReactNode }) {
  const inheritedStatus = useContext(ReviewStatusContext)
  const [closed, setClosed] = useState(initialClosed)
  return <ReviewStatusContext.Provider value={inheritedStatus ?? { closed, setClosed }}>{children}</ReviewStatusContext.Provider>
}

export function useEmailOfferReviewStatus() {
  return useContext(ReviewStatusContext)
}

export function EmailOfferReviewStatusBadge({ archived, label, openLabel }: { archived: boolean; label: string; openLabel: string }) {
  const review = useEmailOfferReviewStatus()
  const text = archived || !review ? label : review.closed ? "Rückfragen erledigt" : openLabel
  return <Badge variant={archived || review?.closed ? "secondary" : "outline"}>{text}</Badge>
}

export function EmailOfferWhileReviewOpen({ children }: { children: ReactNode }) {
  return useEmailOfferReviewStatus()?.closed ? null : children
}

export function EmailOfferReviewStatusButton({ fingerprint }: { fingerprint: string }) {
  const review = useEmailOfferReviewStatus()
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  if (!review) return null
  const { closed, setClosed } = review

  async function changeReviewStatus() {
    setPending(true)
    setError("")
    try {
      const result = await updateEmailOfferReviewStatus(fingerprint, !closed)
      if (result.success) {
        setClosed(result.closed)
        router.refresh()
      } else setError(result.error)
    } catch {
      setError("Der Rückfragenstatus konnte nicht gespeichert werden. Bitte versuche es erneut.")
    } finally {
      setPending(false)
    }
  }

  return <div className="space-y-2">
    <Button type="button" size="sm" variant="outline" className="w-full" disabled={pending} onClick={changeReviewStatus}>
      {closed ? "Rückfragen wieder öffnen" : "Rückfragen erledigt"}
    </Button>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}
