import type { EffectId } from "./braceled-preview-options"

export const TIMER_SECONDS = 4
export const WINNER_BLINK_SECONDS = 1.8
export const WINNER_REVEAL_SECONDS = 2.45

export type EffectCue = number | "blink" | "blackout" | "winner" | null

export function getEffectCue(effect: EffectId, time: number): EffectCue {
  if (effect === "timer") return Math.max(0, Math.ceil(TIMER_SECONDS - time))
  if (effect !== "winner") return null
  if (time < WINNER_BLINK_SECONDS) return "blink"
  return time < WINNER_REVEAL_SECONDS ? "blackout" : "winner"
}

export function getEffectDuration(effect: EffectId) {
  if (effect === "timer") return TIMER_SECONDS
  if (effect === "winner") return WINNER_REVEAL_SECONDS
  return Infinity
}
