'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ChevronRight } from 'lucide-react'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { LiveChatMessageSkeleton } from '@/components/live-chat/LiveChatMessageSkeleton'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import {
  ChannelGlyph,
  getChannelDisplayLabel,
} from '@/components/storefront/ContactChannelMenuPanel'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  SITE_CONTACT_CONFIG,
  type ContactChannelDefinition,
} from '@/content/pages/contact-config'
import { getResolvedChannelDefinition } from '@/lib/contact-channels'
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

const PRE_SALES_GATE_CHANNELS = ['whatsapp', 'sms', 'phone', 'email'] as const

const FALLBACK_PRE_SALES_CHANNEL_MAP: Record<
  (typeof PRE_SALES_GATE_CHANNELS)[number],
  ContactChannelDefinition
> = {
  whatsapp: SITE_CONTACT_CONFIG.whatsapp,
  sms: SITE_CONTACT_CONFIG.imessageSms,
  phone: SITE_CONTACT_CONFIG.call,
  email: SITE_CONTACT_CONFIG.email,
}

function OrderSupportGateCard() {
  const contactChannels = useContactChannels()

  const channels = useMemo<ContactChannelDefinition[]>(() => {
    return PRE_SALES_GATE_CHANNELS.map((id) => {
      const resolved = getResolvedChannelDefinition(contactChannels, id)
      if (resolved) return resolved
      return FALLBACK_PRE_SALES_CHANNEL_MAP[id]
    })
  }, [contactChannels])

  return (
    <div
      data-testid="account-messages-order-gate"
      className="mx-auto w-full max-w-[760px] overflow-hidden rounded-[20px] border border-[#E5E2DC] bg-white text-[#0B0B0B]"
    >
      <div className="px-6 pt-7 pb-6 sm:px-9 sm:pt-9 sm:pb-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8C8881]">
            Order Support Chat
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E2DC] bg-[#FAF9F7] px-2.5 py-1 text-[11px] font-medium text-[#555555]">
            <span
              aria-hidden="true"
              className="h-[6px] w-[6px] rounded-full bg-[#22c55e]"
            />
            24/7 Pre-Sales Support
          </span>
        </div>

        <h1 className="mt-3 mb-0 font-serif-luxury text-[28px] sm:text-[34px] font-semibold leading-[1.16] tracking-[-0.015em] text-[#0B0B0B]">
          Order Support Chat Activates With Your Order
        </h1>

        <p className="mt-3 mb-0 max-w-[580px] text-[14px] leading-[1.65] text-[#555555]">
          Your private Order Support Chat unlocks automatically as soon as you place an order or pay a custom deposit — connecting you directly with your atelier specialist and full order history. Have a pre-order question or custom request? Reach our support team directly below.
        </p>
      </div>

      <div aria-hidden="true" className="mx-6 h-px bg-[#EFECE6] sm:mx-9" />

      <div className="px-6 py-6 sm:px-9 sm:py-7">
        <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8C8881]">
          Direct Pre-Sales Channels
        </p>

        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {channels.map((channel) => (
            <TrackedContactLink
              key={channel.id}
              href={channel.href}
              placement="account_messages_order_gate"
              channel={channel.id}
              pageType="account_messages"
              target={channel.external ? '_blank' : undefined}
              rel={channel.external ? 'noopener noreferrer' : undefined}
              data-testid={`messages-gate-channel-${channel.id}`}
              className="group flex items-center gap-3.5 rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3.5 text-left no-underline transition-colors hover:border-[#0B0B0B] hover:bg-[#FAF9F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
            >
              <span className="inline-flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                <ChannelGlyph id={channel.id} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14.5px] font-bold leading-[1.25] tracking-[-0.01em] text-[#0B0B0B]">
                  {getChannelDisplayLabel(channel)}
                </span>
                <span className="mt-0.5 block truncate text-[12.5px] font-normal leading-[1.35] text-[#555555] tabular-nums">
                  {channel.displayValue}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-[#8C8881] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#0B0B0B]"
                strokeWidth={2}
              />
            </TrackedContactLink>
          ))}
        </div>
      </div>

      <div aria-hidden="true" className="mx-6 h-px bg-[#EFECE6] sm:mx-9" />

      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#FAF9F7] px-6 py-4 sm:px-9">
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/shop"
            prefetch={false}
            data-testid="messages-gate-browse-cta"
            className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13px] font-semibold text-white no-underline transition-colors hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2"
          >
            Continue Browsing
          </Link>
          <Link
            href="/account"
            prefetch={false}
            data-testid="messages-gate-account-cta"
            className="inline-flex items-center justify-center rounded-full border border-[#D9D5CD] bg-white px-5 py-2.5 text-[13px] font-medium text-[#0B0B0B] no-underline transition-colors hover:border-[#0B0B0B] hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2"
          >
            Back to Account
          </Link>
        </div>
        <span className="text-[12px] text-[#6E6A63]">
          Instant activation upon order or deposit confirmation
        </span>
      </div>
    </div>
  )
}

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
  const orderRequiredGate =
    ctx.customer.live_chat_eligible === false ||
    liveChat?.availability === 'order_required'

  useEffect(() => {
    if (!liveChatFeatureEnabled || !liveChat || orderRequiredGate) return
    if (probedCustomerIdRef.current === ctx.customer.id) return
    if (liveChat.availability === 'idle') {
      probedCustomerIdRef.current = ctx.customer.id
      void liveChat.refreshAvailability({ force: false })
    } else if (liveChat.availability !== 'loading') {
      probedCustomerIdRef.current = ctx.customer.id
    }
  }, [ctx.customer.id, liveChat, liveChatFeatureEnabled, orderRequiredGate])

  const initialProductContext = consumedProductContext
    ? null
    : queryProductContext ?? liveChat?.pendingProductContext ?? null

  if (orderRequiredGate) {
    return <OrderSupportGateCard />
  }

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
