export const LP_CONTACT_URL_QUERY_PARAM = 'contact' as const
export const LP_CONTACT_URL_QUERY_VALUE = '1' as const
export const LP_CONTACT_URL_TRIGGER_HASH = '#open-contact' as const

export const LP_AUTO_OPEN_CONTACT_EXCLUDED_PREFIXES = [
  '/sms-consent',
  '/lp/_catalog',
  '/_catalog',
  '/lp/404',
  '/404',
] as const

export interface LpContactUrlLocationLike {
  pathname: string
  search: string
  hash: string
}

export interface LpContactUrlHistoryLike {
  state: unknown
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void
}

export interface LpContactUrlWindowLike {
  location: LpContactUrlLocationLike
  history: LpContactUrlHistoryLike
}

export interface LpContactUrlTriggerParseResult {
  triggered: boolean
  hasQueryTrigger: boolean
  hasHashTrigger: boolean
  cleanedUrl: string
}

export function normalizeLpAutoOpenPathname(
  pathname: string | null | undefined,
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const withLeadingSlash = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (withLeadingSlash === '/') return '/'
  return withLeadingSlash.replace(/\/+$/, '') || '/'
}

export function isLpAutoOpenContactExcludedPath(
  pathname: string | null | undefined,
): boolean {
  const normalized = normalizeLpAutoOpenPathname(pathname)
  if (!normalized) return true
  return LP_AUTO_OPEN_CONTACT_EXCLUDED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}

export function parseLpContactUrlTrigger(
  location: LpContactUrlLocationLike | null | undefined,
): LpContactUrlTriggerParseResult {
  if (!location) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: '',
    }
  }

  const pathname = location.pathname || '/'
  const search = location.search || ''
  const hash = location.hash || ''

  const params = new URLSearchParams(search)
  const hasQueryTrigger =
    params.get(LP_CONTACT_URL_QUERY_PARAM) === LP_CONTACT_URL_QUERY_VALUE
  const hasHashTrigger =
    hash.trim().toLowerCase() === LP_CONTACT_URL_TRIGGER_HASH
  const triggered = hasQueryTrigger || hasHashTrigger

  if (!triggered) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: `${pathname}${search}${hash}`,
    }
  }

  let nextSearch = search
  if (hasQueryTrigger) {
    params.delete(LP_CONTACT_URL_QUERY_PARAM)
    const serialized = params.toString()
    nextSearch = serialized ? `?${serialized}` : ''
  }

  const nextHash = hasHashTrigger ? '' : hash

  return {
    triggered: true,
    hasQueryTrigger,
    hasHashTrigger,
    cleanedUrl: `${pathname}${nextSearch}${nextHash}`,
  }
}

export function cleanLpContactUrlTrigger(
  win?: LpContactUrlWindowLike | null,
): LpContactUrlTriggerParseResult {
  const target =
    win !== undefined ? win : typeof window !== 'undefined' ? window : null
  if (!target) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: '',
    }
  }

  const parsed = parseLpContactUrlTrigger(target.location)
  if (parsed.triggered) {
    try {
      target.history.replaceState(target.history.state, '', parsed.cleanedUrl)
    } catch {
      // Non-fatal in restricted/opaque origin contexts.
    }
  }
  return parsed
}

export function shouldAutoOpenLpMessageUs(input: {
  floatingEnabled: boolean
  slug?: string
  location: LpContactUrlLocationLike | null | undefined
}): boolean {
  if (!input.floatingEnabled) return false
  if (input.slug === '404' || input.slug === '_catalog') return false
  if (!input.location) return false
  if (isLpAutoOpenContactExcludedPath(input.location.pathname)) return false
  return parseLpContactUrlTrigger(input.location).triggered
}
