/**
 * Master public feature switch for storefront Live Chat (`NEXT_PUBLIC_LIVE_CHAT_ENABLED`).
 *
 * Defaults strictly to OFF (`false`) unless explicitly set to `'true'`.
 * Uses the literal `process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED` expression so Next.js
 * statically inlines the value into client and server bundles identically (zero hydration
 * mismatch and zero live-chat network activity when disabled).
 */
export function isLiveChatFeatureEnabled(override?: string | undefined): boolean {
  const value =
    override !== undefined
      ? override
      : process.env.NEXT_PUBLIC_LIVE_CHAT_ENABLED
  return value === 'true'
}
