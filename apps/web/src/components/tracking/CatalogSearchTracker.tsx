'use client'

import { useEffect, useRef } from 'react'
import {
  consumePendingSearchNavigation,
  normalizeSearchQuery,
  trackSearch,
} from '@/lib/tracking'

export interface CatalogSearchTrackerProps {
  query: string
  pageType: string
}

export function CatalogSearchTracker({
  query,
  pageType,
}: CatalogSearchTrackerProps) {
  const lastTrackedKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const rawTrimmed = (query || '').trim()
    if (!rawTrimmed) return

    const normalized = normalizeSearchQuery(rawTrimmed)
    const dedupKey = (normalized || rawTrimmed.slice(0, 120)).toLowerCase()
    if (lastTrackedKeyRef.current === dedupKey) return
    lastTrackedKeyRef.current = dedupKey

    // If this results view came from an already-tracked form submission (even on >5s slow SSR),
    // consume the handoff token and do not double-count (P2-05).
    if (consumePendingSearchNavigation(rawTrimmed)) {
      return
    }

    trackSearch({ query: rawTrimmed, pageType })
  }, [query, pageType])

  return null
}
