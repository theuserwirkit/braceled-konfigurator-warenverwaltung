export const emailFingerprintPattern = /^[a-f0-9]{64}$/

const prefix = "forwarded-email:"

export function forwardedEmailReference(fingerprint: string) {
  return `${prefix}${fingerprint}`
}

export function isForwardedEmailReference(reference?: string | null) {
  return reference?.startsWith(prefix) ?? false
}

export function getEmailFingerprint(reference: string) {
  return reference.slice(prefix.length)
}

export const EMAIL_OFFER_INBOX = "/warenverwaltung/auftraege/e-mail-anfragen"
