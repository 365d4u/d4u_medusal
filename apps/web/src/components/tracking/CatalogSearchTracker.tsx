'use client'

import { useEffect, useRef } from 'react'
import { trackSearch } from '@/lib/tracking'

export interface CatalogSearchTrackerProps {
  query: string
  pageType: string
}

export function CatalogSearchTracker({
  query,
  pageType,
}: CatalogSearchTrackerProps) {
  const lastTrackedRef = useRef<string | null>(null)

  useEffect(() => {
    const normalized = query.trim().replace(/\s+/g, ' ')
    if (!normalized) return
    const key = normalized.toLowerCase()
    if (lastTrackedRef.current === key) return
    lastTrackedRef.current = key
    trackSearch({ query: normalized, pageType })
  }, [query, pageType])

  return null
}
