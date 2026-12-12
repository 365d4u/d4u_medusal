import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowLeft, CheckCircle2, Heart, ShieldCheck } from 'lucide-react'
import {
  LOGIN_SHOWCASE_ALT,
  LOGIN_SHOWCASE_FALLBACK_IMAGE,
  type LoginBackLink,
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

const DEFAULT_BACK_LINK: LoginBackLink = {
  href: '/',
  label: 'Back to Store',
}

export interface LoginAtelierShellProps {
  showcaseImageUrl?: string | null
  backLink?: LoginBackLink
  children: ReactNode
}

/**
 * Standalone full-viewport (`100dvh`) Luxury Atelier 52/48 Split Shell for `/account/login`.
 * - Desktop (`>= lg`): Edge-to-edge full-viewport 52% obsidian velvet jewelry studio showcase
 *   (with pure-white stacked `365 / D4U` monogram top-left and editorial vault privileges
 *   bottom-left) + 48% pure solid white auth workspace (with smart back-link top-right and
 *   whisper-quiet compliance bar at the bottom).
 * - Mobile & Tablet (`< lg`): Compact obsidian brand bar + blended jewelry accent strip (~164px)
 *   above a spacious pure-white auth column fitting comfortably within `390x844`.
 * - Strictly solid surfaces and clean dark gradients (zero frosted glassmorphism).
 */
export function LoginAtelierShell({
  showcaseImageUrl,
  backLink = DEFAULT_BACK_LINK,
  children,
}: LoginAtelierShellProps) {
  const safeImageUrl =
    toSafeImageUrl(showcaseImageUrl) ??
    toSafeImageUrl(LOGIN_SHOWCASE_FALLBACK_IMAGE) ??
    LOGIN_SHOWCASE_FALLBACK_IMAGE

  return (
    <section
      data-login-split="true"
      data-login-standalone="true"
      className="relative w-full min-h-dvh bg-white grid grid-cols-1 grid-rows-[auto_1fr] lg:grid-cols-[52fr_48fr] lg:grid-rows-1"
    >
      {/* Context-aware Back Link: top-right on mobile obsidian bar AND top-right on desktop white panel */}
      <Link
        href={backLink.href}
        data-testid="login-back-link"
        className="absolute top-[15px] right-5 lg:top-8 xl:top-10 lg:right-14 xl:right-16 z-30 inline-flex items-center gap-1.5 text-[12.5px] lg:text-[13px] font-medium text-white/80 hover:text-white lg:text-[#525252] lg:hover:text-[#111111] transition-colors no-underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#C8A96A]"
      >
        <ArrowLeft
          className="h-3.5 w-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span>{backLink.label}</span>
      </Link>

      {/* Left 52% (Desktop) / Top Compact Studio Header (Mobile): Obsidian Velvet Jewelry Panel */}
      <aside
        data-login-showcase="true"
        aria-label="365D4U Private Client Atelier Showcase"
        className="relative overflow-hidden bg-[#0B0B0D] lg:min-h-dvh flex flex-col justify-between"
      >
        {/* Top-left Brand Anchor: compact horizontal 365D4U on mobile, crisp stacked 365 / D4U monogram on desktop */}
        <div className="relative z-20 bg-[#0B0B0D] lg:bg-transparent border-b border-white/10 lg:border-b-0 px-5 pt-4 pb-3 lg:px-10 xl:px-14 lg:pt-8 xl:pt-10 lg:pb-0 flex items-center">
          <Link
            href="/"
            aria-label="365D4U Home"
            data-testid="login-brand-logo"
            className="inline-flex flex-row items-baseline gap-0.5 lg:flex-col lg:items-start lg:gap-0 text-white no-underline hover:opacity-80 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#C8A96A]"
          >
            <span className="text-[15px] lg:text-[21px] font-bold tracking-[0.2em] lg:tracking-[0.22em] leading-none lg:leading-[1.04] text-white">
              365
            </span>
            <span className="text-[15px] lg:text-[21px] font-bold tracking-[0.2em] lg:tracking-[0.17em] leading-none lg:leading-[1.04] text-white">
              D4U
            </span>
          </Link>
        </div>

        {/* Full-bleed Studio Jewelry Photograph framed seamlessly into #0B0B0D */}
        <div className="absolute top-[44px] bottom-0 right-0 w-[48%] sm:w-[44%] lg:inset-x-0 lg:top-0 lg:bottom-[14%] lg:w-full">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={safeImageUrl}
            alt={LOGIN_SHOWCASE_ALT}
            loading="eager"
            decoding="async"
            fetchPriority="high"
            className="h-full w-full object-cover object-[50%_46%] lg:object-[50%_46%] select-none pointer-events-none"
          />
        </div>

        {/* Mobile/Tablet horizontal & edge fades from obsidian left into studio photo right */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[44px] inset-x-0 bottom-0 lg:hidden"
          style={{
            background:
              'linear-gradient(90deg, #0B0B0D 0%, #0B0B0D 48%, rgba(11,11,13,0.78) 62%, rgba(11,11,13,0.12) 84%, rgba(11,11,13,0.28) 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[44px] inset-x-0 bottom-0 lg:hidden"
          style={{
            background:
              'linear-gradient(180deg, rgba(11,11,13,0.3) 0%, rgba(11,11,13,0) 24%, rgba(11,11,13,0) 74%, rgba(11,11,13,0.5) 100%)',
          }}
        />

        {/* Desktop seamless obsidian studio top, radial, and bottom gradients */}
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 68% 58% at 50% 42%, rgba(11,11,13,0) 40%, rgba(11,11,13,0.48) 76%, #0B0B0D 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(11,11,13,0.72) 0%, rgba(11,11,13,0.22) 13%, rgba(11,11,13,0) 24%, rgba(11,11,13,0.06) 52%, rgba(11,11,13,0.88) 70%, #0B0B0D 82%)',
          }}
        />

        {/* Editorial Copy anchored bottom-left on Desktop, left-aligned in compact band on Mobile */}
        <div className="relative z-10 min-h-[116px] sm:min-h-[124px] lg:min-h-0 flex flex-col justify-center lg:justify-end px-5 py-4 sm:px-8 lg:px-10 xl:px-14 lg:pb-10 xl:pb-12 lg:pt-8 max-w-[62%] sm:max-w-[58%] lg:max-w-none">
          <p className="m-0 text-[#C8A96A] text-[9.5px] sm:text-[11px] font-semibold tracking-[0.15em] sm:tracking-[0.18em] uppercase">
            365D4U · PRIVATE CLIENT ATELIER
          </p>
          <h2 className="m-0 mt-1.5 lg:mt-2.5 text-[21px] sm:text-[26px] lg:text-[34px] xl:text-[40px] font-semibold tracking-[-0.02em] leading-[1.1] text-white">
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

      {/* Right 48% (Desktop) / Below Strip (Mobile): Pure Solid White Auth Workspace */}
      <div
        data-login-auth-panel="true"
        className="bg-white lg:min-h-dvh flex flex-col justify-between px-5 sm:px-12 lg:px-14 xl:px-16 pt-6 pb-6 lg:pt-[76px] xl:pt-[84px] lg:pb-8 xl:pb-9"
      >
        <div className="flex-1 flex items-center justify-center py-2 lg:py-4">
          <div className="w-full max-w-[400px]">{children}</div>
        </div>

        <div
          data-testid="login-compliance-bar"
          className="mt-6 lg:mt-4 border-t border-[#ece9e2] pt-4 lg:pt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11.5px] text-[#737373]"
        >
          <span className="whitespace-nowrap">© 2026 365D4U · Custom365D</span>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a
              href="mailto:support@custom365d.com"
              className="text-[#595959] hover:text-[#111111] hover:underline underline-offset-2 transition-colors no-underline"
            >
              support@custom365d.com
            </a>
            <span className="text-[#D4D4D4]" aria-hidden="true">
              ·
            </span>
            <Link
              href="/privacy-policy"
              className="text-[#595959] hover:text-[#111111] hover:underline underline-offset-2 transition-colors no-underline"
            >
              Privacy
            </Link>
            <span className="text-[#D4D4D4]" aria-hidden="true">
              ·
            </span>
            <Link
              href="/terms-conditions"
              className="text-[#595959] hover:text-[#111111] hover:underline underline-offset-2 transition-colors no-underline"
            >
              Terms
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
