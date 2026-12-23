'use client'

import type { ReactNode } from 'react'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'

export const STOREFRONT_MEDIA_PLAYBACK_CAP = Object.freeze({
  mobile: 1,
  desktop: 2,
})

/**
 * Page-level media playback concurrency coordinator shared across category
 * hero banner videos, featured carousels, and main product waterfall grids:
 * strictly enforces <= 2 concurrent active <video> decoders on desktop and <= 1 on mobile.
 */
export function StorefrontMediaPlaybackProvider({
  children,
}: {
  children: ReactNode
}) {
  return (
    <WaterfallVideoProvider concurrencyCap={STOREFRONT_MEDIA_PLAYBACK_CAP}>
      {children}
    </WaterfallVideoProvider>
  )
}
