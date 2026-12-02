import { z } from "zod"

export const orderEmailMessageSchema = z.object({
  subject: z.string().trim().min(1).max(300).refine((value) => !/[\r\n]/.test(value)),
  body: z.string().min(1).max(20000).refine((value) => Boolean(value.trim())),
})

export type OrderEmailMessage = z.infer<typeof orderEmailMessageSchema>

export function pendingStockPaymentMessage(paymentNote?: string): OrderEmailMessage {
  const note = paymentNote?.trim() ? `Hinweis: ${paymentNote.trim()}\n\n` : ""
  return {
    subject: "Zahlung eingegangen – WIRKUNG Wristlink",
    body: `Hallo,\n\nwir haben deine Zahlung erhalten.\n\n${note}Wir melden uns, sobald die Materialzuordnung abgeschlossen ist.\n\nViele Grüße\nDein WIRKUNG-Team`,
  }
}
