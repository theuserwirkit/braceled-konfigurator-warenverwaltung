import "server-only"

import { getDb, type SqlRow, type TxQuery } from "@/lib/db"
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

const feedbackJoin = `LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('id', request_id, 'action', action, 'message', message, 'createdAt', created_at)
    ORDER BY created_at, request_id) AS feedback
  FROM quote_print_proof_feedback WHERE proof_id = p.id
) f ON TRUE`

function mapPrintProof(row: SqlRow): PrintProof {
  return {
    id: row.id, sentAt: asIsoString(row.sent_at), publishedAt: asIsoString(row.published_at),
    approvedAt: asIsoString(row.approved_at), rejectedAt: asIsoString(row.rejected_at),
    comment: row.customer_comment ?? null, version: Number(row.version), feedback: row.feedback ?? [],
  }
}

export async function listPrintProofs(id: number, query: TxQuery = getDb().query): Promise<Array<PrintProof & { isCurrent: boolean }>> {
  const rows = await query(`
    WITH revisions AS (
      SELECT id, quote_id, created_at, is_current, sent_at, published_at, approved_at, rejected_at, customer_comment,
        ROW_NUMBER() OVER (ORDER BY created_at, id) AS version FROM quote_print_proofs WHERE quote_id = $1
    )
    SELECT p.id, p.is_current, p.sent_at, p.published_at, p.approved_at, p.rejected_at, p.customer_comment, p.version, f.feedback
    FROM revisions p
    ${feedbackJoin}
    ORDER BY p.is_current DESC, p.version DESC
  `, [id])
  return rows.map((row) => ({ ...mapPrintProof(row), isCurrent: Boolean(row.is_current) }))
}

export async function getPrintProof(id: number, query: TxQuery = getDb().query): Promise<PrintProof | null> {
  const [row] = await query(`
    SELECT p.id, p.sent_at, p.published_at, p.approved_at, p.rejected_at, p.customer_comment, f.feedback,
      (SELECT COUNT(*) FROM quote_print_proofs older WHERE older.quote_id = p.quote_id
         AND (older.created_at, older.id) <= (p.created_at, p.id)) AS version
    FROM quote_print_proofs p
    ${feedbackJoin}
    WHERE p.quote_id = $1 AND p.is_current
  `, [id])
  return row ? mapPrintProof(row) : null
}
