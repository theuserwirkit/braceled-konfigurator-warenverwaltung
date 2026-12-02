export function OfferPreparationProgress({
  message = "Angebotsvorbereitung läuft im Hintergrund …",
}: {
  message?: string
}) {
  return (
    <div className="grid gap-2">
      <p className="text-sm text-muted-foreground" role="status">{message}</p>
      <div role="progressbar" aria-label={message} className="h-1.5 overflow-hidden rounded-full bg-primary/15">
        <div className="h-full w-1/3 rounded-full bg-primary motion-safe:animate-[offer-preparation-progress_1.6s_ease-in-out_infinite]" />
      </div>
    </div>
  )
}
