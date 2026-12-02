import { z } from "zod"
import { GRUPPEN_MAX } from "./gruppen-config"
import { MAX_PREPROGRAMMED_SCENES } from "./product-info"

export const SHOW_EFFECTS = {
  off: "Aus",
  steady: "Dauerlicht",
  fade: "Fade",
  crossfade: "Farbwechsel",
  pulse: "Puls",
  blink: "Blinken / Flash",
  strobe: "Strobe",
  randomStrobe: "Strobe",
  vote: "Abstimmung",
} as const

export const SHOW_MODES = {
  free: "Freier Modus",
  groups: "Individuelle Gruppensteuerung",
  activate: "Gruppen-Aktivierung",
  wave: "Laola / Welle",
  wipe: "Lauf- / Wischeffekt",
  rainbow: "Regenbogen-Gruppen",
  ocean: "Ozean-Atmung",
  crowdStrobe: "Vollpublikum-Strobe",
  visualize: "Prozentanzeige",
  silent: "Silent Sync",
  access: "Zutrittssignal",
  story: "Farbreise",
  groupStrobe: "Gruppen-Strobe",
  vote: "Abstimmung",
  winner: "Einzelgewinner",
  teamWinner: "Gewinner-Gruppe",
  wheel: "Glücksrad",
  timer: "Pausen-Timer",
  stage: "Bühnen-Synchronisation (DMX)",
} as const

const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const commandSchema = z.object({
  group: z.number().int().min(0).max(GRUPPEN_MAX - 1),
  color,
  nextColor: color,
  effect: z.enum(Object.keys(SHOW_EFFECTS) as [keyof typeof SHOW_EFFECTS, ...(keyof typeof SHOW_EFFECTS)[]]),
  speed: z.number().int().min(1).max(10),
  intensity: z.number().int().min(0).max(100).optional(),
  voteOptions: z.number().int().min(2).max(4).optional(),
  overrideMode: z.boolean().optional(),
})
const sceneSchema = z.object({
  name: z.string().trim().min(1).max(80),
  mode: z.enum(Object.keys(SHOW_MODES) as [keyof typeof SHOW_MODES, ...(keyof typeof SHOW_MODES)[]]),
  seconds: z.number().int().min(1).max(600),
  voteOptions: z.number().int().min(2).max(5).optional(),
  winnerGroup: z.number().int().min(0).max(GRUPPEN_MAX - 1).optional(),
  commands: z.array(commandSchema).min(1).max(GRUPPEN_MAX)
    .refine((commands) => new Set(commands.map(({ group }) => group)).size === commands.length, "Eine Einstellung pro Gruppe"),
})
export const showDesignSchema = z.object({
  version: z.literal(1),
  name: z.string().trim().min(1).max(100),
  scenes: z.array(sceneSchema).max(48),
  placement: z.object({
    size: z.number().int().min(15).max(100),
    horizontal: z.number().int().min(-100).max(100),
    vertical: z.number().int().min(-100).max(100),
  }).optional(),
})

export type ShowDesign = z.infer<typeof showDesignSchema>
export type ShowScene = z.infer<typeof sceneSchema>
export type ShowCommand = z.infer<typeof commandSchema>
export type ShowMode = ShowScene["mode"]

export function getShowCommandLabel(scene: ShowScene, command: ShowCommand) {
  if (command.effect === "off") return SHOW_EFFECTS.off
  if (!command.overrideMode && scene.mode !== "free" && scene.mode !== "groups") return SHOW_MODES[scene.mode]
  if (command.effect === "blink") return command.speed <= 5 ? "Langsam blinken" : "Schnell blinken"
  return SHOW_EFFECTS[command.effect]
}

export const MAX_CROWD_POINTS = 180

export function crowdPointCount(quantity: number) {
  return Math.min(MAX_CROWD_POINTS, Math.max(0, Math.round(3.2 * Math.sqrt(Math.max(0, quantity - 1)))))
}

export function isStandardShowScene(scene: ShowScene) {
  return (scene.mode === "free" || scene.mode === "groups") &&
    scene.commands.length === 1 && scene.commands[0].group === 0 &&
    ["off", "steady", "blink"].includes(scene.commands[0].effect)
}

export function showStationProblem(show: ShowDesign | undefined, station: string, groups: number) {
  if (!show?.scenes.length) return null
  if (station !== "pro") {
    return show.scenes.every(isStandardShowScene)
      ? null
      : "Für getrennte Gruppen und programmierte Showelemente brauchst du die PRO Basis-Station."
  }
  if (groups < 1 || show.scenes.some((scene) =>
    scene.commands.length !== groups || scene.commands.some(({ group }) => group >= groups) ||
    (scene.winnerGroup != null && scene.winnerGroup >= groups),
  )) return "Die Gruppen in der Lichtshow und in der Konfiguration müssen übereinstimmen."
  return null
}

export function showProgrammingProblem(config: { showDesign?: Pick<ShowDesign, "scenes">; vorprogrammiertZusenden?: boolean }) {
  if (config.vorprogrammiertZusenden && (config.showDesign?.scenes.length ?? 0) > MAX_PREPROGRAMMED_SCENES) {
    return `Das Paket zur Vorprogrammierung umfasst bis zu ${MAX_PREPROGRAMMED_SCENES} Szenen. Bitte kürze die Show oder wähle das Paket ab.`
  }
  return null
}

export const VOTE_COLORS = [
  { label: "Grün", color: "#5ce385" },
  { label: "Rot", color: "#ff485c" },
  { label: "Blau", color: "#47bbff" },
  { label: "Gelb", color: "#ffe16d" },
  { label: "Violett", color: "#ac8cff" },
] as const

export const SHOW_COLORS = ["#e550af", "#37c2ff", "#78e8a4", "#ffa940", "#8759ff", "#f34559"]

export function showCommand(group: number, mode: ShowMode): ShowCommand {
  const defaults: Partial<Record<ShowMode, ShowCommand["effect"]>> = {
    wave: "fade", wipe: "steady", groupStrobe: "randomStrobe", activate: "blink",
    stage: "crossfade", story: "crossfade", ocean: "pulse", crowdStrobe: "randomStrobe",
  }
  const singleColors: Partial<Record<ShowMode, string>> = {
    ocean: group % 2 ? "#64c9ff" : "#2786ff",
    crowdStrobe: "#e3f5ff",
    access: group % 2 ? "#ff485c" : "#5ce385",
    silent: "#ffc755",
    visualize: "#64c9ff",
  }
  return {
    group,
    color: singleColors[mode] ?? SHOW_COLORS[group % SHOW_COLORS.length],
    nextColor: SHOW_COLORS[(group + 1) % SHOW_COLORS.length],
    effect: mode === "groupStrobe" && group % 2 ? "off" : defaults[mode] ?? "steady",
    speed: 5,
  }
}

export function createShowScene(mode: ShowMode, groups: number): ShowScene {
  const seconds = { timer: 12, winner: 6, teamWinner: 6, wheel: 9 }
  return {
    name: SHOW_MODES[mode],
    mode,
    seconds: seconds[mode as keyof typeof seconds] ?? 8,
    commands: Array.from({ length: groups }, (_, group) => showCommand(group, mode)),
  }
}

export function showSceneForGroups(scene: ShowScene, groups: number): ShowScene {
  return {
    ...scene,
    winnerGroup: scene.winnerGroup != null && scene.winnerGroup < groups ? scene.winnerGroup : undefined,
    commands: Array.from({ length: groups }, (_, group) =>
      scene.commands.find((command) => command.group === group) ?? showCommand(group, scene.mode),
    ),
  }
}

export function showScenesForGroups(design: ShowDesign, groups: number): ShowDesign {
  return { ...design, scenes: design.scenes.map((scene) => showSceneForGroups(scene, groups)) }
}

export function timelinePosition(scenes: readonly ShowScene[], seconds: number) {
  let remaining = Math.max(0, seconds)
  for (let index = 0; index < scenes.length; index++) {
    const scene = scenes[index]
    if (remaining < scene.seconds || index === scenes.length - 1) {
      return { index, elapsed: Math.min(remaining, scene.seconds) }
    }
    remaining -= scene.seconds
  }
  return { index: 0, elapsed: 0 }
}

export function sceneLight(scene: ShowScene, group: number, time: number, reducedMotion: boolean) {
  const command = scene.commands.find((item) => item.group === group)
  const color = command?.color ?? "#ebedf7"
  if (!command || command.effect === "off") return { color, power: 0, crowd: 0, strobeSpeed: 0, voteOptions: 0 }
  const mode = command.overrideMode ? "free" : scene.mode
  const voteOptions = command.effect === "vote" ? command.voteOptions ?? 2 : mode === "vote" ? scene.voteOptions ?? 2 : 0
  const strobeSpeed = command.effect === "strobe" || command.effect === "randomStrobe" ? command.speed : 0
  const duration = scene.seconds
  const tempo = 0.36 + command.speed * 0.125
  const phase = time * tempo
  const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2)
  let power = 1
  let nextColor = command.nextColor
  let mix = 0

  switch (command.effect) {
    case "fade":
      mix = Math.min(1, time / (duration * (1.1 - command.speed / 12)))
      break
    case "crossfade":
      mix = wave
      break
    case "pulse":
      power = 0.15 + 0.85 * wave
      break
    case "blink":
      power = reducedMotion || phase % 1 < 0.58 ? 1 : 0.08
      break
  }

  const active = scene.commands.filter((item) => item.effect !== "off")
  const position = active.findIndex((item) => item.group === group)
  const count = active.length
  const progress = Math.min(1, time / duration)
  const preferredWinner = active.findIndex((item) => item.group === scene.winnerGroup)
  const winner = preferredWinner >= 0 ? preferredWinner : count - 1
  let crowd: number | undefined

  switch (mode) {
    case "activate":
      if (Math.floor(phase) % count !== position) power = 0
      break
    case "wave":
      power *= (0.5 + 0.5 * Math.cos((phase - position / count) * Math.PI * 2)) ** 2
      break
    case "wipe":
      if (phase % 1 < position / count) power = 0
      break
    case "visualize":
      power = position / count < 0.6 ? power : 0
      break
    case "silent":
      if (time > Math.min(duration, 1.5 / tempo)) power = 0
      break
    case "winner":
    case "teamWinner":
      if (progress > 0.43) {
        power = progress > 0.62 && position === winner ? 1 : 0
        if (scene.mode === "winner") crowd = 0
      } else {
        power = reducedMotion || phase % 1 < 0.57 ? 1 : 0.12
      }
      break
    case "wheel": {
      const turn = Math.min(count * 4 - 1, Math.floor((1 - (1 - progress) ** 2) * count * 4))
      power = (turn + winner + 1) % count === position ? 1 : 0.03
      break
    }
    case "timer":
      nextColor = progress < 0.65 ? "#62e18d" : progress < 0.95 ? "#ffd151" : "#ff424f"
      mix = 1
      if (progress >= 0.95 && progress < 1 && !reducedMotion && phase % 1 > 0.58) power *= 0.25
      break
  }
  const intensity = (command.intensity ?? 100) / 100
  return { color, nextColor, mix, power: power * intensity, crowd: (crowd ?? power) * intensity, strobeSpeed, voteOptions }
}

function bandRandom(group: number, band: number, salt: number) {
  let seed = Math.imul(group + 1, 374761393) ^ Math.imul(band + 1, 668265263) ^ Math.imul(salt, 1274126177)
  seed = Math.imul(seed ^ (seed >>> 13), 1274126177)
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296
}

export function showBandLight(
  light: ReturnType<typeof sceneLight>, group: number, band: number, time: number, duration: number,
  reducedMotion: boolean, crowd = false,
) {
  const power = crowd ? light.crowd : light.power
  if (light.voteOptions) {
    const colorIndex = Math.floor(bandRandom(group, band, 1) * light.voteOptions)
    const arrival = duration * (0.03 + 0.82 * bandRandom(group, band, 2))
    return { color: VOTE_COLORS[colorIndex].color, mix: 0, power: reducedMotion || time >= arrival ? power : 0 }
  }
  let level = power
  if (light.strobeSpeed && !reducedMotion) {
    const frequency = (0.95 + 0.155 * light.strobeSpeed) * (0.78 + 0.44 * bandRandom(group, band, 3))
    const phase = time * frequency + bandRandom(group, band, 4)
    const cycle = Math.floor(phase)
    const start = 0.72 * bandRandom(group, band, 5 + cycle)
    if (phase - cycle < start || phase - cycle >= start + 0.22) level = 0
  }
  return { color: light.color, nextColor: light.nextColor, mix: light.mix ?? 0, power: level }
}
