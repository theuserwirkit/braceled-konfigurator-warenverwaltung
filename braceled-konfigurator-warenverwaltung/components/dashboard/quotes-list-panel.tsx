"use client"

import { useMemo, useState, useTransition, type ReactNode } from "react"
import Link from "next/link"
import Form from "next/form"
import { useRouter } from "next/navigation"
import { formatEur } from "@/lib/pricing/preis-engine"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useOrderTodos } from "@/components/admin/order-todo-feed"
import { OrderTodoCustomerBadge, OrderTodoDeadlineBadge } from "@/components/admin/order-todo-indicators"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Archive, ArchiveRestore, MoreHorizontal, Plus, Search } from "lucide-react"
import { archiveQuote, unarchiveQuote } from "@/lib/actions/quotes"
import { toast } from "@/hooks/use-toast"
import {
  STATUS_LABELS,
  getQuoteStatusLabel,
  SOURCE_LABELS,
  statusBadgeVariant,
  ACTIVE_STATUSES,
} from "@/lib/konfigurator/quote-status"
import {
  FULFILLMENT_STATUS_LABELS,
  getNextFulfillmentStep,
} from "@/lib/konfigurator/fulfillment-status"
import { formatDate } from "@/lib/utils/date"
import { EMAIL_OFFER_INBOX, getEmailFingerprint, isForwardedEmailReference } from "@/lib/konfigurator/email-offer-reference"
import { PRODUCT_OPTIONS } from "@/lib/konfigurator/product-info"
import type { OrderEmailIntake } from "@/lib/konfigurator/email-offer-intake"
import type { OrderTodo } from "@/lib/konfigurator/order-todo-priority"
import type { QuoteRequest, QuoteSource, QuoteStatus } from "@/lib/konfigurator/types"

const FILTER_STATUSES: (QuoteStatus | "all" | "active" | "fulfillment_open")[] = [
  "all",
  "active",
  "fulfillment_open",
  "submitted",
  "payment_pending",
  "approved",
  "paid",
  "rejected",
  "cancelled",
  "expired",
]

type EmailRow = OrderEmailIntake & { action: string | null }
type OrderRow = { kind: "quote"; quote: QuoteRequest; date: string } | { kind: "email"; intake: EmailRow; date: string }

function CustomerAction({ todo }: { todo?: OrderTodo }) {
  if (!todo?.customerAction) return null
  return (
    <Link href={todo.href} className="block" onClick={(event) => event.stopPropagation()}>
      <OrderTodoCustomerBadge todo={todo} />
    </Link>
  )
}

function NextStepCell({ todo, children }: { todo?: OrderTodo; children: ReactNode }) {
  return (
    <TableCell className="text-sm">
      {todo ? (
        <Link href={todo.href} className="block min-w-36 space-y-1 hover:underline" onClick={(event) => event.stopPropagation()}>
          <span className="block font-medium">{todo.action}</span>
          <OrderTodoDeadlineBadge todo={todo} />
        </Link>
      ) : children}
    </TableCell>
  )
}

interface QuotesListPanelProps {
  quotes: QuoteRequest[]
  stats: Record<string, number>
  emailRows: EmailRow[]
  emailRequestCount: number
  statusFilter?: QuoteStatus | "all" | "active" | "fulfillment_open"
  sourceFilter?: QuoteSource | "all"
  showArchived?: boolean
  basePath?: string
  search: string
  page: number
  hasNextPage: boolean
}

export function QuotesListPanel({
  quotes,
  stats,
  emailRows,
  emailRequestCount,
  statusFilter,
  sourceFilter,
  showArchived = false,
  basePath = "/warenverwaltung/auftraege",
  search, page, hasNextPage,
}: QuotesListPanelProps) {
  const router = useRouter()
  const todos = useOrderTodos()
  const [pendingId, setPendingId] = useState<number | null>(null)
  const [isPending, startTransition] = useTransition()

  const pendingCount = stats.submitted || 0
  const paymentPendingCount = (stats.payment_pending || 0) + (stats.approved || 0)
  const fulfillmentOpenCount = stats.fulfillment_open || 0

  function filterUrl(overrides: { status?: string; source?: string; archiv?: boolean; page?: number; search?: string }) {
    const status = overrides.status ?? statusFilter ?? "all"
    const source = overrides.source ?? sourceFilter ?? "all"
    const archiv = overrides.archiv ?? showArchived
    const qs = new URLSearchParams()
    if (status !== "all") qs.set("status", status)
    if (source !== "all") qs.set("source", source)
    if (archiv) qs.set("archiv", "1")
    const term = overrides.search ?? search
    if (term) qs.set("q", term)
    if ((overrides.page ?? 1) > 1) qs.set("seite", String(overrides.page))
    const query = qs.toString()
    return query ? `${basePath}?${query}` : basePath
  }

  function handleArchiveToggle(quoteId: number, archived: boolean, status?: QuoteStatus) {
    setPendingId(quoteId)
    startTransition(async () => {
      const result = archived
        ? await unarchiveQuote(quoteId)
        : await archiveQuote(quoteId)
      setPendingId(null)
      if (!result.success) {
        toast({
          title: archived ? "Wiederherstellen fehlgeschlagen" : "Archivieren fehlgeschlagen",
          description: result.error,
          variant: "destructive",
        })
        return
      }
      const willCancel =
        !archived && status && ["submitted", "payment_pending", "approved"].includes(status)
      toast({
        title: archived ? "Wiederhergestellt" : "Archiviert",
        description: archived
          ? "Auftrag erscheint wieder in der aktiven Liste."
          : willCancel
            ? "Aus Liste entfernt, Hold freigegeben, Storno-Mail an Kunden."
            : "Aus Liste entfernt.",
      })
      router.refresh()
    })
  }

  const filteredRows = useMemo(() => {
    const term = search.toLowerCase()
    const rows: OrderRow[] = [
      ...quotes.map((quote): OrderRow => ({ kind: "quote", quote, date: quote.submitted_at ?? quote.created_at })),
      ...emailRows.map((intake): OrderRow => ({ kind: "email", intake, date: intake.created_at })),
    ]
    return rows.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).filter((row) => {
      if (!term) return true
      if (row.kind === "email") {
        const { kontaktFirma, kontaktName, produkt, modus, menge } = row.intake.extracted_config
        return [row.intake.subject, row.intake.customer_email, kontaktFirma, kontaktName, produkt, modus, menge]
          .join(" ").toLowerCase().includes(term)
      }
      return true
    })
  }, [quotes, emailRows, search])

  const { nextByOrder, customerByOrder, todoByEmail } = useMemo(() => {
    const nextByOrder = new Map<number, OrderTodo>()
    const customerByOrder = new Map<number, OrderTodo>()
    const todoByEmail = new Map<string, OrderTodo>()
    for (const todo of todos) {
      if (todo.orderId == null) {
        todoByEmail.set(todo.href, todo)
        continue
      }
      if (!nextByOrder.has(todo.orderId)) nextByOrder.set(todo.orderId, todo)
      if (todo.customerAction && !customerByOrder.has(todo.orderId)) customerByOrder.set(todo.orderId, todo)
    }
    return { nextByOrder, customerByOrder, todoByEmail }
  }, [todos])

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <CardTitle>{showArchived ? "Archivierte Aufträge" : "Aufträge"}</CardTitle>
                {!showArchived && pendingCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    {pendingCount} Freigabe
                  </span>
                )}
                {!showArchived && paymentPendingCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
                    {paymentPendingCount} Zahlung
                  </span>
                )}
                {!showArchived && fulfillmentOpenCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300">
                    {fulfillmentOpenCount} in Bearbeitung
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap">
                <Button asChild variant="outline" size="sm" className="gap-1.5 shrink-0">
                  <Link href={filterUrl({ archiv: !showArchived })}>
                    {showArchived ? (
                      <>
                        <ArchiveRestore className="h-4 w-4" />
                        Aktive anzeigen
                      </>
                    ) : (
                      <>
                        <Archive className="h-4 w-4" />
                        Archivierte anzeigen
                      </>
                    )}
                  </Link>
                </Button>
                {!showArchived && (
                  <Button asChild size="sm" className="gap-1.5 shrink-0">
                    <Link href="/warenverwaltung/auftraege/neu">
                      <Plus className="h-4 w-4" />
                      Neuer Auftrag
                    </Link>
                  </Button>
                )}
                <Form action={basePath} role="search" key={search} className="flex flex-1 items-center gap-2">
                  {statusFilter && statusFilter !== "all" && <input type="hidden" name="status" value={statusFilter} />}
                  {sourceFilter && sourceFilter !== "all" && <input type="hidden" name="source" value={sourceFilter} />}
                  {showArchived && <input type="hidden" name="archiv" value="1" />}
                  <Input name="q" type="search" aria-label="Aufträge durchsuchen" placeholder="Kunde, Betreff, Auftrag, Angebot" defaultValue={search} maxLength={120} />
                  <Button type="submit" size="sm" variant="outline"><Search aria-hidden="true" /> Suchen</Button>
                  {search && <Button asChild size="sm" variant="ghost"><Link href={filterUrl({ search: "" })}>Zurücksetzen</Link></Button>}
                </Form>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {FILTER_STATUSES.map((s) => {
                const count =
                  s === "all"
                    ? Object.entries(stats)
                        .filter(([key]) => key !== "fulfillment_open")
                        .reduce((sum, [, value]) => sum + value, emailRequestCount)
                    : s === "active"
                      ? ACTIVE_STATUSES.reduce((sum, st) => sum + (stats[st] || 0), emailRequestCount)
                      : s === "fulfillment_open"
                        ? stats.fulfillment_open || 0
                        : (stats[s] || 0) + (s === "submitted" ? emailRequestCount : 0)
                const label =
                  s === "all"
                    ? "Alle"
                    : s === "active"
                      ? "Aktiv"
                      : s === "fulfillment_open"
                        ? "In Bearbeitung"
                        : STATUS_LABELS[s as QuoteStatus]
                const active = (statusFilter || "all") === s
                return (
                  <Button
                    key={s}
                    asChild
                    variant={active ? "default" : "outline"}
                    size="sm"
                    className={
                      active
                        ? undefined
                        : "border-2 hover:border-wristlink-cyan/50"
                    }
                  >
                    <Link href={filterUrl({ status: s })}>
                      {label} ({count})
                    </Link>
                  </Button>
                )
              })}
            </div>

            <div className="flex flex-wrap gap-2">
              {(["all", "konfigurator", "n8n_email", "manual"] as const).map((s) => {
                const active = (sourceFilter || "all") === s
                const label = s === "all" ? "Alle Quellen" : SOURCE_LABELS[s]
                return (
                  <Button
                    key={s}
                    asChild
                    variant={active ? "secondary" : "outline"}
                    size="sm"
                    className={active ? undefined : "text-muted-foreground"}
                  >
                    <Link href={filterUrl({ source: s })}>{label}</Link>
                  </Button>
                )
              })}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ID</TableHead>
                  <TableHead>Quelle</TableHead>
                  <TableHead>Kunde</TableHead>
                  <TableHead>Produkt</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Fulfillment</TableHead>
                  <TableHead>Nächster Schritt</TableHead>
                  <TableHead>Buchung</TableHead>
                  <TableHead className="text-right">Netto</TableHead>
                  <TableHead>Datum</TableHead>
                  <TableHead className="w-[50px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center py-8 text-muted-foreground">
                      {showArchived
                        ? "Keine archivierten Aufträge"
                        : "Keine Ergebnisse gefunden"}
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredRows.map((row) => {
                    if (row.kind === "email") {
                      const intake = row.intake
                      const config = intake.extracted_config
                      const href = `${EMAIL_OFFER_INBOX}/${getEmailFingerprint(intake.external_ref)}`
                      const product = PRODUCT_OPTIONS.find((option) => option.value === config.produkt)?.label
                      const todo = todoByEmail.get(href)
                      return (
                        <TableRow key={intake.external_ref} className="cursor-pointer hover:bg-muted/50" onClick={() => router.push(href)}>
                          <TableCell><Badge variant="outline">Anfrage</Badge></TableCell>
                          <TableCell><Badge variant="outline">E-Mail</Badge></TableCell>
                          <TableCell className="max-w-[22rem]">
                            <Link href={href} className="block truncate font-medium hover:underline" title={intake.subject} onClick={(event) => event.stopPropagation()}>
                              {intake.subject || "E-Mail ohne Betreff"}
                            </Link>
                            <span className="block truncate text-xs text-muted-foreground">
                              {config.kontaktFirma || config.kontaktName || intake.customer_email || "Kontakt offen"}
                            </span>
                          </TableCell>
                          <TableCell>{product || "Produkt offen"}{config.menge && ` · ${config.menge.toLocaleString("de-DE")} Stück`}</TableCell>
                          <TableCell className="space-y-1">
                            <Badge variant="secondary">E-Mailanfrage</Badge>
                            <CustomerAction todo={todo} />
                          </TableCell>
                          <TableCell>–</TableCell>
                          <NextStepCell todo={todo}>{intake.action || (intake.status === "preparing" ? "Import läuft" : "–")}</NextStepCell>
                          <TableCell>–</TableCell>
                          <TableCell className="text-right text-muted-foreground">–</TableCell>
                          <TableCell className="text-sm text-muted-foreground">{formatDate(intake.created_at)}</TableCell>
                          <TableCell />
                        </TableRow>
                      )
                    }
                    const q = row.quote
                    const price = q.price_snapshot_json as { gesamt_netto?: number }
                    const hasDruck = Boolean(q.config_json.druck)
                    const nextStep =
                      q.status === "paid"
                        ? getNextFulfillmentStep(q.fulfillment_status, hasDruck)
                        : null
                    const detailHref = `${basePath}/${q.id}`
                    return (
                      <TableRow
                        key={q.id}
                        className="hover:bg-muted/50 cursor-pointer"
                        onClick={() => router.push(detailHref)}
                      >
                        <TableCell className="font-mono">#{q.id}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{isForwardedEmailReference(q.external_ref) ? "E-Mail" : SOURCE_LABELS[q.source]}</Badge>
                        </TableCell>
                        <TableCell>{q.lead_email}</TableCell>
                        <TableCell>
                          {q.config_json.produkt} ({q.config_json.modus})
                        </TableCell>
                        <TableCell className="space-y-1">
                          <Badge variant={statusBadgeVariant(q.status)}>
                            {q.payment_received_at && q.status !== "paid" ? "Bezahlt · Lager klären" : getQuoteStatusLabel(q)}
                          </Badge>
                          <CustomerAction todo={customerByOrder.get(q.id)} />
                        </TableCell>
                        <TableCell>
                          {q.fulfillment_status ? (
                            <Badge variant="outline">
                              {FULFILLMENT_STATUS_LABELS[q.fulfillment_status]}
                            </Badge>
                          ) : (
                            "–"
                          )}
                        </TableCell>
                        <NextStepCell todo={nextByOrder.get(q.id)}>
                          {nextStep ? (
                            FULFILLMENT_STATUS_LABELS[nextStep]
                          ) : q.status === "paid" ? (
                            <span className="text-muted-foreground">fertig</span>
                          ) : (
                            "–"
                          )}
                        </NextStepCell>
                        <TableCell
                          className="font-mono text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {q.booking_id ? (
                            <Link
                              href={`/warenverwaltung/buchungen?highlight=${q.booking_id}`}
                              className="text-primary underline underline-offset-2"
                            >
                              #{q.booking_id}
                            </Link>
                          ) : (
                            "–"
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm">
                          {formatEur(price.gesamt_netto || 0)}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {q.submitted_at
                            ? new Date(q.submitted_at).toLocaleDateString("de-DE")
                            : "–"}
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                disabled={isPending && pendingId === q.id}
                                aria-label="Aktionen"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem asChild>
                                <Link href={detailHref}>Details</Link>
                              </DropdownMenuItem>
                              {showArchived ? (
                                <DropdownMenuItem
                                  onSelect={() => handleArchiveToggle(q.id, true, q.status)}
                                  disabled={isPending && pendingId === q.id}
                                >
                                  Wiederherstellen
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem
                                  onSelect={() => handleArchiveToggle(q.id, false, q.status)}
                                  disabled={isPending && pendingId === q.id}
                                >
                                  Archivieren
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          </div>
          {(page > 1 || hasNextPage) && (
            <nav aria-label="Auftragsseiten" className="mt-4 flex justify-end items-center gap-3">
              <span className="text-sm text-muted-foreground">Seite {page}</span>
              {page > 1 && <Button size="sm" variant="outline" asChild><Link href={filterUrl({ page: page - 1 })}>Zurück</Link></Button>}
              {hasNextPage && <Button size="sm" variant="outline" asChild><Link href={filterUrl({ page: page + 1 })}>Weiter</Link></Button>}
            </nav>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
