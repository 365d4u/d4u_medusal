import type { StorageLike } from './store-api.ts'

export const ORDER_RETURN_RESUME_KEY = 'd4u_order_return_resume'
export const ORDER_RETURN_LOGIN_PATH =
  '/account/login?next=%2Fpay%2Freturn%3Fresume%3D1'
export const ORDER_RETURN_RESUME_TTL_MS = 30 * 60 * 1000 // 30 minutes

export interface OrderReturnResumeState {
  intent_id: string | null
  ref: string | null
  order_id: string | null
  saved_at: number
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

export function clearOrderReturnResume(
  storage: StorageLike | null = getDefaultSessionStorage()
): void {
  if (!storage) return
  try {
    storage.removeItem(ORDER_RETURN_RESUME_KEY)
  } catch {
    // Ignore storage removal errors.
  }
}
