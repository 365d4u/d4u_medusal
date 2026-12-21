import {
  jsonBffResponse,
  readBoundedJson,
  resolveBffUpstreamConfig,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  projectLegacySmsRotationFromContactChannels,
  validatePublicContactChannelsSettings,
  type ContactChannelsPublicSettings,
  type StorefrontContactChannelsResponse,
} from './contact-channels.ts'
import { parseCrispWebsiteId } from './crisp.ts'

export const DEFAULT_RUNTIME_CONFIG_TIMEOUT_MS = 3_000
// 1 MiB safely covers backend's 300,000-character settings limit including multi-byte UTF-8.
export const MAX_RUNTIME_CONFIG_UPSTREAM_BYTES = 1024 * 1024

export interface StorefrontRuntimeConfig {
  crisp_enabled: boolean
  crisp_website_id: string | null
}

export interface RuntimeConfigBffOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
  maxResponseBytes?: number
}

const DISABLED_RUNTIME_CONFIG: Readonly<StorefrontRuntimeConfig> = Object.freeze({
  crisp_enabled: false,
  crisp_website_id: null,
})

const NO_STORE_STRICT_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
})

interface UpstreamContactChannelsFetchResult {
  ok: boolean
  settings: ContactChannelsPublicSettings | null
}

// Coalesce ONLY concurrently in-flight upstream fetches per (fetchImpl, upstream key).
// Entries are deleted in `.finally()` immediately on settlement: ZERO cross-request caching,
// NEVER caches a positive Crisp ON grant across sequential requests, ZERO stale-while-revalidate.
const inflightContactChannelsByFetch = new WeakMap<
  typeof fetch,
  Map<string, Promise<UpstreamContactChannelsFetchResult>>
>()

function getInflightMap(
  fetchImpl: typeof fetch
): Map<string, Promise<UpstreamContactChannelsFetchResult>> {
  let map = inflightContactChannelsByFetch.get(fetchImpl)
  if (!map) {
    map = new Map()
    inflightContactChannelsByFetch.set(fetchImpl, map)
  }
  return map
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Strictly extracts `crisp_enabled` from `GET /store/legacy?action=homepage_settings`.
 * Retained for legacy unit/migration compatibility checks.
 */
export function extractCrispEnabledFromHomepageSettings(raw: unknown): boolean {
  if (!isPlainObject(raw)) {
    return false
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'data')) {
    if (!isPlainObject(raw.data)) {
      return false
    }
    return raw.data.crisp_enabled === true
  }
  return raw.crisp_enabled === true
}

/**
 * Resolves the runtime Crisp Website ID from server environment variables.
 * Uses dynamic property access on `env` so Next.js does not freeze `NEXT_PUBLIC_*`
 * at build time, allowing runtime changes without rebuilding.
 * - Trimmed case-insensitive `CRISP_ENABLED=false` hard-kills Crisp (`null`).
 * - Nonempty `CRISP_WEBSITE_ID` takes precedence; if invalid, fails closed even when
 *   `NEXT_PUBLIC_CRISP_WEBSITE_ID` is valid.
 */
export function resolveRuntimeCrispWebsiteId(
  env: Record<string, string | undefined> = process.env
): string | null {
  const killSwitch = (env['CRISP_ENABLED'] ?? '').trim().toLowerCase()
  if (killSwitch === 'false') {
    return null
  }
  const serverId = (env['CRISP_WEBSITE_ID'] ?? '').trim()
  const publicFallbackId = (env['NEXT_PUBLIC_CRISP_WEBSITE_ID'] ?? '').trim()
  const candidate = serverId || publicFallbackId
  return parseCrispWebsiteId(candidate)
}

function disabledConfigResponse(): Response {
  return jsonBffResponse(DISABLED_RUNTIME_CONFIG, { status: 200 })
}

function fetchUpstreamContactChannelsCoalesced(
  backendUrl: string,
  publishableKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxBytes: number
): Promise<UpstreamContactChannelsFetchResult> {
  const inflightMap = getInflightMap(fetchImpl)
  const key = `${backendUrl}|${publishableKey}|${timeoutMs}|${maxBytes}`
  const existing = inflightMap.get(key)
  if (existing) {
    return existing
  }

  const run = (async (): Promise<UpstreamContactChannelsFetchResult> => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }

    try {
      const response = await fetchImpl(
        `${backendUrl}/store/contact-channels`,
        {
          method: 'GET',
          cache: 'no-store',
          headers: {
            'x-publishable-api-key': publishableKey,
            Accept: 'application/json',
          },
          signal: controller.signal,
        }
      )

      if (!response.ok) {
        return { ok: false, settings: null }
      }

      const payload = await readBoundedJson(response, maxBytes, {
        signal: controller.signal,
        isTimedOut: () => timedOut,
      })

      const validated = validatePublicContactChannelsSettings(payload)
      if (!validated) {
        return { ok: false, settings: null }
      }

      return { ok: true, settings: validated }
    } catch (err) {
      if (
        timedOut ||
        err instanceof UpstreamTimeoutError ||
        err instanceof UpstreamResponseTooLargeError
      ) {
        return { ok: false, settings: null }
      }
      return { ok: false, settings: null }
    } finally {
      clearTimeout(timer)
    }
  })()

  inflightMap.set(key, run)
  void run.finally(() => {
    if (inflightMap.get(key) === run) {
      inflightMap.delete(key)
    }
  })
  return run
}

/**
 * Unified public contact-channels resolver shared by:
 * - `GET /shop/api/contact-channels` (primary storefront runtime endpoint)
 * - `GET /shop/api/runtime-config` (thin Crisp compatibility alias)
 * - `GET /shop/api/sms-rotation` (thin SMS rotation compatibility alias)
 */
export async function resolveStorefrontContactChannels(
  options: RuntimeConfigBffOptions = {}
): Promise<StorefrontContactChannelsResponse> {
  const env = options.env ?? process.env
  const websiteId = resolveRuntimeCrispWebsiteId(env)

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return buildFallbackContactChannelsResponse({ degraded: true })
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_RUNTIME_CONFIG_TIMEOUT_MS
  const maxBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_RUNTIME_CONFIG_UPSTREAM_BYTES

  const result = await fetchUpstreamContactChannelsCoalesced(
    upstream.config.backendUrl,
    upstream.config.publishableKey,
    fetchImpl,
    timeoutMs,
    maxBytes
  )

  if (!result.ok || !result.settings) {
    return buildFallbackContactChannelsResponse({ degraded: true })
  }

  const effectiveOn = result.settings.crisp_enabled === true && websiteId !== null
  return {
    schema_version: 1,
    crisp_enabled: effectiveOn,
    crisp_website_id: effectiveOn ? websiteId : null,
    channels: result.settings.channels,
    surfaces: filterSurfacesByAvailability(
      result.settings.surfaces,
      result.settings.channels,
      effectiveOn
    ),
    support: result.settings.support,
  }
}

/**
 * Unified public contact-channels endpoint (`GET /shop/api/contact-channels`).
 * - Always HTTP 200 with `Cache-Control: no-store, max-age=0`, `Referrer-Policy: no-referrer`,
 *   `X-Content-Type-Options: nosniff`, and zero `Set-Cookie`.
 * - Fails closed on Crisp (`crisp_enabled: false, crisp_website_id: null`) and returns
 *   a safe fallback operational payload with `degraded: true` on upstream/parse failure.
 */
export async function handleContactChannelsQuery(
  _request: Request,
  options: RuntimeConfigBffOptions = {}
): Promise<Response> {
  const resolved = await resolveStorefrontContactChannels(options)
  return jsonBffResponse(resolved, {
    status: 200,
    extraHeaders: NO_STORE_STRICT_HEADERS,
  })
}

/**
 * Thin compatibility projection (`GET /shop/api/runtime-config`) backed by the
 * unified contact-channels resolver.
 * - Preserves exact `{ crisp_enabled, crisp_website_id }` shape.
 * - Preserves early zero-upstream-call short-circuit when `CRISP_ENABLED=false`
 *   or Crisp Website ID is missing/invalid.
 */
export async function handleRuntimeConfigQuery(
  _request: Request,
  options: RuntimeConfigBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const websiteId = resolveRuntimeCrispWebsiteId(env)
  if (!websiteId) {
    return disabledConfigResponse()
  }

  const resolved = await resolveStorefrontContactChannels(options)
  if (!resolved.crisp_enabled || !resolved.crisp_website_id) {
    return disabledConfigResponse()
  }

  return jsonBffResponse(
    {
      crisp_enabled: true,
      crisp_website_id: resolved.crisp_website_id,
    } satisfies StorefrontRuntimeConfig,
    { status: 200 }
  )
}

/**
 * Thin `no-store` compatibility projection (`GET /shop/api/sms-rotation`) backed
 * by the unified contact-channels resolver.
 * - Preserves exact `{ enabled, cookie_days, numbers: [{ id, phone, display }] }` shape.
 * - Zero cross-request cache, zero stale-while-revalidate, zero internal labels.
 */
export async function handleSmsRotationQuery(
  _request: Request,
  options: RuntimeConfigBffOptions = {}
): Promise<Response> {
  const resolved = await resolveStorefrontContactChannels(options)
  const body = projectLegacySmsRotationFromContactChannels(resolved)
  return jsonBffResponse(body, {
    status: 200,
    extraHeaders: NO_STORE_STRICT_HEADERS,
  })
}
