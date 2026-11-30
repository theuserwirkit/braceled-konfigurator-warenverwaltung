import { getVerificationDestination, getVerificationTarget } from "@/lib/konfigurator/verification-target"
import { redirect } from "next/navigation"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import Link from "next/link"
import { CheckCircle2, XCircle } from "lucide-react"

export const dynamic = "force-dynamic"

export default async function VerifyErgebnisPage({
  searchParams,
}: {
  searchParams: Promise<{ success?: string; error?: string; target?: string }>
}) {
  const { success, error, target } = await searchParams
  const verificationTarget = getVerificationTarget(target)
  const destination = getVerificationDestination(verificationTarget)

  if (!success && !error) {
    redirect(destination)
  }

  const isSuccess = success === "1"

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-muted/30">
      <Card className="max-w-md w-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {isSuccess ? (
              <CheckCircle2 className="h-6 w-6 text-green-600" />
            ) : (
              <XCircle className="h-6 w-6 text-destructive" />
            )}
            {isSuccess ? "E-Mail bestätigt" : "Bestätigung fehlgeschlagen"}
          </CardTitle>
          <CardDescription>
            {isSuccess
              ? "Konfigurator und Armband-Designer sind jetzt freigeschaltet."
              : error || "Bestätigung fehlgeschlagen"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isSuccess ? (
            <nav aria-label="Konfiguration und Design" className="grid gap-2 sm:grid-cols-2">
              <Button asChild variant={verificationTarget === "konfigurator" ? "default" : "outline"}>
                <Link href={getVerificationDestination("konfigurator")}>Zum Konfigurator</Link>
              </Button>
              <Button asChild variant={verificationTarget === "designer" ? "default" : "outline"}>
                <Link href={getVerificationDestination("designer")}>Zum Designer</Link>
              </Button>
            </nav>
          ) : (
            <Button asChild className="w-full">
              <Link href={destination}>Zurück</Link>
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
