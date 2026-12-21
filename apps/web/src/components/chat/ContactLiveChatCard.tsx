'use client'

import { ArrowUpRight, MessagesSquare } from 'lucide-react'
import {
  useCrispUiState,
  useIsCrispEnabled,
} from '@/components/chat/CrispChatProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { openCrispChat } from '@/lib/crisp'
import { trackContact } from '@/lib/tracking'

function formatAvailableFallbackChannels(names: string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]!
  if (names.length === 2) return `${names[0]} or ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`
}

/**
 * Renders a monochrome "Start Live Chat" channel card inside `/contact` when
 * Crisp Live Chat is enabled. Returns `null` when unconfigured or disabled so
 * the static `/contact` channel grid remains untouched.
 */
export function ContactLiveChatCard() {
  const isEnabled = useIsCrispEnabled()
  const { unreadCount, loadFailed, canRetryLoad } = useCrispUiState()
  const channels = useContactChannels()

  if (!isEnabled) {
    return null
  }

  const alternativeNames: string[] = []
  for (const id of channels.surfaces.contact) {
    if (id === 'sms' && channels.sms) alternativeNames.push('SMS')
    else if (id === 'whatsapp' && channels.whatsapp) alternativeNames.push('WhatsApp')
    else if (id === 'phone' && channels.phone) alternativeNames.push('phone')
    else if (id === 'email' && channels.email) alternativeNames.push('email')
  }
  const fallbackList = formatAvailableFallbackChannels(alternativeNames)

  return (
    <button
      type="button"
      data-testid="contact-live-chat-card"
      onClick={() => {
        const opened = openCrispChat()
        if (opened) {
          trackContact({
            placement: 'contact_page',
            channel: 'live_chat',
            pageType: 'contact',
          })
        }
      }}
      className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 text-left hover:border-[#0B0B0B] hover:shadow-[0_6px_24px_rgba(0,0,0,0.05)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2 transition-all cursor-pointer"
    >
      <div className="flex w-full items-center justify-between gap-3">
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
          <MessagesSquare aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
        </span>
        <span className="inline-flex items-center gap-2">
          {unreadCount > 0 ? (
            <span
              data-testid="contact-live-chat-unread"
              className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#0B0B0B] px-1.5 text-[11px] font-semibold leading-none text-white tabular-nums"
            >
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          ) : null}
          <ArrowUpRight
            aria-hidden="true"
            className="h-4 w-4 text-[#737373] group-hover:text-[#0B0B0B] transition-colors"
          />
        </span>
      </div>
      <p className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
        Live Chat
      </p>
      <p className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B] break-words">
        Start Live Chat
      </p>
      <p className="mt-2.5 mb-0 text-[14px] leading-[1.6] text-[#595959]">
        Chat directly with our concierge for instant answers on custom quotes, sizing, and order updates.
      </p>
      {loadFailed ? (
        <p
          role="status"
          data-testid="contact-live-chat-fallback"
          className="mt-3 mb-0 w-full rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[12.5px] leading-[1.45] text-[#555555]"
        >
          {fallbackList
            ? canRetryLoad
              ? `Unable to connect right now. Tap to retry, or reach us via ${fallbackList}.`
              : `Live chat is unavailable right now. Please reach us via ${fallbackList}.`
            : canRetryLoad
              ? 'Unable to connect right now. Tap to retry.'
              : 'Live chat is unavailable right now.'}
        </p>
      ) : null}
    </button>
  )
}
