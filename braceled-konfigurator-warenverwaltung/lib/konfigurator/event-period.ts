type EventPeriod = {
  von?: string | null
  bis?: string | null
  eventEndDerived?: true
}

export function withDefaultEventEnd<T extends EventPeriod>(config: T) {
  const { von, bis, eventEndDerived } = config
  return {
    ...config,
    bis: bis ?? von ?? undefined,
    eventEndDerived: von && (bis == null || (bis === von && eventEndDerived === true)) ? true as const : undefined,
  }
}
