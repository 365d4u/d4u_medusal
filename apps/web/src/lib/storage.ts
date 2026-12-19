import type { StorageLike } from './store-api.ts'

export const ORDER_RETURN_RESUME_KEY = 'd4u_order_return_resume'
export const ORDER_RETURN_LOGIN_PATH =
  '/account/login?next=%2Fpay%2Freturn%3Fresume%3D1'
export const ORDER_RETURN_FALLBACK_LOGIN_PATH =
  '/account/login?next=%2Faccount%2Fcustom-orders'
export const ORDER_RETURN_RESUME_TTL_MS = 30 * 60 * 1000 // 30 minutes

export interface OrderReturnResumeState {
  intent_id: string | null
  ref: string | null
  order_id: string | null
  saved_at: number
}

export interface OrderReturnResumeMatch {
  intentId?: string | null
  ref?: string | null
  orderId?: string | null
}

export interface OrderReturnAuthAction {
  saved: boolean
  loginHref: string
  buttonLabel: string
  message: string
}

function getDefaultSessionStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/**
 * Persists only the minimal same-tab resume reference needed to finish confirming
 * a single-order payment after `/account/login?next=%2Fpay%2Freturn%3Fresume%3D1`.
 * Payment gateway query tokens (`token`, `PayerID`, `payment_id`, `return_ref`)
 * NEVER enter the `/account/login` URL, browser history, or access logs.
 */
export function saveOrderReturnResume(
  state: {
    intent_id?: string | null
    ref?: string | null
    order_id?: string | null
  },
  storage: StorageLike | null = getDefaultSessionStorage(),
  nowMs = Date.now()
): boolean {
  if (!storage) return false
  const intentId = state.intent_id?.trim() || null
  const ref = state.ref?.trim() || null
  const orderId = state.order_id?.trim() || null
  if (!intentId && !ref) return false

  const record: OrderReturnResumeState = {
    intent_id: intentId,
    ref,
    order_id: orderId,
    saved_at: nowMs,
  }
  try {
    storage.setItem(ORDER_RETURN_RESUME_KEY, JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

export function readOrderReturnResume(
  storage: StorageLike | null = getDefaultSessionStorage(),
  nowMs = Date.now()
): OrderReturnResumeState | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(ORDER_RETURN_RESUME_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<OrderReturnResumeState>
    if (!parsed || typeof parsed !== 'object') {
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return null
    }
    const savedAt =
      typeof parsed.saved_at === 'number' && Number.isFinite(parsed.saved_at)
        ? parsed.saved_at
        : 0
    if (savedAt <= 0 || nowMs - savedAt > ORDER_RETURN_RESUME_TTL_MS) {
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return null
    }
    const intentId =
      typeof parsed.intent_id === 'string' && parsed.intent_id.trim()
        ? parsed.intent_id.trim()
        : null
    const ref =
      typeof parsed.ref === 'string' && parsed.ref.trim()
        ? parsed.ref.trim()
        : null
    const orderId =
      typeof parsed.order_id === 'string' && parsed.order_id.trim()
        ? parsed.order_id.trim()
        : null
    if (!intentId && !ref) {
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return null
    }
    return {
      intent_id: intentId,
      ref,
      order_id: orderId,
      saved_at: savedAt,
    }
  } catch {
    return null
  }
}

/**
 * Attempts to save the same-tab resume reference for a single-order return before
 * redirecting to sign-in.
 * - When `saveOrderReturnResume(...)` returns `true`, returns the automatic resume
 *   login URL (`/account/login?next=%2Fpay%2Freturn%3Fresume%3D1`).
 * - When `saveOrderReturnResume(...)` returns `false` (e.g., sessionStorage quota
 *   exceeded or private browsing restriction), clears any stale previous resume key
 *   and degrades cleanly to `/account/login?next=%2Faccount%2Fcustom-orders` so login
 *   NEVER accidentally resumes an unrelated prior transaction.
 */
export function prepareOrderReturnAuthAction(
  state: {
    intent_id?: string | null
    ref?: string | null
    order_id?: string | null
  },
  storage: StorageLike | null = getDefaultSessionStorage(),
  nowMs = Date.now()
): OrderReturnAuthAction {
  const saved = saveOrderReturnResume(state, storage, nowMs)
  if (saved) {
    return {
      saved: true,
      loginHref: ORDER_RETURN_LOGIN_PATH,
      buttonLabel: 'Sign In & Continue Confirmation',
      message:
        'Please sign in with the order owner account to finish confirming this payment—your checkout reference is preserved.',
    }
  }

  // Best-effort clear any leftover stale resume key so ?resume=1 cannot revive a prior order.
  clearOrderReturnResume(undefined, storage)
  return {
    saved: false,
    loginHref: ORDER_RETURN_FALLBACK_LOGIN_PATH,
    buttonLabel: 'Sign In to My Custom Orders',
    message:
      'We could not save automatic return recovery in this browser tab. Please sign in and open your Custom Orders list to check this payment.',
  }
}

/**
 * Clears the stored single-order return resume reference.
 * - When `match` is provided with transaction identifiers (`intentId` / `ref` / `orderId`),
 *   deletes the stored record ONLY if it matches that transaction (preventing an unrelated
 *   card or second order checkout from wiping another pending resume reference).
 * - When `match` is omitted/null, clears unconditionally.
 */
export function clearOrderReturnResume(
  match?: OrderReturnResumeMatch | null,
  storage: StorageLike | null = getDefaultSessionStorage()
): boolean {
  if (!storage) return false
  if (!match) {
    try {
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return true
    } catch {
      return false
    }
  }

  const matchIntentId = match.intentId?.trim() || null
  const matchRef = match.ref?.trim() || null
  const matchOrderId = match.orderId?.trim() || null
  if (!matchIntentId && !matchRef && !matchOrderId) {
    return false
  }

  try {
    const raw = storage.getItem(ORDER_RETURN_RESUME_KEY)
    if (!raw) return false

    let parsed: Partial<OrderReturnResumeState> | null = null
    try {
      const json = JSON.parse(raw)
      if (json && typeof json === 'object') {
        parsed = json as Partial<OrderReturnResumeState>
      }
    } catch {
      // Remove corrupted entry.
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return true
    }

    if (!parsed) {
      storage.removeItem(ORDER_RETURN_RESUME_KEY)
      return true
    }

    const storedIntentId =
      typeof parsed.intent_id === 'string' && parsed.intent_id.trim()
        ? parsed.intent_id.trim()
        : null
    const storedRef =
      typeof parsed.ref === 'string' && parsed.ref.trim()
        ? parsed.ref.trim()
        : null
    const storedOrderId =
      typeof parsed.order_id === 'string' && parsed.order_id.trim()
        ? parsed.order_id.trim()
        : null

    // If any identifier is present on both sides and disagrees, this is a different transaction.
    if (matchIntentId && storedIntentId && matchIntentId !== storedIntentId) {
      return false
    }
    if (matchRef && storedRef && matchRef !== storedRef) {
      return false
    }
    if (matchOrderId && storedOrderId && matchOrderId !== storedOrderId) {
      return false
    }

    const hasPositiveMatch =
      (matchIntentId !== null && storedIntentId === matchIntentId) ||
      (matchRef !== null && storedRef === matchRef) ||
      (matchOrderId !== null && storedOrderId === matchOrderId)

    if (!hasPositiveMatch) {
      return false
    }

    storage.removeItem(ORDER_RETURN_RESUME_KEY)
    return true
  } catch {
    return false
  }
}
