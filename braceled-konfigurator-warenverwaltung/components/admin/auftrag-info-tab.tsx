import { formatKontaktAdresse } from "@/lib/konfigurator/kontakt-adresse"
import { formatEur } from "@/lib/pricing/preis-engine"
import { formatPriceSummary } from "@/lib/pricing/display"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getLieferpaketLabel, normalizeLieferpaket } from "@/lib/konfigurator/lieferpaket"
import { getProbedruckLabel, normalizeDruckArt, normalizeProbedruckOption } from "@/lib/konfigurator/product-info"
import { SHOW_EFFECTS, SHOW_MODES } from "@/lib/konfigurator/show-design"
import type { QuoteConfig, QuoteRequest } from "@/lib/konfigurator/types"
import type { QuoteVersionRow } from "@/lib/konfigurator/quote-versions"
import { QuoteVersionTimeline } from "@/components/angebot/quote-version-timeline"
import { QuoteDruckkostenForm } from "@/components/admin/quote-druckkosten-form"

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  stripe: "Stripe",
  bank_transfer: "Überweisung",
  manual: "Manuell",
}

type AuftragInfoTabProps = {
  quote: QuoteRequest
  config: QuoteConfig
  price: {
    positionen?: { pos: string; summe: number }[]
    gesamt_netto?: number
    mwst_19?: number
    gesamt_brutto?: number
  }
  versions?: QuoteVersionRow[]
}

export function AuftragInfoTab({ quote, config, price, versions = [] }: AuftragInfoTabProps) {
  const ledPrint = config.druck
    ? normalizeDruckArt(config) === "vollflaechig" ? "Vollflächig" : "Logo-Druck"
    : config.druckOptional ? "Logo-Druck optional" : null
  const printDetails = [
    ledPrint && (config.produkt === "textilband" ? `LED-Element: ${ledPrint}` : ledPrint),
    config.produkt === "textilband" && config.druckTextilband && "Textilband bedruckt",
  ].filter(Boolean).join(" · ")
  return (
    <div className="space-y-4">
      {config.showDesign && (
        <Card>
          <CardHeader><CardTitle>Lichtshow · {config.showDesign.name}</CardTitle></CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p>{config.gruppen > 0 ? `${config.gruppen} Gruppen` : "Alle Bänder gemeinsam"} · {config.showDesign.scenes.length} Szenen</p>
            {config.showDesign.placement && config.druck && config.logoId && (
              <p>Logoplatzierung · Größe {config.showDesign.placement.size} % · Position {config.showDesign.placement.horizontal} / {config.showDesign.placement.vertical} %</p>
            )}
            {config.showDesign.scenes.map((scene, index) => (
              <details className="rounded-md border p-3" key={index}>
                <summary className="cursor-pointer font-medium">{index + 1}. {scene.name} · {scene.seconds} s</summary>
                <p className="my-2 text-muted-foreground">{SHOW_MODES[scene.mode]}</p>
                {scene.mode === "vote" && <p>{scene.voteOptions ?? 2} Antwortfarben</p>}
                {scene.winnerGroup != null && <p>Gewinner-Gruppe {scene.winnerGroup + 1}</p>}
                <ul className="grid gap-1">
                  {scene.commands.map((command) => (
                    <li key={command.group}>
                      Gruppe {command.group + 1} · {SHOW_EFFECTS[command.effect]} · {command.color}
                      {(command.effect === "fade" || command.effect === "crossfade") && ` → ${command.nextColor}`}
                      {command.effect === "vote" && ` · ${command.voteOptions ?? 2} Antwortfarben`}
                      {command.effect !== "off" && ` · Tempo ${command.speed}/10 · Helligkeit ${command.intensity ?? 100} %`}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Status & Verknüpfungen</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-2 text-sm">
            {quote.payment_method && (
              <div className="flex justify-between">
                <dt>Zahlungsart</dt>
                <dd>{PAYMENT_METHOD_LABELS[quote.payment_method] || quote.payment_method}</dd>
              </div>
            )}
            {quote.tracking_number && (
              <div className="flex justify-between">
                <dt>Sendungsverfolgung</dt>
                <dd className="font-mono text-xs text-right">
                  {quote.versand_dienstleister ? `${quote.versand_dienstleister} · ` : ""}
                  {quote.tracking_number}
                </dd>
              </div>
            )}
            {quote.external_ref && (
              <div className="flex justify-between">
                <dt>Externe Referenz</dt>
                <dd className="font-mono text-xs">{quote.external_ref}</dd>
              </div>
            )}
            {quote.submitted_at && (
              <div className="flex justify-between">
                <dt>Eingegangen</dt>
                <dd>{new Date(quote.submitted_at).toLocaleString("de-DE")}</dd>
              </div>
            )}
            {quote.approved_at && (
              <div className="flex justify-between">
                <dt>Angebot versendet</dt>
                <dd>{new Date(quote.approved_at).toLocaleString("de-DE")}</dd>
              </div>
            )}
            {quote.accepted_at && (
              <div className="flex justify-between">
                <dt>Angebot angenommen</dt>
                <dd>
                  {new Date(quote.accepted_at).toLocaleString("de-DE")}
                  {quote.accepted_ip ? ` · IP ${quote.accepted_ip}` : ""}
                </dd>
              </div>
            )}
            {quote.offer_payment_mode && (
              <div className="flex justify-between">
                <dt>Zahlungsart</dt>
                <dd>{quote.offer_payment_mode === "stripe" ? "Stripe (online)" : "Rechnung"}</dd>
              </div>
            )}
            {quote.expires_at && (quote.status === "payment_pending" || quote.status === "approved") && (
              <div className="flex justify-between">
                <dt>{quote.status === "approved" ? "Reserviert bis" : "Zahlung bis"}</dt>
                <dd>{new Date(quote.expires_at).toLocaleString("de-DE")}</dd>
              </div>
            )}
            {quote.paid_at && (
              <div className="flex justify-between">
                <dt>Bezahlt</dt>
                <dd>{new Date(quote.paid_at).toLocaleString("de-DE")}</dd>
              </div>
            )}
            {quote.cancelled_at && (
              <div className="flex justify-between">
                <dt>Storniert</dt>
                <dd>{new Date(quote.cancelled_at).toLocaleString("de-DE")}</dd>
              </div>
            )}
            {quote.payment_note && (
              <div className="flex justify-between gap-4">
                <dt>Zahlungsnotiz</dt>
                <dd className="text-right">{quote.payment_note}</dd>
              </div>
            )}
            {quote.rejection_reason && (
              <div className="flex justify-between gap-4">
                <dt>Hinweis</dt>
                <dd className="text-right">{quote.rejection_reason}</dd>
              </div>
            )}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Konfiguration</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-2 text-sm">
            {(config.kontaktName || config.kontaktFirma || config.kontaktTelefon) && (
              <>
                {config.kontaktName && (
                  <div className="flex justify-between">
                    <dt>Ansprechpartner</dt>
                    <dd>{config.kontaktName}</dd>
                  </div>
                )}
                {config.kontaktFirma && (
                  <div className="flex justify-between">
                    <dt>Firma</dt>
                    <dd>{config.kontaktFirma}</dd>
                  </div>
                )}
                {config.kontaktTelefon && (
                  <div className="flex justify-between">
                    <dt>Telefon</dt>
                    <dd>{config.kontaktTelefon}</dd>
                  </div>
                )}
                {formatKontaktAdresse(config) && (
                  <div className="flex justify-between">
                    <dt>Adresse</dt>
                    <dd className="text-right max-w-[60%]">{formatKontaktAdresse(config)}</dd>
                  </div>
                )}
              </>
            )}
            {config.szenario && (
              <div className="flex justify-between">
                <dt>Event</dt>
                <dd>{config.szenario}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt>Produkt</dt>
              <dd>
                {config.produkt} ({config.modus})
              </dd>
            </div>
            {config.produkt === "armband" && config.variante && (
              <div className="flex justify-between">
                <dt>Variante</dt>
                <dd>{config.variante}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt>Menge</dt>
              <dd>{config.menge}</dd>
            </div>
            {config.modus === "miete" && config.von && (
              <div className="flex justify-between">
                <dt>Zeitraum</dt>
                <dd>
                  {config.von} – {config.bis || config.von}
                </dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt>Druck</dt>
              <dd>{printDetails || "nein"}</dd>
            </div>
            {config.logoId && (
              <div className="flex justify-between items-start gap-4">
                <dt>Logo</dt>
                <dd className="flex flex-col items-end gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/konfigurator/logo/${encodeURIComponent(config.logoId)}?auftrag=${quote.id}`}
                    alt="Kundenlogo"
                    className="h-12 w-auto max-w-[120px] object-contain bg-black rounded p-1"
                  />
                  <a
                    href={`/api/konfigurator/logo/${encodeURIComponent(config.logoId)}?auftrag=${quote.id}&download=1`}
                    className="text-xs text-primary underline underline-offset-2"
                  >
                    Logo herunterladen (PNG)
                  </a>
                </dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt>Probedruck</dt>
              <dd>{getProbedruckLabel(normalizeProbedruckOption(config)) ?? "nein"}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Lieferpaket</dt>
              <dd>{getLieferpaketLabel(normalizeLieferpaket(config))}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Flex-Rückgabe</dt>
              <dd>{config.flexRueckgabe || config.flex ? "ja" : "nein"}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Lieferland</dt>
              <dd>Deutschland</dd>
            </div>
            <div className="flex justify-between">
              <dt>Basis-Station</dt>
              <dd>
                {config.station}
                {config.station !== "keine" ? ` (${config.stationModus || config.modus})` : ""}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt>Gruppen</dt>
              <dd>
                {config.gruppen}
                {config.gruppen > 0 && config.baenderProGruppe
                  ? ` (à ${config.baenderProGruppe} Bänder)`
                  : ""}
              </dd>
            </div>
            {config.techniker && (
              <>
                <div className="flex justify-between">
                  <dt>Techniker</dt>
                  <dd>{config.technikerTage} Tag(e)</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Eventadresse</dt>
                  <dd className="text-right max-w-[60%]">{config.technikerAdresse || "–"}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Fahrt</dt>
                  <dd>{config.technikerKm ?? 0} km</dd>
                </div>
              </>
            )}
          </dl>
        </CardContent>
      </Card>

      {versions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Änderungsverlauf</CardTitle>
          </CardHeader>
          <CardContent>
            <QuoteVersionTimeline versions={versions} showActor />
          </CardContent>
        </Card>
      )}

      {price.positionen && (
        <Card>
          <CardHeader>
            <CardTitle>Preis</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {price.positionen.map((p, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span>{p.pos}</span>
                <span>{formatEur(p.summe)} netto</span>
              </div>
            ))}
            {price.gesamt_netto != null && (
              <div className="border-t pt-2 space-y-1">
                <div className="flex justify-between font-medium">
                  <span>Netto</span>
                  <span>
                    {
                      formatPriceSummary({
                        gesamt_netto: price.gesamt_netto,
                        mwst_19: price.mwst_19 || 0,
                        gesamt_brutto: price.gesamt_brutto || 0,
                      }).nettoLabel
                    }
                  </span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Zahlung inkl. MwSt.</span>
                  <span>
                    {
                      formatPriceSummary({
                        gesamt_netto: price.gesamt_netto,
                        mwst_19: price.mwst_19 || 0,
                        gesamt_brutto: price.gesamt_brutto || 0,
                      }).bruttoLabel
                    }
                  </span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Interne Kosten</CardTitle>
        </CardHeader>
        <CardContent>
          <QuoteDruckkostenForm quoteId={quote.id} druckkostenNetto={quote.druckkosten_netto} />
        </CardContent>
      </Card>

      {quote.stripe_payment_link_url && (
        <Card>
          <CardHeader>
            <CardTitle>Stripe</CardTitle>
          </CardHeader>
          <CardContent>
            <a
              href={quote.stripe_payment_link_url}
              className="text-sm text-primary underline break-all"
              target="_blank"
              rel="noreferrer"
            >
              {quote.stripe_payment_link_url}
            </a>
          </CardContent>
        </Card>
      )}

      {quote.source === "konfigurator" && (
        <Card>
          <CardHeader>
            <CardTitle>Kunden-Link</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm break-all">/angebot/{quote.public_token}</p>
          </CardContent>
        </Card>
      )}

      {quote.notes && (
        <Card>
          <CardHeader>
            <CardTitle>Notizen</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm whitespace-pre-wrap">{quote.notes}</p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
