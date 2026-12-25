'use client'

import dynamic from 'next/dynamic'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import {
  LiveChatTokenManager,
  parseProductContextFromSearchParams,
  type LiveChatProductContext,
} from '@/lib/live-chat'
import { AccountChatHistory } from './AccountChatHistory'
import { AccountShell, type AccountShellContext } from './AccountShell'

const OmniLiveChat = dynamic(
  () => import('@/components/live-chat/OmniLiveChat').then((mod) => mod.OmniLiveChat),
  { ssr: false }
)

function MessagesContentInner({ ctx }: { ctx: AccountShellContext }) {
  const searchParams = useSearchParams()
  const liveChat = useOptionalLiveChat()
  const [fallbackTokenManager] = useState(() => new LiveChatTokenManager())

  const queryProductContext = useMemo<LiveChatProductContext | null>(
    () => parseProductContextFromSearchParams(searchParams),
    [searchParams]
  )
  const [consumedProductContext, setConsumedProductContext] = useState(false)

  useEffect(() => {
    if (!liveChat) return
    if (liveChat.availability === 'idle' || liveChat.availability === 'guest') {
      void liveChat.refreshAvailability({ force: false })
    }
  }, [liveChat])

  const initialProductContext = consumedProductContext
    ? null
    : queryProductContext ?? liveChat?.pendingProductContext ?? null

  if (!liveChat || liveChat.availability === 'disabled' || liveChat.availability === 'unavailable') {
    return <AccountChatHistory ctx={ctx} />
  }

  if (liveChat.availability === 'idle' || liveChat.availability === 'loading') {
    return (
      <div
        data-testid="account-messages-loading"
        className="flex h-[min(60dvh,520px)] flex-col items-center justify-center gap-2.5 rounded-2xl border border-[#E5E2DC] bg-white text-[13px] text-[#6E6A63]"
      >
        <Loader2 className="h-5 w-5 animate-spin text-[#0B0B0B]" aria-hidden="true" />
        <span>Loading messages…</span>
      </div>
    )
  }

  if (liveChat.availability === 'guest') {
    return <AccountChatHistory ctx={ctx} />
  }

  return (
    <div data-testid="account-messages-root" className="min-w-0 md:space-y-4">
      <div className="hidden md:flex items-center justify-between gap-2">
        <h1 className="m-0 font-serif-luxury text-4xl font-semibold text-[#0B0B0B]">
          Messages
        </h1>
      </div>
      <OmniLiveChat
        variant="page"
        tokenManager={liveChat.tokenManager ?? fallbackTokenManager}
        enabled={liveChat.enabled}
        initialProductContext={initialProductContext}
        onProductContextConsumed={() => {
          setConsumedProductContext(true)
          liveChat.clearPendingProductContext()
        }}
        onUnreadCountChange={liveChat.setUnreadCount}
        onSessionInvalid={() => {
          liveChat.markSessionExpired()
          ctx.redirectToLogin('expired')
        }}
      />
    </div>
  )
}

export function AccountMessagesClient() {
  return (
    <AccountShell activeTab="chat-history" hideMobileChrome>
      {(ctx) => (
        <Suspense
          fallback={
            <div className="flex h-[min(60dvh,520px)] flex-col items-center justify-center gap-2.5 rounded-2xl border border-[#E5E2DC] bg-white text-[13px] text-[#6E6A63]">
              <Loader2 className="h-5 w-5 animate-spin text-[#0B0B0B]" aria-hidden="true" />
              <span>Loading messages…</span>
            </div>
          }
        >
          <MessagesContentInner ctx={ctx} />
        </Suspense>
      )}
    </AccountShell>
  )
}
