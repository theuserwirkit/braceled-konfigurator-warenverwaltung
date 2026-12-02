import "server-only"

import { getDb, type TxQuery } from "@/lib/db"
import { asIsoString } from "@/lib/utils/date"
import type { OrderOperations, PrintProof } from "./order-workflow"
import { isVersandDienstleister } from "./versand-dienstleister"

export async function getOrderOperations(id: number, query: TxQuery = getDb().query): Promise<OrderOperations | null> {
  const [row] = await query(`SELECT *, pickup_date::text AS pickup FROM quote_order_operations WHERE quote_id = $1`, [id])
  if (!row) return null
  return {
    shippingCarrier: isVersandDienstleister(row.shipping_carrier) ? row.shipping_carrier : null,
    shippingTracking: row.shipping_tracking ?? null,
    pickupDate: row.pickup ?? null,
    shippingOrderedAt: asIsoString(row.shipping_ordered_at),
    shippingMailSentAt: asIsoString(row.shipping_mail_sent_at),
    printMailSentAt: asIsoString(row.print_mail_sent_at),
    paymentMailSentAt: asIsoString(row.payment_mail_sent_at),
    packingChecks: row.packing_checks ?? {},
  }
}

export async function getPrintProof(id: number, query: TxQuery = getDb().query): Promise<PrintProof | null> {
  const [row] = await query(`
    SELECT id, sent_at, approved_at, customer_comment FROM quote_print_proofs WHERE quote_id = $1 AND is_current
  `, [id])
  return row ? {
    id: row.id,
    sentAt: asIsoString(row.sent_at),
    approvedAt: asIsoString(row.approved_at),
    comment: row.customer_comment ?? null,
  } : null
}
