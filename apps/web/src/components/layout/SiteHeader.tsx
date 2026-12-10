'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/**
 * Clean brand header with strict session isolation:
 * NEVER calls `/account/api/auth/session` (especially on `/pay/*` anonymous checkout routes).
 * Active account identity and Sign Out controls live inside `AccountShell` on `/account/*`.
 */
export function SiteHeader() {
  const pathname = usePathname()

  const isHome = pathname === '/'
  const isAccount = pathname === '/account' || pathname.startsWith('/account/')
  const isCustomOrders = pathname.startsWith('/account/custom-orders')
  const isCard = pathname === '/pay' || pathname.startsWith('/pay/')

  return (
    <header className="sticky top-0 z-30 bg-white border-b border-[#E5E5E5]">
      {/* 365D4U Top Announcement Bar */}
      <div className="bg-[#0D0D0D] text-white text-[11px] sm:text-xs font-medium tracking-[0.02em]">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-2 text-center">
          Custom fine jewelry crafted to order · Insured worldwide delivery
        </div>
      </div>

      {/* Main White Navigation Bar */}
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        {/* Stacked 365 / D4U Wordmark */}
        <Link
          href="/"
          aria-label="365D4U Studio Home"
          className="inline-flex flex-col leading-none text-[#0D0D0D] hover:opacity-80 transition-opacity shrink-0"
        >
          <span className="text-[19px] font-extrabold tracking-[-0.06em] leading-[0.88]">
            365
          </span>
          <span className="text-[12px] font-semibold tracking-[0.14em] leading-[1.05] mt-0.5">
            D4U
          </span>
        </Link>

        {/* Center Navigation */}
        <nav
          aria-label="Primary"
          className="flex items-center gap-4 sm:gap-8 text-xs sm:text-sm"
        >
          <Link
            href="/account/custom-orders"
            className={`transition-colors whitespace-nowrap ${
              isCustomOrders
                ? 'text-[#0D0D0D] font-semibold underline underline-offset-8 decoration-[#0D0D0D] decoration-2'
                : 'text-[#595959] hover:text-[#0D0D0D]'
            }`}
          >
            Custom Orders
          </Link>
          <Link
            href="/pay"
            className={`transition-colors whitespace-nowrap ${
              isCard
                ? 'text-[#0D0D0D] font-semibold underline underline-offset-8 decoration-[#0D0D0D] decoration-2'
                : 'text-[#595959] hover:text-[#0D0D0D]'
            }`}
          >
            Payment Card
          </Link>
          <Link
            href="/"
            className={`hidden sm:inline-block transition-colors whitespace-nowrap ${
              isHome
                ? 'text-[#0D0D0D] font-semibold underline underline-offset-8 decoration-[#0D0D0D] decoration-2'
                : 'text-[#595959] hover:text-[#0D0D0D]'
            }`}
          >
            Studio Home
          </Link>
        </nav>

        {/* Right Account & Support Controls */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <a
            href="mailto:support@custom365d.com"
            title="Contact 365D4U Support"
            aria-label="Email 365D4U Support"
            className="hidden sm:inline-flex items-center justify-center h-9 w-9 rounded-full text-[#0D0D0D] hover:bg-[#F7F7F7] transition-colors"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
            </svg>
          </a>

          <Link
            href="/account"
            aria-label="My 365D4U Account"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${
              isAccount
                ? 'border-[#0D0D0D] bg-[#0D0D0D] text-white'
                : 'border-[#D4D4D4] bg-white text-[#0D0D0D] hover:bg-[#F7F7F7]'
            }`}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="8" r="4" />
              <path d="M20 21a8 8 0 0 0-16 0" />
            </svg>
            <span>My Account</span>
          </Link>
        </div>
      </div>
    </header>
  )
}
