"use client"

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { QuoteOrderWorkflow } from "@/components/admin/quote-order-workflow"
import { QuoteWarehousePanel, type QuoteWarehousePanelProps } from "@/components/admin/quote-warehouse-panel"
import type { WarehousePipelineContext } from "@/lib/konfigurator/order-pipeline"
import type { QuoteFulfillmentEvent, QuoteRequest } from "@/lib/konfigurator/types"
import type { ReactNode } from "react"
import type { InvoiceReview } from "@/lib/konfigurator/invoice-review"

type AuftragDetailViewProps = {
  /** Ohne `public_token` – der Token wird ausschließlich im Info-Tab serverseitig gerendert. */
  quote: Omit<QuoteRequest, "public_token">
  userCanAdmin: boolean
  leadEmail: string
  events: QuoteFulfillmentEvent[]
  stripeConfigured: boolean
  sevdeskConfigured: boolean
  warehouseContext: WarehousePipelineContext
  warehouseBlockMessage: string | null
  warehousePanelProps: QuoteWarehousePanelProps
  infoTab: ReactNode
  emailStepHref?: string
  offerReview?: ReactNode
  approvalHistory?: ReactNode
  invoiceReview: InvoiceReview | null
}

export function AuftragDetailView({
  quote,
  userCanAdmin,
  leadEmail,
  events,
  stripeConfigured,
  sevdeskConfigured,
  warehouseContext,
  warehouseBlockMessage,
  warehousePanelProps,
  infoTab,
  emailStepHref,
  offerReview,
  approvalHistory,
  invoiceReview,
}: AuftragDetailViewProps) {
  return (
    <Tabs defaultValue="abwicklung" className="gap-4">
      <TabsList className="w-full sm:w-auto">
        <TabsTrigger value="abwicklung">Abwicklung</TabsTrigger>
        <TabsTrigger value="lager">Lager</TabsTrigger>
        <TabsTrigger value="info">Info</TabsTrigger>
      </TabsList>

      <TabsContent value="abwicklung" className="mt-0">
        <QuoteOrderWorkflow
          quote={quote}
          userCanAdmin={userCanAdmin}
          leadEmail={leadEmail}
          events={events}
          stripeConfigured={stripeConfigured}
          sevdeskConfigured={sevdeskConfigured}
          warehouseContext={warehouseContext}
          warehouseBlockMessage={warehouseBlockMessage}
          warehousePanelProps={warehousePanelProps}
          emailStepHref={emailStepHref}
          offerReview={offerReview}
          approvalHistory={approvalHistory}
          invoiceReview={invoiceReview}
        />
      </TabsContent>

      <TabsContent value="lager" className="mt-0">
        <QuoteWarehousePanel {...warehousePanelProps} variant="reference" />
      </TabsContent>

      <TabsContent value="info" className="mt-0">
        {infoTab}
      </TabsContent>
    </Tabs>
  )
}
