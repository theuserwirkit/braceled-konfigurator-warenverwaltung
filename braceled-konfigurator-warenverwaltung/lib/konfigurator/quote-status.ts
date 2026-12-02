import type { QuoteRequest, QuoteSource, QuoteStatus } from "@/lib/konfigurator/types"

export const STATUS_LABELS: Record<QuoteStatus, string> = {
  draft: "Entwurf",
  submitted: "In Prüfung",
  payment_pending: "Angebot angenommen",
  paid: "Gebucht",
  rejected: "Abgelehnt",
  approved: "Angebot versendet",
  expired: "Abgelaufen",
  cancelled: "Storniert",
}

export const SOURCE_LABELS: Record<QuoteSource, string> = {
  konfigurator: "Konfigurator",
  n8n_email: "E-Mail (n8n)",
  manual: "Manuell",
}

export type QuoteInvoiceStatus = "created" | "sent"

export function getQuoteStatusLabel(
  quote: Pick<QuoteRequest, "status" | "manual_offer_delivery">,
  invoiceStatus: QuoteInvoiceStatus | null = null,
): string {
  if (quote.status === "payment_pending") {
    if (invoiceStatus === "sent") return "Rechnung versendet"
    if (invoiceStatus === "created") return "Rechnung erstellt"
  }
  if (quote.manual_offer_delivery === "draft_ready") return "Angebot zur Prüfung"
  if (quote.manual_offer_delivery === "draft_rejected") return "Angebotsentwurf abgelehnt"
  if (quote.manual_offer_delivery === "pending") return "Angebotsentwurf ausstehend"
  return STATUS_LABELS[quote.status] || quote.status
}

export function statusBadgeVariant(
  status: QuoteStatus,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "submitted":
      return "secondary"
    case "payment_pending":
      return "default"
    case "paid":
    case "approved":
      return "default"
    case "rejected":
    case "cancelled":
    case "expired":
      return "destructive"
    default:
      return "outline"
  }
}

export const ACTIVE_STATUSES: QuoteStatus[] = ["submitted", "payment_pending", "approved"]

export function canCustomerEditQuote(
  quote: Pick<QuoteRequest, "status" | "accepted_at" | "payment_received_at" | "archived_at">,
): boolean {
  return (quote.status === "submitted" || quote.status === "approved") &&
    !quote.accepted_at && !quote.payment_received_at && !quote.archived_at
}
