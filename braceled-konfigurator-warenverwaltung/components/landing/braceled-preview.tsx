"use client"

import Image from "next/image"
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react"
import {
  Activity, Circle, Grid2X2, Minus, Pause, Play, Plus, RefreshCw, RotateCcw, RotateCw,
  Shuffle, Timer, Trophy, Vote as VoteIcon, Waves, Zap,
} from "lucide-react"
import { EFFECTS, LARGE_PRINT_MARGIN, MAX_BANDS, PRINTS, PRINT_WINDOW, type EffectId, type Vote } from "./braceled-preview-options"
import { getEffectCue, type EffectCue } from "./braceled-preview-effects"
import { paintPrint } from "./braceled-preview-prints"
import type { createBraceledScene, DesignerArtwork, PreviewState } from "./braceled-preview-scene"
import type { ShowScene } from "@/lib/konfigurator/show-design"
import { BraceledDesignerCallout } from "./braceled-designer-callout"
import styles from "./braceled-preview.module.css"

const EFFECT_ICONS = [Circle, Activity, Waves, Shuffle, Grid2X2, VoteIcon, Trophy, Timer]
const RaffleMessage = {
  blink: "Alle blinken",
  blackout: "Alle aus",
  winner: "Ein Gewinner",
}

function PrintSwatch({ index }: { index: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current) void paintPrint(canvas.current, index, true)
  }, [index])

  return (
    <canvas aria-hidden="true" className={styles.printSwatch} ref={canvas}
      width={168} height={63} style={{ backgroundColor: PRINTS[index].swatch }} />
  )
}

export function BraceledPreview({
  fallback,
  artwork,
  compact = false,
  lighting,
  orderLabel,
}: {
  fallback: ReactNode
  artwork?: DesignerArtwork | null
  compact?: boolean
  lighting?: readonly ShowScene[]
  orderLabel?: string
}) {
  const isOrderView = orderLabel !== undefined
  const viewer = useRef<HTMLElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<ReturnType<typeof createBraceledScene> | null>(null)
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null)
  const [available, setAvailable] = useState<"loading" | "ready" | "fallback">("loading")
  const [count, setCount] = useState(1)
  const [print, setPrint] = useState(2)
  const [effect, setEffect] = useState<EffectId>(isOrderView ? "steady" : compact ? "pulse" : "cycle")
  const [playing, setPlaying] = useState<boolean | null>(isOrderView ? false : null)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [cue, setCue] = useState<EffectCue>(null)
  const [sequence, setSequence] = useState(0)
  const [winner, setWinner] = useState(0)
  const [votes, setVotes] = useState<Vote[]>([])
  const state = useRef<PreviewState>({ count, print, effect, playing: true, reducedMotion, sequence, winner, votes, artwork, lighting })

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    const syncMotion = () => setReducedMotion(motion.matches)
    syncMotion()
    motion.addEventListener("change", syncMotion)
    return () => motion.removeEventListener("change", syncMotion)
  }, [])

  const isPlaying = playing ?? !reducedMotion
  useEffect(() => {
    state.current = { count, print, effect, playing: isPlaying, reducedMotion, sequence, winner, votes, artwork, lighting }
    scene.current?.update(state.current)
  }, [count, print, effect, isPlaying, reducedMotion, sequence, winner, votes, artwork, lighting])

  useEffect(() => {
    const surface = canvas.current
    if (!surface) return

    let disposed = false
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()

      import("./braceled-preview-scene").then(({ createBraceledScene }) => {
        if (disposed) return
        scene.current = createBraceledScene(surface, state.current, (ready) => {
          setAvailable(ready ? "ready" : "fallback")
        }, setCue)
      }).catch(() => {
        if (!disposed) setAvailable("fallback")
      })
    }, { rootMargin: "160px" })

    observer.observe(surface)
    return () => {
      disposed = true
      observer.disconnect()
      scene.current?.dispose()
      scene.current = null
    }
  }, [])

  function beginDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0) return
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function drag(event: PointerEvent<HTMLCanvasElement>) {
    const previous = pointer.current
    if (previous?.id !== event.pointerId) return
    const horizontal = (event.clientX - previous.x) * 0.009
    const vertical = event.pointerType === "touch" ? 0 : (event.clientY - previous.y) * 0.004
    scene.current?.rotate(horizontal, vertical)
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  function endDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (pointer.current?.id === event.pointerId) pointer.current = null
  }

  function revealStage() {
    const surface = canvas.current
    if (!surface) return
    const { top, bottom, height } = surface.getBoundingClientRect()
    const visible = Math.min(window.innerHeight, bottom) - Math.max(80, top)
    if (visible < height * 0.7) {
      surface.parentElement?.scrollIntoView({ block: "start", behavior: reducedMotion ? "instant" : "smooth" })
    }
  }

  function selectPrint(index: number) {
    setPrint(index)
    revealStage()
  }

  function selectEffect(option: (typeof EFFECTS)[number]) {
    const nextCount = "group" in option && count < 6 ? MAX_BANDS : count
    setCount(nextCount)
    setEffect(option.id)
    setCue(getEffectCue(option.id, 0))
    setSequence((previous) => previous + 1)
    setPlaying(null)
    if (option.id === "winner") setWinner(Math.floor(Math.random() * nextCount))
    if (option.id === "vote") setVotes([])
    revealStage()
  }

  const ready = available === "ready"
  const activeEffect = EFFECTS.find((item) => item.id === effect)!
  const completed = cue === 0 || cue === "winner"
  const playbackLabel = completed
    ? "Lichteffekt neu starten"
    : isPlaying ? "Lichteffekt pausieren" : "Lichteffekt abspielen"
  const visibleVotes = votes.slice(0, count)
  const yes = visibleVotes.filter((vote) => vote === "yes").length
  const no = visibleVotes.length - yes

  function addVote(vote: Vote) {
    setVotes((previous) => previous.length < count ? [...previous, vote] : previous)
  }

  const rotationAndPlayback = (
    <div className={styles.iconButtons} role="group" aria-label="Drehen und Wiedergabe">
      <button type="button" disabled={!ready} onClick={() => scene.current?.rotate(-Math.PI / 8)} aria-label="Nach links drehen" title="Nach links drehen">
        <RotateCcw size={17} aria-hidden="true" />
      </button>
      <button type="button" disabled={!ready} onClick={() => scene.current?.rotate(Math.PI / 8)} aria-label="Nach rechts drehen" title="Nach rechts drehen">
        <RotateCw size={17} aria-hidden="true" />
      </button>
      {isOrderView ? (
        <button type="button" disabled={!ready} aria-pressed={effect === "pulse" && isPlaying} className={styles.orderPulse}
          onClick={() => {
            const enable = effect !== "pulse" || !isPlaying
            setEffect(enable ? "pulse" : "steady")
            setPlaying(enable)
            setSequence((previous) => previous + 1)
          }}>
          <Zap size={15} aria-hidden="true" /> Lichtpuls
        </button>
      ) : <button
        type="button"
        disabled={!ready || !activeEffect.animated}
        onClick={() => completed ? selectEffect(activeEffect) : setPlaying(!isPlaying)}
        aria-label={playbackLabel}
        title={playbackLabel}
      >
        {completed ? <RefreshCw size={17} aria-hidden="true" /> : isPlaying ? (
          <Pause size={17} aria-hidden="true" />
        ) : <Play size={17} aria-hidden="true" />}
      </button>}
    </div>
  )

  const effectPresets = (
    <div className={styles.presets} role="group" aria-labelledby="braceled-preview-effects">
      <h2 id="braceled-preview-effects">Lichteffekte</h2>
      <div className={styles.options}>
        {EFFECTS.map((item, index) => {
          const Icon = EFFECT_ICONS[index]
          return (
            <button key={item.id} type="button" disabled={!ready} aria-pressed={item.id === effect} onClick={() => selectEffect(item)}>
              <Icon size={16} color={item.color} aria-hidden="true" />
              <span>{item.name}</span>
            </button>
          )
        })}
      </div>
      {effect === "vote" && (
        <div className={styles.vote} role="group" aria-label="Demo-Abstimmung">
          <button type="button" disabled={!ready || votes.length >= count} onClick={() => addVote("yes")}>
            <span className={styles.yesDot} aria-hidden="true" /> Ja
          </button>
          <button type="button" disabled={!ready || votes.length >= count} onClick={() => addVote("no")}>
            <span className={styles.noDot} aria-hidden="true" /> Nein
          </button>
          <p role="status">Ja {yes} · Nein {no} · {count - visibleVotes.length} offen</p>
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {effect === "cycle" && count === 1 ? "Das Armband wechselt seine Farbe." : activeEffect.description}
      </p>
    </div>
  )

  const tools = (
    <div className={styles.tools}>
      <div className={styles.zoom}>
        <label className={styles.zoomLabel} htmlFor="braceled-preview-zoom">
          Zoom <span>{count} {count === 1 ? "Armband" : "Armbänder"}</span>
        </label>
        <div className={styles.zoomTools}>
          <button type="button" aria-label="Einzelansicht mit einem Armband" title="Einzelansicht" disabled={!ready || count === 1} onClick={() => setCount(1)}>
            <Minus size={15} aria-hidden="true" />
          </button>
          <input
            id="braceled-preview-zoom"
            type="range"
            min={1}
            max={MAX_BANDS}
            step={1}
            value={count}
            disabled={!ready}
            aria-valuetext={count === 1 ? "1 Armband" : `${count} Armbänder`}
            onChange={(event) => setCount(event.currentTarget.valueAsNumber)}
          />
          <button type="button" aria-label="Gruppenansicht mit zwölf Armbändern" title="Gruppenansicht" disabled={!ready || count === MAX_BANDS} onClick={() => setCount(MAX_BANDS)}>
            <Plus size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {rotationAndPlayback}
    </div>
  )

  return (
    <section ref={viewer} className={isOrderView ? `${styles.preview} ${styles.compact} ${styles.orderPreview}` : compact ? `${styles.preview} ${styles.compact}` : styles.preview} aria-label="Interaktive BraceLED 3D-Produktvorschau">
      {isOrderView ? <div className={styles.orderHeader}><h2>Dein Armband in 3D</h2><span>{orderLabel}</span></div> :
        compact && <h2 className={styles.compactTitle}>Ihr Armband in 3D</h2>}
      <div className={styles.stage} data-state={available}>
        <div className={styles.fallback}>
          {typeof fallback === "string" ? (
            <Image
              src={fallback}
              alt={ready ? "" : "BraceLED LED-Armband von vorne"}
              fill
              priority
              sizes="(min-width: 1024px) 560px, (min-width: 640px) 580px, 100vw"
            />
          ) : !ready ? fallback : null}
        </div>
        <canvas
          ref={canvas}
          className={styles.canvas}
          aria-hidden="true"
          onPointerDown={beginDrag}
          onPointerMove={drag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
        {available === "fallback" && (
          <p className={styles.stageMessage} role="status">3D ist in diesem Browser nicht verfügbar.</p>
        )}
        {(!compact || isOrderView) && <span className={styles.dragHint} hidden={!ready}>Ziehen zum Drehen</span>}
        {ready && effect === "timer" && typeof cue === "number" && (
          <span className={styles.effectCue} role="timer" aria-label={`Noch ${cue} Sekunden`}>
            <Timer size={16} aria-hidden="true" />
            <span>0:{String(cue).padStart(2, "0")}</span>
          </span>
        )}
        {ready && effect === "winner" && typeof cue === "string" && (
          <span className={styles.effectCue} role="status">
            <Trophy size={15} aria-hidden="true" />
            {RaffleMessage[cue]}
          </span>
        )}
      </div>

      <div className={styles.controls}>
        {compact ? (
          <div className={styles.compactTools}>
            {!isOrderView && <span>{lighting?.some(({ commands }) => commands.length > 1) ? "Lichtshow · Gruppe 1" : lighting ? "Lichtshow" : "Lichteffekt"}</span>}
            {rotationAndPlayback}
          </div>
        ) : artwork === undefined ? (
          <BraceledDesignerCallout viewer={viewer}>
            {tools}
            <div className={styles.presets} role="group" aria-labelledby="braceled-preview-prints">
              <div className={styles.presetHeading}>
                <h2 id="braceled-preview-prints">Druckmotive</h2>
                <span aria-live="polite">
                  {PRINTS[print].paper ? `Großflächig · ${LARGE_PRINT_MARGIN} mm Rand` : `${PRINT_WINDOW.width} × ${PRINT_WINDOW.height} mm`}
                </span>
              </div>
              <div className={`${styles.options} ${styles.printOptions}`}>
                {PRINTS.map((item, index) => (
                  <button key={item.name} type="button" disabled={!ready} aria-pressed={index === print} onClick={() => selectPrint(index)}>
                    <PrintSwatch index={index} />
                    <span>{item.name}</span>
                  </button>
                ))}
              </div>
            </div>
            {effectPresets}
          </BraceledDesignerCallout>
        ) : <>{tools}{effectPresets}</>}
      </div>
    </section>
  )
}
