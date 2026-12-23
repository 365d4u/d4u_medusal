'use client'

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  type CSSProperties,
  type MouseEventHandler,
  type Ref,
} from 'react'
import Link from 'next/link'
import { ChevronRight, Mail, MessageSquare } from 'lucide-react'
import {
  useCrispUiState,
  useIsCrispEnabled,
} from '@/components/chat/CrispChatProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  PROTECTED_CONTACT_CONFIG,
  type ContactChannelDefinition,
} from '@/content/pages/contact-config'
import {
  getResolvedChannelDefinition,
  type ContactChannelId,
} from '@/lib/contact-channels'
import { openCrispChat } from '@/lib/crisp'
import { trackContact } from '@/lib/tracking'

export function ChatBubbleDotsGlyph({
  className,
  viewBox = '0 0 24 24',
  testId,
}: {
  className: string
  viewBox?: string
  testId?: string
}) {
  return (
    <svg
      viewBox={viewBox}
      fill="none"
      aria-hidden="true"
      data-testid={testId}
      className={className}
    >
      <path
        d="M12 3.25C6.89 3.25 2.75 6.83 2.75 11.25c0 2.02.87 3.86 2.31 5.27-.19 1.44-.83 2.66-1.57 3.55-.16.19-.01.48.24.44 1.68-.26 3.31-.88 4.46-1.76 1.18.35 2.47.55 3.81.55 5.11 0 9.25-3.58 9.25-8.05S17.11 3.25 12 3.25Z"
        fill="#FFFFFF"
      />
      <circle cx="8.4" cy="11.35" r="1.2" fill="#111111" />
      <circle cx="12" cy="11.35" r="1.2" fill="#111111" />
      <circle cx="15.6" cy="11.35" r="1.2" fill="#111111" />
    </svg>
  )
}

export function ChannelGlyph({ id }: { id: ContactChannelDefinition['id'] }) {
  if (id === 'sms') {
    return <ChatBubbleDotsGlyph className="h-[21px] w-[21px]" />
  }

  if (id === 'whatsapp') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="h-[22px] w-[22px]"
      >
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M12.04 2.75c-5.08 0-9.21 4.12-9.21 9.2 0 1.62.42 3.2 1.23 4.59L2.75 21.25l4.84-1.27a9.2 9.2 0 0 0 4.45 1.13h.01c5.08 0 9.21-4.12 9.21-9.2 0-2.46-.96-4.77-2.7-6.51a9.16 9.16 0 0 0-6.52-2.65Zm0 16.8h-.01a7.6 7.6 0 0 1-3.88-1.06l-.28-.16-2.87.75.77-2.8-.18-.29a7.61 7.61 0 0 1-1.17-4.04c0-4.21 3.43-7.64 7.64-7.64 2.04 0 3.96.8 5.4 2.24a7.59 7.59 0 0 1 2.23 5.4c0 4.22-3.43 7.6-7.65 7.6Z"
          fill="#FFFFFF"
        />
        <path
          d="M16.24 13.84c-.23-.12-1.36-.67-1.57-.75-.21-.08-.36-.12-.52.12-.15.23-.59.75-.73.9-.13.15-.27.17-.5.06-.23-.12-.97-.36-1.85-1.14-.68-.61-1.14-1.36-1.28-1.59-.13-.23-.01-.35.1-.47.1-.1.23-.27.35-.4.11-.14.15-.23.23-.39.08-.15.04-.29-.02-.4-.06-.12-.52-1.25-.71-1.71-.19-.45-.38-.39-.52-.4h-.44c-.15 0-.4.06-.61.29-.21.23-.8.78-.8 1.9s.82 2.21.93 2.36c.12.15 1.61 2.46 3.9 3.45.55.24.97.38 1.3.48.55.17 1.05.15 1.44.09.44-.07 1.36-.56 1.55-1.1.19-.54.19-1 .13-1.1-.06-.1-.21-.15-.44-.27Z"
          fill="#FFFFFF"
        />
      </svg>
    )
  }

  if (id === 'email') {
    return (
      <Mail
        aria-hidden="true"
        className="h-[19px] w-[19px] text-white"
        strokeWidth={2}
      />
    )
  }

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="h-[19px] w-[19px]"
    >
      <path
        d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

export function getChannelDisplayLabel(channel: ContactChannelDefinition): string {
  if (channel.id === 'phone' && channel.label === 'Call Us') {
    return 'Call us'
  }
  return channel.label
}

function formatFallbackMethodNames(names: string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]!
  if (names.length === 2) return `${names[0]} or ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`
}

type QuickPanelEntry =
  | { kind: 'live_chat'; id: 'live_chat' }
  | {
      kind: 'direct'
      id: 'sms' | 'whatsapp' | 'phone' | 'email'
      channel: ContactChannelDefinition
    }

export interface ContactChannelMenuPanelProps {
  id: string
  panelRef?: Ref<HTMLDivElement>
  bodyRef?: Ref<HTMLDivElement>
  heading?: string
  trackingPlacement: string
  productHandle?: string
  pageType: string
  productId?: string
  testIdPrefix?: string
  placement?: 'top' | 'bottom'
  tabIndex?: number
  style?: CSSProperties
  className?: string
  onChannelSelect?: (channel: ContactChannelDefinition) => void
  onMoreOptionsClick?: () => void
  onNavigateLinkClick?: () => void
  onClickCapture?: MouseEventHandler<HTMLDivElement>
}

/**
 * Shared monochrome + warm-stone direct contact channel menu panel.
 * Reused identically by:
 * - Global bottom-right `FloatingContactWidget`
 * - Custom PDP primary `Request a Custom Quote` / `Get Price` anchored menu
 * - Custom PDP sticky action bar `Request a Custom Quote` / `Get Price` anchored menu
 * - Custom PDP How to Start `Ask a Concierge` anchored menu
 *
 * Strictly solid surfaces (#FFFFFF / #111111 / #555555 / #E5E2DC / #EFECE6 / #F7F6F3),
 * zero glassmorphism, backed live by `ContactChannelsProvider` in `surfaces.quick` order.
 */
export function ContactChannelMenuPanel({
  id,
  panelRef,
  bodyRef,
  heading = 'How would you like to reach us?',
  trackingPlacement,
  productHandle,
  pageType,
  productId,
  testIdPrefix = 'floating-contact',
  placement,
  tabIndex,
  style,
  className = '',
  onChannelSelect,
  onMoreOptionsClick,
  onNavigateLinkClick,
  onClickCapture,
}: ContactChannelMenuPanelProps) {
  const titleId = useId()
  const optInUrl = PROTECTED_CONTACT_CONFIG.smsConsent.href || '/sms-consent'
  const showLiveChat = useIsCrispEnabled()
  const { unreadCount, loadFailed, canRetryLoad } = useCrispUiState()
  const contactChannels = useContactChannels()
  const localPanelRef = useRef<HTMLDivElement | null>(null)
  const initialFocusAppliedRef = useRef(false)

  const quickEntries = useMemo<QuickPanelEntry[]>(() => {
    const out: QuickPanelEntry[] = []
    for (const rawId of contactChannels.surfaces.quick) {
      const channelId = rawId as ContactChannelId
      if (channelId === 'live_chat') {
        if (showLiveChat) {
          out.push({ kind: 'live_chat', id: 'live_chat' })
        }
        continue
      }
      if (
        channelId === 'sms' ||
        channelId === 'whatsapp' ||
        channelId === 'phone' ||
        channelId === 'email'
      ) {
        const def = getResolvedChannelDefinition(contactChannels, channelId)
        if (def) {
          out.push({ kind: 'direct', id: channelId, channel: def })
        }
      }
    }
    return out
  }, [contactChannels, showLiveChat])

  const liveChatFallbackList = useMemo(() => {
    const names: string[] = []
    for (const entry of quickEntries) {
      if (entry.kind !== 'direct') continue
      if (entry.id === 'sms') names.push('SMS')
      else if (entry.id === 'whatsapp') names.push('WhatsApp')
      else if (entry.id === 'phone') names.push('phone')
      else if (entry.id === 'email') names.push('email')
    }
    return formatFallbackMethodNames(names)
  }, [quickEntries])

  const setMergedPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      localPanelRef.current = node
      if (typeof panelRef === 'function') {
        panelRef(node)
      } else if (panelRef && 'current' in panelRef) {
        ;(panelRef as { current: HTMLDivElement | null }).current = node
      }
    },
    [panelRef]
  )

  // Focus the first enabled quick action once on open, respecting user interaction
  // so subsequent background refreshes never steal focus.
  useEffect(() => {
    if (initialFocusAppliedRef.current) return
    let userInteracted = false
    let raf1: number | null = null
    let raf2: number | null = null

    const markInteracted = () => {
      userInteracted = true
    }

    const focusFirstEnabled = () => {
      if (userInteracted) return
      const panel = localPanelRef.current
      if (!panel) return
      const firstAction = panel.querySelector<HTMLElement>(
        '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
      )
      if (!firstAction || !firstAction.isConnected || firstAction.tabIndex < 0) return
      if ('disabled' in firstAction && (firstAction as HTMLButtonElement).disabled) {
        return
      }
      firstAction.focus({ preventScroll: true })
      initialFocusAppliedRef.current = true
    }

    window.addEventListener('keydown', markInteracted, true)
    window.addEventListener('pointerdown', markInteracted, true)

    raf1 = window.requestAnimationFrame(() => {
      focusFirstEnabled()
      raf2 = window.requestAnimationFrame(() => {
        const panel = localPanelRef.current
        const active = document.activeElement
        if (
          !userInteracted &&
          (!active || active === document.body || (panel && panel.contains(active)))
        ) {
          const firstAction = panel?.querySelector<HTMLElement>(
            '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
          )
          if (firstAction && active !== firstAction) {
            firstAction.focus({ preventScroll: true })
          }
          initialFocusAppliedRef.current = true
        }
      })
    })

    return () => {
      if (raf1 !== null) window.cancelAnimationFrame(raf1)
      if (raf2 !== null) window.cancelAnimationFrame(raf2)
      window.removeEventListener('keydown', markInteracted, true)
      window.removeEventListener('pointerdown', markInteracted, true)
    }
  }, [quickEntries.length, showLiveChat])

  return (
    <div
      ref={setMergedPanelRef}
      id={id}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-contact-placement={trackingPlacement}
      data-contact-channel-menu="true"
      data-contact-channel-placement={placement}
      data-testid={`${testIdPrefix}-panel`}
      onClickCapture={onClickCapture}
      style={style}
      className={`flex flex-col overflow-hidden rounded-[20px] border border-[#E5E2DC] bg-white text-[#111111] shadow-[0_12px_36px_rgba(0,0,0,0.10)] ${className}`}
    >
      {/* Minimal Bold Header (pinned visible even on short landscape viewports) */}
      <div className="shrink-0 bg-white px-5 pt-5 pb-2">
        <h2
          id={titleId}
          className="m-0 text-[16px] font-bold leading-[1.3] tracking-[-0.015em] text-[#111111]"
        >
          {heading}
        </h2>
      </div>

      {/* Scrollable Body (Ordered Enabled Channels + More Contact Options + Minimal Opt-in Link) */}
      <div
        ref={bodyRef}
        data-testid={`${testIdPrefix}-body`}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white"
      >
        {quickEntries.length > 0 ? (
          <div className="flex flex-col">
            {quickEntries.map((entry, index) => {
              if (entry.kind === 'live_chat') {
                return (
                  <div key="live_chat">
                    {index > 0 ? (
                      <div aria-hidden="true" className="mx-5 h-px bg-[#EFECE6]" />
                    ) : null}
                    <button
                      type="button"
                      tabIndex={tabIndex}
                      onClick={() => {
                        const opened = openCrispChat()
                        if (opened) {
                          trackContact({
                            placement: trackingPlacement,
                            productHandle,
                            channel: 'live_chat',
                            productId,
                            pageType,
                          })
                          onNavigateLinkClick?.()
                        }
                      }}
                      data-contact-channel-action="true"
                      data-contact-channel-id="live_chat"
                      data-testid={`${testIdPrefix}-channel-live-chat`}
                      className="group flex w-full items-center gap-3.5 bg-white px-5 py-3.5 text-left transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111] cursor-pointer"
                    >
                      <span className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white">
                        <MessageSquare
                          aria-hidden="true"
                          className="h-[20px] w-[20px]"
                          strokeWidth={1.9}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="block text-[15px] font-bold leading-[1.25] tracking-[-0.01em] text-[#111111]">
                            Live Chat
                          </span>
                          {unreadCount > 0 ? (
                            <span
                              data-testid={`${testIdPrefix}-live-chat-unread`}
                              aria-label={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
                              className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#111111] px-1.5 text-[10.5px] font-semibold leading-none text-white tabular-nums"
                            >
                              {unreadCount > 9 ? '9+' : unreadCount}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 block truncate text-[13px] font-normal leading-[1.35] text-[#555555]">
                          Instant concierge reply
                        </span>
                      </span>
                      <ChevronRight
                        aria-hidden="true"
                        className="h-[17px] w-[17px] shrink-0 text-[#111111] transition-transform duration-150 group-hover:translate-x-0.5"
                        strokeWidth={2}
                      />
                    </button>
                    {loadFailed ? (
                      <p
                        role="status"
                        data-testid={`${testIdPrefix}-live-chat-fallback`}
                        className="m-0 mx-5 mb-2.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[12px] leading-[1.45] text-[#555555]"
                      >
                        {liveChatFallbackList
                          ? canRetryLoad
                            ? `Unable to connect. Tap Live Chat to retry, or reach us via ${liveChatFallbackList} below.`
                            : `Live chat is unavailable right now. Please reach us via ${liveChatFallbackList} below.`
                          : canRetryLoad
                            ? 'Unable to connect. Tap Live Chat to retry, or visit our Contact page below.'
                            : 'Live chat is unavailable right now. Please visit our Contact page below.'}
                      </p>
                    ) : null}
                  </div>
                )
              }

              const resolvedChannel = entry.channel
              return (
                <div key={resolvedChannel.id}>
                  {index > 0 ? (
                    <div aria-hidden="true" className="mx-5 h-px bg-[#EFECE6]" />
                  ) : null}
                  <TrackedContactLink
                    href={resolvedChannel.href}
                    placement={trackingPlacement}
                    productHandle={productHandle}
                    channel={resolvedChannel.id}
                    productId={productId}
                    pageType={pageType}
                    target={resolvedChannel.external ? '_blank' : undefined}
                    rel={resolvedChannel.external ? 'noopener noreferrer' : undefined}
                    tabIndex={tabIndex}
                    onClick={() => onChannelSelect?.(resolvedChannel)}
                    data-contact-channel-action="true"
                    data-contact-channel-id={resolvedChannel.id}
                    data-testid={`${testIdPrefix}-channel-${resolvedChannel.id}`}
                    className="group flex items-center gap-3.5 bg-white px-5 py-3.5 text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
                  >
                    <span className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white">
                      <ChannelGlyph id={resolvedChannel.id} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-bold leading-[1.25] tracking-[-0.01em] text-[#111111]">
                        {getChannelDisplayLabel(resolvedChannel)}
                      </span>
                      <span className="mt-0.5 block truncate text-[13px] font-normal leading-[1.35] text-[#555555] tabular-nums">
                        {resolvedChannel.displayValue}
                      </span>
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="h-[17px] w-[17px] shrink-0 text-[#111111] transition-transform duration-150 group-hover:translate-x-0.5"
                      strokeWidth={2}
                    />
                  </TrackedContactLink>
                </div>
              )
            })}
          </div>
        ) : (
          <div
            data-testid={`${testIdPrefix}-empty-fallback`}
            className="px-5 py-3.5 text-[13px] leading-[1.5] text-[#555555]"
          >
            Direct quick options are currently unavailable. Visit our Contact page to reach our concierge.
          </div>
        )}

        {/* Secondary Navigation Row to /contact (serves as primary fallback CTA if quick list empties) */}
        <div aria-hidden="true" className="mx-5 border-t border-[#EFECE6]" />
        <Link
          href="/contact"
          prefetch={false}
          tabIndex={tabIndex}
          onClick={() => {
            if (quickEntries.length > 0) onMoreOptionsClick?.()
            onNavigateLinkClick?.()
          }}
          data-contact-channel-more-options="true"
          data-testid={`${testIdPrefix}-more-options`}
          className={`group flex items-center justify-between gap-3 bg-white px-5 ${
            quickEntries.length === 0 ? 'py-3.5 font-semibold text-[#111111]' : 'py-2.5 font-medium text-[#555555]'
          } text-left text-[13.5px] leading-[1.35] no-underline transition-colors hover:bg-[#F7F6F3] hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]`}
        >
          <span>{quickEntries.length === 0 ? 'Visit Contact Page' : 'More contact options'}</span>
          <span
            aria-hidden="true"
            className="shrink-0 text-[14px] leading-none text-[#555555] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#111111]"
          >
            →
          </span>
        </Link>

        {/* Minimal Centered SMS Opt-in Link */}
        <div className="bg-white px-5 pt-1.5 pb-3.5 text-center">
          <Link
            href={optInUrl}
            prefetch={false}
            tabIndex={tabIndex}
            onClick={() => onNavigateLinkClick?.()}
            data-contact-channel-sms-consent="true"
            data-testid={`${testIdPrefix}-sms-consent`}
            className="inline-block rounded-sm text-[11.5px] font-normal leading-none text-[#8C8881] no-underline transition-colors hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
          >
            SMS Opt-in &amp; Consent
          </Link>
        </div>
      </div>
    </div>
  )
}
