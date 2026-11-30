"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import Image from "next/image"
import { RotateCcw, RotateCw } from "lucide-react"
import type { createBraceledScene, DesignerArtwork, PreviewState } from "@/components/landing/braceled-preview-scene"
import { LANDING_IMAGES } from "@/lib/landing/content"
import { PRODUCT_OPTIONS } from "@/lib/konfigurator/product-info"
import { crowdPointCount, sceneLight, showBandLight, type ShowScene } from "@/lib/konfigurator/show-design"
import styles from "./show-designer.module.css"

export function ShowStage({
  scene, seconds, groups, artwork, product, grouped, highlight, groupControls, previewCycle = 0, live = false,
}: {
  scene: ShowScene
  seconds: number
  groups: number[]
  artwork: DesignerArtwork | null
  product: string
  grouped: boolean
  highlight: number | null
  groupControls?: readonly ReactNode[]
  previewCycle?: number
  live?: boolean
}) {
  const isModel = product === "armband"
  const productOption = PRODUCT_OPTIONS.find((option) => option.value === product)
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const preview = useRef<ReturnType<typeof createBraceledScene> | null>(null)
  const dragX = useRef<number | null>(null)
  const [ready, setReady] = useState(false)
  const [previewTime, setPreviewTime] = useState(0)
  const time = live ? previewTime : seconds
  const [reduced, setReduced] = useState(false)
  const state = useRef<PreviewState>({
    count: groups.length, print: 0, effect: "steady", playing: false, reducedMotion: false,
    sequence: 0, winner: 0, votes: [], artwork, show: { scene, seconds: time, sizes: groups },
  })

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)")
    const update = () => setReduced(preference.matches)
    update()
    preference.addEventListener("change", update)
    return () => preference.removeEventListener("change", update)
  }, [])

  useEffect(() => {
    state.current = {
      ...state.current, count: groups.length, reducedMotion: reduced, artwork,
      show: { scene, seconds: time, sizes: groups },
    }
    preview.current?.update(state.current)
  }, [scene, time, groups, artwork, reduced])

  useEffect(() => {
    if (!live) return
    const start = performance.now()
    setPreviewTime(0)
    const timer = window.setInterval(() => setPreviewTime(((performance.now() - start) / 1000) % scene.seconds), 40)
    return () => window.clearInterval(timer)
  }, [live, scene.mode, scene.name, scene.seconds, previewCycle])

  const slotted = Boolean(groupControls)

  useEffect(() => {
    if (!isModel || !canvas) return
    setReady(false)
    const groupGrid = grid.current ?? undefined
    let disposed = false
    void import("@/components/landing/braceled-preview-scene").then(({ createBraceledScene }) => {
      if (!disposed) preview.current = createBraceledScene(canvas, state.current, setReady, () => {}, groupGrid)
    }).catch(() => setReady(false))
    return () => {
      disposed = true
      preview.current?.dispose()
      preview.current = null
    }
  }, [canvas, isModel, slotted])

  const rotation = {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (!ready || event.button !== 0) return
      dragX.current = event.clientX
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (dragX.current === null) return
      preview.current?.rotate((event.clientX - dragX.current) * 0.013)
      dragX.current = event.clientX
    },
    onLostPointerCapture: () => { dragX.current = null },
  }

  function photo(index: number) {
    const light = sceneLight(scene, index, time, reduced)
    const front = showBandLight(light, index, 0, time, scene.seconds, reduced)
    const color = front.mix > 0.5 ? front.nextColor : front.color
    const density = Math.min(42, crowdPointCount(groups[index]))
    const label = productOption?.label || "BraceLED-Armband"
    return (
      <div className={styles.photoGroup} style={{ "--group-color": color } as React.CSSProperties}>
        <div className={styles.photoCrowd} aria-hidden="true">
          {Array.from({ length: density }, (_, point) => {
            const signal = showBandLight(light, index, point + 1, time, scene.seconds, reduced, true)
            return <span key={point} style={{
              left: `${(point * 61.803 + 37) % 100}%`,
              top: `${(point * 75.488 + 61) % 100}%`,
              background: signal.mix > 0.5 ? signal.nextColor : signal.color, opacity: signal.power,
            }} />
          })}
        </div>
        <Image src={productOption?.imageSrc || LANDING_IMAGES.front} width={175} height={110}
          alt={`${label}${grouped ? ` Gruppe ${index + 1}` : ""}`} />
        <div className={styles.photoLight} style={{ opacity: front.power }} />
      </div>
    )
  }

  return (
    <section className={styles.stagePanel} aria-label="3D-Gruppenvorschau">
      <div className={styles.stageHeader}>
        <div>
          <h2>Live-Vorschau</h2>
          <p>{grouped && `${groups.length} ${groups.length === 1 ? "Gruppe" : "Gruppen"} · `}{groups.reduce((sum, qty) => sum + qty, 0)} Bänder</p>
        </div>
        {isModel && <div className={styles.actions}>
          <button type="button" disabled={!ready} aria-label="Nach links drehen" onClick={() => preview.current?.rotate(-Math.PI / 8)}><RotateCcw size={16} /></button>
          <button type="button" disabled={!ready} aria-label="Nach rechts drehen" onClick={() => preview.current?.rotate(Math.PI / 8)}><RotateCw size={16} /></button>
        </div>}
      </div>
      {groupControls ? (
        <div ref={grid} className={styles.groupStageGrid} data-grouped={grouped}>
          <div className={styles.matrixHeader} aria-hidden="true">
            <span>Gruppe</span>
            <div className={styles.matrixParameters}>
              <span>Farbe</span>
              {grouped && <><span>Helligkeit</span><span>Strobe-Tempo</span></>}
              <span>Effekte</span>
            </div>
          </div>
          {groups.map((quantity, index) => (
            <div key={index} className={styles.groupStageCard}>
              <div className={styles.matrixPreview}>
                <div className={styles.matrixGroup}>
                  <strong>{grouped ? `Gruppe ${index + 1}` : "Alle Bänder"}</strong>
                  {grouped && <small>{quantity} Bänder</small>}
                </div>
                <div className={styles.groupStageSlot} data-show-band={index} {...rotation}>
                  {(!isModel || !ready) && photo(index)}
                </div>
              </div>
              {groupControls[index]}
            </div>
          ))}
          {isModel && (
            <canvas ref={setCanvas} className={styles.groupStageCanvas} role="img"
              aria-label="Ein 3D-Armband pro Gruppe mit einzelnen Lichtern im Hintergrund" data-ready={ready} />
          )}
        </div>
      ) : isModel ? <div className={styles.stage} style={{ "--group-rows": Math.ceil(groups.length / 4) } as React.CSSProperties}>
        {!ready && <Image src={LANDING_IMAGES.front} fill sizes="(min-width: 1000px) 600px, 100vw" alt="BraceLED-Armband" />}
        <canvas
          ref={setCanvas}
          aria-label={highlight === null ? "Ein scharfes 3D-Band je Gruppe vor den Lichtpunkten der Crowd" : `Gruppe ${highlight + 1} blinkt in ihrer Reglerfarbe`}
          data-ready={ready}
          {...rotation}
        />
      </div> : (
        <div className={styles.photoGroups} aria-label={productOption?.label || "Produktvorschau"}>
          {groups.map((_, index) => <div key={index}>{photo(index)}</div>)}
        </div>
      )}
      {!groupControls && <div className={styles.groupList} role="group" aria-label="Armbandgruppen">
        {groups.map((quantity, index) => {
          const command = scene.commands.find((item) => item.group === index)
          const label = (
            <>
              <span className={styles.dot} style={{ background: command?.effect === "off" ? "#666477" : command?.color }} />
              <span><strong>{grouped ? `Gruppe ${index + 1}` : "Alle Bänder"}</strong><small>{quantity} Bänder</small></span>
            </>
          )
          return <div className={styles.groupChip} data-highlighted={highlight === index} key={index}>{label}</div>
        })}
      </div>}
    </section>
  )
}
