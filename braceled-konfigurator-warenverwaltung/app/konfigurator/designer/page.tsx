import { hasLocalDesignerTestSession, localDesignerTestEnabled, LOCAL_TEST_EMAIL } from "@/lib/konfigurator/local-designer-test"
import { getVerifiedLead } from "@/lib/actions/leads"
import { DesignerEditor, DesignerEmailGate } from "@/components/konfigurator/designer-entry"
import { DesignerNavigation } from "@/components/konfigurator/designer-navigation"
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
      {email ? <DesignerEditor key={email} email={email} localPreview={localPreview} proDemo={proDemo} /> : (
        <>
          <DesignerNavigation />
          <main id="designer" className={`mx-auto max-w-7xl px-5 py-8 sm:py-12 ${styles.pageMain}`}>
            <h1 className="mb-6 text-3xl font-bold tracking-tight sm:text-4xl">Armband-Designer</h1>
            <DesignerEmailGate localTestEnabled={localDesignerTestEnabled()} />
          </main>
        </>
      )}
    </div>
  )
}
