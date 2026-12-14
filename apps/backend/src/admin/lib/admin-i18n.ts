import { type ReactNode, useCallback, useEffect, useSyncExternalStore } from 'react'
import i18next from 'i18next'
import enResources from '../i18n/json/en.json'
import zhCNResources from '../i18n/json/zhCN.json'

export type AdminLocale = 'en' | 'zhCN'

export const ADMIN_BRAND_NAME = enResources.d4u.brand.name

const FALLBACK_DICTIONARIES: Record<AdminLocale, Record<string, unknown>> = {
  en: enResources,
  zhCN: zhCNResources,
}

const listeners = new Set<() => void>()
let fallbackLocaleOverride: AdminLocale | null = null
let i18nListenerAttached = false
let titleObserverAttached = false
let currentPageTitleKey: string | null = null

export function isZh(lang?: string | null): boolean {
  if (typeof lang !== 'string') return false
  const trimmed = lang.trim()
  if (!trimmed) return false
  return /^zh(?:$|[-_]|cn\b|hans\b)/i.test(trimmed)
}

export function normalizeAdminLocale(lang?: string | null): AdminLocale {
  return isZh(lang) ? 'zhCN' : 'en'
}

// Match Dashboard's cookie-first detector, including when either store is blocked.
function readStoredLanguage(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const match = document.cookie.match(/(?:^|;\s*)lng=([^;]+)/)
    if (match?.[1]) return decodeURIComponent(match[1]).trim()
  } catch {
    // Fall through to local storage.
  }
  try {
    return window.localStorage?.getItem('lng')?.trim() || null
  } catch {
    return null
  }
}

export function migrateAdminLanguage(): void {
  const stored = readStoredLanguage()
  // Medusa only recognizes zhCN. Leave other native Profile choices untouched.
  if (stored && stored !== 'zhCN' && /^zh(?:[-_]?(?:cn|hans)(?:[-_]cn)?)?$/i.test(stored)) {
    persistLocale('zhCN')
  }
}

function persistLocale(lng: AdminLocale): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem('lng', lng)
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }
  if (typeof document !== 'undefined') {
    try {
      document.cookie = `lng=${encodeURIComponent(lng)}; path=/; SameSite=Lax`
    } catch {
      // Ignore cookie write failures.
    }
    try {
      document.documentElement?.setAttribute('lang', lng === 'zhCN' ? 'zh-CN' : 'en')
    } catch {
      // Ignore DOM attribute failures.
    }
  }
}

export function getAdminLocale(explicitLocale?: string | null): AdminLocale {
  if (typeof explicitLocale === 'string' && explicitLocale.trim()) {
    return normalizeAdminLocale(explicitLocale)
  }
  if (i18next.isInitialized) {
    const active = i18next.resolvedLanguage || i18next.language
    if (typeof active === 'string' && active.trim()) {
      return normalizeAdminLocale(active)
    }
    return 'en'
  }
  if (fallbackLocaleOverride) return fallbackLocaleOverride
  const stored = readStoredLanguage()
  if (stored) return normalizeAdminLocale(stored)
  // Standalone non-Dashboard test harnesses and Node helper tests default to zhCN.
  return 'zhCN'
}

function lookupNested(dict: Record<string, unknown>, key: string): string | null {
  const parts = key.split('.')
  let current: unknown = dict
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) {
      return null
    }
    current = (current as Record<string, unknown>)[part]
  }
  return typeof current === 'string' ? current : null
}

function interpolate(
  template: string,
  params?: Record<string, string | number | null | undefined>
): string {
  if (!params) return template
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, token: string) => {
    const val = params[token]
    return val === undefined || val === null ? '' : String(val)
  })
}

export function translateAdmin(
  key: string,
  params?: Record<string, string | number | null | undefined>,
  explicitLocale?: string | null
): string {
  const locale = getAdminLocale(explicitLocale)
  if (i18next.isInitialized) {
    const targetLng = locale === 'zhCN' ? 'zhCN' : 'en'
    if (i18next.exists(key, { lng: targetLng, ns: 'translation' })) {
      const translated = i18next.t(key, {
        ...(params || {}),
        lng: targetLng,
        ns: 'translation',
      })
      if (typeof translated === 'string' && translated !== key) {
        return translated
      }
    }
  }
  const primary = lookupNested(FALLBACK_DICTIONARIES[locale], key)
  if (primary !== null) return interpolate(primary, params)
  const fallback = lookupNested(FALLBACK_DICTIONARIES.en, key)
  if (fallback !== null) return interpolate(fallback, params)
  return key
}

// Keep formatted amounts and identifiers as React nodes, including in offline mounts.
export function adminMessage(key: string, values: Record<string, ReactNode>) {
  return translateAdmin(key).split(/\{\{(\w+)\}\}/).map((part, index) =>
    index % 2 ? values[part] : part
  )
}

export function formatBrandDocumentTitle(rawTitle: string, pageTitleKey?: string | null): string {
  if (pageTitleKey) {
    const resolved = translateAdmin(pageTitleKey)
    if (resolved && resolved !== pageTitleKey) {
      return resolved.includes(ADMIN_BRAND_NAME) ? resolved : resolved + ' - ' + ADMIN_BRAND_NAME
    }
  }
  const trimmed = (rawTitle || '').trim()
  if (!trimmed || /^Medusa(?:\s+Admin)?$/i.test(trimmed)) {
    return ADMIN_BRAND_NAME
  }
  if (/\s-\sMedusa(?:\s+Admin)?$/i.test(trimmed)) {
    return trimmed.replace(/\s-\sMedusa(?:\s+Admin)?$/i, ` - ${ADMIN_BRAND_NAME}`)
  }
  return trimmed
}

export function syncAdminDocumentTitle(pageTitleKey?: string | null): void {
  if (typeof document === 'undefined') return
  if (pageTitleKey !== undefined) {
    currentPageTitleKey = pageTitleKey
  }
  const next = formatBrandDocumentTitle(document.title, currentPageTitleKey)
  if (document.title !== next) {
    document.title = next
  }
}

export function installAdminBrandTitleSync(): void {
  if (typeof document === 'undefined' || titleObserverAttached) return
  titleObserverAttached = true
  syncAdminDocumentTitle()
  const head = document.head
  if (!head || typeof MutationObserver === 'undefined') return
  const observer = new MutationObserver(() => {
    const next = formatBrandDocumentTitle(document.title, currentPageTitleKey)
    if (document.title !== next) {
      document.title = next
    }
  })
  observer.observe(head, { childList: true, subtree: true, characterData: true })
}

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function ensureI18nListener(): void {
  if (i18nListenerAttached) return
  i18nListenerAttached = true
  const onLanguageChanged = () => {
    syncAdminDocumentTitle()
    emitChange()
  }
  i18next.on('languageChanged', onLanguageChanged)
  i18next.on('initialized', onLanguageChanged)
}

export async function setAdminLocale(next: AdminLocale): Promise<void> {
  const normalized: AdminLocale = next === 'zhCN' ? 'zhCN' : 'en'
  fallbackLocaleOverride = normalized
  persistLocale(normalized)
  if (i18next.isInitialized) {
    await i18next.changeLanguage(normalized)
  }
  syncAdminDocumentTitle()
  emitChange()
}

function subscribe(listener: () => void): () => void {
  ensureI18nListener()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): AdminLocale {
  return getAdminLocale()
}

export type AdminTranslateFn = (
  key: string,
  params?: Record<string, string | number | null | undefined>
) => string

export function useAdminI18n(pageTitleKey?: string) {
  const locale = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const zh = locale === 'zhCN'

  useEffect(() => {
    installAdminBrandTitleSync()
    if (pageTitleKey) {
      syncAdminDocumentTitle(pageTitleKey)
      return () => {
        if (currentPageTitleKey === pageTitleKey) {
          currentPageTitleKey = null
        }
      }
    }
  }, [pageTitleKey, locale])

  const t: AdminTranslateFn = useCallback(
    (key, params) => translateAdmin(key, params, locale),
    [locale]
  )

  const setLocale = useCallback((next: AdminLocale) => setAdminLocale(next), [])

  return {
    locale,
    isZh: zh,
    t,
    setLocale,
  }
}

export function getIntlLocale(explicitLocale?: string | null): string {
  return getAdminLocale(explicitLocale) === 'zhCN' ? 'zh-CN' : 'en-US'
}
