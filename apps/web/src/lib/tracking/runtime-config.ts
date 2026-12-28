import {
  SITE_VERIFICATION_NAMES,
  parseTrackingPublicConfig,
  type StoreTrackingPublicConfig,
} from '../../../../../packages/contracts/src/tracking.ts'
import { parsePublishedTrackingRules } from '../../../../../packages/contracts/src/tracking-rules.ts'
import { readBoundedJson } from '../bounded-json.ts'
import {
  getRuntimeTrackingConfig,
  resetRuntimeTrackingConfigForTests,
  resolveRuntimeChannelState,
  setRuntimeTrackingConfig as setRawRuntimeTrackingConfig,
  subscribeRuntimeTrackingConfig,
} from './types.ts'

export {
  getRuntimeTrackingConfig,
  resetRuntimeTrackingConfigForTests,
  resolveRuntimeChannelState,
  subscribeRuntimeTrackingConfig,
}

export const TRACKING_CONFIG_REVALIDATE_TAG = 'tracking-config'
export const TRACKING_CONFIG_REVALIDATE_SECONDS = 60
const MAX_TRACKING_CONFIG_BYTES = 320 * 1024
const DEFAULT_FETCH_TIMEOUT_MS = 1_500

export function createEmptyStoreTrackingPublicConfig(): StoreTrackingPublicConfig {
  return {
    version: 0,
    rules_version: 0,
    rules: [],
    updated_at: null,
    environment: 'development',
    channels: {
      ga4: { enabled: false, measurement_id: null },
      google_ads: {
        enabled: false,
        conversion_id: null,
        enhanced_conversions_enabled: false,
        labels: {},
      },
      meta: { enabled: false, pixel_id: null, advanced_matching_enabled: false },
      pinterest: { enabled: false, tag_id: null, enhanced_match_enabled: false },
      tiktok: { enabled: false, pixel_id: null },
      clarity: { enabled: false, project_id: null },
      gtm_restricted: { enabled: false, container_id: null },
    },
    site_verifications: [],
  }
}

export const EMPTY_STORE_TRACKING_PUBLIC_CONFIG: Readonly<StoreTrackingPublicConfig> =
  createEmptyStoreTrackingPublicConfig()

function parseChannelSafe<K extends keyof StoreTrackingPublicConfig['channels']>(
  key: K,
  raw: unknown
): StoreTrackingPublicConfig['channels'][K] {
  try {
    return parseTrackingPublicConfig(key, raw)
  } catch {
    return createEmptyStoreTrackingPublicConfig().channels[key]
  }
}

export function sanitizeSiteVerifications(
  raw: unknown
): Array<{ name: string; content: string }> {
  if (!Array.isArray(raw)) return []
  const allowed = new Set<string>(SITE_VERIFICATION_NAMES)
  const seen = new Set<string>()
  const out: Array<{ name: string; content: string }> = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const content = typeof rec.content === 'string' ? rec.content.trim() : ''
    if (!allowed.has(name) || seen.has(name)) continue
    if (!/^[a-zA-Z0-9_+./=-]{1,512}$/.test(content)) continue
    seen.add(name)
    out.push({ name, content })
  }
  return out
}

export function sanitizeStoreTrackingPublicConfig(
  raw: unknown
): StoreTrackingPublicConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyStoreTrackingPublicConfig()
  }
  const obj = raw as Record<string, unknown>
  const rawChannels =
    obj.channels && typeof obj.channels === 'object' && !Array.isArray(obj.channels)
      ? (obj.channels as Record<string, unknown>)
      : {}

  const version =
    typeof obj.version === 'number' &&
    Number.isSafeInteger(obj.version) &&
    obj.version >= 0
      ? obj.version
      : 0

  const updatedAt =
    typeof obj.updated_at === 'string' && Number.isFinite(Date.parse(obj.updated_at))
      ? obj.updated_at
      : null

  const environment =
    obj.environment === 'production' ||
    obj.environment === 'test' ||
    obj.environment === 'development'
      ? obj.environment
      : 'development'

  const rulesVersion =
    typeof obj.rules_version === 'number' &&
    Number.isSafeInteger(obj.rules_version) &&
    obj.rules_version >= 0
      ? obj.rules_version
      : 0

  const rules = parsePublishedTrackingRules(obj.rules)

  return {
    version,
    rules_version: rulesVersion,
    rules,
    updated_at: updatedAt,
    environment,
    channels: {
      ga4: parseChannelSafe('ga4', rawChannels.ga4),
      google_ads: parseChannelSafe('google_ads', rawChannels.google_ads),
      meta: parseChannelSafe('meta', rawChannels.meta),
      pinterest: parseChannelSafe('pinterest', rawChannels.pinterest),
      tiktok: parseChannelSafe('tiktok', rawChannels.tiktok),
      clarity: parseChannelSafe('clarity', rawChannels.clarity),
      gtm_restricted: parseChannelSafe('gtm_restricted', rawChannels.gtm_restricted),
    },
    site_verifications: sanitizeSiteVerifications(obj.site_verifications),
  }
}

export interface FetchStoreTrackingConfigOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  revalidate?: number
  tags?: string[]
}

function resolveUpstream(
  env: Record<string, string | undefined> = process.env
): { backendUrl: string; publishableKey: string } | null {
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    'http://localhost:9000'
  )
    .trim()
    .replace(/\/+$/, '')
  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()
  if (!backendUrl || !publishableKey) return null
  return { backendUrl, publishableKey }
}

export async function fetchStoreTrackingConfig(
  options: FetchStoreTrackingConfigOptions = {}
): Promise<StoreTrackingPublicConfig> {
  const upstream = resolveUpstream(options.env)
  if (!upstream) {
    return createEmptyStoreTrackingPublicConfig()
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const revalidate = options.revalidate ?? TRACKING_CONFIG_REVALIDATE_SECONDS
  const tags = options.tags ?? [TRACKING_CONFIG_REVALIDATE_TAG]

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const fetchInit: RequestInit & {
      next?: { revalidate: number; tags: string[] }
    } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': upstream.publishableKey,
        Accept: 'application/json',
      },
      next: { revalidate, tags },
      signal: controller.signal,
    }
    const response = await fetchImpl(
      `${upstream.backendUrl}/store/tracking/config`,
      fetchInit
    )
    if (!response.ok) {
      return createEmptyStoreTrackingPublicConfig()
    }
    const raw = await readBoundedJson(response, MAX_TRACKING_CONFIG_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    return sanitizeStoreTrackingPublicConfig(raw)
  } catch {
    return createEmptyStoreTrackingPublicConfig()
  } finally {
    clearTimeout(timer)
  }
}

export async function handleStoreTrackingConfigGet(
  options: FetchStoreTrackingConfigOptions = {}
): Promise<Response> {
  const config = await fetchStoreTrackingConfig({
    revalidate: TRACKING_CONFIG_REVALIDATE_SECONDS,
    tags: [TRACKING_CONFIG_REVALIDATE_TAG],
    ...options,
  })
  return new Response(JSON.stringify(config), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

// --- Client Runtime Config Store (sanitized wrapper around types.ts store) ---

export function setRuntimeTrackingConfig(
  config: StoreTrackingPublicConfig | null | undefined
): void {
  setRawRuntimeTrackingConfig(
    config ? sanitizeStoreTrackingPublicConfig(config) : null
  )
}
