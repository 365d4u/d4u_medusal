'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * Legacy compatibility redirect for `/settings/media-sync` -> `/settings/sync?tab=media`.
 */
export default function MediaSyncLogsLegacyRedirectPage() {
  const router = useRouter()

  React.useEffect(() => {
    router.replace('/settings/sync?tab=media')
  }, [router])

  return (
    <div className="space-y-4" data-testid="media-sync-page-loading">
      <Skeleton className="h-9 w-56" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  )
}
