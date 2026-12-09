import type { Metadata } from 'next'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import './globals.css'

export const metadata: Metadata = {
  title: '365D4U | Custom Fine Jewelry Portal',
  description:
    'Custom fine jewelry crafted to order · Insured worldwide delivery · Complimentary concept sketches & 3D previews.',
  referrer: 'no-referrer',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-white text-[#111111] antialiased">
        <SiteHeader />
        <div className="flex-1 flex flex-col">{children}</div>
        <SiteFooter />
      </body>
    </html>
  )
}
