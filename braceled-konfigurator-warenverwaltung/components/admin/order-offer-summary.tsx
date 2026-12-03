import Link from "next/link"
import type { QuoteRequest } from "@/lib/konfigurator/types"
import { getLieferpaketLabel, normalizeLieferpaket } from "@/lib/konfigurator/lieferpaket"
import { PRODUKT_ANZEIGE, STATION_OPTIONS } from "@/lib/konfigurator/product-info"
import { grossCents } from "@/lib/konfigurator/invoice-review"
import { getStripeOfferFeeGrossCents, readStripeOfferFeeNetCents } from "@/lib/konfigurator/stripe-offer-fee"
import { formatEur } from "@/lib/pricing/preis-engine"
import { formatDate } from "@/lib/utils/date"

export function OrderOfferSummary({ quote, canOpenPdf }: {
  quote: Omit<QuoteRequest, "public_token">
  canOpenPdf: boolean
}) {
  const config = quote.config_json
  const currency = grossCents(quote.price_snapshot_json.gesamt_brutto)
  const fee = readStripeOfferFeeNetCents(quote.price_snapshot_json)
  const when = config.von
    ? [formatDate(config.von), config.bis && config.bis !== config.von ? formatDate(config.bis) : null].filter(Boolean).join(" – ")
    : null
  const station = STATION_OPTIONS.find(({ value }) => value === config.station)?.label
  const printing = [
    config.druck ? (config.produkt === "textilband" ? "LED-Element bedruckt" : "Mit Druck") : config.druckOptional ? "Logo-Druck optional" : null,
    config.produkt === "textilband" && config.druckTextilband && "Textilband bedruckt",
  ].filter(Boolean).join(" · ")
  const details = [
    { label: "Produkt", value: PRODUKT_ANZEIGE[config.produkt as keyof typeof PRODUKT_ANZEIGE] ?? config.produkt },
    { label: "Stückzahl", value: typeof config.menge === "number" ? config.menge.toLocaleString("de-DE") : "Offen" },
    { label: "Veranstaltungstermin", value: when ?? "Nach Absprache" },
    { label: "Druck", value: printing || "Ohne Druck" },
    { label: "Lieferpaket", value: getLieferpaketLabel(normalizeLieferpaket(config)) },
    { label: "Zahlungsart", value: quote.offer_payment_mode === "stripe" ? "Online-Zahlung mit Stripe" : quote.offer_payment_mode === "manual" ? "Rechnung / Überweisung" : null },
  ]
  if (station && config.station !== "keine") details.push({ label: "Steuerung", value: station })
  return (
    <section className="space-y-3 rounded-md border p-3 sm:p-4" aria-label="Angebotsinhalt">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{config.modus === "kauf" ? "Kaufangebot" : "Mietangebot"} {quote.sevdesk_order_number}</h3>
        {canOpenPdf && quote.offer_pdf_filename && <Link href={`/api/admin/quotes/${quote.id}/offer-pdf`} target="_blank" rel="noopener noreferrer"
          className="text-sm text-primary underline">Angebots-PDF öffnen</Link>}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        {details.filter(({ value }) => value).map(({ label, value }) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {currency !== null && (
        <div className="space-y-0.5 border-t pt-3 text-sm">
          <p>Gesamtsumme laut Angebot brutto <strong className="ml-1 whitespace-nowrap">{formatEur(currency / 100)}</strong></p>
          {fee ? <p className="text-muted-foreground">Inklusive {formatEur(getStripeOfferFeeGrossCents(fee) / 100)} Stripe-Zahlungsabwicklung brutto.</p> : null}
        </div>
      )}
    </section>
  )
}
