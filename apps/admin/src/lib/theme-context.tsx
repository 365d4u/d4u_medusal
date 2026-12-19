'use client'

import * as React from 'react'
import {
  ADMIN_DARK_MEDIA_QUERY,
  ADMIN_THEME_STORAGE_KEY,
  parseStoredAdminTheme,
  resolveAdminTheme,
  type AdminTheme,
  type ResolvedAdminTheme,
} from './theme-utils'

export {
  ADMIN_DARK_MEDIA_QUERY,
  ADMIN_THEME_STORAGE_KEY,
  getAdminThemeInitScript,
  parseStoredAdminTheme,
  resolveAdminTheme,
  type AdminTheme,
  type ResolvedAdminTheme,
} from './theme-utils'

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  try {
    return window.matchMedia(ADMIN_DARK_MEDIA_QUERY).matches
  } catch {
    return false
  }
}

function applyResolvedThemeToDom(resolved: ResolvedAdminTheme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
}

interface AdminThemeContextValue {
  theme: AdminTheme
  resolvedTheme: ResolvedAdminTheme
  setTheme: (next: AdminTheme) => void
}

const AdminThemeContext = React.createContext<AdminThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = React.useState<AdminTheme>('light')
  const [systemPrefersDark, setSystemPrefersDark] = React.useState<boolean>(false)
  const [hydrated, setHydrated] = React.useState(false)

  React.useEffect(() => {
    let initial: AdminTheme = 'light'
    try {
      initial = parseStoredAdminTheme(window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY))
    } catch {
      initial = 'light'
    }
    const prefersDark = getSystemPrefersDark()
    setThemeState(initial)
    setSystemPrefersDark(prefersDark)
    setHydrated(true)
    applyResolvedThemeToDom(resolveAdminTheme(initial, prefersDark))
  }, [])

  React.useEffect(() => {
    if (!hydrated) return
    const resolved = resolveAdminTheme(theme, systemPrefersDark)
    applyResolvedThemeToDom(resolved)
  }, [theme, systemPrefersDark, hydrated])

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(ADMIN_DARK_MEDIA_QUERY)
    const onChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches)
      if (theme === 'system') {
        applyResolvedThemeToDom(resolveAdminTheme('system', event.matches))
      }
    }
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange)
      return () => mq.removeEventListener('change', onChange)
    }
    mq.addListener(onChange)
    return () => mq.removeListener(onChange)
  }, [theme])

  React.useEffect(() => {
    if (typeof window === 'undefined') return
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ADMIN_THEME_STORAGE_KEY) return
      const next = parseStoredAdminTheme(event.newValue)
      setThemeState(next)
      applyResolvedThemeToDom(resolveAdminTheme(next, getSystemPrefersDark()))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setTheme = React.useCallback((next: AdminTheme) => {
    const normalized = parseStoredAdminTheme(next)
    const prefersDark = getSystemPrefersDark()
    setThemeState(normalized)
    setSystemPrefersDark(prefersDark)
    setHydrated(true)
    applyResolvedThemeToDom(resolveAdminTheme(normalized, prefersDark))
    try {
      window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, normalized)
    } catch {
      // Ignore storage failures (e.g. private browsing / restricted storage)
    }
  }, [])

  const resolvedTheme = resolveAdminTheme(theme, systemPrefersDark)

  return (
    <AdminThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </AdminThemeContext.Provider>
  )
}

export function useTheme(): AdminThemeContextValue {
  const ctx = React.useContext(AdminThemeContext)
  if (!ctx) {
    return {
      theme: 'light',
      resolvedTheme: 'light',
      setTheme: () => {},
    }
  }
  return ctx
}
