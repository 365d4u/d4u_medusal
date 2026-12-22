'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { CartProvider } from '@/components/cart/CartProvider'
import { CrispChatProvider } from '@/components/chat/CrispChatProvider'
import { ContactChannelsProvider } from '@/components/contact/ContactChannelsProvider'
import { SmsContactProvider } from '@/components/contact/SmsContactProvider'
import { StorefrontChrome } from '@/components/layout/StorefrontChrome'
import { TrackingProvider } from '@/components/tracking/TrackingProvider'
import { isStorefrontPreviewPath } from '@/lib/preview-orders-path'
import type { NavMenuItem, TopAnnouncement } from '@/lib/storefront-api'

export interface StorefrontProvidersProps {
  announcements: TopAnnouncement[]
  navItems: NavMenuItem[]
  children: ReactNode
}

/**
 * Lightweight pathname gate mounted inside RootLayout without calling `headers()`,
 * preserving 100% static SSG across all storefront routes while completely skipping
 * tracking, Crisp chat, cart, contact channels, SMS rotation, and storefront chrome
 * on `/account/preview-orders` and `/account/preview-orders/*`.
 */
export function StorefrontProviders({
  announcements,
  navItems,
  children,
}: StorefrontProvidersProps) {
  const pathname = usePathname()

  if (isStorefrontPreviewPath(pathname)) {
    return <>{children}</>
  }

  return (
    <ContactChannelsProvider>
      <CartProvider>
        <TrackingProvider />
        <CrispChatProvider>
          <SmsContactProvider>
            <StorefrontChrome
              announcement={announcements[0]}
              announcements={announcements}
              navItems={navItems}
            >
              {children}
            </StorefrontChrome>
          </SmsContactProvider>
        </CrispChatProvider>
      </CartProvider>
    </ContactChannelsProvider>
  )
}
