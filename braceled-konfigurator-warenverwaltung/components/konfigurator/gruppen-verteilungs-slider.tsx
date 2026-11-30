"use client"

import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import {
  GRUPPEN_SEGMENT_COLORS,
  GRUPPEN_SLIDER_STEP,
  boundariesToGroessen,
  groessenToBoundaries,
} from "@/lib/konfigurator/gruppen-config"
import { cn } from "@/lib/utils"

type GruppenVerteilungsSliderProps = {
  menge: number
  groessen: number[]
  onChange: (next: number[]) => void
  disabled?: boolean
  compact?: boolean
  onPreviewGroup?: (index: number | null) => void
}

export function GruppenVerteilungsSlider({
  menge,
  groessen,
  onChange,
  disabled = false,
  compact = false,
  onPreviewGroup,
}: GruppenVerteilungsSliderProps) {
  const n = groessen.length
  if (n === 0) return null

  const boundaries = groessenToBoundaries(groessen)
  const sum = groessen.reduce((a, b) => a + b, 0)
  const color = (index: number) => GRUPPEN_SEGMENT_COLORS[index % GRUPPEN_SEGMENT_COLORS.length]

  return (
    <div className="space-y-3">
      <Label>Bänder aufteilen</Label>
      <div
        className={cn("grid gap-2 text-center text-xs", compact && "grid-cols-[repeat(auto-fit,minmax(70px,1fr))]")}
        style={compact ? undefined : { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
      >
        {groessen.map((groesse, index) => (
          <div key={index}>
            <div
              className="font-medium"
              style={{ color: color(index) }}
            >
              Gruppe {index + 1}
            </div>
            <div className={compact ? "text-violet-200" : "text-muted-foreground"}>{groesse} Stück</div>
          </div>
        ))}
      </div>

      <div className="relative py-3">
        <div
          className="pointer-events-none absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 overflow-hidden rounded-full"
          aria-hidden
        >
          <div className="flex h-full w-full">
            {groessen.map((groesse, index) => (
              <div
                key={index}
                className="h-full min-w-0"
                style={{
                  flex: Math.max(groesse, 1),
                  backgroundColor: color(index),
                }}
              />
            ))}
          </div>
        </div>

        {n >= 2 ? (
          <Slider
            min={0}
            max={menge}
            step={GRUPPEN_SLIDER_STEP}
            minStepsBetweenThumbs={1}
            value={boundaries}
            onValueChange={(nextBoundaries) => {
              onChange(boundariesToGroessen(nextBoundaries, menge))
            }}
            disabled={disabled}
            onPointerUp={() => onPreviewGroup?.(null)}
            onPointerCancel={() => onPreviewGroup?.(null)}
            thumbProps={onPreviewGroup && ((index) => ({
              "aria-label": `Grenze für Gruppe ${index + 2}`,
              style: { borderColor: color(index + 1), background: color(index + 1) },
              onFocus: () => onPreviewGroup(index + 1),
              onBlur: () => onPreviewGroup(null),
              onPointerDown: () => onPreviewGroup(index + 1),
              onKeyDown: () => onPreviewGroup(index + 1),
            }))}
            className={cn(
              "relative z-10",
              "**:data-[slot=slider-track]:bg-transparent",
              "**:data-[slot=slider-range]:opacity-0",
            )}
          />
        ) : (
          <div className="h-5" aria-hidden />
        )}
      </div>

      <p
        className={cn(
          "text-xs",
          sum !== menge ? "text-destructive" : compact ? "text-violet-200" : "text-muted-foreground",
        )}
      >
        {sum} von {menge} Bändern auf {n} Gruppe(n) verteilt
        {sum !== menge ? " – bitte Verteilung anpassen" : ""}
      </p>
    </div>
  )
}
