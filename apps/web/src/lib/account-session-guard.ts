import type {
  AccountCustomerProfile,
  AccountLoginRedirectReason,
  AccountSessionResponse,
} from './account-api.ts'

export interface AccountSessionControllerCallbacks {
  fetchSession: () => Promise<AccountSessionResponse>
  describeError: (err: unknown) => string
  isMounted: () => boolean
  isRedirecting: () => boolean
  onCustomerChange: (customer: AccountCustomerProfile | null) => void
  onLoadingChange: (loading: boolean) => void
  onVerifyingChange: (verifying: boolean) => void
  onSessionErrorChange: (error: string | null) => void
  onClearTransientUi?: () => void
  onUnauthenticated: (reason?: AccountLoginRedirectReason) => void
}

export interface AccountSessionController {
  /**
   * Standard session load / focus re-verification.
   * Never drops notifications arriving while a refresh is already in flight:
   * marks `pendingReverify = true` and runs a final authoritative check after
   * the current read settles.
   */
  refresh: () => Promise<AccountCustomerProfile | null>
  /**
   * Explicit cross-tab or local session-change signal (logout / account switch).
   * Immediately hides private content, clears the displayed customer, and
   * increments the request sequence to invalidate every in-flight session read.
   */
  handleSessionChanged: () => Promise<AccountCustomerProfile | null>
  /**
   * Called synchronously when the user initiates sign-out on this page.
   * Immediately hides private content, clears the displayed customer and transient
   * UI, and invalidates every in-flight session read without starting a competing fetch.
   */
  beginSignOut: () => void
  /**
   * Invalidates in-flight session reads and keeps private content hidden while a
   * local sign-out request is still pending (e.g., when a cross-tab signal arrives
   * mid-sign-out and re-verification is deferred until sign-out settles).
   */
  invalidateInFlight: () => void
  /**
   * Diagnostics for unit tests.
   */
  getState: () => {
    requestSeq: number
    refreshing: boolean
    pendingReverify: boolean
    hadAuthenticatedSession: boolean
  }
}

export function createAccountSessionController(
  callbacks: AccountSessionControllerCallbacks
): AccountSessionController {
  let requestSeq = 0
  let refreshing = false
  let pendingReverify = false
  let hadAuthenticatedSession = false

  const runRefreshLoop = async (): Promise<AccountCustomerProfile | null> => {
    if (!callbacks.isMounted() || callbacks.isRedirecting()) {
      return null
    }
    if (refreshing) {
      pendingReverify = true
      return null
    }

    refreshing = true
    let resolvedCustomer: AccountCustomerProfile | null = null

    try {
      while (true) {
        if (!callbacks.isMounted() || callbacks.isRedirecting()) {
          pendingReverify = false
          return null
        }

        pendingReverify = false
        const seq = ++requestSeq
        callbacks.onSessionErrorChange(null)

        try {
          const res = await callbacks.fetchSession()
          if (!callbacks.isMounted() || callbacks.isRedirecting()) {
            return null
          }

          // A newer session-change signal invalidated this in-flight response.
          if (seq !== requestSeq) {
            if (pendingReverify) {
              continue
            }
            return null
          }

          // Another refresh/change arrived while awaiting; re-verify before exposing data.
          if (pendingReverify) {
            continue
          }

          if (!res.authenticated || !res.customer) {
            const lostActiveSession = hadAuthenticatedSession
            hadAuthenticatedSession = false
            callbacks.onCustomerChange(null)
            callbacks.onVerifyingChange(false)
            const redirectReason: AccountLoginRedirectReason | undefined =
              res.revoked
                ? 'expired'
                : lostActiveSession
                  ? 'signed_out'
                  : undefined
            callbacks.onUnauthenticated(redirectReason)
            return null
          }

          hadAuthenticatedSession = true
          resolvedCustomer = res.customer
          callbacks.onCustomerChange(res.customer)
          callbacks.onVerifyingChange(false)

          if (pendingReverify) {
            continue
          }
          return resolvedCustomer
        } catch (err) {
          if (!callbacks.isMounted() || callbacks.isRedirecting()) {
            return null
          }
          if (seq !== requestSeq || pendingReverify) {
            if (pendingReverify) {
              continue
            }
            return null
          }
          callbacks.onSessionErrorChange(callbacks.describeError(err))
          callbacks.onVerifyingChange(false)
          return null
        }
      }
    } finally {
      refreshing = false
      if (callbacks.isMounted() && !callbacks.isRedirecting() && !pendingReverify) {
        callbacks.onLoadingChange(false)
      }
    }
  }

  return {
    refresh: () => runRefreshLoop(),
    handleSessionChanged: () => {
      if (!callbacks.isMounted() || callbacks.isRedirecting()) {
        return Promise.resolve(null)
      }
      // Immediately invalidate all in-flight reads and hide private account content.
      requestSeq += 1
      callbacks.onClearTransientUi?.()
      callbacks.onSessionErrorChange(null)
      callbacks.onCustomerChange(null)
      callbacks.onVerifyingChange(true)

      if (refreshing) {
        pendingReverify = true
        return Promise.resolve(null)
      }
      return runRefreshLoop()
    },
    beginSignOut: () => {
      if (!callbacks.isMounted() || callbacks.isRedirecting()) {
        return
      }
      requestSeq += 1
      pendingReverify = false
      callbacks.onClearTransientUi?.()
      callbacks.onSessionErrorChange(null)
      callbacks.onCustomerChange(null)
      callbacks.onVerifyingChange(true)
    },
    invalidateInFlight: () => {
      if (!callbacks.isMounted() || callbacks.isRedirecting()) {
        return
      }
      requestSeq += 1
      pendingReverify = false
      callbacks.onSessionErrorChange(null)
      callbacks.onCustomerChange(null)
      callbacks.onVerifyingChange(true)
    },
    getState: () => ({
      requestSeq,
      refreshing,
      pendingReverify,
      hadAuthenticatedSession,
    }),
  }
}
