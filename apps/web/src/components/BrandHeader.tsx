'use client'

import Link from 'next/link'

interface BrandHeaderProps {
  active?: 'home' | 'orders' | 'checkout' | 'return'
  customerEmail?: string | null
  onSignOut?: () => void
}

export function BrandHeader({
  active = 'home',
  customerEmail,
  onSignOut,
}: BrandHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E8E2D8] bg-[#FAF8F5]/95 backdrop-blur">
      <div className="bg-[#171513] text-[#FAF8F5] text-[11px] tracking-[0.12em] uppercase">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-2 text-center">
          Custom Handcrafted Fine Jewelry · Insured Physical Delivery · Complimentary Design &amp; 3D Previews
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <Link
          href="/"
          className="group flex items-center gap-2.5 text-[#171513] focus:outline-none"
        >
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#C4A265] text-[11px] font-editorial text-[#A88443] tracking-wider">
            365
          </span>
          <div className="leading-tight">
            <span className="block font-editorial text-base sm:text-lg tracking-[0.16em] uppercase">
              365D4U
            </span>
            <span className="block text-[10px] tracking-[0.22em] uppercase text-[#8C8377]">
              Bespoke Atelier
            </span>
          </div>
        </Link>

        <nav className="flex items-center gap-3 sm:gap-6 text-sm">
          <Link
            href="/"
            className={`hidden sm:inline-block transition-colors ${
              active === 'home'
                ? 'text-[#171513] font-medium'
                : 'text-[#5D564E] hover:text-[#171513]'
            }`}
          >
            Studio Portal
          </Link>
          <Link
            href="/account/custom-orders"
            className={`transition-colors ${
              active === 'orders'
                ? 'text-[#171513] font-medium underline underline-offset-8 decoration-[#A88443]'
                : 'text-[#5D564E] hover:text-[#171513]'
            }`}
          >
            My Custom Orders
          </Link>

          {customerEmail && onSignOut ? (
            <div className="flex items-center gap-2.5 pl-2 border-l border-[#E8E2D8]">
              <span className="hidden md:inline-block text-xs text-[#8C8377] max-w-[180px] truncate">
                {customerEmail}
              </span>
              <button
                type="button"
                onClick={onSignOut}
                className="text-xs font-medium text-[#5D564E] hover:text-[#171513] px-2.5 py-1.5 rounded-lg border border-[#E8E2D8] bg-white cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          ) : null}
        </nav>
      </div>
    </header>
  )
}
