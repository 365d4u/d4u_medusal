import type { Metadata } from 'next'
import { CartProvider } from '@/components/cart/CartProvider'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import {
  fetchNavCategoryTree,
  fetchTopAnnouncements,
} from '@/lib/storefront-api'
import './globals.css'

export const metadata: Metadata = {
  title: {
    default: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    template: '%s | 365D4U',
  },
  description:
    'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
  icons: {
    icon: 'https://img.3654u.top/c365/2025/09/cropped-20241018-115813-32x32.png',
  },
  referrer: 'strict-origin-when-cross-origin',
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const [announcements, navItems] = await Promise.all([
    fetchTopAnnouncements({ timeoutMs: 1500 }),
    fetchNavCategoryTree({ timeoutMs: 1500 }),
  ])

  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-white text-[#111111] antialiased">
        <CartProvider>
          <SiteHeader
            announcement={announcements[0]}
            announcements={announcements}
            navItems={navItems}
          />
          <div className="flex-1 flex flex-col">{children}</div>
          <SiteFooter />
        </CartProvider>
      </body>
    </html>
  )
}
