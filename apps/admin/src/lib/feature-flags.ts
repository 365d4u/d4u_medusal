/**
 * Centralized feature flags for `apps/admin`.
 *
 * `NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH` defaults to `false` so daily operations
 * focus on the unified Payment Bills workbench (`/payment-bills`).
 *
 * Supports both build-time `NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH` inlining and
 * runtime server injection (via `/api/auth/session` `public_config`).
 */
export function isPaymentCardsWorkbenchEnabled(runtimeOverride?: boolean | null): boolean {
  if (typeof runtimeOverride === 'boolean') {
    return runtimeOverride
  }
  const runtimeKey = ['NEXT_PUBLIC', 'ENABLE_PAYMENT_CARDS_WORKBENCH'].join('_')
  const runtimeRaw =
    typeof process !== 'undefined' && process.env ? process.env[runtimeKey] : undefined
  if (runtimeRaw !== undefined) {
    return runtimeRaw === 'true'
  }
  return process.env.NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH === 'true'
}
