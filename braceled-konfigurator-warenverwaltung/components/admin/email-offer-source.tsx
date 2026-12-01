import { Fragment } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { highlightEmailSource } from "@/lib/konfigurator/email-offer-highlights"
import type { EmailOfferFields } from "@/lib/konfigurator/email-offer-intake"

export function EmailOfferSource({ source, fields, email }: {
  source: string | null
  fields: EmailOfferFields
  email: string | null
}) {
  const fragments = source ? highlightEmailSource(source, fields, email) : []
  return (
    <Card id="originalmail" className="min-w-0 scroll-mt-4 gap-4">
      <CardHeader>
        <CardTitle>{source && !email ? "Weitergeleitete E-Mail" : "Originalmail"}</CardTitle>
        {fragments.some((fragment) => fragment.label) && (
          <CardDescription>Markiert sind die zuordenbaren Angaben aus der E-Mail.</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        {source ? (
          <div
            role="region"
            aria-label="E-Mail-Text"
            tabIndex={0}
            className="max-h-[34rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 text-sm leading-6 focus-visible:outline-ring"
          >
            {fragments.map(({ text, label }, index) => label ? (
              <mark key={index} title={label} className="rounded-sm bg-amber-200 px-0.5 text-amber-950 dark:bg-amber-900 dark:text-amber-50">{text}</mark>
            ) : <Fragment key={index}>{text}</Fragment>)}
            {source.length === 80_000 && <p className="mt-4 text-muted-foreground">Die Ansicht endet nach 80.000 Zeichen.</p>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Der E-Mail-Text fehlt in diesem Import. Eine erneute Verarbeitung der Weiterleitung ergänzt ihn.</p>
        )}
      </CardContent>
    </Card>
  )
}
