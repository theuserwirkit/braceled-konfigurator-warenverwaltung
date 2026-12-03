"use client"

import Link from "next/link"

export function DesignerNavigation({ onConfigurator, canLeave, proDemo = false }: {
  onConfigurator?: () => void
  canLeave?: () => boolean
  proDemo?: boolean
}) {
  return (
    <header className="border-b border-current/15">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-5">
        <Link className="text-sm font-semibold hover:underline" href="/" onNavigate={(event) => {
          if (canLeave && !canLeave()) event.preventDefault()
        }}>BraceLED</Link>
        <nav aria-label="Konfiguration und Design" className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {onConfigurator ? (
            <button className="text-sm hover:underline" type="button" onClick={onConfigurator}>
              {proDemo ? "Zum regulären Designer" : "Zum Konfigurator"}
            </button>
          ) : (
            <Link className="text-sm hover:underline" href="/konfigurator">Zum Konfigurator</Link>
          )}
          <Link className="text-sm font-semibold hover:underline" href="#designer">Zum Designer</Link>
        </nav>
      </div>
    </header>
  )
}
