"use client"

import { useEffect, useMemo, useState } from "react"
import { BraceledPreview } from "@/components/landing/braceled-preview"
import { DEFAULT_LOGO_PLACEMENT } from "@/components/landing/braceled-preview-options"
import type { ShowDesign } from "@/lib/konfigurator/show-design"
import { usePrintPreviewLogo } from "./print-preview-logo"
import { WristbandMockup } from "./wristband-mockup"

export function OfferWristbandPreview({ logoUrl, showDesign, orderLabel }: {
  logoUrl: string | null
  showDesign?: ShowDesign
  orderLabel?: string
}) {
  const { previewUrl, loading } = usePrintPreviewLogo(logoUrl)
  const printUrl = logoUrl && !loading ? previewUrl : null
  const [decoded, setDecoded] = useState<{ url: string; image: HTMLImageElement } | null>(null)

  useEffect(() => {
    if (!printUrl) return
    let active = true
    const image = new window.Image()
    image.src = printUrl
    void image.decode().then(() => {
      if (active) setDecoded({ url: printUrl, image })
    }).catch(() => {
      if (active) setDecoded(null)
    })
    return () => { active = false }
  }, [printUrl])

  const image = decoded?.url === printUrl ? decoded.image : null
  const placement = showDesign?.placement ?? DEFAULT_LOGO_PLACEMENT
  const artwork = useMemo(() => image ? { image, ...placement } : null, [image, placement])

  return (
    <BraceledPreview
      compact
      orderLabel={orderLabel}
      artwork={artwork}
      lighting={showDesign?.scenes.length ? showDesign.scenes : undefined}
      fallback={<WristbandMockup compact printPreviewUrl={printUrl} previewLoading={loading} />}
    />
  )
}
