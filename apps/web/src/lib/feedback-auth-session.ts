import { fetchAccountSession } from './account-api.ts'
import {
  resolveSessionAccountKey,
  resolveSessionPrefill,
  type SessionPrefillResult,
} from './pdp-reviews-qa.ts'
import { subscribeSessionChanges } from './store-api.ts'

export interface FeedbackSessionSnapshot {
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

let snapshot: FeedbackSessionSnapshot = {
  status: 'idle',
  accountKey: null,
  prefill: null,
  generation: 0,
}

let inFlightPromise: Promise<FeedbackSessionProbeResult> | null = null
let inFlightGeneration = -1
let unsubscribeGlobalSession: (() => void) | null = null
const sessionChangeListeners = new Set<() => void>()

function resetSnapshotToIdle(): void {
  snapshot = {
    status: 'idle',
    accountKey: null,
    prefill: null,
    generation: snapshot.generation + 1,
  }
  inFlightPromise = null
  inFlightGeneration = -1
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
 * cache first, deduplicating concurrent probes via single-flight promise reuse.
 * Transient errors are never cached so subsequent clicks immediately retry.
 */
export function probeFeedbackSession(options?: {
  force?: boolean
  fetchImpl?: typeof fetch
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
        accountKey: null,
        prefill: null,
        generation: snapshot.generation,
      })
    }
    if (inFlightPromise && inFlightGeneration === snapshot.generation) {
      return inFlightPromise
    }
  } else {
    resetSnapshotToIdle()
  }

  const probeGen = snapshot.generation
  const pending = fetchAccountSession(options?.fetchImpl)
    .then((session): FeedbackSessionProbeResult => {
      if (snapshot.generation !== probeGen) {
        return {
          status: 'stale',
          accountKey: null,
          prefill: null,
          generation: snapshot.generation,
        }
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
        return {
          status: 'authenticated',
          accountKey,
          prefill,
          generation: probeGen,
        }
      }
      snapshot = {
        status: 'unauthenticated',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
      return {
        status: 'unauthenticated',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
    })
    .catch((): FeedbackSessionProbeResult => {
      if (snapshot.generation !== probeGen) {
        return {
          status: 'stale',
          accountKey: null,
          prefill: null,
          generation: snapshot.generation,
        }
      }
      snapshot = {
        status: 'idle',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
      return {
        status: 'error',
        accountKey: null,
        prefill: null,
        generation: probeGen,
      }
    })
    .finally(() => {
      if (inFlightGeneration === probeGen) {
        inFlightPromise = null
        inFlightGeneration = -1
      }
    })

  inFlightPromise = pending
  inFlightGeneration = probeGen
  return pending
}

export function resetFeedbackSessionCacheForTests(): void {
  unsubscribeGlobalSession?.()
  unsubscribeGlobalSession = null
  sessionChangeListeners.clear()
  snapshot = {
    status: 'idle',
    accountKey: null,
    prefill: null,
    generation: 0,
  }
  inFlightPromise = null
  inFlightGeneration = -1
}
