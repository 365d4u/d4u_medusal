'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import { StatementVideo } from '@/components/storefront/StatementVideo'
import { DailyShipmentsToast } from '@/components/storefront/DailyShipmentsToast'
import { FloatingContactWidget } from '@/components/storefront/FloatingContactWidget'
import { isStandaloneAuthPath } from '@/lib/login-showcase'
import type { NavMenuItem, TopAnnouncement } from '@/lib/storefront-api'
import { isSensitivePrivacyRoute } from '@/lib/tracking'
import { isUnifiedInvoiceToken } from '../../../../../packages/contracts/src/invoice-token.ts'

export interface StorefrontChromeProps {
  announcement?: TopAnnouncement
  announcements?: TopAnnouncement[]
  navItems?: NavMenuItem[]
  children: ReactNode
}

/**
 * Wraps the global storefront chrome (`SiteHeader` + `SiteFooter`) and suppresses
 * it cleanly during both SSR and client hydration ONLY on `/account/login`, where
 * the standalone full-viewport (`100dvh`) Atelier login shell renders instead.
 * Shared invoices use the compact order-payment header without storefront overlays.
 */
export function StorefrontChrome({
  announcement,
  announcements,
  navItems,
  children,
}: StorefrontChromeProps) {
  const pathname = usePathname()
  const maskSensitiveRoute = isSensitivePrivacyRoute(pathname)
  if (/^\/payit\/\d+\/[^/]+\/?$/.test(pathname) || (pathname.startsWith('/pay/') && isUnifiedInvoiceToken(pathname.split('/')[2]))) {
    return <>{children}</>
  }

  const standalone = isStandaloneAuthPath(pathname)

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
      <FloatingContactWidget>
        <StatementVideo />
        <DailyShipmentsToast />
      </FloatingContactWidget>
      {!standalone && <SiteFooter />}
    </>
  )
}
