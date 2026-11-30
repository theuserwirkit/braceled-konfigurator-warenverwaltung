"use client"

import Link from "next/link"
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { PenLine } from "lucide-react"
import { getVerificationDestination } from "@/lib/konfigurator/verification-target"
import styles from "./braceled-preview.module.css"

const DESIGNER_URL = getVerificationDestination("designer")
const CLICK_LIMIT = 5
const SESSION_KEY = "braceled-designer-preview-unlock"

function updateSession(value: number | "locked" | "visited") {
  try {
    window.sessionStorage.setItem(SESSION_KEY, String(value))
  } catch {
    // The page-local counter also works when browser storage is unavailable.
  }
}

export function BraceledDesignerCallout({
  viewer,
  children,
}: {
  viewer: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const [locked, setLocked] = useState(false)
  const unlockLink = useRef<HTMLAnchorElement>(null)
  const demo = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    let clicks = 0
    let shown = false
    try {
      const previous = window.sessionStorage.getItem(SESSION_KEY)
      shown = previous === "locked" || previous === "visited"
      if (previous === "locked") setLocked(true)
      clicks = Math.min(CLICK_LIMIT, Number(previous) || 0)
    } catch {
      // Browser storage is optional.
    }
    const container = viewer.current
    if (!container || shown) return

    function onClick(event: MouseEvent) {
      if (shown) return

      const target = event.target instanceof Element ? event.target : null
      const isDesignerLink = target?.closest("a")?.getAttribute("href") === DESIGNER_URL
      if (isDesignerLink) {
        shown = true
        updateSession("visited")
        return
      }

      clicks = Math.min(clicks + 1, CLICK_LIMIT)
      updateSession(clicks)
      if (clicks < CLICK_LIMIT) return

      shown = true
      updateSession("locked")
      restoreFocus.current = demo.current?.contains(document.activeElement) ?? false
      setLocked(true)
    }

    container.addEventListener("click", onClick, true)
    return () => {
      container.removeEventListener("click", onClick, true)
    }
  }, [viewer])

  useEffect(() => {
    if (locked && restoreFocus.current) unlockLink.current?.focus({ preventScroll: true })
  }, [locked])

  return (
    <>
      {!locked && (
        <Link className={`lp-btn lp-btn-primary ${styles.designerLink}`} href={DESIGNER_URL}>
          <PenLine size={18} aria-hidden="true" />
          Designer öffnen
        </Link>
      )}
      <div className={styles.demoArea}>
        <div ref={demo} className={locked ? styles.blurredDemo : undefined} inert={locked}>
          {children}
        </div>
        {locked && (
          <div className={styles.demoUnlock}>
            <Link ref={unlockLink} className={`lp-btn lp-btn-primary ${styles.designerLink}`} href={DESIGNER_URL}>
              <PenLine size={18} aria-hidden="true" />
              Designer kostenlos freischalten
            </Link>
            <p>Mit Deiner geschäftlichen E-Mail</p>
          </div>
        )}
      </div>
    </>
  )
}
