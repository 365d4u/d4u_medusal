'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { MobileBottomTabBar } from '@/components/layout/MobileBottomTabBar'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { StatementVideo } from '@/components/storefront/StatementVideo'
import { DailyShipmentsToast } from '@/components/storefront/DailyShipmentsToast'
import { FloatingContactWidget } from '@/components/storefront/FloatingContactWidget'
import { isStandaloneAuthPath } from '@/lib/login-showcase'
import type { NavMenuItem, TopAnnouncement } from '@/lib/storefront-api'
import { isSensitivePrivacyRoute } from '@/lib/tracking'

export interface StorefrontChromeProps {
  announcement?: TopAnnouncement
  announcements?: TopAnnouncement[]
  navItems?: NavMenuItem[]
  children: ReactNode
}

// Keep floating promotions off payment and sign-in controls.
export function StorefrontChrome({
  announcement,
  announcements,
  navItems,
  children,
}: StorefrontChromeProps) {
  const pathname = usePathname()
  const maskSensitiveRoute = isSensitivePrivacyRoute(pathname)
  const checkout = /^\/checkout\/?$/.test(pathname) ||
    /^\/payit\/\d+\/[^/]+\/?$/.test(pathname) ||
    /^\/pay\/deposit\/[^/]+\/?$/.test(pathname) ||
    /^\/pay\/[^/]+(?:\/thank-you)?\/?$/.test(pathname)
  const trackRoute = pathname === '/track' || pathname.startsWith('/track/')
  const standalone = isStandaloneAuthPath(pathname)
  const authForm = /^\/account\/(?:login|reset-password)\/?$/.test(pathname)

  return (
    <>
      {standalone ? (
        <main id="main-content" className="min-h-dvh flex-1 flex flex-col" data-clarity-mask="true">
          {children}
        </main>
      ) : (
        <>
          <SiteHeader
            announcement={announcement}
            announcements={announcements}
            navItems={navItems}
          />
          <div
            className="flex-1 flex flex-col"
            {...(maskSensitiveRoute ? { 'data-clarity-mask': 'true' } : {})}
          >
            {children}
          </div>
        </>
      )}
      {!checkout && !authForm && (
        <FloatingContactWidget>
          {!trackRoute ? (
            <>
              <StatementVideo />
              <DailyShipmentsToast />
            </>
          ) : null}
        </FloatingContactWidget>
      )}
      {!standalone && <SiteFooter />}
      {!standalone && <MobileBottomTabBar />}
    </>
  )
}
