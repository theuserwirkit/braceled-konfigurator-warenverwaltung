import type { QuoteConfig } from "./types"
import { quoteConfigSchema } from "@/lib/api-schemas"

export const LOCAL_DRAFT_LOGO_KEY = "braceled-local-logo"
export const LOCAL_DRAFT_LOGO_ID = "local-preview"

type DraftScope = "active" | "pro" | "standard"

function key(email: string, scope: DraftScope) {
  const base = `braceled-designer-draft:${email.toLowerCase()}`
  return scope === "active" ? base : `${base}:${scope}`
}

export function loadDesignerDraft(email: string, scope: DraftScope = "active"): QuoteConfig | null {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key(email, scope)) ?? "null")
    const parsed = quoteConfigSchema.safeParse(data)
    return parsed.success ? parsed.data as QuoteConfig : null
  } catch {
    return null
  }
}

export function saveDesignerDraft(email: string, config: QuoteConfig, scope: DraftScope = "active") {
  try {
    localStorage.setItem(key(email, scope), JSON.stringify(config))
    return true
  } catch {
    return false
  }
}
