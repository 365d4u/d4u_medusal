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

// Invoices share the storefront navigation and footer, but keep overlays off the payment form.
export function StorefrontChrome({
  announcement,
  announcements,
  navItems,
  children,
}: StorefrontChromeProps) {
  const pathname = usePathname()
  const maskSensitiveRoute = isSensitivePrivacyRoute(pathname)
  const invoice = /^\/payit\/\d+\/[^/]+\/?$/.test(pathname) ||
    (pathname.startsWith('/pay/') && isUnifiedInvoiceToken(pathname.split('/')[2]))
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
      {!invoice && (
        <FloatingContactWidget>
          <StatementVideo />
          <DailyShipmentsToast />
        </FloatingContactWidget>
      )}
      {!standalone && <SiteFooter />}
    </>
  )
}
