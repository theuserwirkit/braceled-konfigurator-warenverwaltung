export const PRINTS = [
  { name: "WildRUN 2027", artwork: "wildrun", paper: "#262d0e", swatch: "#333918" },
  { name: "The FEST ’27", artwork: "fest", paper: "#291149", swatch: "#342051" },
  { name: "TLA Festival", artwork: "tla", paper: "", swatch: "#c6e7ef" },
  { name: "BrushPrinter.com", artwork: "brush", paper: "", swatch: "#e2e8dc" },
  { name: "Wirkung digital", artwork: "wirkung", paper: "", swatch: "#dcd9ed" },
  { name: "Night Run Frankfurt", artwork: "night", paper: "", swatch: "#b9dfe8" },
  { name: "Dein Event", artwork: "event", paper: "", swatch: "#f0d8c7" },
  { name: "After Hours", artwork: "after", paper: "", swatch: "#ead1e9" },
] as const

export const EFFECTS = [
  { id: "steady", name: "Dauerlicht", color: "#ff65c4", description: "Alle Armbänder leuchten in Pink.", animated: false },
  { id: "pulse", name: "Puls", color: "#f36ad5", description: "Alle Armbänder pulsieren gemeinsam.", animated: true },
  { id: "wave", name: "Laola", color: "#66d8ff", description: "Die Welle läuft von oben nach unten durch drei Reihen.", animated: true, group: true },
  { id: "cycle", name: "Farbwechsel", color: "#b09cff", description: "Drei Gruppen tauschen ihre Farben.", animated: true, group: true },
  { id: "zones", name: "Farbenzonen", color: "#56e4bc", description: "Die Reihen leuchten in drei festen Farben.", animated: false, group: true },
  { id: "vote", name: "Abstimmung", color: "#819dff", description: "Jede Stimme färbt ein Armband in der Farbe seiner Antwort.", animated: false, group: true },
  { id: "winner", name: "Gewinnspiel", color: "#ffb763", description: "Alle blinken, gehen aus und genau ein Gewinner leuchtet auf.", animated: true, group: true },
  { id: "timer", name: "Pausen-Timer", color: "#a9f295", description: "Vier Sekunden Countdown mit Grün, Gelb und Rot.", animated: true },
] as const

export const PRINT_WINDOW = { width: 35, height: 18 } as const
export const DEFAULT_LOGO_PLACEMENT = { size: 90, horizontal: 0, vertical: 0 }
export const LARGE_PRINT_MARGIN = 3
export const MAX_BANDS = 12
export type EffectId = (typeof EFFECTS)[number]["id"]
export type Vote = "yes" | "no"
