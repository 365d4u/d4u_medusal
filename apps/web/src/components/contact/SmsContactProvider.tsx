'use client'

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  DEFAULT_PRIMARY_SMS_CONTACT,
  SMS_PIN_COOKIE_NAME,
  SMS_ROTATION_API_PATH,
  SMS_ROTATION_CLIENT_TTL_MS,
  SMS_ROTATION_SESSION_STORAGE_KEY,
  SMS_SEED_COOKIE_NAME,
  buildSmsPinSetCookieHeader,
  isSmsRotationClientExcludedRoute,
  parsePublicSmsRotationConfig,
  readDocumentCookieValue,
  resolveStickySmsNumber,
  type PublicSmsRotationConfig,
  type SmsContactValue,
} from '@/lib/sms-rotation'

const DEFAULT_SMS_CONTEXT: SmsContactValue = DEFAULT_PRIMARY_SMS_CONTACT

const SmsContactContext = createContext<SmsContactValue>(DEFAULT_SMS_CONTEXT)

interface CachedClientSmsConfig {
  expiresAt: number
  config: PublicSmsRotationConfig
}

let memorySmsConfigCache: CachedClientSmsConfig | null = null
let inflightSmsConfigFetch: Promise<PublicSmsRotationConfig | null> | null = null

function readSessionCachedSmsConfig(nowMs: number): PublicSmsRotationConfig | null {
  if (memorySmsConfigCache && memorySmsConfigCache.expiresAt > nowMs) {
    return memorySmsConfigCache.config
  }
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage?.getItem(SMS_ROTATION_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { expiresAt?: unknown; config?: unknown }
    if (
      typeof parsed?.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= nowMs
    ) {
      return null
    }
    const config = parsePublicSmsRotationConfig(parsed.config)
    if (!config) return null
    memorySmsConfigCache = { expiresAt: parsed.expiresAt, config }
    return config
  } catch {
    return null
  }
}

function writeSessionCachedSmsConfig(
  config: PublicSmsRotationConfig,
  nowMs: number
): void {
  const entry: CachedClientSmsConfig = {
    expiresAt: nowMs + SMS_ROTATION_CLIENT_TTL_MS,
    config,
  }
  memorySmsConfigCache = entry
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage?.setItem(
      SMS_ROTATION_SESSION_STORAGE_KEY,
      JSON.stringify(entry)
    )
  } catch {
    // Ignore storage quota or restricted private-browsing errors.
  }
}

function fetchClientSmsRotationConfig(): Promise<PublicSmsRotationConfig | null> {
  const nowMs = Date.now()
  const cached = readSessionCachedSmsConfig(nowMs)
  if (cached) {
    return Promise.resolve(cached)
  }
  if (inflightSmsConfigFetch) {
    return inflightSmsConfigFetch
  }

  inflightSmsConfigFetch = fetch(SMS_ROTATION_API_PATH, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
    .then(async (res) => {
      if (!res.ok) return null
      const json: unknown = await res.json().catch(() => null)
      const parsed = parsePublicSmsRotationConfig(json)
      if (parsed) {
        writeSessionCachedSmsConfig(parsed, Date.now())
      }
      return parsed
    })
    .catch(() => null)
    .finally(() => {
      inflightSmsConfigFetch = null
    })

  return inflightSmsConfigFetch
}

function resolveAndPersistClientSmsContact(
  config: PublicSmsRotationConfig | null
): SmsContactValue {
  if (typeof document === 'undefined') {
    return DEFAULT_PRIMARY_SMS_CONTACT
  }
  const pinCookie = readDocumentCookieValue(document.cookie, SMS_PIN_COOKIE_NAME)
  const seedCookie = readDocumentCookieValue(document.cookie, SMS_SEED_COOKIE_NAME)
  const resolved = resolveStickySmsNumber({
    config,
    pinCookie,
    seedCookie,
  })
  if (resolved.shouldUpdatePin) {
    const isHttps =
      typeof window !== 'undefined' && window.location?.protocol === 'https:'
    try {
      document.cookie = buildSmsPinSetCookieHeader(
        resolved.id,
        resolved.cookieDays,
        isHttps
      )
    } catch {
      // Ignore cookie-write errors in restricted environments.
    }
  }
  return {
    id: resolved.id,
    phone: resolved.phone,
    display: resolved.display,
    href: resolved.href,
  }
}

/**
 * Global sticky-cookie iMessage/SMS rotation context.
 *
 * - SSR and first client render ALWAYS use `DEFAULT_PRIMARY_SMS_CONTACT` so React
 *   hydration is 100% deterministic (zero hydration #418 errors) and zero static
 *   pages de-opt out of SSG (`cookies()` is never called in server layouts).
 * - On client mount, resolves immediately from short-TTL `sessionStorage` cache
 *   when present, otherwise performs a single deduped fetch to `/shop/api/sms-rotation`
 *   and pins the assigned entry ID into `_d4u_sms_pin`.
 */
export function SmsContactProvider({ children }: { children?: ReactNode }) {
  const pathname = usePathname()
  const [contact, setContact] = useState<SmsContactValue>(DEFAULT_SMS_CONTEXT)
  const resolvedSessionRef = useRef(false)

  useEffect(() => {
    const effectivePath =
      typeof window !== 'undefined' && window.location?.pathname
        ? window.location.pathname
        : pathname

    if (
      isSmsRotationClientExcludedRoute(effectivePath) ||
      isSmsRotationClientExcludedRoute(pathname)
    ) {
      return
    }
    if (resolvedSessionRef.current) {
      return
    }

    let cancelled = false

    const applyConfig = (config: PublicSmsRotationConfig | null) => {
      if (cancelled) return
      const next = resolveAndPersistClientSmsContact(config)
      setContact((prev) =>
        prev.id === next.id &&
        prev.phone === next.phone &&
        prev.display === next.display &&
        prev.href === next.href
          ? prev
          : next
      )
    }

    const immediateCached = readSessionCachedSmsConfig(Date.now())
    if (immediateCached) {
      resolvedSessionRef.current = true
      applyConfig(immediateCached)
      return
    }

    void fetchClientSmsRotationConfig().then((config) => {
      if (cancelled) return
      resolvedSessionRef.current = true
      applyConfig(config)
    })

    return () => {
      cancelled = true
    }
  }, [pathname])

  const value = useMemo<SmsContactValue>(
    () => ({
      id: contact.id,
      phone: contact.phone,
      display: contact.display,
      href: contact.href,
    }),
    [contact.id, contact.phone, contact.display, contact.href]
  )

  return (
    <SmsContactContext.Provider value={value}>
      {children}
    </SmsContactContext.Provider>
  )
}

export function useSmsContact(): SmsContactValue {
  return useContext(SmsContactContext)
}

export function SmsContactDisplayValue() {
  const sms = useSmsContact()
  return <>{sms.display}</>
}

export interface SmsTrackedContactLinkProps
  extends Omit<ComponentPropsWithRef<'a'>, 'href'> {
  placement: string
  pageType?: string
  productId?: string
  productHandle?: string
}

/**
 * Thin client wrapper over `<TrackedContactLink>` that dynamically binds the
 * visitor's sticky rotated `sms:+1...` href while preserving Meta `Contact`
 * and GA4 `contact` tracking and allowing parent editorial pages to remain
 * 100% static Server Components.
 */
export function SmsTrackedContactLink({
  placement,
  pageType,
  productId,
  productHandle,
  children,
  ...rest
}: SmsTrackedContactLinkProps) {
  const sms = useSmsContact()
  return (
    <TrackedContactLink
      href={sms.href}
      channel="sms"
      placement={placement}
      pageType={pageType}
      productId={productId}
      productHandle={productHandle}
      {...rest}
    >
      {children ?? sms.display}
    </TrackedContactLink>
  )
}
