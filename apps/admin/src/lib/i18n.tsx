'use client'

import * as React from 'react'

export type AdminLocale = 'zh-CN' | 'en'

const LOCALE_STORAGE_KEY = 'd4u_admin_locale'

interface AdminI18nContextValue {
  locale: AdminLocale
  setLocale: (next: AdminLocale) => void
  toggleLocale: () => void
  t: (zh: string, en: string) => string
}

const AdminI18nContext = React.createContext<AdminI18nContextValue | null>(null)

export function AdminI18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = React.useState<AdminLocale>('zh-CN')

  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY)
      if (saved === 'en' || saved === 'zh-CN') {
        setLocaleState(saved)
        document.documentElement.lang = saved
      }
    } catch {
      // Ignore restricted storage environments
    }
  }, [])

  const setLocale = React.useCallback((next: AdminLocale) => {
    setLocaleState(next)
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next)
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
