import { NextRequest } from "next/server"
import { saveKonfiguratorLogo } from "@/lib/actions/konfigurator-logos"
import { getCustomerEditAccess } from "@/lib/konfigurator/customer-edit-access"
import { saveLogoForLead } from "@/lib/konfigurator/logo-storage"

export async function POST(request: NextRequest) {
  const editToken = request.nextUrl.searchParams.get("edit")
  const access = editToken !== null ? await getCustomerEditAccess(editToken) : null
  if (access && !access.quote) {
    return Response.json({ error: access.error }, { status: access.status })
  }

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return Response.json({ error: "Ungültige Formulardaten" }, { status: 400 })
  }

  const file = formData.get("file")
  if (!file || !(file instanceof File)) {
    return Response.json({ error: "Keine Datei hochgeladen" }, { status: 400 })
  }

  const result = access?.quote
    ? await saveLogoForLead(file, access.quote.lead_id, access.quote.id)
    : await saveKonfiguratorLogo(file)
  if (!result.success) {
    return Response.json({ error: result.error }, { status: 400 })
  }

  return Response.json({ logoId: result.logoId })
}
