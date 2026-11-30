"use client"

import { Circle, Sparkles, Vote } from "lucide-react"
import { getShowCommandLabel, VOTE_COLORS, type ShowCommand, type ShowScene } from "@/lib/konfigurator/show-design"
import styles from "./show-designer.module.css"

const colors = [
  ["Rot", "#ff0000"], ["Grün", "#00ff00"], ["Blau", "#0000ff"], ["Violett", "#aa00ff"],
  ["Gelb", "#ffff00"], ["Cyan", "#00ffff"], ["Weiß", "#ffffff"],
] as const

const specialEffects = [
  { effect: "vote", label: "Abstimmung", icon: Vote },
  { effect: "randomStrobe", label: "Strobe", icon: Sparkles },
  { effect: "off", label: "Off", icon: Circle },
] as const

const standardEffects = [
  { effect: "steady", label: "Leuchten" },
  { effect: "blink", speed: 2, label: "Langsam blinken" },
  { effect: "blink", speed: 9, label: "Schnell blinken" },
] as const

export function ShowLightingControls({
  scene, command, standard, label, onChange,
}: {
  scene: ShowScene
  command: ShowCommand
  standard: boolean
  label: string
  onChange: (patch: Partial<ShowCommand>, activateDark?: boolean) => void
}) {
  const voting = command.effect === "vote" || (scene.mode === "vote" && !command.overrideMode && command.effect !== "off")
  const choices = command.effect === "vote" ? command.voteOptions ?? 2 : scene.voteOptions ?? 2
  const intensity = command.intensity ?? 100
  const palette = (
    <div className={styles.colorOptions} role="group" aria-label="Farbpalette">
      {colors.map(([name, color]) => (
        <button key={color} type="button" aria-label={name} title={name} aria-pressed={command.color === color}
          style={{ "--control-color": color } as React.CSSProperties} onClick={() => onChange({ color }, true)} />
      ))}
    </div>
  )

  return (
    <section className={styles.matrixParameters} aria-label={label}>
      <div className={styles.matrixCell}>
        {standard ? palette : (
          <>
            <label>
              <span className={styles.matrixFieldName}>Farbe</span>
              <span className={styles.colorField}>
                <input type="color" aria-label="Farbe" value={command.color}
                  onInput={(event) => onChange({ color: event.currentTarget.value }, true)} />
                <span aria-hidden="true">{command.color.toUpperCase()}</span>
              </span>
            </label>
            <details className={styles.more}>
              <summary>Farbpalette</summary>
              {palette}
            </details>
          </>
        )}
      </div>
      {!standard && (
        <>
          <label className={styles.matrixCell}>
            <span className={styles.matrixValue}><span className={styles.matrixFieldName}>Helligkeit</span>{intensity} %</span>
            <input type="range" min={0} max={100} value={intensity} aria-label="Helligkeit"
              onChange={(event) => onChange({ intensity: event.currentTarget.valueAsNumber }, true)} />
          </label>
          <label className={`${styles.matrixCell} ${styles.matrixSpeed}`}>
            <span className={styles.matrixValue}><span className={styles.matrixFieldName}>Strobe-Tempo</span>{command.speed}/10</span>
            <input type="range" min={1} max={10} value={command.speed} aria-label="Strobe-Tempo"
              onChange={(event) => onChange({ effect: "randomStrobe", speed: event.currentTarget.valueAsNumber, overrideMode: true })} />
            <span className={styles.rangeEnds}><span>Langsam</span><span>Schnell</span></span>
          </label>
        </>
      )}
      <div className={`${styles.matrixCell} ${styles.matrixEffects}`}>
        <div className={styles.matrixValue}>
          <span className={styles.matrixFieldName}>Effekte</span>
          <span className={styles.groupEffect}>{getShowCommandLabel(scene, command)}</span>
        </div>
        <div className={styles.groupToggles} role="group" aria-label="Sonderfunktionen">
          {specialEffects.filter(({ effect }) => !standard || effect === "off").map(({ effect, label, icon: Icon }) => {
            const active = effect === "vote" ? voting : command.effect === effect || (effect === "randomStrobe" && command.effect === "strobe")
            return (
              <button type="button" key={effect} aria-pressed={active} onClick={() =>
                onChange({ effect: active ? "steady" : effect, overrideMode: true })}>
                <Icon size={15} aria-hidden="true" />{label}
              </button>
            )
          })}
          {standard && standardEffects.map(({ label, ...patch }) => (
            <button type="button" key={label} onClick={() => onChange({ ...patch, overrideMode: true })}>{label}</button>
          ))}
        </div>
        {!standard && <details className={styles.more}>
          <summary>Weitere Effekte</summary>
          <div className={styles.actions}>
            {standardEffects.map(({ label, ...patch }) => (
              <button type="button" key={label} onClick={() => onChange({ ...patch, overrideMode: true })}>{label}</button>
            ))}
          </div>
        </details>}

        {!standard && voting && (
          <div className={styles.controlGroup}>
            <div className={styles.actions} role="group" aria-label="Antwortfarben">
              {[2, 3, 4].map((count) => (
                <button key={count} type="button" aria-pressed={choices === count}
                  onClick={() => onChange({ effect: "vote", voteOptions: count, overrideMode: true })}>{count} Farben</button>
              ))}
            </div>
            <p className={styles.voteSwatches} aria-label={`Antwortfarben: ${VOTE_COLORS.slice(0, choices).map(({ label }) => label).join(", ")}`}>
              {VOTE_COLORS.slice(0, choices).map(({ label, color }) =>
                <span key={color} className={styles.dot} style={{ background: color }} title={label} />,
              )}
            </p>
          </div>
        )}
      </div>
    </section>
  )
}
