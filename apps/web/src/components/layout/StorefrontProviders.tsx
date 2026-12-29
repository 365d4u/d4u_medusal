'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { CartProvider } from '@/components/cart/CartProvider'
import { ContactChannelsProvider } from '@/components/contact/ContactChannelsProvider'
import { SmsContactProvider } from '@/components/contact/SmsContactProvider'
import { LiveChatProvider } from '@/components/live-chat/LiveChatProvider'
import { isLiveChatFeatureEnabled } from '@/lib/live-chat'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { StorefrontChrome } from '@/components/layout/StorefrontChrome'
import { TrackingProvider } from '@/components/tracking/TrackingProvider'
import {
  isStorefrontPreviewPath,
  isStorefrontPreviewViewPath,
} from '@/lib/preview-orders-path'
import type { NavMenuItem, TopAnnouncement } from '@/lib/storefront-api'
import type { StoreTrackingPublicConfig } from '@/lib/tracking/types'

export interface StorefrontProvidersProps {
  announcements: TopAnnouncement[]
  navItems: NavMenuItem[]
  trackingConfig?: StoreTrackingPublicConfig | null
  children: ReactNode
}

/**
 * Lightweight pathname gate mounted inside RootLayout without calling `headers()`,
 * preserving 100% static SSG across all storefront routes while completely skipping
 * tracking, cart, contact channels, SMS rotation, and floating widgets
 * on `/account/preview-orders*` and `/preview/landing*`.
 *
 * On authenticated preview views (`/account/preview-orders/<view_id>...`), renders
 * the real `SiteHeader` and `SiteFooter` in strict read-only `previewMode` so the
 * iframe matches the authentic `www.365d4u.com/account/orders` layout 1:1 with zero
 * tracking, chat, cart, or customer-session network requests.
 */
export function StorefrontProviders({
  announcements,
  navItems,
  trackingConfig,
  children,
}: StorefrontProvidersProps) {
  const pathname = usePathname()

  if (isStorefrontPreviewPath(pathname)) {
    if (isStorefrontPreviewViewPath(pathname)) {
      return (
        <>
          <SiteHeader
            announcement={announcements[0]}
            announcements={announcements}
            navItems={navItems}
            previewMode
          />
          <div className="flex-1 flex flex-col" data-clarity-mask="true">
            {children}
          </div>
          <SiteFooter previewMode />
        </>
      )
    }
    return <>{children}</>
  }

  const storefrontTree = (
    <>
      <TrackingProvider trackingConfig={trackingConfig} />
      <SmsContactProvider>
        <StorefrontChrome
          announcement={announcements[0]}
          announcements={announcements}
          navItems={navItems}
        >
          {children}
        </StorefrontChrome>
      </SmsContactProvider>
    </>
  )

  return (
    <ContactChannelsProvider>
      <CartProvider>
        {isLiveChatFeatureEnabled() ? (
          <LiveChatProvider>{storefrontTree}</LiveChatProvider>
        ) : (
          storefrontTree
        )}
      </CartProvider>
    </ContactChannelsProvider>
  )
}
