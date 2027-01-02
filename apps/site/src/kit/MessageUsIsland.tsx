import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Mail } from 'lucide-react'
import {
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  contactWhatsAppUrl,
  formatContactPhoneDisplay,
  normalizeContactPhone,
  type ContactChannelsPublicSettings,
} from './contracts/contact-channels'
import {
  cleanLpContactUrlTrigger,
  shouldAutoOpenLpMessageUs,
} from './contact-url-trigger'
import {
  SMS_PIN_COOKIE,
  WA_PIN_COOKIE,
  pickPoolNumber,
  useLpContactChannels,
} from './contact-channels'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
  type FloatingContactOpenDetail,
  type FloatingContactProductContext,
} from './floating-contact-bus'
import { isAppleIMessageDevice } from './imessage-device'
import { useStorefrontClientSession } from './storefront-session'

export interface MessageUsIslandProps {
  slug?: string
  disableTracking?: boolean
  hasMobileTabBar?: boolean
}

export interface ResolvedChannelItem {
  id: 'sms' | 'whatsapp' | 'phone' | 'email'
  label: string
  displayValue: string
  href: string
  external: boolean
  trackId: string
}

const noopSubscribe = () => () => {}

function getClientIMessageSupport(): boolean {
  return isAppleIMessageDevice()
}

function getServerIMessageSupport(): boolean {
  return true
}

export function resolveSiteContactChannelItems(
  settings: ContactChannelsPublicSettings,
  supportsIMessage = true,
): ResolvedChannelItem[] {
  const quickOrder = settings.surfaces.quick?.length
    ? settings.surfaces.quick
    : DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.quick
  const items: ResolvedChannelItem[] = []

  for (const id of quickOrder) {
    if (id === 'sms' && supportsIMessage && settings.channels.sms) {
      const picked = pickPoolNumber(settings.channels.sms.numbers, SMS_PIN_COOKIE)
      const phone = picked ? normalizeContactPhone(picked.phone) : null
      if (picked && phone) {
        const rawSmsLabel = settings.channels.sms.public_label || 'iMessage'
        items.push({
          id: 'sms',
          label: /^imessage\s*\/\s*sms$/i.test(rawSmsLabel.trim()) ? 'iMessage' : rawSmsLabel,
          displayValue: picked.display || formatContactPhoneDisplay(phone),
          href: `imessage:${phone}`,
          external: false,
          trackId: 'sms_cta',
        })
      }
    } else if (id === 'whatsapp' && settings.channels.whatsapp) {
      const picked = pickPoolNumber(settings.channels.whatsapp.numbers, WA_PIN_COOKIE)
      const phone = picked ? normalizeContactPhone(picked.phone) : null
      if (picked && phone) {
        let href = `https://wa.me/${phone.slice(1)}`
        try {
          href = contactWhatsAppUrl(phone, settings.channels.whatsapp.greeting || '')
        } catch {
          // Keep clean fallback wa.me URL
        }
        items.push({
          id: 'whatsapp',
          label: settings.channels.whatsapp.public_label || 'WhatsApp',
          displayValue: picked.display || formatContactPhoneDisplay(phone),
          href,
          external: true,
          trackId: 'whatsapp_cta',
        })
      }
    } else if (id === 'phone' && settings.channels.phone) {
      const phone = normalizeContactPhone(settings.channels.phone.phone)
      if (phone) {
        const rawLabel = settings.channels.phone.public_label || 'Call us'
        items.push({
          id: 'phone',
          label: rawLabel === 'Call Us' ? 'Call us' : rawLabel,
          displayValue: settings.channels.phone.display || formatContactPhoneDisplay(phone),
          href: `tel:${phone}`,
          external: false,
          trackId: 'lp_phone_cta',
        })
      }
    } else if (id === 'email' && settings.channels.email?.address) {
      const rawEmailLabel = settings.channels.email.public_label || 'Email'
      items.push({
        id: 'email',
        label: rawEmailLabel === 'Email Support' ? 'Email' : rawEmailLabel,
        displayValue: settings.channels.email.address,
        href: `mailto:${settings.channels.email.address}`,
        external: false,
        trackId: 'lp_email_cta',
      })
    }
  }

  return items
}

export function MessageBubbleIcon({
  className = 'h-[19px] w-[19px]',
  strokeWidth = 1.55,
}: {
  className?: string
  strokeWidth?: number
}) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M16.5 9.65a6.35 6.35 0 0 1-9.3 5.62L3.5 16.25l1.05-3.42a6.35 6.35 0 1 1 11.95-3.18Z" />
    </svg>
  )
}

export function ChannelGlyph({ id }: { id: ResolvedChannelItem['id'] }) {
  if (id === 'sms') {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-[21px] w-[21px]">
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

  if (id === 'whatsapp') {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-[22px] w-[22px]">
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
    return <Mail aria-hidden="true" className="h-[19px] w-[19px] text-white" strokeWidth={2} />
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-[19px] w-[19px]">
      <path
        d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

function SupportOnlineDot() {
  return (
    <span
      aria-hidden="true"
      className="relative inline-flex h-[8px] w-[8px] lg:h-[9px] lg:w-[9px] shrink-0 items-center justify-center"
    >
      <span className="d4u-support-dot-halo pointer-events-none absolute inset-[-3px] lg:inset-[-3.5px] rounded-full bg-[#22c55e]/55 motion-reduce:hidden" />
      <span className="relative h-[8px] w-[8px] lg:h-[9px] lg:w-[9px] rounded-full bg-[#22c55e] shadow-[0_0_10px_rgba(34,197,94,0.9),0_0_3px_rgba(134,239,172,0.85)]" />
    </span>
  )
}

function buildChannelHrefWithProductContext(
  ch: ResolvedChannelItem,
  productContext?: FloatingContactProductContext | null,
): string {
  if (!productContext) return ch.href
  const summaryParts = [
    `Hi 365D4U, I would like a custom quote for: ${productContext.title}`,
    productContext.sku ? `(SKU: ${productContext.sku})` : null,
    productContext.url ? `- ${productContext.url}` : null,
  ].filter(Boolean)
  const inquiryText = summaryParts.join(' ')
  if (ch.id === 'whatsapp') {
    try {
      const parsed = new URL(ch.href)
      parsed.searchParams.set('text', inquiryText)
      return parsed.toString()
    } catch {
      return ch.href
    }
  }
  if (ch.id === 'email') {
    const base = ch.href.split('?')[0] || ch.href
    const subject = encodeURIComponent(`Custom Quote Inquiry: ${productContext.title}`)
    const body = encodeURIComponent(inquiryText)
    return `${base}?subject=${subject}&body=${body}`
  }
  return ch.href
}

export function ContactChannelMenuContent({
  channels,
  chatAccess,
  titleId,
  onSelectChannel,
  productContext = null,
}: {
  channels: readonly ResolvedChannelItem[]
  chatAccess: 'guest' | 'eligible' | 'order_required'
  titleId: string
  onSelectChannel: () => void
  productContext?: FloatingContactProductContext | null
}) {
  return (
    <>
      <div className="shrink-0 bg-white px-5 pt-4 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#555555]">
            Message Us
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#DCFCE7] bg-[#F0FDF4] px-2.5 py-0.5 text-[11px] font-semibold leading-none text-[#15803D]">
            <span
              aria-hidden="true"
              className="relative inline-flex h-[7px] w-[7px] shrink-0 items-center justify-center"
            >
              <span className="d4u-support-dot-halo pointer-events-none absolute inset-[-2px] rounded-full bg-[#22c55e]/50 motion-reduce:hidden" />
              <span className="relative h-[7px] w-[7px] rounded-full bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.8)]" />
            </span>
            <span>24/7 Support</span>
          </span>
        </div>
        <h2
          id={titleId}
          className="m-0 mt-1.5 text-[16px] font-bold leading-[1.3] tracking-[-0.015em] text-[#111111]"
        >
          How would you like to reach us?
        </h2>
        {productContext ? (
          <div
            data-testid="message-us-product-context"
            className="mt-2.5 rounded-xl border border-[#E7E2DA] bg-[#F7F6F3] px-3 py-2 text-[12px] leading-snug text-[#404040]"
          >
            <span className="block text-[10px] font-semibold uppercase tracking-[0.1em] text-[#737373]">
              Inquiry Piece
            </span>
            <span className="block font-semibold text-[#0B0B0B] truncate">
              {productContext.title}
            </span>
            {productContext.sku ? (
              <span className="block text-[11px] text-[#666666] tabular-nums">
                SKU: {productContext.sku}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white">
        <div className="flex flex-col">
          {channels.map((ch, idx) => (
            <div key={ch.id}>
              {idx > 0 ? <div aria-hidden="true" className="mx-5 h-px bg-[#EFECE6]" /> : null}
              <a
                href={buildChannelHrefWithProductContext(ch, productContext)}
                target={ch.external ? '_blank' : undefined}
                rel={ch.external ? 'noopener noreferrer' : undefined}
                onClick={onSelectChannel}
                data-d4u-cta={`message_us_${ch.id}`}
                data-d4u-event="contact"
                data-d4u-placement={productContext ? 'pdp_custom_cta' : 'floating_contact_widget'}
                data-d4u-channel={ch.id}
                data-d4u-product-handle={productContext?.handle || undefined}
                data-track-id={ch.trackId}
                data-testid={`message-us-channel-${ch.id}`}
                className="group flex items-center gap-3.5 bg-white px-5 py-3.5 text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
              >
                <span className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white">
                  <ChannelGlyph id={ch.id} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold leading-[1.25] tracking-[-0.01em] text-[#111111]">
                    {ch.label}
                  </span>
                  <span className="mt-0.5 block truncate text-[13px] font-normal leading-[1.35] text-[#555555] tabular-nums">
                    {ch.displayValue}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="h-[17px] w-[17px] shrink-0 text-[#111111] transition-transform duration-150 group-hover:translate-x-0.5"
                  strokeWidth={2}
                />
              </a>
            </div>
          ))}
        </div>

        {/* Order Support Chat (Eligibility-Gated) */}
        {chatAccess === 'eligible' ? (
          <div>
            <div aria-hidden="true" className="mx-5 h-px bg-[#EFECE6]" />
            <a
              href="/account/messages"
              onClick={onSelectChannel}
              data-d4u-cta="message_us_live_chat"
              data-d4u-event="contact"
              data-d4u-placement="floating_contact_widget"
              data-d4u-channel="live_chat"
              data-track-id="live_chat_cta"
              data-testid="message-us-channel-live-chat"
              className="group flex w-full items-center gap-3.5 bg-white px-5 py-3.5 text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
            >
              <span className="relative inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white">
                <MessageBubbleIcon className="h-[22px] w-[22px]" strokeWidth={1.65} />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-[10px] w-[10px] items-center justify-center rounded-full border-[2px] border-white bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.85)]"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-bold leading-[1.25] tracking-[-0.01em] text-[#111111]">
                  Order Support Chat
                </span>
                <span className="mt-0.5 block text-[12.5px] font-normal leading-[1.35] text-[#555555]">
                  24/7 Concierge · View History
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="h-[17px] w-[17px] shrink-0 text-[#111111] transition-transform duration-150 group-hover:translate-x-0.5"
                strokeWidth={2}
              />
            </a>
          </div>
        ) : chatAccess === 'order_required' ? (
          <div>
            <div aria-hidden="true" className="mx-5 h-px bg-[#EFECE6]" />
            <a
              href="/account/orders"
              onClick={onSelectChannel}
              data-testid="message-us-order-required"
              className="group flex w-full items-center gap-3.5 bg-white px-5 py-3.5 text-left no-underline transition-colors hover:bg-[#F7F6F3]"
            >
              <span className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#F7F6F3] border border-[#E7E2DA] text-[#555555]">
                <MessageBubbleIcon className="h-[20px] w-[20px]" strokeWidth={1.65} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold leading-[1.25] text-[#111111]">
                  Order Support Chat
                </span>
                <span className="mt-0.5 block text-[12px] leading-[1.35] text-[#666666]">
                  Available for active orders · View Orders
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="h-[16px] w-[16px] shrink-0 text-[#737373]"
                strokeWidth={2}
              />
            </a>
          </div>
        ) : null}

        {/* More contact options */}
        <div aria-hidden="true" className="mx-5 border-t border-[#EFECE6]" />
        <a
          href="/contact"
          onClick={onSelectChannel}
          data-d4u-cta="message_us_more_options"
          data-d4u-event="open_contact_widget"
          data-d4u-action="more_options"
          data-d4u-placement="floating_contact_widget"
          data-track-id="lp_more_contact_cta"
          data-testid="message-us-more-options"
          className="group flex items-center justify-between gap-3 bg-white px-5 py-2.5 text-left text-[13.5px] font-medium leading-[1.35] text-[#555555] no-underline transition-colors hover:bg-[#F7F6F3] hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
        >
          <span>More contact options</span>
          <span
            aria-hidden="true"
            className="shrink-0 text-[14px] leading-none text-[#555555] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#111111]"
          >
            →
          </span>
        </a>

        {/* Guest Order Support Chat Sign-in CTA */}
        {chatAccess === 'guest' ? (
          <div className="mx-5 mt-1 border-t border-[#EFECE6] pt-3 pb-2">
            <a
              href="/account/login?next=%2Faccount%2Fmessages"
              onClick={onSelectChannel}
              data-track-id="live_chat_cta"
              data-testid="message-us-signin-live-chat"
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#0B0B0B] bg-[#0B0B0B] px-3.5 py-2.5 text-left text-[12px] font-semibold text-white no-underline transition-colors hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <MessageBubbleIcon className="h-4 w-4 shrink-0 text-[#22c55e]" strokeWidth={1.7} />
                <span className="leading-snug">Sign in to Order Support Chat</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-white/80" aria-hidden="true" />
            </a>
          </div>
        ) : null}

        {/* Minimal SMS Opt-in link */}
        <div className="bg-white px-5 pt-1.5 pb-3.5 text-center">
          <a
            href="/sms-consent"
            onClick={onSelectChannel}
            data-track-id="lp_sms_consent"
            className="inline-block rounded-sm text-[11.5px] font-normal leading-none text-[#8C8881] no-underline transition-colors hover:text-[#111111]"
          >
            SMS Opt-in &amp; Consent
          </a>
        </div>
      </div>
    </>
  )
}

export default function MessageUsIsland({
  slug = 'home',
  disableTracking = false,
  hasMobileTabBar = false,
}: MessageUsIslandProps) {
  const settings = useLpContactChannels()
  const session = useStorefrontClientSession()
  const supportsIMessage = useSyncExternalStore(
    noopSubscribe,
    getClientIMessageSupport,
    getServerIMessageSupport,
  )
  const [open, setOpen] = useState(false)
  const [productContext, setProductContext] =
    useState<FloatingContactProductContext | null>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const handledUrlTriggerKeyRef = useRef<string | null>(null)
  const panelId = useId()
  const titleId = useId()

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(max-width: 767px)')
    const sync = () => setIsMobileViewport(mql.matches)
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])

  const delegatedToMobileDock = hasMobileTabBar && isMobileViewport

  const closePanel = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  // Subscribe to external floating contact triggers (HeroBanner, Custom Quote, Daily Story)
  useEffect(() => {
    if (!settings.surfaces.floating_enabled || delegatedToMobileDock || typeof window === 'undefined') {
      return
    }
    const onExternalOpen = (event: Event) => {
      event.preventDefault()
      const detail =
        event instanceof CustomEvent
          ? (event.detail as FloatingContactOpenDetail | undefined)
          : undefined
      setProductContext(detail?.productContext ?? null)
      notifyContactMenuOpened('floating_contact_widget')
      setOpen(true)
    }
    window.addEventListener(FLOATING_CONTACT_OPEN_EVENT, onExternalOpen)
    return () => {
      window.removeEventListener(FLOATING_CONTACT_OPEN_EVENT, onExternalOpen)
    }
  }, [settings.surfaces.floating_enabled, delegatedToMobileDock])

  useEffect(() => {
    return subscribeContactMenuOpened('floating_contact_widget', () => {
      setOpen(false)
    })
  }, [])

  // Auto-open Message Us when URL carries `?contact=1` or `#open-contact`
  useEffect(() => {
    if (!settings.surfaces.floating_enabled || typeof window === 'undefined') {
      return
    }
    const mobileNow =
      hasMobileTabBar &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 767px)').matches
    if (mobileNow || delegatedToMobileDock) {
      return
    }

    const tryAutoOpenFromUrl = () => {
      const loc = window.location
      const currentKey = `${loc.pathname}${loc.search}${loc.hash}`
      if (handledUrlTriggerKeyRef.current === currentKey) return
      if (
        !shouldAutoOpenLpMessageUs({
          floatingEnabled: settings.surfaces.floating_enabled,
          slug,
          location: loc,
        })
      ) {
        return
      }
      handledUrlTriggerKeyRef.current = currentKey
      notifyContactMenuOpened('floating_contact_widget')
      setOpen(true)
      cleanLpContactUrlTrigger(window)
    }

    tryAutoOpenFromUrl()
    window.addEventListener('hashchange', tryAutoOpenFromUrl)
    return () => {
      window.removeEventListener('hashchange', tryAutoOpenFromUrl)
    }
  }, [settings.surfaces.floating_enabled, delegatedToMobileDock, slug])

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        closePanel(true)
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || rootRef.current?.contains(target)) return
      closePanel(false)
    }

    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, closePanel])

  const channels = useMemo(
    () => resolveSiteContactChannelItems(settings, supportsIMessage),
    [settings, supportsIMessage],
  )

  if (!settings.surfaces.floating_enabled) {
    return null
  }

  const handleToggle = () => {
    if (!open) {
      notifyContactMenuOpened('floating_contact_widget')
      if (!disableTracking) {
        window.__d4uTrackLpEvent?.({
          event_name: 'open_contact_widget',
          action: 'widget_open',
          slug,
          cta_id: 'message_us_open',
          placement: 'floating_contact_widget',
        })
      }
    }
    setOpen(!open)
  }

  return (
    <aside
      ref={rootRef}
      aria-label="365D4U direct contact concierge"
      data-testid="site-message-us-widget"
      data-open={open ? 'true' : 'false'}
      className={`${hasMobileTabBar ? 'hidden md:flex' : 'flex'} fixed right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] md:bottom-6 lg:bottom-[clamp(120px,16vh,184px)] ${
        open ? 'z-[44]' : 'z-[38]'
      } flex-col items-end gap-3`}
    >
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-testid="site-message-us-panel"
          className="flex flex-col overflow-hidden rounded-[20px] border border-[#E7E2DA] bg-white text-[#111111] shadow-[0_12px_36px_rgba(0,0,0,0.12)] w-[312px] sm:w-[320px] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-84px)] md:max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]"
        >
          <ContactChannelMenuContent
            channels={channels}
            chatAccess={session.chatAccess}
            titleId={titleId}
            productContext={productContext}
            onSelectChannel={() => setOpen(false)}
          />
        </div>
      ) : null}

      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        aria-label={open ? 'Close Message Us' : 'Message Us'}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        data-testid="site-message-us-trigger"
        data-track-id="contact_widget_open"
        className="relative inline-flex h-12 w-12 sm:h-[56px] lg:h-[62px] sm:w-auto sm:pl-[16px] sm:pr-[16px] lg:pl-[20px] lg:pr-[20px] items-center justify-center sm:gap-[11px] lg:gap-[13px] rounded-full border border-[#2d2d2d] bg-[#0b0b0b] text-white shadow-[0_14px_34px_rgba(11,11,11,0.34),0_4px_10px_rgba(11,11,11,0.18)] transition-[background-color,border-color,transform,box-shadow] duration-150 hover:bg-[#171717] hover:border-[#423f3a] hover:-translate-y-0.5 hover:shadow-[0_18px_40px_rgba(11,11,11,0.38),0_6px_14px_rgba(11,11,11,0.20)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] focus-visible:ring-offset-2 cursor-pointer"
      >
        <span
          aria-hidden="true"
          className="relative inline-flex sm:hidden h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] text-white"
        >
          {open ? (
            <ChevronDown className="h-[19px] w-[19px] shrink-0 text-white" strokeWidth={2.4} />
          ) : (
            <>
              <MessageBubbleIcon className="h-[23px] w-[23px] shrink-0 text-white" strokeWidth={1.6} />
              <span className="pointer-events-none absolute -top-[1px] -right-[1px] inline-flex h-[10px] w-[10px] items-center justify-center rounded-full border-[1.75px] border-[#0b0b0b] bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.85)]" />
            </>
          )}
        </span>

        <MessageBubbleIcon
          className="hidden sm:inline-block h-[27px] w-[27px] lg:h-[29px] lg:w-[29px] shrink-0 text-white"
          strokeWidth={1.55}
        />
        <span className="hidden sm:flex flex-col items-start text-left leading-none">
          <span className="text-[14.5px] lg:text-[15.5px] font-semibold leading-[1.15] tracking-[-0.012em] text-white whitespace-nowrap">
            Message Us
          </span>
          <span className="mt-[4px] lg:mt-[4.5px] inline-flex items-center gap-[6px] lg:gap-[7px] text-[11.5px] lg:text-[12px] font-medium leading-none tracking-[0.005em] text-[#DEDAD4] whitespace-nowrap">
            <SupportOnlineDot />
            <span>24/7 Support</span>
          </span>
        </span>
        <ChevronUp
          aria-hidden="true"
          className={`hidden sm:inline-block h-[16px] w-[16px] lg:h-[17px] lg:w-[17px] shrink-0 text-white/90 transition-transform duration-200 ${
            open ? 'rotate-180' : 'rotate-0'
          }`}
          strokeWidth={2.2}
        />
      </button>
    </aside>
  )
}
