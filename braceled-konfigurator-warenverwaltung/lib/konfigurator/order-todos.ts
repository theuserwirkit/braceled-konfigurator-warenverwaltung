import "server-only"

import { getDb } from "@/lib/db"
import { readRentalReturnProgress } from "@/lib/actions/rental-stock-internal"
import { mapQuoteRow } from "@/lib/quotes-internal"
import { getOrderReturnOpenQuantity, getOrderWorkflow, ORDER_STEPS, orderHasReturn, orderNeedsProof, reachedStatus } from "./order-workflow"
import { asIsoString, formatDate } from "@/lib/utils/date"
import { getFulfillmentDueDate, getVersandDeadlineForPacking } from "./fulfillment-timing"
import { getFlexRentalWindow } from "./logistics-timeline"
import { PRODUCT_OPTIONS, modusAnzeige } from "./product-info"
import { EMAIL_OFFER_INBOX, getEmailFingerprint } from "./email-offer-reference"
import type { OrderEmailIntake } from "./email-offer-intake"
import { getQuoteAllocationReadiness } from "./warehouse-summary"
import {
  compareOrderTodos, firstOrderDeadline, orderResponseDeadline, orderTodoDay,
  orderTodoDeadline, orderTodoUrgency, type OrderTodo, type OrderTodoDeadline,
} from "./order-todo-priority"
import type { OrderStep } from "./order-workflow"

export function getEmailIntakeAction(intake: OrderEmailIntake): string | null {
  if (intake.status === "ready" || intake.status === "preparing") return null
  if (!intake.review_closed_at) {
    return intake.status === "error" ? "E-Mail-Import prüfen" : "Rückfragen klären"
  }
  return intake.has_quote ? null : intake.data_accepted ? "Angebotsentwurf erstellen" : "Daten abgleichen"
}

export async function listOrderTodos(emailIntakes: Promise<OrderEmailIntake[]>, admin: boolean, now = new Date()) {
  const sql = getDb()
  const [rows, intakes] = await Promise.all([sql`
    SELECT qr.id, qr.status, qr.source, qr.booking_id, qr.config_json, qr.fulfillment_status,
      qr.created_at, qr.submitted_at, qr.approved_at, qr.accepted_at, qr.paid_at,
      qr.accepted_ip IS NOT NULL AS accepted_online, qr.payment_method, qr.tracking_number,
      qr.payment_received_at, qr.stripe_uses_sevdesk_invoice, stock.items AS allocation_items, stock.return_due_at,
      qr.packing_docs_printed_at, qr.return_booking_id, qr.offer_pdf_filename, qr.sevdesk_order_id,
      qr.sevdesk_order_number,
      qr.offer_payment_mode, qr.manual_submission_id, qr.offer_email_sent_at, qr.sevdesk_sent_at,
      qr.offer_draft_rejected_at, qr.offer_pdf_changed_at, qr.stripe_payment_link_url, l.email AS lead_email,
      invoice.sent_at AS invoice_sent_at, proof.id AS proof_id, proof.sent_at AS proof_sent_at,
      proof.published_at AS proof_published_at, proof.rejected_at AS proof_rejected_at,
      proof.approved_at AS proof_approved_at, proof.customer_comment AS proof_comment,
      proof.commented_at AS proof_commented_at, customer_edit.changed_at AS customer_edit_at,
      operations.shipping_ordered_at, operations.pickup_date::text AS pickup_date, operations.shipping_tracking,
      operations.shipping_mail_sent_at, operations.print_mail_sent_at, operations.payment_mail_sent_at, operations.print_required_at,
      history.payment_mail, history.print_mail, history.shipping_mail,
      history.printed_at, history.handed_over_at, history.returned_at
    FROM quote_requests AS qr JOIN leads AS l ON l.id = qr.lead_id
    LEFT JOIN quote_sevdesk_invoices invoice ON invoice.quote_id = qr.id AND invoice.sevdesk_order_id = qr.sevdesk_order_id
    LEFT JOIN quote_print_proofs proof ON proof.quote_id = qr.id AND proof.is_current
    LEFT JOIN quote_order_operations operations ON operations.quote_id = qr.id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('group_id', bi.group_id, 'batch_id', bi.batch_id, 'base_id', bi.base_id,
        'anzahl', bi.anzahl, 'anzahl_basen', bi.anzahl_basen, 'movement_mode', bi.movement_mode,
        'group', CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('name', g.name) END,
        'base', CASE WHEN bs.id IS NOT NULL THEN jsonb_build_object('seriennummer', bs.seriennummer,
          'station_typ', bs.station_typ, 'kanalanzahl', bs.kanalanzahl) END)) AS items,
        MAX(b.datum_rueckgabe_geplant) AS return_due_at
      FROM bookings b JOIN booking_items bi ON bi.booking_id = b.id
      LEFT JOIN groups g ON g.id = bi.group_id
      LEFT JOIN bases bs ON bs.id = bi.base_id
      WHERE b.id = qr.booking_id AND b.status IS DISTINCT FROM 'STORNIERT'
    ) stock ON qr.status = 'paid'
    LEFT JOIN LATERAL (
      SELECT bool_or(to_status = 'angenommen' AND mail_sent) AS payment_mail,
        bool_or(to_status = 'bedruckt' AND mail_sent) AS print_mail,
        bool_or(to_status IN ('versand_beauftragt', 'versandt') AND mail_sent) AS shipping_mail,
        MAX(created_at) FILTER (WHERE to_status = 'bedruckt') AS printed_at,
        MAX(created_at) FILTER (WHERE to_status = 'versandt') AS handed_over_at,
        MAX(created_at) FILTER (WHERE to_status = 'ruecksendung_angekommen') AS returned_at
      FROM quote_fulfillment_events WHERE quote_id = qr.id
    ) history ON qr.status = 'paid'
    LEFT JOIN LATERAL (
      SELECT created_at AS changed_at FROM quote_request_versions
      WHERE quote_request_id = qr.id AND qr.status = 'submitted' AND qr.source = 'konfigurator'
        AND version_number > 1 AND changed_by = 'customer'
      ORDER BY version_number DESC LIMIT 1
    ) customer_edit ON TRUE
    WHERE qr.archived_at IS NULL
      AND qr.status IN ('submitted', 'approved', 'payment_pending', 'paid')
  `, emailIntakes])
  const today = orderTodoDay(now)!
  const queue: (OrderTodo & { sortAt: number; openedAt: number })[] = intakes.flatMap((intake) => {
    const action = getEmailIntakeAction(intake)
    const openedAt = asIsoString(intake.created_at)
    return action ? [{
      href: `${EMAIL_OFFER_INBOX}/${getEmailFingerprint(intake.external_ref)}`,
      action,
      target: intake.subject || "E-Mail ohne Betreff",
      detail: openedAt ? `Eingegangen am ${formatDate(orderTodoDay(openedAt))}` : undefined,
      customerAction: intake.customer_email ? "Kundenmail eingegangen" : undefined,
      openedAt: openedAt ? Date.parse(openedAt) : Number.POSITIVE_INFINITY,
      ...orderTodoUrgency(orderResponseDeadline(openedAt, "Antwort bis"), today),
    }] : []
  })
  const orders = rows.map((row) => ({ row, quote: mapQuoteRow(row) }))
  const returnBookingIds = orders.flatMap(({ quote }) => (
    quote.booking_id != null && reachedStatus(quote.fulfillment_status, "ruecksendung_angekommen") && orderHasReturn(quote.config_json)
      ? [quote.booking_id] : []
  ))
  const returnProgress = returnBookingIds.length ? await readRentalReturnProgress(returnBookingIds) : null

  for (const { row, quote } of orders) {
    const { config_json: config } = quote
    const customer = config.kontaktFirma || config.kontaktName || quote.lead_email
    const product = PRODUCT_OPTIONS.find(({ value }) => value === config.produkt)?.label
    const eventDate = config.von && `Termin ${formatDate(config.von)}${config.bis && config.bis !== config.von ? `–${formatDate(config.bis)}` : ""}`
    const detail = [config.menge && product && `${config.menge} × ${product}`, modusAnzeige(config.modus), eventDate].filter(Boolean).join(" · ")
    const commissioned = quote.status === "paid" || Boolean(quote.accepted_at || quote.payment_received_at)
    const base = {
      href: `/warenverwaltung/auftraege/${quote.id}`,
      orderId: quote.id,
      commissioned,
      target: [quote.sevdesk_order_number || `#${quote.id}`, customer].filter(Boolean).join(" · "),
      openedAt: Date.parse(quote.submitted_at || quote.created_at),
    }

    const items = typeof row.allocation_items === "string" ? JSON.parse(row.allocation_items) : row.allocation_items
    const readiness = getQuoteAllocationReadiness(quote, items ? { items } : null)
    const returnOpenQuantity = getOrderReturnOpenQuantity(quote.booking_id == null ? null : returnProgress?.get(quote.booking_id) ?? null)
    const state = getOrderWorkflow(quote, {
      allocationComplete: readiness.bandComplete && readiness.baseComplete,
      returnOpenQuantity,
      offerSent: Boolean(row.offer_email_sent_at),
      invoiceSent: Boolean(row.invoice_sent_at),
      legacyPaymentMail: Boolean(row.payment_mail),
      legacyPrintMail: Boolean(row.print_mail),
      legacyShippingMail: Boolean(row.shipping_mail),
      proof: row.proof_id ? {
        id: row.proof_id, approvedAt: asIsoString(row.proof_approved_at),
        sentAt: asIsoString(row.proof_sent_at), publishedAt: asIsoString(row.proof_published_at),
        rejectedAt: asIsoString(row.proof_rejected_at), comment: row.proof_comment,
      } : null,
      operations: {
        shippingOrderedAt: asIsoString(row.shipping_ordered_at), shippingMailSentAt: asIsoString(row.shipping_mail_sent_at),
        printMailSentAt: asIsoString(row.print_mail_sent_at), paymentMailSentAt: asIsoString(row.payment_mail_sent_at),
        shippingCarrier: null, shippingTracking: null, pickupDate: null,
      },
    })
    const arrived = reachedStatus(quote.fulfillment_status, "ruecksendung_angekommen") && orderHasReturn(quote.config_json)
    const handedOver = reachedStatus(quote.fulfillment_status, "versandt")
    const printed = reachedStatus(quote.fulfillment_status, "bedruckt")
    const paymentAt = quote.payment_received_at || quote.paid_at
    const customerPaid = Boolean(quote.payment_received_at || (quote.paid_at && quote.payment_method === "stripe"))
    const editAt = asIsoString(row.customer_edit_at)
    const pickup = orderTodoDeadline(row.pickup_date, "Abholung am")
    const dispatch = quote.status === "paid" || config.von ? getVersandDeadlineForPacking(quote) : null
    // Shipping helpers return a date-only value represented as local noon.
    const shippingDeadline = firstOrderDeadline(pickup, dispatch ? { day: dispatch, label: "Versand spätestens" } : undefined)
    const storedReturnDeadline = orderTodoDeadline(asIsoString(row.return_due_at), "Rückgabe bis")
    const flexReturn = getFlexRentalWindow(config)?.to
    flexReturn?.setHours(12, 0, 0, 0)
    const flexReturnDeadline = orderTodoDeadline(flexReturn, "Rückgabe bis")
    const returnDeadline = flexReturnDeadline && (!storedReturnDeadline || flexReturnDeadline.day > storedReturnDeadline.day)
      ? flexReturnDeadline : storedReturnDeadline ??
        (config.von ? orderTodoDeadline(getFulfillmentDueDate(quote), "Rückgabe bis") : undefined)
    const offerResponseAt = editAt || quote.submitted_at || quote.created_at
    const paymentStep = quote.status !== "paid" || state.rechnung !== "ready" || !quote.stripe_uses_sevdesk_invoice
      ? "geldeingang" : "rechnung"
    const customerActions: Partial<Record<OrderStep, string>> = {
      angebot: quote.source === "konfigurator" ? (editAt ? "Kunde hat die Anfrage geändert" : "Kundenanfrage eingegangen") : undefined,
      rechnung: customerPaid && paymentStep === "rechnung" ? "Stripe-Zahlung eingegangen"
        : row.accepted_online && quote.offer_payment_mode === "manual" ? "Kunde hat das Angebot angenommen" : undefined,
      geldeingang: customerPaid && paymentStep === "geldeingang" ? "Stripe-Zahlung eingegangen" : undefined,
      probedruck: row.proof_rejected_at ? "Kunde hat den Probedruck abgelehnt"
        : row.proof_comment ? "Kunde hat den Probedruck kommentiert" : undefined,
      druck: row.proof_approved_at && !printed ? "Kunde hat den Probedruck freigegeben" : undefined,
    }
    const deadlines: Partial<Record<OrderStep, OrderTodoDeadline | undefined>> = {
      angebot: firstOrderDeadline(orderResponseDeadline(offerResponseAt, "Angebot prüfen bis"), shippingDeadline),
      rechnung: firstOrderDeadline(orderResponseDeadline(quote.stripe_uses_sevdesk_invoice ? paymentAt : quote.accepted_at, "Rechnung bearbeiten bis"), shippingDeadline),
      geldeingang: firstOrderDeadline(orderResponseDeadline(paymentAt, "Zahlung bearbeiten bis"), handedOver ? undefined : shippingDeadline),
      vorbereitung: shippingDeadline,
      packen: shippingDeadline,
      probedruck: firstOrderDeadline(orderResponseDeadline(asIsoString(row.proof_rejected_at ?? row.proof_commented_at),
        row.proof_rejected_at ? "Probedruck überarbeiten bis" : "Kommentar bearbeiten bis"), shippingDeadline),
      druck: printed ? orderResponseDeadline(asIsoString(row.printed_at), "Druckinfo senden bis")
        : firstOrderDeadline(orderResponseDeadline(asIsoString(row.proof_approved_at), "Freigabe bearbeiten bis"), shippingDeadline),
      versand: handedOver ? orderResponseDeadline(asIsoString(row.handed_over_at), "Versandinfo senden bis") : shippingDeadline,
      rueckgabe: arrived ? orderResponseDeadline(asIsoString(row.returned_at), "Wareneingang bearbeiten bis") : returnDeadline,
    }
    const actions = {
      anfrage: "Anfrage prüfen",
      angebot: quote.manual_offer_delivery === "draft_rejected" ? "Angebot überarbeiten" : "Angebot prüfen und freigeben",
      annahme: "Annahme prüfen",
      rechnung: "Rechnung prüfen und versenden",
      geldeingang: quote.status === "paid" ? "Zahlungsbestätigung senden" : "Bestandsbuchung nach Zahlung klären",
      vorbereitung: !quote.booking_id ? "Lagerbuchung anlegen" : !readiness.bandComplete ? "Leuchtgruppen und Chargen zuweisen"
        : !readiness.baseComplete ? "Basisstation zuweisen" : "Vorbereitung übernehmen",
      packen: "Auftrag packen",
      probedruck: row.proof_rejected_at ? "Probedruck überarbeiten"
        : row.proof_comment ? "Kommentar zum Probedruck prüfen" : "Probedruck vorbereiten",
      druck: printed ? "Druckinfo senden" : "Seriendruck abschließen",
      versand: row.shipping_ordered_at || reachedStatus(quote.fulfillment_status, "versand_beauftragt")
        ? !row.shipping_tracking && !quote.tracking_number ? "Trackingnummer ergänzen"
          : handedOver ? "Versandinfo senden" : "Übergabe an Versanddienstleister bestätigen"
        : "Versand beauftragen",
      rueckgabe: !arrived ? "Ausstehende Rücksendung prüfen" : returnOpenQuantity === 0 ? "Rückgabe abschließen" : "Rückgabe im Lager erfassen",
    }
    for (const [step] of ORDER_STEPS) {
      if (state[step] !== "ready") continue
      if (!admin && step !== "vorbereitung") continue
      if (step === "versand" && row.shipping_ordered_at && row.shipping_mail_sent_at &&
          orderNeedsProof(quote.config_json, quote.print_required_at) && !printed) continue
      const urgency = orderTodoUrgency(deadlines[step], today)
      if (step === "rueckgabe" && !arrived && urgency.priority === "scheduled") continue
      if (step === "geldeingang" && !paymentAt && quote.status !== "paid") continue
      queue.push({
        ...base,
        href: `${base.href}?schritt=${step}`,
        action: actions[step],
        detail: step === "rueckgabe" && typeof returnOpenQuantity === "number" && returnOpenQuantity > 0
          ? `${detail} · ${returnOpenQuantity} Stück offen` : detail,
        customerAction: customerActions[step],
        ...urgency,
      })
    }
  }
  queue.sort(compareOrderTodos)
  return queue.map(({ sortAt: _sortAt, openedAt: _openedAt, ...todo }) => todo)
}
