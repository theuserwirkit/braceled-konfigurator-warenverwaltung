"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

const templateId = "56278e9abfbbba0bdcd568bc"
const businessUnitId = "6b046f769898c9d06ed5cf43"
const widgetOrigin = "https://widget.trustpilot.com"
const reviewUrl = "https://de.trustpilot.com/review/wirkung-digital.de"
// Lade den Frame direkt, damit der Trustpilot-Bootstrap die Angebots-URL nicht erfassen kann.
const widgetUrl =
  `${widgetOrigin}/trustboxes/${templateId}/index.html` +
  `?templateId=${templateId}&businessunitId=${businessUnitId}` +
  "#locale=de-DE&styleHeight=52px&styleWidth=100%25"

export function TrustpilotReviewCollector() {
  const [showWidget, setShowWidget] = useState(false)
  const widgetRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    function handleWidgetMessage(event: MessageEvent) {
      const widgetWindow = widgetRef.current?.contentWindow
      if (!widgetWindow || event.source !== widgetWindow || event.origin !== widgetOrigin) return
      if (typeof event.data !== "string") return

      // Der Review Collector lädt seine Inhalte nach dem Ping/Pong-Handshake.
      try {
        const message = JSON.parse(event.data) as { command?: unknown } | null
        if (message?.command === "ping") {
          widgetWindow.postMessage(JSON.stringify({ command: "pong" }), widgetOrigin)
        }
      } catch {
        // Das Widget sendet auch Nachrichten, die für diese Einbindung irrelevant sind.
      }
    }

    window.addEventListener("message", handleWidgetMessage)
    return () => window.removeEventListener("message", handleWidgetMessage)
  }, [])

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>
          <h2>Deine Erfahrung bewerten</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Beim Laden wird eine Verbindung zu Trustpilot hergestellt.
        </p>
        <Button
          type="button"
          variant="outline"
          aria-expanded={showWidget}
          aria-controls="trustpilot-review-widget"
          onClick={() => setShowWidget((visible) => !visible)}
        >
          {showWidget ? "Trustpilot-Widget ausblenden" : "Trustpilot-Widget laden"}
        </Button>
        <div id="trustpilot-review-widget" hidden={!showWidget}>
          {showWidget && (
            <iframe
              ref={widgetRef}
              title="Trustpilot-Bewertungswidget"
              src={widgetUrl}
              height={52}
              className="block w-full border-0 bg-white"
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
              onLoad={(event) => {
                event.currentTarget.contentWindow?.postMessage(
                  JSON.stringify({ command: "setId", widgetId: templateId }),
                  widgetOrigin,
                )
              }}
            />
          )}
        </div>
        <a
          href={reviewUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-sm text-primary underline underline-offset-4"
        >
          Direkt auf Trustpilot bewerten
        </a>
      </CardContent>
    </Card>
  )
}
