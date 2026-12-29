'use client'

import dynamic from 'next/dynamic'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { LiveChatMessageSkeleton } from '@/components/live-chat/LiveChatMessageSkeleton'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import {
  LiveChatTokenManager,
  isLiveChatFeatureEnabled,
  parseProductContextFromSearchParams,
  type LiveChatProductContext,
} from '@/lib/live-chat'
import { consumeChatFocus } from '@/lib/chat-notice'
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
  const probedCustomerIdRef = useRef<string | null>(null)

  const [focusMessageId, setFocusMessageId] = useState<string | null>(null)
  useEffect(() => {
    const id = consumeChatFocus()
    if (id) setFocusMessageId(id)
  }, [])

  const liveChatFeatureEnabled = isLiveChatFeatureEnabled()

  useEffect(() => {
    if (!liveChatFeatureEnabled || !liveChat) return
    if (probedCustomerIdRef.current === ctx.customer.id) return
    if (liveChat.availability === 'idle') {
      probedCustomerIdRef.current = ctx.customer.id
      void liveChat.refreshAvailability({ force: false })
    } else if (liveChat.availability !== 'loading') {
      probedCustomerIdRef.current = ctx.customer.id
    }
  }, [ctx.customer.id, liveChat, liveChatFeatureEnabled])

  const initialProductContext = consumedProductContext
    ? null
    : queryProductContext ?? liveChat?.pendingProductContext ?? null

  if (!liveChatFeatureEnabled || liveChat?.availability === 'disabled') {
    return <AccountChatHistory ctx={ctx} />
  }

  if (!liveChat || liveChat.availability === 'unavailable' ||
      liveChat.availability === 'forbidden' || liveChat.availability === 'guest') {
    const guest = liveChat?.availability === 'guest'
    const forbidden = liveChat?.availability === 'forbidden'
    return (
      <div className="flex min-h-[300px] items-center justify-center px-4">
        <div className="max-w-sm rounded-2xl border border-[#E5E2DC] bg-white p-6 text-center">
          <p role="status" className="m-0 text-sm text-[#383632]">
            {guest ? 'Sign in to continue your conversation.'
              : forbidden ? 'Chat is unavailable for this account. Please message us for help.'
              : 'We couldn’t open your messages. Please try again.'}
          </p>
          {!forbidden && (
            <button
              type="button"
              className="mt-4 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#222222]"
              onClick={() => {
                if (guest) ctx.redirectToLogin('expired')
                else if (liveChat) void liveChat.refreshAvailability({ force: true })
                else window.location.reload()
              }}
            >
              {guest ? 'Sign in' : 'Try again'}
            </button>
          )}
        </div>
      </div>
    )
  }

  if (liveChat.availability === 'idle' || liveChat.availability === 'loading') {
    return (
      <div
        data-testid="account-messages-loading"
        className="flex h-[max(340px,calc(100dvh-var(--d4u-header-height,57px)-82px-env(safe-area-inset-bottom,0px)))] md:h-[min(74dvh,720px)] flex-col overflow-hidden bg-white px-4 py-4 md:rounded-[18px] md:border md:border-[#dfd9cf]"
      >
        <LiveChatMessageSkeleton variant="initial" />
      </div>
    )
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
        focusMessageId={focusMessageId}
        tokenManager={liveChat.tokenManager ?? fallbackTokenManager}
        enabled={liveChat.enabled}
        customerDisplayName={[ctx.customer.first_name, ctx.customer.last_name]
          .filter(Boolean)
          .join(' ')}
        customerEmail={ctx.customer.email}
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
            <div className="flex h-[max(340px,calc(100dvh-var(--d4u-header-height,57px)-82px-env(safe-area-inset-bottom,0px)))] md:h-[min(74dvh,720px)] flex-col overflow-hidden bg-white px-4 py-4 md:rounded-[18px] md:border md:border-[#dfd9cf]">
              <LiveChatMessageSkeleton variant="initial" />
            </div>
          }
        >
          <MessagesContentInner ctx={ctx} />
        </Suspense>
      )}
    </AccountShell>
  )
}
