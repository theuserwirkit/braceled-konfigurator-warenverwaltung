import type { ProbedruckOption } from "./product-info"
import type { ShowDesign } from "./show-design"
export type QuoteStatus =
  | "draft"
  | "submitted"
  | "approved"
  | "rejected"
  | "payment_pending"
  | "paid"
  | "expired"
  | "cancelled"

export type QuoteSource = "konfigurator" | "n8n_email" | "manual"

export type PaymentMethod = "stripe" | "bank_transfer" | "manual"

export type OfferPaymentMode = "stripe" | "manual"

export type VersandDienstleister = "UPS" | "DHL" | "TNT" | "FedEx"

export type FulfillmentStatus =
  | "angenommen"
  | "vorbereitet"
  | "bedruckt"
  | "verpackt"
  | "versand_beauftragt"
  | "versandt"
  | "ruecksendung_angekommen"
  | "zurueckgepackt"

export type EmailTemplate = {
  id: number
  template_key: string
  label: string
  category: string
  subject: string
  body: string
  send_by_default: boolean
  updated_at: string
}

export type QuoteFulfillmentEvent = {
  id: number
  quote_id: number
  from_status: FulfillmentStatus | null
  to_status: FulfillmentStatus
  comment: string | null
  internal_note: string | null
  tracking_number: string | null
  versand_dienstleister: VersandDienstleister | null
  mail_sent: boolean
  mail_subject: string | null
  created_by: string | null
  created_at: string
}

export type QuoteConfig = {
  kontaktName?: string
  kontaktFirma?: string
  kontaktTelefon?: string
  kontaktStrasse?: string
  kontaktPlz?: string
  kontaktLand?: string
  kontaktOrt?: string
  szenario?: string
  variante?: string
  produkt: string
  modus: string
  menge: number
  von?: string
  bis?: string
  /** Gilt für Angebote, bei denen nur der Eventbeginn angegeben wurde. */
  eventEndDerived?: true
  druck: boolean
  druckOptional?: boolean
  /** Bedruckung des Textilbands (Einlassband) – Kauf und Miete, nur textilband */
  druckTextilband?: boolean
  /** logo = 3×2 cm mit Upload; vollflaechig = Upsell ohne Konfigurator */
  druckArt?: "logo" | "vollflaechig"
  probedruckOption?: ProbedruckOption
  /** @deprecated – wird aus probedruckOption abgeleitet */
  probedruck?: boolean
  logoId?: string
  showDesign?: ShowDesign
  lieferpaket?: "regulaer" | "express" | "eil"
  flexRueckgabe?: boolean
  /** Standard-Anlieferung, Flex-Lieferung oder Overnight (48 Std.) – aus lieferpaket abgeleitet */
  lieferart?: "standard" | "flex" | "overnight"
  /** @deprecated – wird aus lieferart abgeleitet */
  flex?: boolean
  gruppen: number
  /** Bänder pro programmierter Gruppe (Index 0 = Gruppe 1) */
  gruppenGroessen?: number[]
  staffFineGroups?: true
  /** @deprecated Nutze gruppenGroessen – Fallback für ältere Anfragen */
  baenderProGruppe?: number
  kanalanzahl?: number
  station: string
  /** Kauf oder Miete der Basis-Station – unabhängig vom Produktmodus */
  stationModus: string
  lieferzeit: string
  land: string
  techniker?: boolean
  technikerTage?: number
  technikerAdresse?: string
  technikerKm?: number
  /** Bei Techniker vor Ort: Steuerpult-Mitnahme vs. vorhanden vor Ort */
  technikerSteuerpult?: "mitbuchen" | "vorhanden"
  /** Vorprogrammierung inkl. intelligentem Steuerpult (Miete), nur PRO */
  vorprogrammiertZusenden?: boolean
  /** Zweite PRO-Basisstation ohne Aufpreis, wird als separates Gerät reserviert. */
  repeaterBasisstation?: boolean
}

export type Lead = {
  id: number
  email: string
  name: string | null
  firma: string | null
  telefon: string | null
  verified_at: string | null
  marketing_consent: boolean
  consent_text_version: string
  consent_ip: string | null
  customer_id: number | null
  created_at: string
}

export type QuoteRequest = {
  id: number
  lead_id: number
  public_token: string
  config_json: QuoteConfig
  price_snapshot_json: Record<string, unknown>
  status: QuoteStatus
  source: QuoteSource
  booking_id: number | null
  stripe_checkout_session_id: string | null
  stripe_payment_link_url: string | null
  rejection_reason: string | null
  external_ref: string | null
  notes: string | null
  submitted_at: string | null
  approved_at: string | null
  /** Bei Versand gewählte Zahlungsart; null = Angebot ohne Annahme-Schritt (z. B. n8n). */
  offer_payment_mode: OfferPaymentMode | null
  accepted_at: string | null
  accepted_ip: string | null
  paid_at: string | null
  payment_received_at?: string | null
  payment_booking_error?: string | null
  stripe_uses_sevdesk_invoice?: boolean | null
  expires_at: string | null
  reservation_expires_at?: string | null
  payment_follow_up_at?: string | null
  cancelled_at: string | null
  fulfillment_status: FulfillmentStatus | null
  tracking_number: string | null
  versand_dienstleister: VersandDienstleister | null
  payment_method: PaymentMethod | null
  payment_note: string | null
  return_booking_id: number | null
  offer_pdf_filename: string | null
  sevdesk_order_id: string | null
  sevdesk_order_number: string | null
  manual_offer_delivery?: "pending" | "draft_ready" | "draft_rejected" | "email_sent"
  packing_docs_printed_at: string | null
  print_required_at?: string | null
  archived_at: string | null
  /** Interne Druck-Einkaufskosten (netto) für das KPI-Dashboard */
  druckkosten_netto: number | null
  created_at: string
  updated_at?: string | null
  lead_email?: string
}
