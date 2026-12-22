import type { Metadata } from 'next'
import { PreviewOrdersHandshakeClient } from '@/components/account/PreviewOrdersHandshakeClient'
import { resolveServerPreviewAllowedParentOrigins } from '@/lib/preview-orders-server'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Read-Only Order Preview',
  robots: { index: false, follow: false },
}

export default async function PreviewOrdersEntryPage() {
  const allowedParentOrigins = await resolveServerPreviewAllowedParentOrigins()
  return (
    <PreviewOrdersHandshakeClient
      allowedParentOrigins={allowedParentOrigins}
    />
  )
}
