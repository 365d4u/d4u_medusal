import type { Metadata } from 'next'
import { CartProvider } from '@/components/cart/CartProvider'
import { CrispChatProvider } from '@/components/chat/CrispChatProvider'
import { ContactChannelsProvider } from '@/components/contact/ContactChannelsProvider'
import { SmsContactProvider } from '@/components/contact/SmsContactProvider'
import { StorefrontChrome } from '@/components/layout/StorefrontChrome'
import { TrackingProvider } from '@/components/tracking/TrackingProvider'
import {
  DEFAULT_BRAND_OG_IMAGE_ALT,
  DEFAULT_BRAND_OG_IMAGE_URL,
  SITE_NAME,
  SITE_ORIGIN,
} from '@/lib/seo-metadata'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import {
  fetchNavCategoryTree,
  fetchTopAnnouncements,
} from '@/lib/storefront-api'
import './globals.css'

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  title: {
    default: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    template: '%s | 365D4U',
  },
  description:
    'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
  referrer: 'strict-origin-when-cross-origin',
  openGraph: {
    title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    description:
      'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
    url: `${SITE_ORIGIN}/`,
    siteName: SITE_NAME,
    type: 'website',
    images: [
      {
        url: DEFAULT_BRAND_OG_IMAGE_URL,
        alt: DEFAULT_BRAND_OG_IMAGE_ALT,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    description:
      'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
    images: [
      {
        url: DEFAULT_BRAND_OG_IMAGE_URL,
        alt: DEFAULT_BRAND_OG_IMAGE_ALT,
      },
    ],
  },
  icons: {
    icon: [
      { url: '/favicon.ico', type: 'image/x-icon', sizes: '32x32 48x48' },
      { url: SITE_BRAND_ASSETS.favicon, type: 'image/x-icon', sizes: '16x16 32x32 48x48' },
    ],
    apple: { url: SITE_BRAND_ASSETS.appleTouchIcon, type: 'image/png', sizes: '180x180' },
  },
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
      </body>
    </html>
  )
}
