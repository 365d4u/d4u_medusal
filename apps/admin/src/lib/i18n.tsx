'use client'

import * as React from 'react'
import { getAdminCookiePath } from './base-path'
import { ADMIN_LOCALE_COOKIE_NAME } from './bff/config'

export type AdminLocale = 'zh-CN' | 'en'

const LOCALE_STORAGE_KEY = 'd4u_admin_locale'

interface AdminI18nContextValue {
  locale: AdminLocale
  setLocale: (next: AdminLocale) => void
  toggleLocale: () => void
  t: (zh: string, en: string) => string
}

const AdminI18nContext = React.createContext<AdminI18nContextValue | null>(null)

export function AdminI18nProvider({
  initialLocale = 'zh-CN',
  children,
}: {
  initialLocale?: AdminLocale
  children: React.ReactNode
}) {
  const [locale, setLocaleState] = React.useState<AdminLocale>(initialLocale)

  const setLocale = React.useCallback((next: AdminLocale) => {
    setLocaleState(next)
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next)
      document.cookie = `${ADMIN_LOCALE_COOKIE_NAME}=${encodeURIComponent(next)}; Path=${getAdminCookiePath()}; Max-Age=31536000; SameSite=Lax`
      document.documentElement.lang = next
    } catch {
      // Ignore storage failures
    }
  }, [])

  const toggleLocale = React.useCallback(() => {
    setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN')
  }, [locale, setLocale])

  const t = React.useCallback(
    (zh: string, en: string) => (locale === 'en' ? en : zh),
    [locale]
  )

  return (
    <AdminI18nContext.Provider value={{ locale, setLocale, toggleLocale, t }}>
      {children}
    </AdminI18nContext.Provider>
  )
}

export function useAdminI18n(): AdminI18nContextValue {
  const ctx = React.useContext(AdminI18nContext)
  if (!ctx) {
    return {
      locale: 'zh-CN',
      setLocale: () => {},
      toggleLocale: () => {},
      t: (zh: string) => zh,
    }
  }
  return ctx
}
