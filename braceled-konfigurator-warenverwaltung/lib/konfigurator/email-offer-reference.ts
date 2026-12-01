const prefix = "forwarded-email:"

export function forwardedEmailReference(fingerprint: string) {
  return `${prefix}${fingerprint}`
}

export function isForwardedEmailReference(reference?: string | null) {
  return reference?.startsWith(prefix) ?? false
}
