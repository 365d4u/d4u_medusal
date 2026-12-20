import {
  jsonBffResponse,
  readBoundedJson,
  resolveBffUpstreamConfig,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import { parseCrispWebsiteId } from './crisp.ts'

export const DEFAULT_RUNTIME_CONFIG_TIMEOUT_MS = 3_000
// 1 MiB safely covers backend's 300,000-character homepage_settings limit including multi-byte UTF-8.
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Strictly extracts `crisp_enabled` from `GET /store/legacy?action=homepage_settings`.
 * - Enveloped records (`{ data: { crisp_enabled } }`): reads ONLY `data.crisp_enabled`.
 * - Legacy flat records (no `data` property): reads root `crisp_enabled`.
 * - Only strict boolean `true` enables Crisp; missing, null, strings, numbers, or
 *   malformed payloads fail closed to `false`.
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

/**
 * Public uncached runtime configuration endpoint (`GET /shop/api/runtime-config`).
 * - Always returns HTTP 200 with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
 * - Fails closed to `{ crisp_enabled: false, crisp_website_id: null }` whenever the kill switch
 *   is active, the website ID is missing/invalid, upstream is unavailable/slow/5xx, or
 *   `homepage_settings` does not strictly set `crisp_enabled === true`.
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

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return disabledConfigResponse()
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
      `${upstream.config.backendUrl}/store/legacy?action=homepage_settings`,
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'x-publishable-api-key': upstream.config.publishableKey,
          Accept: 'application/json',
        },
        signal: controller.signal,
      }
    )

    if (!response.ok) {
      return disabledConfigResponse()
    }

    const payload = await readBoundedJson(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    if (!extractCrispEnabledFromHomepageSettings(payload)) {
      return disabledConfigResponse()
    }

    return jsonBffResponse(
      {
        crisp_enabled: true,
        crisp_website_id: websiteId,
      } satisfies StorefrontRuntimeConfig,
      { status: 200 }
    )
  } catch (err) {
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      err instanceof UpstreamResponseTooLargeError
    ) {
      return disabledConfigResponse()
    }
    return disabledConfigResponse()
  } finally {
    clearTimeout(timer)
  }
}
