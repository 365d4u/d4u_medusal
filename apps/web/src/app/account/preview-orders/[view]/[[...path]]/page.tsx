import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { studioOrderNumber } from '@d4u/contracts/studio-order'
import { storeUnifiedOrderId } from '@d4u/contracts/store-unified-orders'
import {
  PreviewOrdersViewClient,
  type PreviewOrderRouteView,
} from '@/components/account/PreviewOrdersViewClient'
import {
  PREVIEW_RESOURCE_ID_PATTERN,
  PREVIEW_TOKEN_PATTERN,
} from '@/lib/preview-orders-path'
import { resolveServerPreviewAllowedParentOrigins } from '@/lib/preview-orders-server'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Read-Only Customer View',
  robots: { index: false, follow: false },
}

function decodeStudioOrderNoSegment(raw: string): string | null {
  if (studioOrderNumber.test(raw)) return raw
  try {
    const decoded = decodeURIComponent(raw)
    if (studioOrderNumber.test(decoded)) return decoded
  } catch {
    return null
  }
  return null
}

function resolveRouteView(segments: string[] | undefined): PreviewOrderRouteView {
  if (!segments || segments.length === 0) {
    return { kind: 'default' }
  }
  if (segments.length === 1 && segments[0] === 'orders') {
    return { kind: 'orders' }
  }
  if (
    segments.length === 1 &&
    (segments[0] === 'messages' || segments[0] === 'chat-history')
  ) {
    return { kind: 'chat-history' }
  }
  if (
    segments.length === 2 &&
    (segments[0] === 'unified-orders' ||
      segments[0] === 'orders' ||
      segments[0] === 'products') &&
    storeUnifiedOrderId.test(segments[1] ?? '')
  ) {
    return { kind: 'unified-detail', orderId: segments[1]! }
  }
  if (segments.length === 2 && segments[0] === 'studio') {
    const orderNo = decodeStudioOrderNoSegment(segments[1] ?? '')
    if (orderNo) {
      return { kind: 'studio-detail', orderNo }
    }
    return { kind: 'invalid' }
  }
  if (segments.length === 1 && segments[0] === 'custom-orders') {
    return { kind: 'custom-list' }
  }
  if (
    segments.length === 2 &&
    segments[0] === 'custom-orders' &&
    PREVIEW_RESOURCE_ID_PATTERN.test(segments[1] ?? '')
  ) {
    return { kind: 'custom-detail', orderId: segments[1]! }
  }
  return { kind: 'invalid' }
}

export default async function PreviewOrdersViewPage({
  params,
}: {
  params: Promise<{ view: string; path?: string[] }>
}) {
  const { view, path } = await params
  const allowedParentOrigins = await resolveServerPreviewAllowedParentOrigins()

  if (!PREVIEW_TOKEN_PATTERN.test(view)) {
    return (
      <main
        data-testid="preview-session-expired"
        className="min-h-screen flex items-center justify-center bg-[#FFFFFF] px-4 py-12 text-[#0B0B0B]"
      >
        <div className="w-full max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-2">
          <p className="text-sm font-semibold text-[#0B0B0B]">
            Preview session expired — please reopen from Customers
          </p>
        </div>
      </main>
    )
  }

  if (path?.length === 1 && path[0] === 'products') {
    redirect(`/account/preview-orders/${view}/orders`)
  }

  return (
    <PreviewOrdersViewClient
      key={view}
      viewId={view}
      routeView={resolveRouteView(path)}
      allowedParentOrigins={allowedParentOrigins}
    />
  )
}
