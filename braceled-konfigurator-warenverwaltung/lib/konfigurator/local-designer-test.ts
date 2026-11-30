import "server-only"
import { cookies } from "next/headers"

export const LOCAL_TEST_EMAIL = "bptestmail@localhost.invalid"
const COOKIE = "braceled_local_preview"

export function localDesignerTestEnabled() {
  return process.env.NODE_ENV === "development" && process.env.BRACELED_LOCAL_TEST === "1" && !process.env.VERCEL
}

export async function startLocalDesignerTest(request: Request) {
  if (!localDesignerTestEnabled()) return false
  const host = request.headers.get("host")
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) return false
  const origin = request.headers.get("origin")
  if (origin && origin !== `http://${host}`) return false
  const store = await cookies()
  store.set(COOKIE, "1", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 7 * 86400 })
  return true
}

export async function hasLocalDesignerTestSession() {
  if (!localDesignerTestEnabled()) return false
  return (await cookies()).get(COOKIE)?.value === "1"
}
