import { z } from "zod"

export const orderEmailMessageSchema = z.object({
  subject: z.string().trim().min(1).max(300).refine((value) => !/[\r\n]/.test(value)),
  body: z.string().min(1).max(20000).refine((value) => Boolean(value.trim())),
})

export type OrderEmailMessage = z.infer<typeof orderEmailMessageSchema>

export function buildOrderPaymentMailDraft(quoteNumber: string, formattedAmount?: string): OrderEmailMessage {
  const payment = formattedAmount ? ` in Höhe von ${formattedAmount}` : ""
  return {
    subject: `Zahlung bestätigt · Auftrag ${quoteNumber}`,
    body: `Hallo,\n\nvielen Dank. Wir haben deine Zahlung${payment} zu Auftrag ${quoteNumber} erhalten. Unser Team bereitet jetzt die LED-Armbänder und das gebuchte Zubehör für dein Event vor.\n\nDen aktuellen Stand findest du in deiner Auftragsübersicht. Falls ein Probedruck zur Freigabe ansteht, melden wir uns mit dem Foto und dem Link zur Freigabe.`,
  }
}

export function buildOrderPrintMailDraft(quoteNumber: string): OrderEmailMessage {
  return {
    subject: `Deine LED-Armbänder sind bedruckt · Auftrag ${quoteNumber}`,
    body: `Hallo,\n\nder Seriendruck für deinen Auftrag ${quoteNumber} ist abgeschlossen. Die bedruckten LED-Armbänder gehen jetzt in die Versandvorbereitung.\n\nSobald die Sendungsverfolgung vorliegt, erhältst du die Angaben zum Versand. Den aktuellen Stand kannst du jederzeit in deiner Auftragsübersicht nachsehen.`,
  }
}

export function pendingStockPaymentMessage(paymentNote?: string): OrderEmailMessage {
  const note = paymentNote?.trim() ? `Hinweis: ${paymentNote.trim()}\n\n` : ""
  return {
    subject: "Zahlung erhalten · BraceLED",
    body: `Hallo,\n\nvielen Dank. Deine Zahlung ist eingegangen. Wir stimmen gerade die Zuordnung der LED-Armbänder und des gebuchten Zubehörs für deinen Auftrag ab.\n\n${note}Du musst nichts weiter tun. Wir geben dir Bescheid, sobald die Zusammenstellung bestätigt ist und wir mit der Vorbereitung beginnen können.`,
  }
}
