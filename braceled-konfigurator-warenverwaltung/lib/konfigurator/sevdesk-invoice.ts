import "server-only"

import { sevdeskJson } from "./sevdesk"

type Invoice = {
  id: string | number
  invoiceNumber?: string | null
  invoiceType?: string
  origin?: { id: string | number; objectName: string } | null
  currency?: string
  sumGross?: string | number
  status?: string | number
}

export async function findSevdeskInvoices(orderId: string): Promise<Invoice[]> {
  const filter = new URLSearchParams({ "origin[id]": orderId, "origin[objectName]": "Order", invoiceType: "RE" })
  const { objects } = await sevdeskJson<{ objects: Invoice[] }>(`Invoice?${filter}`, { cache: "no-store" })
  if (!Array.isArray(objects)) throw new Error("Die Rechnungssuche in sevdesk war unvollständig.")
  return objects.filter((invoice) => invoice.origin?.objectName === "Order" && String(invoice.origin.id) === orderId &&
    invoice.invoiceType === "RE" && Number(invoice.status) !== 50)
}

export async function createSevdeskInvoiceFromOrder(orderId: string): Promise<string> {
  const { objects } = await sevdeskJson<{ objects: { invoice?: Invoice } | Invoice | Invoice[] }>("Invoice/Factory/createInvoiceFromOrder", {
    method: "POST",
    body: JSON.stringify({ order: { id: orderId, objectName: "Order" }, type: "percentage", amount: 100, partialType: "RE" }),
  })
  const invoice = Array.isArray(objects) ? objects[0] : objects && "invoice" in objects ? objects.invoice : objects as Invoice
  if (!invoice?.id) throw new Error("sevdesk hat keine Rechnungs-ID zurückgegeben.")
  return String(invoice.id)
}

export async function readSevdeskInvoice(invoiceId: string, orderId: string): Promise<Invoice> {
  const { objects } = await sevdeskJson<{ objects: Invoice | Invoice[] }>(`Invoice/${encodeURIComponent(invoiceId)}`, { cache: "no-store" })
  const invoice = Array.isArray(objects) ? objects[0] : objects
  if (!invoice || String(invoice.id) !== invoiceId || invoice.origin?.objectName !== "Order" ||
      String(invoice.origin.id) !== orderId || invoice.invoiceType !== "RE" || Number(invoice.status) === 50) {
    throw new Error("Die Rechnung gehört nicht zu diesem sevdesk-Angebot.")
  }
  return invoice
}

export async function downloadSevdeskInvoicePdf(invoiceId: string) {
  type Pdf = { filename?: string; content?: string }
  const response = await sevdeskJson<Pdf & { objects?: Pdf }>(
    `Invoice/${encodeURIComponent(invoiceId)}/getPdf?preventSendBy=true`, { cache: "no-store" },
  )
  const pdf = response.objects ?? response
  const data = Buffer.from(pdf.content ?? "", "base64")
  if (data.subarray(0, 5).toString() !== "%PDF-" || data.length > 10 * 1024 * 1024) {
    throw new Error("sevdesk hat keine gültige Rechnungs-PDF geliefert.")
  }
  return { data, filename: pdf.filename }
}
