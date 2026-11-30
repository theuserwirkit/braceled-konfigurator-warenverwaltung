export type VerificationTarget = "konfigurator" | "designer"

export function getVerificationTarget(value: unknown): VerificationTarget {
  return value === "designer" ? "designer" : "konfigurator"
}

export function getVerificationDestination(target: VerificationTarget) {
  return target === "designer" ? "/konfigurator/designer" : "/konfigurator"
}
