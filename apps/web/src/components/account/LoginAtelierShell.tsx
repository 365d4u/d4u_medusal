import type { ReactNode } from 'react'
import { CheckCircle2, Heart, ShieldCheck } from 'lucide-react'
import {
  LOGIN_SHOWCASE_ALT,
  LOGIN_SHOWCASE_FALLBACK_IMAGE,
} from '@/lib/login-showcase'
import { toSafeImageUrl } from '@/lib/media-url'

const ATELIER_PRIVILEGES = [
  {
    key: 'tracking',
    label: 'Live 4-Stage Custom Order Tracking',
    Icon: CheckCircle2,
  },
  {
    key: 'wishlist',
    label: 'Curated Wishlist & Saved Sizing',
    Icon: Heart,
  },
  {
    key: 'checkout',
    label: 'Express Insured Checkout',
    Icon: ShieldCheck,
  },
] as const

export interface LoginAtelierShellProps {
  showcaseImageUrl?: string | null
  children: ReactNode
}

/**
 * Owner-approved Proposal A ("Atelier Split Showcase") shell for `/account/login`.
 * - Desktop (`>= lg`): Edge-to-edge 52% obsidian velvet jewelry studio showcase +
 *   48% pure-white frameless auth workspace filling the first fold below SiteHeader.
 * - Mobile & Tablet (`< lg`): Compact obsidian studio header strip on top (~156px)
 *   so Google Sign-In, Email input, and Continue pill sit cleanly above the fold.
 * - Strictly solid surfaces and clean gradients (no frosted glassmorphism).
 */
export function LoginAtelierShell({
  showcaseImageUrl,
  children,
}: LoginAtelierShellProps) {
  const safeImageUrl =
    toSafeImageUrl(showcaseImageUrl) ??
    toSafeImageUrl(LOGIN_SHOWCASE_FALLBACK_IMAGE) ??
    LOGIN_SHOWCASE_FALLBACK_IMAGE

  return (
    <section
      data-login-split="true"
      className="w-full border-t border-[#ECEAE4] bg-white grid grid-cols-1 lg:grid-cols-[52fr_48fr] lg:min-h-[calc(100dvh-138px)] xl:min-h-[calc(100dvh-170px)]"
    >
      {/* Left 52% (Desktop) / Top Compact Strip (Mobile): Obsidian Velvet Jewelry Studio Panel */}
      <aside
        data-login-showcase="true"
        aria-label="365D4U Private Client Atelier Showcase"
        className="relative overflow-hidden bg-[#0B0B0D] h-[156px] sm:h-[168px] lg:h-auto lg:min-h-full flex flex-col justify-center lg:justify-end"
      >
        {/* Studio Jewelry Photograph framed seamlessly into obsidian */}
        <div className="absolute inset-y-0 right-0 w-[50%] sm:w-[44%] lg:inset-x-0 lg:top-0 lg:bottom-[26%] lg:w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={safeImageUrl}
            alt={LOGIN_SHOWCASE_ALT}
            loading="eager"
            decoding="async"
            fetchPriority="high"
            className="h-full w-full object-cover object-[50%_46%] lg:object-[50%_44%] select-none pointer-events-none"
          />
        </div>

        {/* Mobile/Tablet horizontal fade from pure obsidian left into studio photo right */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 lg:hidden"
          style={{
            background:
              'linear-gradient(90deg, #0B0B0D 0%, #0B0B0D 48%, rgba(11,11,13,0.78) 62%, rgba(11,11,13,0.1) 84%, rgba(11,11,13,0.28) 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 lg:hidden"
          style={{
            background:
              'linear-gradient(180deg, rgba(11,11,13,0.24) 0%, rgba(11,11,13,0) 22%, rgba(11,11,13,0) 76%, rgba(11,11,13,0.48) 100%)',
          }}
        />

        {/* Desktop seamless obsidian studio radial & bottom gradients */}
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 68% 58% at 50% 35%, rgba(11,11,13,0) 42%, rgba(11,11,13,0.5) 76%, #0B0B0D 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(11,11,13,0.18) 0%, rgba(11,11,13,0) 14%, rgba(11,11,13,0.06) 46%, rgba(11,11,13,0.88) 68%, #0B0B0D 80%)',
          }}
        />

        {/* Editorial Copy anchored bottom-left on Desktop, left on Mobile */}
        <div className="relative z-10 px-5 py-4 sm:px-8 lg:px-10 xl:px-14 lg:pb-10 xl:pb-12 lg:pt-8 max-w-[60%] sm:max-w-[58%] lg:max-w-none">
          <p className="m-0 text-[#C8A96A] text-[9.5px] sm:text-[11px] font-semibold tracking-[0.15em] sm:tracking-[0.18em] uppercase">
            365D4U · PRIVATE CLIENT ATELIER
          </p>
          <h2 className="m-0 mt-1.5 lg:mt-2.5 text-[21px] sm:text-[26px] lg:text-[32px] xl:text-[38px] font-semibold tracking-[-0.02em] leading-[1.12] text-white">
            Your Custom Jewelry Vault
          </h2>
          <ul className="hidden lg:block mt-6 space-y-3 p-0 list-none text-[14px] text-white/85">
            {ATELIER_PRIVILEGES.map(({ key, label, Icon }) => (
              <li key={key} className="flex items-center gap-3 leading-snug">
                <Icon
                  className="h-[18px] w-[18px] shrink-0 text-[#C8A96A]"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      {/* Right 48% (Desktop) / Below Strip (Mobile): Pure-White Auth Workspace */}
      <div
        data-login-auth-panel="true"
        className="bg-white px-5 pt-6 pb-10 sm:px-10 sm:py-10 lg:px-12 xl:px-16 lg:py-14 flex items-center justify-center"
      >
        <div className="w-full max-w-[400px]">{children}</div>
      </div>
    </section>
  )
}
