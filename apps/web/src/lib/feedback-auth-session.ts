import { fetchAccountSession } from './account-api.ts'
import {
  resolveSessionAccountKey,
  resolveSessionPrefill,
  type SessionPrefillResult,
} from './pdp-reviews-qa.ts'
import { subscribeSessionChanges } from './store-api.ts'

export const DEFAULT_FEEDBACK_SESSION_PROBE_TIMEOUT_MS = 8_000

export interface FeedbackSessionSnapshot {
  revoked?: boolean
  status: 'idle' | 'authenticated' | 'unauthenticated'
  accountKey: string | null
  prefill: SessionPrefillResult | null
  generation: number
}

export type FeedbackSessionProbeResult =
  | {
      status: 'authenticated'
      accountKey: string | null
      prefill: SessionPrefillResult | null
      generation: number
    }
  | {
      status: 'unauthenticated'
      revoked?: boolean
      accountKey: null
      prefill: null
      generation: number
    }
  | {
      status: 'error'
      accountKey: null
      prefill: null
      generation: number
    }
  | {
      status: 'stale'
      accountKey: null
      prefill: null
      generation: number
    }

interface ActiveProbeSlot {
  generation: number
  promise: Promise<FeedbackSessionProbeResult>
  abort: (reason: 'stale' | 'timeout') => void
}

let snapshot: FeedbackSessionSnapshot = {
  status: 'idle',
  accountKey: null,
  prefill: null,
  generation: 0,
}

let activeProbe: ActiveProbeSlot | null = null
let unsubscribeGlobalSession: (() => void) | null = null
const sessionChangeListeners = new Set<() => void>()

function resetSnapshotToIdle(): void {
  const prevProbe = activeProbe
  activeProbe = null
  snapshot = {
    status: 'idle',
    accountKey: null,
    prefill: null,
    generation: snapshot.generation + 1,
  }
  prevProbe?.abort('stale')
}

function ensureSessionChangeSubscription(): void {
  if (unsubscribeGlobalSession || typeof window === 'undefined') return
  unsubscribeGlobalSession = subscribeSessionChanges(() => {
    resetSnapshotToIdle()
    for (const listener of Array.from(sessionChangeListeners)) {
      try {
        listener()
      } catch {
        // Isolate listener failures.
      }
    }
  })
}

/**
 * Reads the shared in-memory feedback auth cache synchronously without network I/O.
 */
export function readFeedbackSessionSnapshot(): FeedbackSessionSnapshot {
  ensureSessionChangeSubscription()
  return { ...snapshot }
}

/**
 * Invalidates the shared in-memory feedback auth cache (e.g. after a mid-session 401)
 * so the next feedback trigger re-verifies `/account/api/auth/session`.
 */
export function invalidateFeedbackSessionCache(): void {
  ensureSessionChangeSubscription()
  resetSnapshotToIdle()
}

/**
 * Subscribes to cross-tab / same-tab account session changes AFTER the shared
 * feedback auth cache has already been invalidated, guaranteeing callbacks that
 * immediately re-probe are never clobbered by a second cache reset.
 */
export function subscribeSessionChangesWithCache(listener: () => void): () => void {
  ensureSessionChangeSubscription()
  sessionChangeListeners.add(listener)
  return () => {
    sessionChangeListeners.delete(listener)
  }
}

/**
 * Resolves customer sign-in state for feedback actions using the shared in-memory
 * cache first, deduplicating concurrent probes via single-flight promise reuse with
 * a bounded overall AbortController timeout (default 8000ms).
 *
 * When a probe times out, the underlying fetch is aborted immediately, the single-flight
 * slot is released, the generation advances so late responses can never pollute state,
 * and callers receive `{ status: 'error' }` so buttons unlock and allow immediate retry.
 */
export function probeFeedbackSession(options?: {
  force?: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<FeedbackSessionProbeResult> {
  ensureSessionChangeSubscription()
  const force = Boolean(options?.force)

  if (!force) {
    if (snapshot.status === 'authenticated') {
      return Promise.resolve({
        status: 'authenticated',
        accountKey: snapshot.accountKey,
        prefill: snapshot.prefill,
        generation: snapshot.generation,
      })
    }
    if (snapshot.status === 'unauthenticated') {
      return Promise.resolve({
        status: 'unauthenticated',
        ...(snapshot.revoked && { revoked: true }),
        accountKey: null,
        prefill: null,
        generation: snapshot.generation,
      })
    }
    if (activeProbe && activeProbe.generation === snapshot.generation) {
      return activeProbe.promise
    }
  } else {
    resetSnapshotToIdle()
  }

  const rawTimeout = options?.timeoutMs
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : DEFAULT_FEEDBACK_SESSION_PROBE_TIMEOUT_MS

  const probeGen = snapshot.generation
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null

  let slot: ActiveProbeSlot | null = null
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const releaseSlot = () => {
    if (activeProbe === slot) {
      activeProbe = null
    }
  }

  let resolvePromise!: (result: FeedbackSessionProbeResult) => void
  const promise = new Promise<FeedbackSessionProbeResult>((resolve) => {
    resolvePromise = resolve
  })

  const finish = (result: FeedbackSessionProbeResult) => {
    if (settled) return
    settled = true
    clearTimer()
    releaseSlot()
    resolvePromise(result)
  }

  const abortProbe = (reason: 'stale' | 'timeout') => {
    if (settled) return
    if (reason === 'timeout') {
      if (snapshot.generation === probeGen) {
        snapshot = {
          status: 'idle',
          accountKey: null,
          prefill: null,
          generation: snapshot.generation + 1,
        }
      }
      finish({
        status: 'error',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      })
    } else {
      finish({
        status: 'stale',
        accountKey: null,
        prefill: null,
        generation: snapshot.generation,
      })
    }
    try {
      controller?.abort()
    } catch {
      // Ignore abort errors in restricted runtimes.
    }
  }

  slot = {
    generation: probeGen,
    promise,
    abort: abortProbe,
  }
  activeProbe = slot

  timer = setTimeout(() => {
    abortProbe('timeout')
  }, timeoutMs)

  void fetchAccountSession(
    options?.fetchImpl,
    controller ? { signal: controller.signal } : undefined
  )
    .then((session) => {
      if (settled || snapshot.generation !== probeGen) {
        finish({
          status: 'stale',
          accountKey: null,
          prefill: null,
          generation: snapshot.generation,
        })
        return
      }
      if (session.authenticated && session.customer) {
        const accountKey = resolveSessionAccountKey(session)
        const prefill = resolveSessionPrefill(session)
        snapshot = {
          status: 'authenticated',
          accountKey,
          prefill,
          generation: probeGen,
        }
        finish({
          status: 'authenticated',
          accountKey,
          prefill,
          generation: probeGen,
        })
        return
      }
      snapshot = {
        status: 'unauthenticated',
        ...(session.revoked && { revoked: true }),
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
      finish({
        status: 'unauthenticated',
        ...(session.revoked && { revoked: true }),
        accountKey: null,
        prefill: null,
        generation: probeGen,
      })
    })
    .catch(() => {
      if (settled || snapshot.generation !== probeGen) {
        finish({
          status: 'stale',
          accountKey: null,
          prefill: null,
          generation: snapshot.generation,
        })
        return
      }
      snapshot = {
        status: 'idle',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
      finish({
        status: 'error',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      })
    })

  return promise
}

export function resetFeedbackSessionCacheForTests(): void {
  unsubscribeGlobalSession?.()
  unsubscribeGlobalSession = null
  sessionChangeListeners.clear()
  const prevProbe = activeProbe
  activeProbe = null
  snapshot = {
    status: 'idle',
    accountKey: null,
    prefill: null,
    generation: 0,
  }
  prevProbe?.abort('stale')
}
