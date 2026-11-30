import Link from "next/link"
import { hasLocalDesignerTestSession, localDesignerTestEnabled, LOCAL_TEST_EMAIL } from "@/lib/konfigurator/local-designer-test"
import { getVerifiedLead } from "@/lib/actions/leads"
import { getVerificationDestination } from "@/lib/konfigurator/verification-target"
import { DesignerEmailGate, WristbandDesigner } from "@/components/konfigurator/wristband-designer"
import styles from "@/components/konfigurator/show-designer.module.css"

export const dynamic = "force-dynamic"
export const metadata = {
  title: "BraceLED Armband-Designer",
  robots: { index: false, follow: false },
}

export default async function DesignerPage({ searchParams }: {
  searchParams: Promise<{ beispiel?: string }>
}) {
  const localPreview = await hasLocalDesignerTestSession()
  const lead = localPreview ? null : await getVerifiedLead()
  const proDemo = localPreview && (await searchParams).beispiel === "pro"
  const email = proDemo ? "bptestmail+pro-demo@localhost.invalid" : localPreview ? LOCAL_TEST_EMAIL : lead?.email

  return (
    <div className={email ? "min-h-screen bg-[#100e1c] text-[#f8f5ff]" : "min-h-screen bg-muted/30"}>
      <header className="border-b border-current/15">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-5">
          <Link className="text-sm font-semibold hover:underline" href="/">BraceLED</Link>
          <nav aria-label="Konfiguration und Design" className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Link className="text-sm hover:underline" href={getVerificationDestination("konfigurator")}>
              Zum Konfigurator
            </Link>
            <Link className="text-sm font-semibold hover:underline" href="#designer">Zum Designer</Link>
          </nav>
        </div>
      </header>
      <main id="designer" className={`mx-auto max-w-7xl px-5 py-8 sm:py-12 ${styles.pageMain}`}>
        <h1 className="mb-6 text-3xl font-bold tracking-tight sm:text-4xl">{proDemo ? "PRO-Beispielshow" : "Armband-Designer"}</h1>
        {email ? <WristbandDesigner key={email} email={email} localPreview={localPreview} proDemo={proDemo} /> : <DesignerEmailGate localTestEnabled={localDesignerTestEnabled()} />}
      </main>
    </div>
  )
}
