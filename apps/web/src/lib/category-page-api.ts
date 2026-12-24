import { CategoryPageConfigV1 } from '@d4u/contracts/category-page'
import { readBoundedJson } from './bounded-json.ts'
import {
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

export const CATEGORY_PAGE_CONFIG_TIMEOUT_MS = 1500
const MAX_CATEGORY_PAGE_BYTES = 1024 * 1024 // 1 MiB

export interface LiveCategoryPageData {
  category: {
    id: string
    handle: string
    name: string
    description: string | null
  }
  live_version: number
  config: CategoryPageConfigV1
  config_sha256: string | null
  featured_carousels: Record<string, CatalogProductCard[]>
}

function isUnsafeCarouselKey(key: string): boolean {
  return (
    key === '__proto__' ||
    key === 'constructor' ||
    key === 'prototype' ||
    key in Object.prototype
  )
}

function parseCarousels(raw: unknown): Record<string, CatalogProductCard[]> {
  const out: Record<string, CatalogProductCard[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [sectionId, items] of Object.entries(raw as Record<string, unknown>)) {
    if (isUnsafeCarouselKey(sectionId) || !Array.isArray(items)) {
      continue
    }
    out[sectionId] = items
      .map((item) => projectProductCard(item))
      .filter((card): card is CatalogProductCard => card !== null)
  }
  return out
}

/**
 * Fetches published declarative category page configuration from Medusa Store API
 * with strict 1500ms timeout and Next.js Data Cache tag `category-page:<categoryId>`.
 *
 * Silent fallback guarantee: on timeout, network error, 5xx, unpublished (`config: null`),
 * or schema validation failure, logs a structured warning and returns `null` so the
 * public storefront always falls back cleanly to the default `CatalogBrowseView` (0-500).
 */
export async function fetchCategoryPageConfig(
  categoryId: string,
  options: StorefrontFetchOptions & { revalidate?: number; noStore?: boolean } = {}
): Promise<LiveCategoryPageData | null> {
  const cleanId = typeof categoryId === 'string' ? categoryId.trim() : ''
  if (!cleanId) return null

  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return null

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? CATEGORY_PAGE_CONFIG_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }
    if (options.noStore) {
      init.cache = 'no-store'
    } else {
      init.next = {
        revalidate: options.revalidate ?? 300,
        tags: [`category-page:${cleanId}`],
      }
    }

    const res = await fetchImpl(
      `${config.backendUrl}/store/category-pages/${encodeURIComponent(cleanId)}`,
      init
    )

    if (!res.ok) {
      if (res.status !== 404) {
        console.warn(
          JSON.stringify({
            event: 'category_page_config_fallback',
            reason: 'upstream_status',
            status: res.status,
            category_id: cleanId,
          })
        )
      }
      return null
    }

    const parsed = await readBoundedJson(res, MAX_CATEGORY_PAGE_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }

    const rec = parsed as Record<string, unknown>
    if (rec.config == null || rec.live_version == null) {
      return null
    }

    const validated = CategoryPageConfigV1.safeParse(rec.config)
    if (!validated.success) {
      console.warn(
        JSON.stringify({
          event: 'category_page_config_fallback',
          reason: 'schema_invalid',
          category_id: cleanId,
        })
      )
      return null
    }

    const rawCat =
      rec.category && typeof rec.category === 'object' && !Array.isArray(rec.category)
        ? (rec.category as Record<string, unknown>)
        : null
    const liveVersion =
      typeof rec.live_version === 'number' && Number.isInteger(rec.live_version)
        ? rec.live_version
        : null
    if (!rawCat || typeof rawCat.id !== 'string' || liveVersion === null) {
      return null
    }

    return {
      category: {
        id: rawCat.id,
        handle: typeof rawCat.handle === 'string' ? rawCat.handle : '',
        name: typeof rawCat.name === 'string' ? rawCat.name : '',
        description:
          typeof rawCat.description === 'string' && rawCat.description.trim()
            ? rawCat.description.trim()
            : null,
      },
      live_version: liveVersion,
      config: validated.data,
      config_sha256:
        typeof rec.config_sha256 === 'string' ? rec.config_sha256 : null,
      featured_carousels: parseCarousels(rec.featured_carousels),
    }
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'category_page_config_fallback',
        reason: timedOut ? 'timeout' : 'fetch_error',
        category_id: cleanId,
        error: err instanceof Error ? err.name : 'unknown',
      })
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}
