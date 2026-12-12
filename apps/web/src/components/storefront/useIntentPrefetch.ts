'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { getGlobalIntentPrefetchController } from '@/lib/intent-prefetch'

/**
 * Bounded intent prefetch hook for product cards:
 * - Preserves `<Link prefetch={false}>` (no viewport prefetch storms)
 * - Calls default partial `router.prefetch(href)` (stops at `loading.tsx`, never
 *   triggers `no-store` PDP discussion requests) on 120ms hover dwell or keyboard focus
 * - Cancels pending hover timer on mouse leave, recycled-slot `href` switch, or unmount
 */
export function useIntentPrefetch(href: string) {
  const router = useRouter()
  const cancelHoverRef = useRef<(() => void) | null>(null)

  const prefetchTarget = useCallback(
    (targetHref: string) => {
      // Explicitly pass `kind: 'auto'` (PrefetchKind.AUTO) so Next.js 15 stops
      // at the static `loading.tsx` boundary instead of running full `page.tsx`
      // (`PrefetchKind.FULL` default in non-PPR mode) and triggering `no-store`
      // discussion fetches during hover/focus prefetch.
      type RouterPrefetchOptions = NonNullable<
        Parameters<typeof router.prefetch>[1]
      >
      router.prefetch(targetHref, {
        kind: 'auto' as RouterPrefetchOptions['kind'],
      })
    },
    [router]
  )

  const onHoverEnd = useCallback(() => {
    cancelHoverRef.current?.()
    cancelHoverRef.current = null
    getGlobalIntentPrefetchController().cancelHover(href)
  }, [href])

  const onHoverStart = useCallback(() => {
    cancelHoverRef.current?.()
    cancelHoverRef.current = getGlobalIntentPrefetchController().scheduleHover(
      href,
      prefetchTarget
    )
  }, [href, prefetchTarget])

  const onFocusPrefetch = useCallback(() => {
    cancelHoverRef.current = null
    getGlobalIntentPrefetchController().triggerFocus(href, prefetchTarget)
  }, [href, prefetchTarget])

  useEffect(() => {
    return () => {
      cancelHoverRef.current?.()
      cancelHoverRef.current = null
    }
  }, [href])

  return {
    onHoverStart,
    onHoverEnd,
    onFocusPrefetch,
  }
}
