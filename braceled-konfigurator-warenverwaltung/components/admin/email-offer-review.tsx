import Link from "next/link"
import { revalidatePath } from "next/cache"
import { requireRole } from "@/lib/auth"
import { listOpenEmailOfferIntakes, retryEmailOfferIntake } from "@/lib/konfigurator/email-offer-intake"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

async function retry(formData: FormData) {
  "use server"
  await requireRole(["ADMIN"])
  const reference = formData.get("reference")
  if (typeof reference === "string") await retryEmailOfferIntake(reference)
  revalidatePath("/warenverwaltung/auftraege")
}

export async function EmailOfferReview() {
  const intakes = await listOpenEmailOfferIntakes()
  if (!intakes.length) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle>E-Mail-Anfragen zur Klärung</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {intakes.map((intake) => (
            <li className="flex flex-wrap items-start justify-between gap-3 py-3" key={intake.external_ref}>
              <div className="min-w-0 space-y-1">
                <p className="break-words font-medium">{intake.subject || "E-Mail ohne Betreff"}</p>
                {intake.customer_email && (
                  <p className="break-words text-sm text-muted-foreground">{intake.customer_email}</p>
                )}
                <ul className="text-sm text-muted-foreground">
                  {intake.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                </ul>
              </div>
              <div className="flex flex-wrap gap-2">
                {intake.quote_id && (
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/warenverwaltung/auftraege/${intake.quote_id}`}>Auftrag öffnen</Link>
                  </Button>
                )}
                {intake.status === "error" && (
                  <form action={retry}>
                    <input type="hidden" name="reference" value={intake.external_ref} />
                    <Button size="sm" variant="outline" type="submit">Import wiederholen</Button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
