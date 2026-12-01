const isDev = process.env.NODE_ENV === "development"

if (
  process.env.NODE_ENV === "production" &&
  process.env.KONFIGURATOR_TESTMODE_ENABLED === "true"
) {
  throw new Error(
    "KONFIGURATOR_TESTMODE_ENABLED darf in Production nicht true sein. Bitte in Vercel deaktivieren oder entfernen.",
  )
}

const frameSourcePolicy = "frame-src https://js.stripe.com https://checkout.stripe.com https://hooks.stripe.com https://www.googletagmanager.com"

const contentSecurityDirectives = [
  "default-src 'self'",
  // Dev: unsafe-eval für Next.js HMR; Prod: ohne eval
  // Marketing: OpenAI Ads Pixel + Google Ads (nur nach Consent geladen)
  isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://bzrcdn.openai.com https://www.googletagmanager.com https://www.googleadservices.com https://www.google.com"
    : "script-src 'self' 'unsafe-inline' https://js.stripe.com https://bzrcdn.openai.com https://www.googletagmanager.com https://www.googleadservices.com https://www.google.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com https://bzr.openai.com https://www.google.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.googletagmanager.com",
  "font-src 'self' data:",
  isDev
    ? "connect-src 'self' https://api.stripe.com https://bzr.openai.com https://bzrcdn.openai.com https://www.google.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.googletagmanager.com ws: wss:"
    : "connect-src 'self' https://api.stripe.com https://vitals.vercel-insights.com https://bzr.openai.com https://bzrcdn.openai.com https://www.google.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.googletagmanager.com",
  "form-action 'self' https://checkout.stripe.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "worker-src 'self' blob:",
]

const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    // Deaktiviert ungenutzte Browser-Feature-APIs; Stripe Checkout benötigt keine davon.
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(self \"https://js.stripe.com\"), usb=(), magnetometer=(), gyroscope=()",
  },
  {
    // Schützt vor Cross-Window-Angriffen (z. B. tab-nabbing) über window.opener;
    // Stripe Checkout läuft als Vollseiten-Redirect, kein Popup-postMessage-Flow betroffen.
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin",
  },
  {
    // Verhindert, dass fremde Origins eigene Ressourcen dieser App per <script>/<img> einbetten.
    // frame-ancestors 'none' verhindert ohnehin Framing; Stripe-Checkout ist ein Redirect zu
    // checkout.stripe.com (fremde Origin), lädt keine Ressourcen dieser App cross-origin ein.
    key: "Cross-Origin-Resource-Policy",
    value: "same-origin",
  },
  {
    key: "Content-Security-Policy",
    value: [...contentSecurityDirectives, frameSourcePolicy].join("; "),
  },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "hebbkx1anhila5yf.public.blob.vercel-storage.com",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/angebot/:token",
        headers: [
          {
            key: "Content-Security-Policy",
            value: [...contentSecurityDirectives, `${frameSourcePolicy} https://widget.trustpilot.com`].join("; "),
          },
        ],
      },
    ]
  },
}

export default nextConfig
