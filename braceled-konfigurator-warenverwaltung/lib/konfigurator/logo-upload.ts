export const MAX_LOGO_SIZE_MB = 2
export const MAX_LOGO_BYTES = MAX_LOGO_SIZE_MB * 1024 * 1024

export function configuratorLogoUrl(logoId: string, editToken?: string) {
  const path = "/api/konfigurator/logo/" + encodeURIComponent(logoId)
  return editToken ? path + "?edit=" + encodeURIComponent(editToken) : path
}
