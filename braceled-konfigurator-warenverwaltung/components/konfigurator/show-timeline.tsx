"use client"

import { useEffect, useRef, useState, type PointerEvent } from "react"
import { GripVertical, Pause, Play, SkipBack, Trash2 } from "lucide-react"
import type { ShowScene } from "@/lib/konfigurator/show-design"
import styles from "./show-designer.module.css"

export function displayShowTime(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
}

type DropTarget = { index: number; after: boolean }
type SceneDrag = {
  from: number
  pointer: number
  x: number
  y: number
  moved: boolean
  target: DropTarget | null
}

function SceneDuration({ seconds, index, onChange }: { seconds: number; index: number; onChange: (seconds: number) => void }) {
  const [input, setInput] = useState<string | null>(null)
  return (
    <label className={styles.cueDuration}>
      <input type="number" min={1} max={600} step={1}
        aria-label={`Dauer Szene ${index + 1} in Sekunden`}
        value={input ?? seconds}
        onChange={(event) => {
          const field = event.currentTarget
          setInput(field.value)
          if (field.validity.valid && Number.isInteger(field.valueAsNumber)) onChange(field.valueAsNumber)
        }}
        onBlur={() => setInput(null)}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur() }} />
      <span aria-hidden="true">s</span>
    </label>
  )
}

export function ShowTimeline({
  scenes, position, activeScene, editingScene, playing,
  onToggle, onSeek, onEdit, onMove, onRemove, onDuration,
}: {
  scenes: readonly ShowScene[]
  position: number
  activeScene: number | null
  editingScene: number | null
  playing: boolean
  onToggle: () => void
  onSeek: (seconds: number) => void
  onEdit: (index: number) => void
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
  onDuration: (index: number, seconds: number) => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const gesture = useRef<SceneDrag | null>(null)
  const suppressClick = useRef(false)
  const [target, setTarget] = useState<DropTarget | null>(null)

  let time = 0
  const cues = scenes.map((scene) => {
    const start = time
    time += scene.seconds
    return { scene, start, end: time }
  })
  const duration = time
  const playingScene = playing && activeScene !== null ? cues[activeScene] : null

  useEffect(() => {
    if (!playing || activeScene === null) return
    const strip = track.current
    const block = strip?.querySelector(`[data-cue-x="${activeScene}"]`)
    if (strip && block) {
      const frame = strip.getBoundingClientRect()
      const item = block.getBoundingClientRect()
      strip.scrollLeft += Math.min(0, item.left - frame.left) + Math.max(0, item.right - frame.right)
    }
  }, [playing, activeScene])

  function startDrag(event: PointerEvent<HTMLButtonElement>, from: number) {
    if (!event.isPrimary || event.button !== 0) return
    suppressClick.current = false
    if (scenes.length < 2) return
    gesture.current = { from, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, target: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function dragOver(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return
      drag.moved = true
      suppressClick.current = true
    }
    const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-cue-x]")
    if (!element || !track.current?.contains(element)) {
      drag.target = null
      setTarget(null)
      return
    }
    const box = element.getBoundingClientRect()
    const after = event.clientX >= box.left + box.width / 2
    const index = Number(element.dataset.cueX)
    drag.target = { index, after }
    setTarget((current) => current?.index === index && current.after === after ? current : drag.target)
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>, drop: boolean) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    gesture.current = null
    setTarget(null)
    if (drop && drag.moved && drag.target) {
      const boundary = drag.target.index + (drag.target.after ? 1 : 0)
      const destination = boundary > drag.from ? boundary - 1 : boundary
      if (destination !== drag.from) onMove(drag.from, destination)
    }
  }

  return (
    <section className={styles.timelinePanel} aria-label="Show-Zeitleiste">
      <div className={styles.sceneBar}>
        <h2>Zeitleiste</h2>
        <span className={styles.secondary}>{displayShowTime(duration)}</span>
      </div>
      {playingScene && (
        <p className={styles.nowPlaying} role="status">Läuft · Szene {(activeScene ?? 0) + 1} · {playingScene.scene.name}</p>
      )}
      {cues.length ? (
        <div ref={track} className={styles.timelineTrack} role="group" aria-label="Szenenabfolge">
          {cues.map(({ scene, start, end }, index) => {
            const running = Boolean(playingScene && activeScene === index)
            return (
              <div key={index} className={styles.cueColumn} style={{ flexGrow: scene.seconds }}
                data-cue-x={index} data-drop={target?.index === index ? target.after ? "after" : "before" : undefined}
                data-editing={editingScene === index} data-running={running}>
                <div className={styles.cueHeader}>
                  <button type="button" className={styles.cueSelect}
                    style={{ "--cue-progress": `${activeScene === index ? Math.min(100, Math.max(0, 100 * (position - start) / scene.seconds)) : 0}%` } as React.CSSProperties}
                    aria-label={`${scene.name} öffnen · Szene ${index + 1} ab ${displayShowTime(start)}`}
                    aria-pressed={editingScene === index}
                    aria-current={running ? "step" : undefined}
                    title="Öffnen. Zum Verschieben ziehen oder Pfeil links/rechts drücken."
                    onPointerDown={(event) => startDrag(event, index)}
                    onPointerMove={dragOver}
                    onPointerUp={(event) => endDrag(event, true)}
                    onPointerCancel={(event) => endDrag(event, false)}
                    onLostPointerCapture={(event) => endDrag(event, false)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
                      event.preventDefault()
                      onMove(index, index + (event.key === "ArrowLeft" ? -1 : 1))
                    }}
                    onClick={(event) => {
                      if (suppressClick.current && event.detail > 0) {
                        suppressClick.current = false
                        return
                      }
                      onEdit(index)
                    }}>
                    <GripVertical size={14} aria-hidden="true" />
                    <span><strong>{scene.name}</strong><small>{displayShowTime(start)}–{displayShowTime(end)}</small></span>
                  </button>
                  <div className={styles.cueMeta}>
                    <SceneDuration index={index} seconds={scene.seconds} onChange={(seconds) => onDuration(index, seconds)} />
                    <button type="button" title="Szene entfernen" aria-label={`Szene ${index + 1} entfernen`} onClick={() => onRemove(index)}>
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      ) : <p className={styles.secondary}>Hier erscheinen deine gespeicherten Szenen.</p>}
      <div className={styles.transport}>
        <button type="button" disabled={!duration} aria-label="Show zurück zum Anfang" onClick={() => onSeek(0)}><SkipBack size={16} /></button>
        <button type="button" disabled={!duration} className={styles.primary} onClick={onToggle}>
          {playing ? <Pause size={16} /> : <Play size={16} />}{playing ? "Pause" : "Show abspielen"}
        </button>
        <input type="range" aria-label="Position in der Show" disabled={!duration} min={0} max={duration} step={0.1}
          value={Math.min(position, duration)} onChange={(event) => onSeek(event.currentTarget.valueAsNumber)} />
        <span className={styles.secondary}>{displayShowTime(position)} / {displayShowTime(duration)}</span>
      </div>
    </section>
  )
}
