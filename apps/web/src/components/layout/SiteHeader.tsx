'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  clearCustomerSession,
  getCustomerEmail,
  getCustomerToken,
  SESSION_CHANGE_EVENT,
} from '@/lib/store-api'

export function SiteHeader() {
  const pathname = usePathname()
  const [signedIn, setSignedIn] = useState(false)
  const [customerEmail, setCustomerEmail] = useState<string | null>(null)

  useEffect(() => {
    const syncSession = () => {
      const token = getCustomerToken()
      setSignedIn(Boolean(token))
      setCustomerEmail(token ? getCustomerEmail() : null)
    }
    syncSession()
    window.addEventListener(SESSION_CHANGE_EVENT, syncSession)
    return () => {
      window.removeEventListener(SESSION_CHANGE_EVENT, syncSession)
    }
  }, [pathname])

  const isHome = pathname === '/'
  const isOrders = pathname.startsWith('/account/custom-orders')
  const isCard = pathname.startsWith('/custom-payment-cards')

  return (
    <header className="sticky top-0 z-30 bg-white border-b border-[#E5E5E5]">
      {/* 365D4U Top Announcement Bar */}
      <div className="bg-[#000000] text-white text-[11px] sm:text-xs font-medium tracking-[0.02em]">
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
          className="inline-flex flex-col leading-none text-[#0B0B0B] hover:opacity-80 transition-opacity shrink-0"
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
              isOrders
                ? 'text-[#0B0B0B] font-semibold underline underline-offset-8 decoration-[#0B0B0B] decoration-2'
                : 'text-[#595959] hover:text-[#0B0B0B]'
            }`}
          >
            Custom Orders
          </Link>
          <Link
            href="/custom-payment-cards/lookup"
            className={`transition-colors whitespace-nowrap ${
              isCard
                ? 'text-[#0B0B0B] font-semibold underline underline-offset-8 decoration-[#0B0B0B] decoration-2'
                : 'text-[#595959] hover:text-[#0B0B0B]'
            }`}
          >
            Payment Card
          </Link>
          <Link
            href="/"
            className={`hidden sm:inline-block transition-colors whitespace-nowrap ${
              isHome
                ? 'text-[#0B0B0B] font-semibold underline underline-offset-8 decoration-[#0B0B0B] decoration-2'
                : 'text-[#595959] hover:text-[#0B0B0B]'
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
            className="hidden sm:inline-flex items-center justify-center h-9 w-9 rounded-full text-[#111111] hover:bg-[#F6F6F6] transition-colors"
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

          {signedIn ? (
            <div className="flex items-center gap-2 pl-2 border-l border-[#E5E5E5]">
              {customerEmail ? (
                <span className="hidden lg:inline-block text-xs text-[#595959] max-w-[160px] truncate">
                  {customerEmail}
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => clearCustomerSession()}
                className="rounded-full border border-[#D4D4D4] bg-white px-3 py-1.5 text-xs font-medium text-[#111111] hover:bg-[#F6F6F6] transition-colors cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          ) : (
            <Link
              href="/account/custom-orders"
              aria-label="Client Account Sign In"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-3 py-1.5 text-xs font-medium text-[#111111] hover:bg-[#F6F6F6] transition-colors"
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
              <span>Account</span>
            </Link>
          )}
        </div>
      </div>
    </header>
  )
}
