"use client"

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react"
import { useRouter } from "next/navigation"
import { Plus } from "lucide-react"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { GruppenVerteilungsSlider } from "@/components/konfigurator/gruppen-verteilungs-slider"
import { DesignerNavigation } from "@/components/konfigurator/designer-navigation"
import type { DesignerArtwork } from "@/components/landing/braceled-preview-scene"
import { DEFAULT_LOGO_PLACEMENT, PRINT_WINDOW } from "@/components/landing/braceled-preview-options"
import { LOCAL_DRAFT_LOGO_ID, LOCAL_DRAFT_LOGO_KEY, loadDesignerDraft, saveDesignerDraft } from "@/lib/konfigurator/designer-draft"
import { equalSplitToMenge, GRUPPEN_SEGMENT_COLORS, gruppenVerteilungGueltig, maxGruppenAnzahl, normalizeGruppenGroessen } from "@/lib/konfigurator/gruppen-config"
import { getProbedruckOptions, MAX_MENGE, MIN_MENGE, MENGE_STEP, normalizeProbedruckOption, PRODUCT_OPTIONS, STATION_OPTIONS, TEXTILBAND_DRUCK_INFO, TEXTILBAND_MAX_GRUPPEN, type ProbedruckOption } from "@/lib/konfigurator/product-info"
import {
  createShowScene, isStandardShowScene, showDesignSchema, showSceneForGroups, showScenesForGroups, showStationProblem, timelinePosition,
  type ShowCommand, type ShowDesign, type ShowMode, type ShowScene,
} from "@/lib/konfigurator/show-design"
import { configuratorLogoUrl, MAX_LOGO_BYTES, MAX_LOGO_SIZE_MB } from "@/lib/konfigurator/logo-upload"
import type { QuoteConfig } from "@/lib/konfigurator/types"
import { ShowLightingControls } from "./show-lighting-controls"
import { displayShowTime, ShowTimeline } from "./show-timeline"
import { ShowStage } from "./show-stage"
import styles from "./show-designer.module.css"

const steps = ["Bänder & Druck", "Lichtshow", "Anfrage"]
const sceneTemplates = [
  { mode: "groups", label: "Auftakt", seconds: 4, description: "Jede Gruppe leuchtet in einer eigenen Farbe." },
  { mode: "wave", label: "Laola", seconds: 5, description: "Eine Lichtwelle läuft von Gruppe zu Gruppe." },
  { mode: "rainbow", label: "Regenbogen", seconds: 6, description: "Die Gruppen bilden farbige Zonen." },
  { mode: "ocean", label: "Ozean-Atmung", seconds: 8, description: "Blautöne pulsieren sanft." },
  { mode: "winner", label: "Gewinnspiel", seconds: 6, description: "Nach dem Blinken bleibt ein Gewinnerband an." },
  { mode: "vote", label: "Abstimmung", seconds: 8, description: "Einzelne Bänder leuchten nach und nach in den Antwortfarben auf." },
  { mode: "crowdStrobe", label: "Strobe", seconds: 3, description: "Die Bänder blitzen in allen Gruppen unabhängig voneinander." },
  { mode: "groupStrobe", label: "Gruppen-Strobe", seconds: 4, description: "Die Bänder blitzen unabhängig in ausgewählten Gruppen." },
  { mode: "wipe", label: "Lauflicht", seconds: 5, description: "Die Gruppen schalten nacheinander ein." },
  { mode: "timer", label: "Pausen-Timer", seconds: 12, description: "Der Countdown wechselt von Grün über Gelb zu Rot." },
] as const satisfies readonly { mode: ShowMode; label: string; seconds: number; description: string }[]

const animatedModes = new Set<ShowMode>(["activate", "wave", "wipe", "visualize", "silent", "winner", "teamWinner", "wheel", "timer", "vote"])
const initialShow: ShowDesign = { version: 1, name: "Meine Lichtshow", scenes: [] }

const demoColors = ["#f351aa", "#39caff", "#ffd157"]
const proDemoShow: ShowDesign = {
  version: 1,
  name: "PRO-Beispielshow",
  scenes: [
    { ...createShowScene("groups", 3), name: "Auftakt", seconds: 4 },
    { ...createShowScene("wave", 3), name: "Laola", seconds: 5 },
    { ...createShowScene("winner", 3), name: "Gewinnspiel", seconds: 6, winnerGroup: 2 },
  ].map((scene) => ({
    ...scene,
    commands: scene.commands.map((command, index) => ({
      ...command, color: demoColors[index], nextColor: demoColors[(index + 1) % demoColors.length],
    })),
  })),
}

function initialDraft(proDemo: boolean): QuoteConfig {
  return {
    produkt: "armband", variante: "standard", modus: "kauf", menge: 300, gruppen: 3,
    gruppenGroessen: [100, 100, 100], druck: false, station: "pro", stationModus: "miete",
    lieferzeit: "standard", lieferpaket: "regulaer", land: "DE", showDesign: proDemo ? proDemoShow : initialShow,
  }
}

function groupLimit(config: QuoteConfig) {
  return Math.min(maxGruppenAnzahl(config.menge), config.produkt === "textilband" ? TEXTILBAND_MAX_GRUPPEN : Infinity)
}

function sizeDraft(config: QuoteConfig, groups: number, show: ShowDesign): QuoteConfig {
  const count = config.station === "pro" ? Math.max(1, Math.min(groups, groupLimit(config))) : 1
  const sizes = normalizeGruppenGroessen({ ...config, gruppen: count })
  return {
    ...config, gruppen: count, gruppenGroessen: sizes,
    showDesign: showScenesForGroups({
      ...show,
      placement: show.placement && { ...DEFAULT_LOGO_PLACEMENT, size: show.placement.size },
    }, count),
  }
}

function prepareScene(mode: ShowMode, groups: number, sequence: number, grouped: boolean): ShowScene {
  const scene = createShowScene(mode, groups)
  if (mode === "free") {
    scene.name = `Szene ${sequence}`
    scene.commands = scene.commands.map((command) => ({ ...command, effect: "off" }))
  }
  if (!grouped) scene.commands[0].color = "#ffffff"
  return scene
}

export function WristbandDesigner({ email, localPreview, proDemo = false }: {
  email: string
  localPreview: boolean
  proDemo?: boolean
}) {
  const router = useRouter()
  const logoStorageKey = proDemo ? `${LOCAL_DRAFT_LOGO_KEY}:pro-demo` : LOCAL_DRAFT_LOGO_KEY
  const [config, setConfig] = useState(() => initialDraft(proDemo))
  const [step, setStep] = useState(proDemo ? 1 : 0)
  const [workingScene, setWorkingScene] = useState(() => proDemo ? proDemoShow.scenes[0] : prepareScene("free", 3, 1, true))
  const [workingIndex, setWorkingIndex] = useState<number | null>(proDemo ? 0 : null)
  const [sceneNameInput, setSceneNameInput] = useState<string | null>(null)
  const [sceneEdited, setSceneEdited] = useState(false)
  const [showOnTimeline, setShowOnTimeline] = useState(proDemo)
  const [highlightGroup, setHighlightGroup] = useState<number | null>(null)
  const [highlightTime, setHighlightTime] = useState(0)
  const [saveName, setSaveName] = useState<string | null>(null)
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [draftLoaded, setDraftLoaded] = useState(false)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [localImage, setLocalImage] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [previewCycle, setPreviewCycle] = useState(0)
  const uploadId = useRef(0)
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const sceneHeading = useRef<HTMLHeadingElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const show = config.showDesign ?? initialShow
  const groups = config.gruppenGroessen ?? equalSplitToMenge(config.menge, config.gruppen)
  const grouped = config.station === "pro"
  const textil = config.produkt === "textilband"
  const active = timelinePosition(show.scenes, position)
  const scene = useMemo(() => showSceneForGroups(workingScene, groups.length), [workingScene, groups.length])
  const sceneName = sceneNameInput ?? scene.name
  const sceneHasChanges = sceneEdited || sceneName !== scene.name
  const sceneLimitReached = show.scenes.length >= 48
  const canSaveScene = Boolean(sceneName.trim()) && (workingIndex !== null || !sceneLimitReached)
  const canStartAfterSave = show.scenes.length + (workingIndex === null ? 1 : 0) < 48
  const setupScene = useMemo(() => {
    const preview = createShowScene("free", groups.length)
    preview.commands = preview.commands.map((command, index) => ({
      ...command,
      color: grouped ? GRUPPEN_SEGMENT_COLORS[index % GRUPPEN_SEGMENT_COLORS.length] : "#ffffff",
      effect: highlightGroup === index ? "blink" : "steady",
      speed: 7,
    }))
    return preview
  }, [groups.length, grouped, highlightGroup])
  const timelineScene = showOnTimeline ? show.scenes[active.index] : undefined
  const stageScene = step === 0 ? setupScene : timelineScene ?? scene
  const liveScene = step === 1 && !timelineScene && scene.commands.some(({ effect, overrideMode }) =>
    ["fade", "crossfade", "pulse", "blink", "strobe", "randomStrobe", "vote"].includes(effect) ||
    (effect !== "off" && !overrideMode && animatedModes.has(scene.mode)),
  )
  const stageTime = step === 0 ? highlightTime : timelineScene ? active.elapsed : 0
  const station = STATION_OPTIONS.find((option) => option.value === config.station)
  const stationProblem = showStationProblem(show, config.station, config.gruppen)
  const duration = show.scenes.reduce((sum, item) => sum + item.seconds, 0)
  const artwork = useMemo<DesignerArtwork | null>(() =>
    image && config.druck && config.produkt === "armband" && config.druckArt !== "vollflaechig"
      ? { image, ...DEFAULT_LOGO_PLACEMENT, size: show.placement?.size ?? DEFAULT_LOGO_PLACEMENT.size } : null,
  [image, config.druck, config.produkt, config.druckArt, show.placement])

  useEffect(() => {
    const saved = loadDesignerDraft(email)
    if (saved) {
      const grouped = saved.station === "pro"
      const previous = saved.showDesign ?? initialShow
      if (!grouped && previous.scenes.some((scene) => !isStandardShowScene(scene))) {
        if (!loadDesignerDraft(email, "pro")) saveDesignerDraft(email, { ...saved, station: "pro", stationModus: "miete" }, "pro")
      }
      const compatible = grouped ? previous : { ...previous, scenes: previous.scenes.filter(isStandardShowScene) }
      const next = sizeDraft(saved, saved.gruppen || 1, compatible)
      setConfig(next)
      const firstDemoScene = proDemo ? next.showDesign?.scenes[0] : undefined
      setWorkingScene(firstDemoScene ?? prepareScene("free", next.gruppen, compatible.scenes.length + 1, next.station === "pro"))
      setSceneNameInput(null)
      if (proDemo) {
        setWorkingIndex(firstDemoScene ? 0 : null)
        setShowOnTimeline(Boolean(firstDemoScene))
      }
    }
    if (localPreview) {
      try { setLocalImage(localStorage.getItem(logoStorageKey)) } catch { /* optional storage */ }
    }
    setDraftLoaded(true)
  }, [email, localPreview, logoStorageKey, proDemo])

  useEffect(() => {
    if (!draftLoaded || !showDesignSchema.safeParse(config.showDesign).success) return
    if (!saveDesignerDraft(email, config)) return
    if (localPreview) {
      try {
        if (localImage && config.druck) localStorage.setItem(logoStorageKey, localImage)
        else localStorage.removeItem(logoStorageKey)
      } catch { /* The manual save reports storage failures. */ }
    }
  }, [draftLoaded, config, email, localPreview, localImage, logoStorageKey])

  useEffect(() => {
    if (!sceneHasChanges) return
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warnBeforeLeaving)
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving)
  }, [sceneHasChanges])

  const logoUrl = localPreview ? localImage : config.logoId ? configuratorLogoUrl(config.logoId) : null
  useEffect(() => {
    setImage(null)
    if (!logoUrl) return
    let cancelled = false
    const next = new window.Image()
    next.src = logoUrl
    void next.decode().then(() => { if (!cancelled) setImage(next) })
      .catch(() => { if (!cancelled) setError("Das gespeicherte Motiv konnte nicht geladen werden.") })
    return () => { cancelled = true }
  }, [logoUrl])

  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    const timer = window.setInterval(() => {
      const now = performance.now()
      const delta = (now - last) / 1000
      last = now
      setPosition((current) => Math.min(duration, current + delta))
    }, 40)
    return () => window.clearInterval(timer)
  }, [playing, duration])

  useEffect(() => {
    if (position >= duration && playing) setPlaying(false)
  }, [position, duration, playing])

  useEffect(() => {
    if (step !== 0 || highlightGroup === null) return
    const start = performance.now()
    const timer = window.setInterval(() => setHighlightTime((performance.now() - start) / 1000), 40)
    return () => window.clearInterval(timer)
  }, [step, highlightGroup])

  function updateHighlight(index: number | null) {
    setHighlightTime(0)
    setHighlightGroup(index)
  }

  function seek(seconds: number) {
    setPlaying(false)
    setShowOnTimeline(true)
    setPosition(seconds)
  }

  function updateScene(patch: Partial<ShowScene>) {
    setSceneEdited(true)
    setNotice("")
    setPlaying(false)
    setShowOnTimeline(false)
    setWorkingScene({ ...scene, ...patch })
  }

  function focusSceneEditor() {
    sceneHeading.current?.focus({ preventScroll: true })
    sceneHeading.current?.scrollIntoView({ block: "start" })
  }

  function requireSavedScene() {
    if (!sceneHasChanges) return true
    setError("Bitte speichere oder verwirf zuerst die Änderungen an der Szene.")
    setStep(1)
    return false
  }

  function discardSceneChanges() {
    setWorkingScene(workingIndex === null
      ? prepareScene("free", groups.length, show.scenes.length + 1, grouped)
      : show.scenes[workingIndex])
    setSceneEdited(false)
    setSceneNameInput(null)
    setError("")
    setNotice("")
  }

  function showScene(index: number) {
    if (workingIndex !== index && !requireSavedScene()) return
    seek(show.scenes.slice(0, index).reduce((sum, item) => sum + item.seconds, 0))
    setShowOnTimeline(false)
    setPreviewCycle((cycle) => cycle + 1)
    setNotice("")
    focusSceneEditor()
    if (workingIndex === index) return
    setWorkingScene(show.scenes[index])
    setWorkingIndex(index)
    setSceneNameInput(null)
  }

  function prepare(mode: ShowMode, template?: { label: string; seconds: number }) {
    if (!requireSavedScene()) return
    const next = prepareScene(mode, groups.length, show.scenes.length + 1, grouped)
    setNotice("")
    setPlaying(false)
    setShowOnTimeline(false)
    setWorkingScene(template ? { ...next, name: template.label, seconds: template.seconds } : next)
    setSceneEdited(Boolean(template))
    setWorkingIndex(null)
    setSceneNameInput(null)
    setPreviewCycle((cycle) => cycle + 1)
    focusSceneEditor()
  }

  function commitScene(startNew: boolean) {
    if (!canSaveScene || (startNew && !canStartAfterSave)) return
    const savedScene = { ...scene, name: sceneName.trim() }
    const index = workingIndex ?? show.scenes.length
    const scenes = workingIndex === null ? [...show.scenes, savedScene]
      : show.scenes.map((item, i) => i === workingIndex ? savedScene : item)
    setConfig({ ...config, showDesign: { ...show, scenes } })
    setSceneNameInput(null)
    seek(scenes.slice(0, index).reduce((sum, item) => sum + item.seconds, 0))
    setShowOnTimeline(false)
    setNotice("Szene gespeichert.")
    setSceneEdited(false)
    setError("")
    if (startNew) {
      setWorkingScene(prepareScene("free", groups.length, scenes.length + 1, grouped))
      setWorkingIndex(null)
      setPreviewCycle((cycle) => cycle + 1)
      focusSceneEditor()
    } else {
      setWorkingScene(savedScene)
      setWorkingIndex(index)
    }
  }

  function keepPlaybackScene(scenes: ShowScene[], newIndex: number) {
    if (!showOnTimeline) return
    const start = scenes.slice(0, newIndex).reduce((sum, item) => sum + item.seconds, 0)
    const localTime = Math.min(active.elapsed, scenes[newIndex].seconds - 0.001)
    setPosition(start + localTime)
  }

  function changeOrder(from: number, to: number) {
    if (from === to || from < 0 || from >= show.scenes.length || to < 0 || to >= show.scenes.length) return
    const scenes = [...show.scenes]
    const [moved] = scenes.splice(from, 1)
    scenes.splice(to, 0, moved)
    function newIndex(index: number) {
      if (index === from) return to
      if (index > from && index <= to) return index - 1
      if (index < from && index >= to) return index + 1
      return index
    }
    setConfig({ ...config, showDesign: { ...show, scenes } })
    if (workingIndex !== null) setWorkingIndex(newIndex(workingIndex))
    keepPlaybackScene(scenes, newIndex(active.index))
  }

  function changeDuration(index: number, seconds: number) {
    if (seconds === show.scenes[index].seconds) return
    const scenes = show.scenes.map((item, i) => i === index ? { ...item, seconds } : item)
    setConfig({ ...config, showDesign: { ...show, scenes } })
    if (workingIndex === index) setWorkingScene((current) => ({ ...current, seconds }))
    keepPlaybackScene(scenes, active.index)
  }

  function removeScene(index: number) {
    if (workingIndex === index && !requireSavedScene()) return
    const scenes = show.scenes.filter((_, i) => i !== index)
    setConfig({ ...config, showDesign: { ...show, scenes } })
    seek(0)
    if (workingIndex === index) {
      setWorkingIndex(null)
      setWorkingScene(prepareScene("free", groups.length, scenes.length + 1, grouped))
      setSceneNameInput(null)
    } else if (workingIndex !== null && workingIndex > index) {
      setWorkingIndex(workingIndex - 1)
    }
  }

  function goToStep(index: number) {
    if (index !== 1 && !requireSavedScene()) return
    setPlaying(false)
    setHighlightGroup(null)
    setStep(index)
    stepHeading.current?.focus()
  }

  function updateCommand(group: number, patch: Partial<ShowCommand>, activateDark = false) {
    setSceneEdited(true)
    setNotice("")
    setPlaying(false)
    setShowOnTimeline(false)
    if (patch.effect === "vote") setPreviewCycle((cycle) => cycle + 1)
    setWorkingScene((current) => {
      const currentScene = showSceneForGroups(current, groups.length)
      return {
        ...currentScene,
        commands: currentScene.commands.map((item) => {
          if (item.group !== group) return item
          if (activateDark && currentScene.mode === "free" && item.effect === "off" && !item.overrideMode) {
            return { ...item, effect: "steady", overrideMode: true, ...patch }
          }
          return { ...item, ...patch }
        }),
      }
    })
  }

  function changeStation(next: string) {
    const nextGrouped = next === "pro"
    const base = {
      ...config, station: next, stationModus: nextGrouped ? "miete" : config.stationModus,
      techniker: nextGrouped && config.techniker,
      vorprogrammiertZusenden: nextGrouped && config.vorprogrammiertZusenden,
      repeaterBasisstation: nextGrouped && config.repeaterBasisstation,
    }
    if (nextGrouped === grouped) {
      setConfig(base)
      return
    }
    if (!saveDesignerDraft(email, config, grouped ? "pro" : "standard")) {
      setError("Der aktuelle Szenenplan konnte nicht gespeichert werden.")
      return
    }
    const saved = loadDesignerDraft(email, nextGrouped ? "pro" : "standard")
    const scenes = saved?.showDesign?.scenes ?? (nextGrouped ? show.scenes : show.scenes.filter(isStandardShowScene))
    const nextConfig = sizeDraft(
      { ...base, gruppenGroessen: saved?.gruppenGroessen },
      nextGrouped ? saved?.gruppen ?? Math.min(3, groupLimit(base)) : 1,
      { ...show, scenes },
    )
    setConfig(nextConfig)
    setWorkingScene(prepareScene("free", nextConfig.gruppen, scenes.length + 1, nextGrouped))
    setWorkingIndex(null)
    setSceneNameInput(null)
    setHighlightGroup(null)
    setPosition(0)
    setShowOnTimeline(false)
    setError("")
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ""
    if (!file) return
    const id = ++uploadId.current
    setError("")
    setUploading(true)
    try {
      if (file.type !== "image/png") throw new Error("Bitte wähle eine PNG-Datei.")
      if (file.size > MAX_LOGO_BYTES) {
        throw new Error(`Das Motiv darf bis zu ${MAX_LOGO_SIZE_MB} MB groß sein.`)
      }
      if (localPreview) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = reject
          reader.readAsDataURL(file)
        })
        if (id !== uploadId.current) return
        setLocalImage(dataUrl)
        setConfig((current) => ({ ...current, logoId: LOCAL_DRAFT_LOGO_ID }))
      } else {
        const body = new FormData()
        body.append("file", file)
        const response = await fetch("/api/konfigurator/logo", { method: "POST", body })
        const data = await response.json()
        if (!response.ok || !data.logoId) throw new Error(data.error || "Der Upload ist fehlgeschlagen.")
        if (id !== uploadId.current) return
        setConfig((current) => ({ ...current, logoId: data.logoId }))
      }
      setConfig((current) => ({ ...current, druck: true, druckArt: "logo" }))
    } catch (cause) {
      if (id === uploadId.current) setError(cause instanceof Error ? cause.message : "Das Motiv konnte nicht geladen werden.")
    } finally {
      if (id === uploadId.current) setUploading(false)
    }
  }

  function save(name = show.name) {
    if (!requireSavedScene()) return false
    setNotice("")
    setError("")
    const validated = showDesignSchema.safeParse({ ...show, name })
    if (!validated.success) {
      setError("Bitte gib der Show einen Namen.")
      return false
    }
    if (!saveDesignerDraft(email, { ...config, showDesign: validated.data })) {
      setError("Der Browser konnte den Entwurf nicht speichern.")
      return false
    }
    if (localPreview) {
      try {
        if (localImage && config.druck) localStorage.setItem(logoStorageKey, localImage)
        else localStorage.removeItem(logoStorageKey)
      } catch {
        setError("Der Show-Entwurf ist gespeichert. Der Browser konnte das Logo nicht speichern.")
        return false
      }
    }
    if (show.name !== validated.data.name) setConfig({ ...config, showDesign: validated.data })
    setNotice("Entwurf auf diesem Gerät gespeichert.")
    return true
  }

  function openConfigurator() {
    if (!uploading && save()) router.push(proDemo ? "/konfigurator/designer" : "/konfigurator")
  }

  function download() {
    if (!requireSavedScene()) return
    const file = new Blob([JSON.stringify({ ...config, ...(localPreview && localImage ? { previewLogo: localImage } : {}) }, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(file)
    const link = document.createElement("a")
    link.href = url
    link.download = "braceled-show.json"
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  const stage = (
    <ShowStage scene={stageScene} seconds={stageTime} groups={groups} artwork={artwork}
      product={config.produkt} grouped={grouped} live={liveScene} previewCycle={previewCycle}
      highlight={step === 0 ? highlightGroup : null}
      groupControls={step === 1 ? scene.commands.map((command) => (
        <ShowLightingControls key={command.group} scene={scene} command={command}
          label={grouped ? `Gruppe ${command.group + 1}` : "Alle Bänder"}
          standard={!grouped}
          onChange={(patch, activateDark) => updateCommand(command.group, patch, activateDark)} />
      )) : undefined} />
  )

  const editor = (
    <div className={`${styles.layout}${step === 1 ? ` ${styles.wideLayout}` : ""}`}>
      {step !== 1 && <div className={styles.previewColumn}>{stage}</div>}
      <section className={styles.wizard} aria-label="Show-Wizard">
        <div className={styles.stepHeader}>
          <h2 ref={stepHeading} tabIndex={-1}>{steps[step]}</h2>
          <span className={styles.secondary}>Schritt {step + 1} von {steps.length}</span>
        </div>
        {step === 0 && (
          <div className={styles.step}>
            <label>LED-Produkt
              <select value={config.produkt} disabled={uploading} onChange={(event) => {
                const produkt = event.currentTarget.value
                setConfig(sizeDraft({ ...config, produkt, variante: "standard",
                  kanalanzahl: produkt === "textilband" ? 40 : undefined,
                  druckTextilband: produkt === "textilband" && config.druckTextilband,
                  logoId: undefined }, groups.length, show))
                setLocalImage(null)
              }}>
                {PRODUCT_OPTIONS.filter((product) => product.available).map((product) =>
                  <option key={product.value} value={product.value}>{product.label}</option>)}
              </select>
            </label>
            <div className={styles.fields}>
              <label>Stückzahl
                <select value={config.menge} onChange={(event) => setConfig(sizeDraft({ ...config, menge: Number(event.target.value) }, groups.length, show))}>
                  {Array.from({ length: (MAX_MENGE - MIN_MENGE) / MENGE_STEP + 1 }, (_, index) => MIN_MENGE + index * MENGE_STEP)
                    .map((quantity) => <option key={quantity}>{quantity}</option>)}
                </select>
              </label>
              {grouped && (
                <label>Gruppen
                  <select value={groups.length} onChange={(event) => {
                    updateHighlight(null)
                    setConfig(sizeDraft(config, Number(event.target.value), show))
                  }}>
                    {Array.from({ length: groupLimit(config) }, (_, index) => <option key={index}>{index + 1}</option>)}
                  </select>
                </label>
              )}
              <label>Kauf oder Miete
                <select disabled={uploading} value={config.modus} onChange={(event) => {
                  const modus = event.target.value
                  if (modus === "miete") setLocalImage(null)
                  setConfig({ ...config, modus, druck: modus === "kauf" && config.druck,
                    logoId: modus === "kauf" ? config.logoId : undefined,
                    probedruck: modus === "kauf" && config.probedruck,
                    probedruckOption: modus === "kauf" ? config.probedruckOption : "none" })
                }}>
                  <option value="kauf">Kaufen</option><option value="miete">Mieten</option>
                </select>
              </label>
            </div>
            {grouped && (
              <div className={`${styles.section} ${styles.distribution}`}>
                <GruppenVerteilungsSlider menge={config.menge} groessen={groups} onPreviewGroup={updateHighlight}
                  onChange={(gruppenGroessen) => {
                    if (gruppenVerteilungGueltig(gruppenGroessen, config.menge)) setConfig({ ...config, gruppenGroessen })
                  }} compact />
              </div>
            )}
            <div className={styles.section}>
              <label>Basisstation
                <select value={config.station} onChange={(event) => changeStation(event.currentTarget.value)}>
                  {STATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              {station && <p className={styles.secondary}>{station.description}</p>}
              {config.station === "eco" && (
                <label>ECO Handcontroller kaufen oder mieten
                  <select value={config.stationModus} onChange={(event) =>
                    setConfig({ ...config, stationModus: event.currentTarget.value })}>
                    <option value="kauf">Kaufen</option>
                    <option value="miete">Mieten</option>
                  </select>
                </label>
              )}
              {stationProblem && <p className={styles.secondary}>{stationProblem}</p>}
            </div>
            {(config.modus === "kauf" || textil) && (
              <div className={styles.section}>
                <label>{textil ? "Druck am LED-Element" : "Druckvariante"}
                  <select value={config.druck ? config.druckArt ?? "logo" : "none"} disabled={uploading || config.modus === "miete"} onChange={(event) => {
                    const type = event.target.value
                    if (type !== "logo") setLocalImage(null)
                    setConfig({ ...config, druck: type !== "none", druckArt: type === "vollflaechig" ? type : "logo",
                      logoId: type === "logo" ? config.logoId : undefined,
                      probedruck: type === "logo" && config.probedruck,
                      probedruckOption: type === "logo" ? config.probedruckOption : "none" })
                  }}>
                    <option value="none">{textil ? "LED-Element ohne Druck" : "Ohne Druck"}</option>
                    <option value="logo">Logo · {PRINT_WINDOW.width} × {PRINT_WINDOW.height} mm</option>
                    <option value="vollflaechig">Großflächiger Druck · 3 mm Rand</option>
                  </select>
                </label>
                {config.modus === "miete" && <p className={styles.secondary}>Das LED-Element kann beim Kauf bedruckt werden.</p>}
                {textil && (
                  <div className="rounded-md border border-current/20 p-3">
                    <label className="!flex items-center gap-2">
                      <input type="checkbox" checked={Boolean(config.druckTextilband)}
                        aria-describedby="designer-textilband-druck-hinweis"
                        onChange={(event) => setConfig({ ...config, druckTextilband: event.target.checked })} />
                      {TEXTILBAND_DRUCK_INFO.title}
                    </label>
                    <p className={styles.secondary} id="designer-textilband-druck-hinweis">{TEXTILBAND_DRUCK_INFO.description}</p>
                  </div>
                )}
                {config.druck && config.druckArt !== "vollflaechig" && (
                  <label>Logo für Druckvorschau
                    <input accept="image/png" type="file" onChange={(event) => void upload(event)} />
                    <span className={styles.secondary}>PNG, maximal {MAX_LOGO_SIZE_MB} MB</span>
                  </label>
                )}
                {config.druck && config.druckArt !== "vollflaechig" && (
                  <label>Probedruck
                    <select value={normalizeProbedruckOption(config)} onChange={(event) => {
                      const probedruckOption = event.currentTarget.value as ProbedruckOption
                      setConfig({ ...config, probedruckOption, probedruck: probedruckOption !== "none" })
                    }}>
                      {getProbedruckOptions(config.produkt).map((option) =>
                        <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </label>
                )}
                {config.druck && config.druckArt === "vollflaechig" && (
                  <p className={styles.secondary}>Das großflächige Motiv wird nach der Anfrage abgestimmt.</p>
                )}
                {artwork && (
                  <label>Logo-Größe · {artwork.size} %
                    <input type="range" min={15} max={100} value={artwork.size} onChange={(event) => {
                      const size = event.currentTarget.valueAsNumber
                      setConfig({ ...config, showDesign: { ...show, placement: { ...DEFAULT_LOGO_PLACEMENT, size } } })
                    }} />
                  </label>
                )}
              </div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className={styles.step}>
            <section className={`${styles.section} ${styles.sceneEditor}`} aria-label="Szeneneditor">
              <div className={styles.sceneBar}>
                <div>
                  <h3 ref={sceneHeading} tabIndex={-1}>{scene.name}</h3>
                  <p className={styles.secondary}>{workingIndex === null ? "Neue Szene" : `Szene ${workingIndex + 1} in der Zeitleiste`} · {scene.seconds} s</p>
                </div>
              </div>

              {stage}
              <div className={styles.sceneTools}>
                {grouped && (
                  <details className={styles.more}>
                    <summary>Fertige Szenen laden</summary>
                    <div className={styles.templateGrid}>
                      {sceneTemplates.map((template) => (
                        <button key={template.mode} type="button" aria-label={template.label}
                          onClick={() => prepare(template.mode, template)}>
                          <strong>{template.label}</strong>
                          <span>{template.description}</span>
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                <details className={styles.more}>
                  <summary>Szenendauer und Einstellungen</summary>
                  <label>Dauer in Sekunden
                    <input type="number" min={1} max={600} value={scene.seconds}
                      onChange={(event) => updateScene({ seconds: Math.max(1, Math.min(600, Math.round(event.currentTarget.valueAsNumber || 1))) })} />
                  </label>
                  {["winner", "teamWinner", "wheel"].includes(scene.mode) && (
                    <label>Gewinner-Gruppe in der Vorschau
                      <select value={scene.winnerGroup ?? groups.length - 1} onChange={(event) =>
                        updateScene({ winnerGroup: Number(event.currentTarget.value) })}>
                        {groups.map((_, index) => <option key={index} value={index}>Gruppe {index + 1}</option>)}
                      </select>
                    </label>
                  )}
                  {scene.mode === "stage" && <p className={styles.secondary}>Timing und Bühnensignal werden am DMX-Pult eingerichtet.</p>}
                </details>
                <form className={styles.sceneSave} onSubmit={(event) => {
                  event.preventDefault()
                  const submitter = (event.nativeEvent as SubmitEvent).submitter
                  commitScene(submitter?.getAttribute("value") === "new")
                }}>
                  <label>Szenenname
                    <input type="text" maxLength={80} required value={sceneName} onChange={(event) => {
                      setSceneNameInput(event.currentTarget.value)
                      setNotice("")
                    }} />
                  </label>
                  {sceneHasChanges && <p className={styles.secondary} role="status">Die Szene enthält ungespeicherte Änderungen.</p>}
                  <div className={styles.actions}>
                    <button type="button" disabled={sceneLimitReached} onClick={() => prepare("free")}>
                      <Plus size={16} aria-hidden="true" /> Neue Szene
                    </button>
                    <button className={styles.primary} type="submit" disabled={!canSaveScene}>Szene speichern</button>
                    <button type="submit" value="new" disabled={!canSaveScene || !canStartAfterSave}>Szene speichern und neue Szene</button>
                    {sceneHasChanges && <button type="button" onClick={discardSceneChanges}>Änderungen verwerfen</button>}
                  </div>
                </form>
                {notice && <p className={styles.secondary} role="status">{notice}</p>}
              </div>
            </section>
            <ShowTimeline scenes={show.scenes} position={position} activeScene={timelineScene ? active.index : null} editingScene={workingIndex}
              playing={playing}
              onToggle={() => {
                if (!playing && position >= duration) seek(0)
                setShowOnTimeline(true)
                setPlaying(!playing)
              }} onSeek={seek} onEdit={showScene} onMove={changeOrder} onRemove={removeScene} onDuration={changeDuration} />
          </div>
        )}

        {step === 2 && (
          <div className={styles.step}>
            <div className={styles.section}>
              <strong>{show.name || "Meine Lichtshow"}</strong>
              <p>{config.menge} Bänder · {grouped && `${groups.length} Gruppen · `}{show.scenes.length} {show.scenes.length === 1 ? "Szene" : "Szenen"} · {displayShowTime(duration)}</p>
              {textil && (
                <p>{config.druck ? "LED-Element bedruckt" : "LED-Element ohne Druck"} · {config.druckTextilband ? "Textilband bedruckt" : "Textilband ohne Druck"}</p>
              )}
              <p className={styles.secondary}>{station?.label}. Im Konfigurator ergänzt du Termin, Lieferung und Kontakt. Die Lichtshow geht mit der Anfrage an WIRKUNG.</p>
            </div>
            {stationProblem && <p className={styles.error}>{stationProblem}</p>}
            {localPreview && <p className={styles.secondary}>Lokaler Testzugang. Du kannst den Entwurf übergeben und prüfen. Anfragen werden hier nicht versendet.</p>}
            <div className={styles.actions}>
              <button className={styles.primary} type="button" disabled={uploading || (!proDemo && Boolean(stationProblem))}
                onClick={openConfigurator}>
                {proDemo ? "Zum regulären Designer" : "Zur Anfrage im Konfigurator"}
              </button>
              <button type="button" onClick={download}>Show-Datei herunterladen</button>
            </div>
          </div>
        )}

        {error && saveName === null && <p className={styles.error} role="alert">{error}</p>}
        {step !== 1 && notice && <p className={styles.secondary} role="status">{notice}</p>}
        <footer>
          <div className={styles.actions}>
            <button type="button" disabled={step === 0} onClick={() => goToStep(step - 1)}>Zurück</button>
            <button ref={saveButton} type="button" disabled={uploading} onClick={() => { if (requireSavedScene()) { setError(""); setSaveName(show.name) } }}>{uploading ? "Logo wird geladen" : "Entwurf speichern"}</button>
          </div>
          <div className={styles.actions}>
            {step < steps.length - 1 && <button className={styles.primary} type="button" disabled={uploading} onClick={() => goToStep(step + 1)}>Weiter</button>}
          </div>
        </footer>
      </section>
      <Dialog open={saveName !== null} onOpenChange={(open) => { if (!open) setSaveName(null) }}>
        <DialogContent className={styles.saveDialog} showCloseButton={false} onCloseAutoFocus={(event) => {
          event.preventDefault()
          saveButton.current?.focus()
        }}>
          <DialogTitle>Show speichern</DialogTitle>
          <DialogDescription>Der Entwurf wird auf diesem Gerät gespeichert.</DialogDescription>
          <form className={styles.controlGroup} onSubmit={(event) => {
            event.preventDefault()
            if (save(saveName ?? "")) setSaveName(null)
          }}>
            <label>Showname
              <input required autoFocus maxLength={100} value={saveName ?? ""} onChange={(event) => setSaveName(event.target.value)} />
            </label>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.actions}>
              <DialogClose type="button">Abbrechen</DialogClose>
              <button type="submit" className={styles.primary} disabled={!saveName?.trim()}>Speichern</button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )

  return (
    <>
      <DesignerNavigation onConfigurator={openConfigurator} canLeave={requireSavedScene} proDemo={proDemo} />
      <main id="designer" className={`mx-auto max-w-7xl px-5 py-8 sm:py-12 ${styles.pageMain}`}>
        <h1 className="mb-6 text-3xl font-bold tracking-tight sm:text-4xl">{proDemo ? "PRO-Beispielshow" : "Armband-Designer"}</h1>
        {editor}
      </main>
    </>
  )
}
