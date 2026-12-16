import type { Metadata } from 'next'
import './globals.css'
import { AdminI18nProvider } from '@/lib/i18n'
import { Toaster } from '@/components/ui/sonner'

export const metadata: Metadata = {
  title: '365D4U 运营台 · Headless Admin Console',
  description: '365D4U 独立无头定制与订单运营管理控制台',
  robots: { index: false, follow: false },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <AdminI18nProvider>
          {children}
          <Toaster />
        </AdminI18nProvider>
      </body>
    </html>
  )
}
