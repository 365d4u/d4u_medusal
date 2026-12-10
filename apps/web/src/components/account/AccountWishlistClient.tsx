'use client'

import { AccountShell } from './AccountShell'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

export function AccountWishlistClient() {
  return (
    <AccountShell activeTab="wishlist">
      {() => (
        <div className="space-y-6">
          <div className="border-b border-[#E5E5E5] pb-6 space-y-1.5">
            <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
              Curated Pieces
            </p>
            <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
              Saved Items
            </h1>
            <p className="text-sm text-[#595959]">
              Your private collection of bookmarked 365D4U fine jewelry designs.
            </p>
          </div>

          <Card padding="lg" className="text-center space-y-5">
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#C9A96E]/45 bg-[#FAF7F0] text-[#9A783A]">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
              </svg>
            </div>
            <div className="space-y-2 max-w-md mx-auto">
              <h2 className="font-serif-luxury text-2xl font-semibold text-[#0D0D0D]">
                Saved Items Sync Is Arriving Soon
              </h2>
              <p className="text-sm text-[#595959] leading-relaxed">
                As the new 365D4U fine jewelry catalog launches, every piece you bookmark across desktop and mobile will synchronize directly to your account here.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <ButtonLink
                href="/account/custom-orders"
                variant="primary"
                size="sm"
                className="bg-[#0D0D0D] hover:bg-[#262626]"
              >
                View Custom Orders
              </ButtonLink>
              <ButtonLink href="/" variant="secondary" size="sm">
                Explore Studio Home
              </ButtonLink>
            </div>
          </Card>
        </div>
      )}
    </AccountShell>
  )
}
