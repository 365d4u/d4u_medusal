import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import './globals.css'
import { AdminI18nProvider, type AdminLocale } from '@/lib/i18n'
import { ADMIN_LOCALE_COOKIE_NAME } from '@/lib/bff/config'
import { ThemeProvider } from '@/lib/theme-context'
import { getAdminThemeInitScript } from '@/lib/theme-utils'
import { Toaster } from '@/components/ui/sonner'

export const metadata: Metadata = {
  title: '365D4U 运营台 · Headless Admin Console',
  description: '365D4U 独立无头定制与订单运营管理控制台',
  robots: { index: false, follow: false },
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies()
  const rawLocale = cookieStore.get(ADMIN_LOCALE_COOKIE_NAME)?.value
  const initialLocale: AdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'

  return (
    <html lang={initialLocale} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{ __html: getAdminThemeInitScript() }}
        />
      </head>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <ThemeProvider>
          <AdminI18nProvider initialLocale={initialLocale}>
            {children}
            <Toaster />
          </AdminI18nProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
