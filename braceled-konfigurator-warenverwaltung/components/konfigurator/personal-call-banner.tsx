import Image from "next/image"

export function PersonalCallBanner() {
  return (
    <aside
      className="flex items-center justify-center gap-3 rounded-xl border border-[#2dd4bf]/40 bg-gradient-to-r from-[#7c3aed]/15 via-[#14b8a6]/12 to-[#2dd4bf]/20 px-4 py-2 shadow-sm sm:gap-4"
      role="note"
    >
      <Image
        src="/images/konfigurator/kontakt-ben.png"
        alt="Ben"
        width={54}
        height={64}
        sizes="(min-width: 640px) 54px, 41px"
        className="h-12 w-auto shrink-0 sm:h-16"
      />
      <p className="text-sm font-semibold tracking-tight text-[#5b21b6] sm:text-base">
        Lieber persönlich? Ruf unser Team an:{" "}
        <a
          href="tel:+498009475864"
          className="block underline decoration-[#14b8a6]/70 underline-offset-2 hover:text-[#0f766e] sm:inline"
        >
          0800 WIRKUNG (+49 800 9475 864)
        </a>
      </p>
    </aside>
  )
}
