import {
  StoryItemsSchema,
  StoryPlacementSchema,
  type StoryItem,
  type StoryPlacement,
} from '@d4u/contracts/stories'
import { HOT_STORY_VIDEOS, type HotStoryVideoItem } from '../content/pages/hot.ts'
import { readBoundedJson } from './bounded-json.ts'
import {
  resolveStorefrontUpstreamConfig,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

export const STORIES_API_TIMEOUT_MS = 1500
export const STORIES_API_REVALIDATE_SECONDS = 60
const MAX_STORIES_RESPONSE_BYTES = 1024 * 1024 // 1 MiB

export type StoriesFallbackReason =
  | 'uninitialized'
  | 'invalid_placement'
  | 'config_missing'
  | 'upstream_status'
  | 'timeout'
  | 'fetch_error'
  | 'invalid_payload'
  | 'schema_invalid'

export type StoreStoriesFetchResult =
  | {
      readonly status: 'published'
      readonly fallback: false
      readonly placement: StoryPlacement
      readonly version: number
      readonly updated_at: string
      readonly items: readonly StoryItem[]
    }
  | {
      readonly status: 'uninitialized'
      readonly fallback: true
      readonly reason: 'uninitialized'
      readonly placement: StoryPlacement
      readonly version: null
      readonly updated_at: null
      readonly items: readonly []
    }
  | {
      readonly status: 'fallback'
      readonly fallback: true
      readonly reason: Exclude<StoriesFallbackReason, 'uninitialized'>
      readonly placement: StoryPlacement
      readonly version: null
      readonly updated_at: null
      readonly items: readonly []
    }

export function getStoriesCacheTag(placement: StoryPlacement): `stories:${StoryPlacement}` {
  return `stories:${placement}`
}

function makeFallbackResult(
  placement: StoryPlacement,
  reason: Exclude<StoriesFallbackReason, 'uninitialized'>
): Extract<StoreStoriesFetchResult, { status: 'fallback' }> {
  return {
    status: 'fallback',
    fallback: true,
    reason,
    placement,
    version: null,
    updated_at: null,
    items: [],
  }
}

/**
 * Fetches published Stories for a given storefront placement (`high-custom` or `homepage`)
 * from `GET /store/stories/:placement` using the shared publishable key and Next.js Data Cache
 * tag `stories:<placement>` with a finite TTL (default 60s).
 *
 * Explicit status semantics:
 * - `status: 'published'` returns the server `items` verbatim in order (even when `items` is `[]`,
 *   so an operator-published empty list stays empty and hides the section without falling back).
 * - `status: 'uninitialized'` returns `fallback: true` so callers apply their placement baseline.
 * - Any timeout, network failure, non-200 status, or schema mismatch logs a structured warning
 *   and returns `status: 'fallback', fallback: true` so callers degrade cleanly.
 */
export async function fetchStoreStories(
  placement: StoryPlacement,
  options: StorefrontFetchOptions & { revalidate?: number; noStore?: boolean } = {}
): Promise<StoreStoriesFetchResult> {
  const parsedPlacement = StoryPlacementSchema.safeParse(placement)
  if (!parsedPlacement.success) {
    return makeFallbackResult('high-custom', 'invalid_placement')
  }
  const cleanPlacement = parsedPlacement.data

  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return makeFallbackResult(cleanPlacement, 'config_missing')
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? STORIES_API_TIMEOUT_MS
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
        revalidate: options.revalidate ?? STORIES_API_REVALIDATE_SECONDS,
        tags: [getStoriesCacheTag(cleanPlacement)],
      }
    }

    const res = await fetchImpl(
      `${config.backendUrl}/store/stories/${encodeURIComponent(cleanPlacement)}`,
      init
    )

    if (!res.ok) {
      console.warn(
        JSON.stringify({
          event: 'stories_fetch_fallback',
          reason: 'upstream_status',
          status: res.status,
          placement: cleanPlacement,
        })
      )
      return makeFallbackResult(cleanPlacement, 'upstream_status')
    }

    const parsed = await readBoundedJson(res, MAX_STORIES_RESPONSE_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(
        JSON.stringify({
          event: 'stories_fetch_fallback',
          reason: 'invalid_payload',
          placement: cleanPlacement,
        })
      )
      return makeFallbackResult(cleanPlacement, 'invalid_payload')
    }

    const rec = parsed as Record<string, unknown>
    if (rec.placement !== cleanPlacement) {
      console.warn(
        JSON.stringify({
          event: 'stories_fetch_fallback',
          reason: 'invalid_payload',
          placement: cleanPlacement,
        })
      )
      return makeFallbackResult(cleanPlacement, 'invalid_payload')
    }

    if (rec.status === 'uninitialized') {
      if (
        rec.version !== null ||
        rec.updated_at !== null ||
        !Array.isArray(rec.items) ||
        rec.items.length !== 0
      ) {
        console.warn(
          JSON.stringify({
            event: 'stories_fetch_fallback',
            reason: 'invalid_payload',
            placement: cleanPlacement,
          })
        )
        return makeFallbackResult(cleanPlacement, 'invalid_payload')
      }
      return {
        status: 'uninitialized',
        fallback: true,
        reason: 'uninitialized',
        placement: cleanPlacement,
        version: null,
        updated_at: null,
        items: [],
      }
    }

    if (rec.status === 'published') {
      const version =
        typeof rec.version === 'number' &&
        Number.isInteger(rec.version) &&
        rec.version > 0
          ? rec.version
          : null
      const updatedAt =
        typeof rec.updated_at === 'string' && rec.updated_at.trim().length > 0
          ? rec.updated_at.trim()
          : null
      const validatedItems = StoryItemsSchema.safeParse(rec.items)

      if (version === null || updatedAt === null || !validatedItems.success) {
        console.warn(
          JSON.stringify({
            event: 'stories_fetch_fallback',
            reason: 'schema_invalid',
            placement: cleanPlacement,
          })
        )
        return makeFallbackResult(cleanPlacement, 'schema_invalid')
      }

      return {
        status: 'published',
        fallback: false,
        placement: cleanPlacement,
        version,
        updated_at: updatedAt,
        items: validatedItems.data,
      }
    }

    console.warn(
      JSON.stringify({
        event: 'stories_fetch_fallback',
        reason: 'invalid_payload',
        placement: cleanPlacement,
      })
    )
    return makeFallbackResult(cleanPlacement, 'invalid_payload')
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'stories_fetch_fallback',
        reason: timedOut ? 'timeout' : 'fetch_error',
        placement: cleanPlacement,
        error: err instanceof Error ? err.name : 'unknown',
      })
    )
    return makeFallbackResult(cleanPlacement, timedOut ? 'timeout' : 'fetch_error')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolves the story list to render on `/product-category/high-custom`.
 * - `published`: preserves exact returned order (including explicit empty `[]` to hide the rail).
 * - `uninitialized` or error `fallback`: falls back to the 53-item static `HOT_STORY_VIDEOS` baseline.
 */
export function resolveHighCustomStories(
  result: StoreStoriesFetchResult | null | undefined
): readonly HotStoryVideoItem[] {
  if (result && result.status === 'published' && !result.fallback) {
    return result.items
  }
  return HOT_STORY_VIDEOS
}

/**
 * Resolves the story list for the homepage `/` Hot Stories section (replacing Fresh Drops).
 * - If `homepage` placement is explicitly `published`: preserves exact returned order (empty `[]` hides the section).
 * - Otherwise (`uninitialized` or error `fallback`): inherits `/product-category/high-custom`'s resolved Hot Stories
 *   (published `high-custom` items if available, otherwise the 53-item static `HOT_STORY_VIDEOS` baseline).
 */
export function resolveHomepageStories(
  result: StoreStoriesFetchResult | null | undefined,
  highCustomResult?: StoreStoriesFetchResult | null | undefined
): readonly HotStoryVideoItem[] {
  if (result && result.status === 'published' && !result.fallback) {
    return result.items
  }
  return resolveHighCustomStories(highCustomResult)
}
