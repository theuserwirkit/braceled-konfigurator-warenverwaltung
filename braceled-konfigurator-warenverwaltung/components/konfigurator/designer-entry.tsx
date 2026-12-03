"use client"

import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { EmailGateForm } from "@/components/konfigurator/email-gate-form"

export const DesignerEditor = dynamic(
  () => import("@/components/konfigurator/wristband-designer").then((module) => module.WristbandDesigner),
  { ssr: false, loading: () => <p role="status" className="py-12 text-center">Designer wird geladen …</p> },
)

export function DesignerEmailGate({ localTestEnabled }: { localTestEnabled: boolean }) {
  const router = useRouter()
  return <EmailGateForm target="designer" localTestEnabled={localTestEnabled} onVerified={() => router.refresh()} />
}
