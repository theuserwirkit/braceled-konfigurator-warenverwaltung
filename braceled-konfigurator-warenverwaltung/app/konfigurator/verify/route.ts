import { NextRequest, NextResponse } from "next/server"
import { getVerificationDestination, getVerificationTarget } from "@/lib/konfigurator/verification-target"
import { verifyEmailToken } from "@/lib/actions/leads"

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token")
  const target = getVerificationTarget(request.nextUrl.searchParams.get("target"))

  if (!token) {
    return NextResponse.redirect(new URL(getVerificationDestination(target), request.url))
  }

  const result = await verifyEmailToken(token)
  const resultUrl = new URL("/konfigurator/verify/ergebnis", request.url)

  if (result.success) {
    resultUrl.searchParams.set("success", "1")
  } else {
    resultUrl.searchParams.set("error", result.error || "Bestätigung fehlgeschlagen")
  }

  if (target === "designer") resultUrl.searchParams.set("target", target)
  return NextResponse.redirect(resultUrl)
}
