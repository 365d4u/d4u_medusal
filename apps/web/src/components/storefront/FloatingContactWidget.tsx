'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import { TrackedLeadAnchor } from '@/components/tracking/TrackedLeadLink'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  isFloatingContactExternalTriggerTarget,
  openFloatingContactWidget,
  shouldSuppressAccidentalChannelClick,
  type FloatingContactGuardState,
  type FloatingContactOpenDetail,
} from '@/lib/floating-contact-bus'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import {
  FLOATING_CONTACT_CHANNELS,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  normalizeContactPathname,
  resolveFloatingContactLayoutMode,
  type ContactChannelDefinition,
  type FloatingContactLayoutMode,
} from '@/content/pages/contact-config'

export { openFloatingContactWidget }

function BrandBadgeGlyph() {
  return (
    <span
      aria-hidden="true"
      data-testid="floating-contact-brand-badge"
      className="hidden sm:inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#111111]"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={SITE_BRAND_ASSETS.logoLight}
        alt=""
        aria-hidden="true"
        draggable={false}
        width={BRAND_LOGO_INTRINSIC_SIZE.width}
        height={BRAND_LOGO_INTRINSIC_SIZE.height}
        loading="eager"
        decoding="async"
        data-testid="floating-contact-brand-logo"
        className="block h-[19px] w-[21px] object-contain select-none pointer-events-none"
      />
    </span>
  )
}

function ChatBubbleDotsGlyph({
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

function MobileMedallionGlyph({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-testid="floating-contact-mobile-badge"
      className="inline-flex sm:hidden h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white"
    >
      {open ? (
        <ChevronDown
          aria-hidden="true"
          data-testid="floating-contact-mobile-close-icon"
          className="h-[19px] w-[19px] shrink-0 text-white"
          strokeWidth={2.4}
        />
      ) : (
        <ChatBubbleDotsGlyph
          viewBox="2 2 20 20"
          testId="floating-contact-mobile-chat-icon"
          className="h-[20px] w-[20px] shrink-0"
        />
      )}
    </span>
  )
}

function ChannelGlyph({ id }: { id: ContactChannelDefinition['id'] }) {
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

function getChannelDisplayLabel(channel: ContactChannelDefinition): string {
  if (channel.id === 'phone') {
    return 'Call us'
  }
  return channel.label
}

function getPositionClasses(
  layoutMode: Exclude<FloatingContactLayoutMode, 'hidden'>
): string {
  if (layoutMode === 'pdp') {
    // Sit cleanly above the PDP sticky bottom bar on both mobile (~65px) and desktop (~72px)
    return 'right-3 sm:right-6 bottom-[calc(env(safe-area-inset-bottom,0px)+78px)] md:bottom-[84px]'
  }
  if (layoutMode === 'listing') {
    // On mobile listing routes, lift strictly above the centered Filter & Sort pill (bottom 24px..70px)
    return 'right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+82px)] md:right-6 md:bottom-6'
  }
  // On mobile/narrow viewports (< 768px), lift above bottom-left DailyShipmentsToast (~66px + 12px bottom)
  // so collapsed trigger (320px) and expanded panel (360px/390px) have zero coordinate overlap.
  return 'right-3 md:right-6 bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-6'
}

function getPanelMaxHeightClasses(
  layoutMode: Exclude<FloatingContactLayoutMode, 'hidden'>
): string {
  if (layoutMode === 'pdp') {
    // Reserves mobile bottom offset (78px) + trigger (48px) + gap (12px) + 12px top margin = 150px
    return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-150px)] md:max-h-[calc(100dvh-156px)]'
  }
  if (layoutMode === 'listing') {
    // Reserves mobile bottom offset (82px) + trigger (48px) + gap (12px) + 12px top margin = 154px
    return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-154px)] md:max-h-[calc(100dvh-110px)]'
  }
  // Reserves mobile bottom offset (88px) + trigger (48px) + gap (12px) + 12px top margin = 160px
  return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-160px)] md:max-h-[calc(100dvh-110px)]'
}

function isElementFocusableAndVisible(
  el: HTMLElement | null
): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (el.closest('[hidden], [aria-hidden="true"]')) return false
  if (el.tabIndex < 0) return false
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) {
    return false
  }
  const style = window.getComputedStyle(el)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.pointerEvents === 'none'
  ) {
    return false
  }
  const rect = el.getBoundingClientRect()
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  )
}

/**
 * Global storefront bottom-right concierge floating contact widget (M1 monochrome edition).
 * - Strictly solid monochrome + warm-stone aesthetic (#FFFFFF / #111111 / #555555 / #E5E2DC / #EFECE6 / #F7F6F3),
 *   zero glassmorphism.
 * - Single static configuration source (`SITE_CONTACT_CONFIG`) for iMessage/SMS,
 *   WhatsApp, Call us, and `/sms-consent` opt-in link.
 * - Silently omitted on `/checkout`, `/pay`, `/pay/*`, `/payit/*`, `/account/*`, `/cart`,
 *   and static 404 fallback routes for silent prefixes.
 * - Smart mobile anti-overlap positioning on `/product/*` (above sticky bar), catalog
 *   listing routes (above centered `Filter & Sort` pill), and default routes (above DailyShipmentsToast).
 */
export function FloatingContactWidget() {
  const pathname = usePathname()
  const [mounted, setMounted] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [focusSeq, setFocusSeq] = useState(0)

  // Keep client-mount flag and fallback browser pathname synced after commit
  // (never read stale window.location.pathname synchronously during render).
  useEffect(() => {
    setMounted(true)
    const syncBrowserPath = () => {
      if (typeof window !== 'undefined') {
        setBrowserPathname(window.location.pathname)
      }
    }
    syncBrowserPath()
    window.addEventListener('popstate', syncBrowserPath)
    return () => {
      window.removeEventListener('popstate', syncBrowserPath)
    }
  }, [pathname])

  const normalizedRouterPathname = normalizeContactPathname(pathname)
  const hasConcreteRouterPathname =
    normalizedRouterPathname.length > 0 &&
    normalizedRouterPathname !== '/_not-found'

  const layoutMode: FloatingContactLayoutMode = !mounted
    ? 'hidden'
    : hasConcreteRouterPathname
      ? getFloatingContactLayoutMode(normalizedRouterPathname)
      : resolveFloatingContactLayoutMode(pathname, browserPathname)

  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const returnFocusElRef = useRef<HTMLElement | null>(null)
  const externalOpenGuardRef = useRef<FloatingContactGuardState | null>(null)

  const panelId = useId()
  const titleId = useId()

  const closePanel = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    externalOpenGuardRef.current = null
    const preferredTarget = returnFocusElRef.current
    returnFocusElRef.current = null
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const target = isElementFocusableAndVisible(preferredTarget)
          ? preferredTarget
          : triggerRef.current
        target?.focus({ preventScroll: true })
      })
    }
  }, [])

  // Collapse cleanly on route changes (e.g., after clicking More contact options or SMS Opt-in & Consent)
  useEffect(() => {
    setOpen(false)
    externalOpenGuardRef.current = null
    returnFocusElRef.current = null
  }, [pathname])

  // Allow external triggers (e.g. PDP Request a Custom Quote CTA) to open or re-focus the single shared panel
  useEffect(() => {
    if (layoutMode === 'hidden') return
    const handleExternalOpen = (event: Event) => {
      event.preventDefault()
      const detail =
        event instanceof CustomEvent
          ? (event.detail as FloatingContactOpenDetail | undefined)
          : undefined
      if (
        typeof detail?.clientX === 'number' &&
        Number.isFinite(detail.clientX) &&
        typeof detail?.clientY === 'number' &&
        Number.isFinite(detail.clientY)
      ) {
        externalOpenGuardRef.current = {
          openedAt: performance.now(),
          x: detail.clientX,
          y: detail.clientY,
        }
      } else {
        externalOpenGuardRef.current = null
      }
      returnFocusElRef.current = detail?.returnFocusEl ?? triggerRef.current
      setOpen(true)
      setFocusSeq((seq) => seq + 1)
    }
    window.addEventListener(FLOATING_CONTACT_OPEN_EVENT, handleExternalOpen)
    return () => {
      window.removeEventListener(FLOATING_CONTACT_OPEN_EVENT, handleExternalOpen)
    }
  }, [layoutMode])

  // Reset panel body scroll position to top and move focus to the first channel row inside the panel
  useEffect(() => {
    if (!open) return
    const frameId = requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0
      }
      const firstChannel = panelRef.current?.querySelector<HTMLElement>(
        '[data-testid="floating-contact-channel-sms"]'
      )
      firstChannel?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frameId)
  }, [open, focusSeq])

  const handlePanelClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('a')) return
      const pointerType =
        typeof (event.nativeEvent as PointerEvent).pointerType === 'string'
          ? (event.nativeEvent as PointerEvent).pointerType
          : ''
      if (
        shouldSuppressAccidentalChannelClick(externalOpenGuardRef.current, {
          now: performance.now(),
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType,
        })
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    []
  )

  // Escape key & outside-click dismissal with focus restoration
  useEffect(() => {
    if (!open) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closePanel(true)
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (isFloatingContactExternalTriggerTarget(target)) return
      const clickedInteractive = Boolean(
        target.closest(
          'a, button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'
        )
      )
      closePanel(!clickedInteractive)
    }

    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, closePanel])

  if (layoutMode === 'hidden') {
    return null
  }

  const positionClasses = getPositionClasses(layoutMode)
  const panelMaxHeightClasses = getPanelMaxHeightClasses(layoutMode)
  const optInUrl = SITE_CONTACT_CONFIG.smsConsent.href || '/sms-consent'

  return (
    <aside
      ref={rootRef}
      aria-label="365D4U direct contact concierge"
      data-testid="floating-contact-widget"
      data-layout-mode={layoutMode}
      data-open={open ? 'true' : 'false'}
      className={`fixed ${positionClasses} ${
        open ? 'z-[44]' : 'z-[38]'
      } flex flex-col items-end gap-3`}
    >
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-testid="floating-contact-panel"
          onClickCapture={handlePanelClickCapture}
          className={`flex flex-col ${panelMaxHeightClasses} w-[312px] sm:w-[320px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[20px] border border-[#E5E2DC] bg-white text-[#111111] shadow-[0_12px_36px_rgba(0,0,0,0.10)]`}
        >
          {/* Minimal Bold Header (pinned visible even on short landscape viewports) */}
          <div className="shrink-0 bg-white px-5 pt-5 pb-2">
            <h2
              id={titleId}
              className="m-0 text-[16px] font-bold leading-[1.3] tracking-[-0.015em] text-[#111111]"
            >
              How would you like to reach us?
            </h2>
          </div>

          {/* Scrollable Body (3 Flat Divider-Separated Channels + More Contact Options + Minimal Opt-in Link) */}
          <div
            ref={bodyRef}
            data-testid="floating-contact-body"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white"
          >
            <div className="flex flex-col">
              {FLOATING_CONTACT_CHANNELS.map((channel, index) => (
                <div key={channel.id}>
                  {index > 0 ? (
                    <div
                      aria-hidden="true"
                      className="mx-5 h-px bg-[#EFECE6]"
                    />
                  ) : null}
                  <TrackedLeadAnchor
                    href={channel.href}
                    leadType="contact_channel"
                    channel={channel.id}
                    pageType="floating_contact_widget"
                    target={channel.external ? '_blank' : undefined}
                    rel={channel.external ? 'noopener noreferrer' : undefined}
                    data-testid={`floating-contact-channel-${channel.id}`}
                    className="group flex items-center gap-3.5 bg-white px-5 py-3.5 text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
                  >
                    <span className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#111111] text-white">
                      <ChannelGlyph id={channel.id} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-bold leading-[1.25] tracking-[-0.01em] text-[#111111]">
                        {getChannelDisplayLabel(channel)}
                      </span>
                      <span className="mt-0.5 block truncate text-[13px] font-normal leading-[1.35] text-[#555555] tabular-nums">
                        {channel.displayValue}
                      </span>
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="h-[17px] w-[17px] shrink-0 text-[#111111] transition-transform duration-150 group-hover:translate-x-0.5"
                      strokeWidth={2}
                    />
                  </TrackedLeadAnchor>
                </div>
              ))}
            </div>

            {/* Subtle Secondary Navigation Row to /contact */}
            <div aria-hidden="true" className="mx-5 border-t border-[#EFECE6]" />
            <Link
              href="/contact"
              prefetch={false}
              onClick={() => closePanel(false)}
              data-testid="floating-contact-more-options"
              className="group flex items-center justify-between gap-3 bg-white px-5 py-2.5 text-left text-[13.5px] font-medium leading-[1.35] text-[#555555] no-underline transition-colors hover:bg-[#F7F6F3] hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#111111]"
            >
              <span>More contact options</span>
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
                onClick={() => closePanel(false)}
                data-testid="floating-contact-sms-consent"
                className="inline-block rounded-sm text-[11.5px] font-normal leading-none text-[#8C8881] no-underline transition-colors hover:text-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
              >
                SMS Opt-in &amp; Consent
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      {/* White Monochrome Trigger Pill (Desktop >=640px) / S2 48x48 Chat-Bubble Medallion (Mobile <640px) */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) {
            returnFocusElRef.current = triggerRef.current
            closePanel(true)
          } else {
            externalOpenGuardRef.current = null
            returnFocusElRef.current = triggerRef.current
            setOpen(true)
          }
        }}
        aria-label={open ? 'Close contact concierge' : 'Contact us'}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        data-testid="floating-contact-trigger"
        className="inline-flex h-12 w-12 sm:w-auto sm:pl-[7px] sm:pr-[18px] items-center justify-center sm:gap-2.5 rounded-full border border-[#E5E2DC] bg-white text-[#111111] shadow-[0_6px_20px_rgba(0,0,0,0.16)] sm:shadow-[0_6px_22px_rgba(0,0,0,0.10)] transition-[border-color,transform,box-shadow] duration-150 hover:border-[#CFCBC2] hover:-translate-y-0.5 active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 cursor-pointer"
      >
        <MobileMedallionGlyph open={open} />
        <BrandBadgeGlyph />
        <span className="hidden sm:inline text-[14.5px] font-bold leading-none tracking-[-0.01em] text-[#111111] whitespace-nowrap">
          Contact us
        </span>
        <ChevronUp
          aria-hidden="true"
          data-testid="floating-contact-trigger-chevron"
          className={`hidden sm:inline-block h-4 w-4 shrink-0 text-[#111111] transition-transform duration-200 ${
            open ? 'rotate-180' : 'rotate-0'
          }`}
          strokeWidth={2.2}
        />
      </button>
    </aside>
  )
}
