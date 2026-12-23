import {
  captureAttribution, completeFirstGaSync, resolveGaMeasurementIdForSync,
  syncAttributionToBackend,
  type CookieStoreAdapter,
} from './attribution.ts'
import {
  invalidatePendingSearchNavigation,
  trackPageView,
} from './events.ts'
import { readGaIds } from './ga4.ts'
import type { TrackDispatchOptions } from './dispatcher.ts'
import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'

export interface DocumentNavigationInput {
  pathname: string
  search: string
  referrer?: string
  origin?: string
  nowIso?: string
  isHistoryTraversal?: boolean
  cookies?: CookieStoreAdapter
  fetchImpl?: typeof fetch
  dispatchOptions?: TrackDispatchOptions
}

export interface DocumentNavigationState {
  initialReferrerConsumed: boolean
  lastProcessedHref: string | null
  lastPageViewPath: string | null
  gaSyncStarted?: boolean
  navSeq: number
}

export function createDocumentNavigationState(): DocumentNavigationState {
  return {
    initialReferrerConsumed: false,
    lastProcessedHref: null,
    lastPageViewPath: null,
    navSeq: 0,
  }
}

const defaultDocState = createDocumentNavigationState()

export function resetDocumentNavigationStateForTests(): void {
  defaultDocState.initialReferrerConsumed = false
  defaultDocState.lastProcessedHref = null
  defaultDocState.lastPageViewPath = null
  defaultDocState.navSeq = 0
  defaultDocState.gaSyncStarted = false
}

/**
 * Processes a single navigation event within a document lifecycle (P1-01, P1-03, P1-06):
 * - Consumes `document.referrer` AT MOST ONCE per document (including when the
 *   initial landing is a private `/pay/*` route so it can never leak into a later page).
 * - Deduplicates identical `pathname + search` re-invocations (StrictMode / re-render).
 * - Preserves `last_touch` on internal navigations and browser Back/Forward (`popstate`).
 * - Never throws even when cookie storage or history APIs fail.
 */
export function processDocumentNavigation(
  input: DocumentNavigationInput,
  state: DocumentNavigationState = defaultDocState
): void {
  try {
    const pathname = input.pathname || '/'
    const search = input.search || ''

    if (isStorefrontPreviewPath(pathname) || isOrderTrackPath(pathname)) {
      state.initialReferrerConsumed = true
      return
    }

    // Always consume initial document.referrer on the very first call in this document,
    // even if the entry route is a private route such as /pay/[token].
    const effectiveReferrer = state.initialReferrerConsumed ? '' : (input.referrer ?? '')
    state.initialReferrerConsumed = true

    const hrefKey = `${pathname}${search}`
    if (state.lastProcessedHref === hrefKey) {
      return
    }
    state.lastProcessedHref = hrefKey

    // P2-7: Any navigation to an unrelated route or bare /shop|/search without ?q=
    // invalidates stale pending search handoffs.
    invalidatePendingSearchNavigation(pathname, search)

    const captured = captureAttribution({
      pathname,
      search,
      referrer: effectiveReferrer,
      origin: input.origin,
      nowIso: input.nowIso,
      isHistoryTraversal: input.isHistoryTraversal,
      cookies: input.cookies,
    })

    // A direct first visit also needs a session for later sign-up attribution.
    const firstGaSync = !state.gaSyncStarted && !!resolveGaMeasurementIdForSync()
    if (!captured.isPrivateRoute && !input.isHistoryTraversal &&
        (firstGaSync || (captured.changed && captured.hasCampaignSignal))) {
      const options = { snapshot: captured.snapshot, pathname, cookies: input.cookies, fetchImpl: input.fetchImpl }
      const initial = syncAttributionToBackend(options)
      if (firstGaSync) {
        state.gaSyncStarted = true
        void completeFirstGaSync(options, initial, readGaIds).catch(() => {})
      }
    }

    // Fire page_view once per distinct pathname transition.
    if (state.lastPageViewPath !== pathname) {
      state.lastPageViewPath = pathname
      state.navSeq += 1
      trackPageView(
        {
          pathname,
          navigationId: `nav_${state.navSeq}`,
        },
        input.dispatchOptions
      )
    }
  } catch {
    // Strictly isolate all telemetry exceptions from page rendering / ErrorBoundary (P1-06).
  }
}
