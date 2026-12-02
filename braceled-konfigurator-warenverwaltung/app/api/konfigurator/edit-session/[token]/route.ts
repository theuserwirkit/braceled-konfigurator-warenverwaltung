import { getCustomerEditAccess } from "@/lib/konfigurator/customer-edit-access"

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params
  const access = await getCustomerEditAccess(token)
  if (!access.quote) return Response.json({ error: access.error }, { status: access.status })

  const { quote } = access
  return Response.json({
    quoteId: quote.id,
    publicToken: quote.public_token,
    status: quote.status,
    config: quote.config_json,
    leadEmail: quote.lead_email,
  })
}
