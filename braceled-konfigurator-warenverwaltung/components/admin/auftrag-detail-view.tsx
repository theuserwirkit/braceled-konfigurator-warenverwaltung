import { QuoteOrderWorkflow, type QuoteOrderWorkflowProps } from "@/components/admin/quote-order-workflow"
import type { ReactNode } from "react"

export function AuftragDetailView({ infoTab, ...workflow }: QuoteOrderWorkflowProps & { infoTab: ReactNode }) {
  return (
    <div className="space-y-4">
      <QuoteOrderWorkflow {...workflow} />
      <details className="rounded-lg border bg-card p-4">
        <summary className="cursor-pointer text-sm font-medium">Auftragsdetails und Verlauf</summary>
        <div className="mt-4">{infoTab}</div>
      </details>
    </div>
  )
}
