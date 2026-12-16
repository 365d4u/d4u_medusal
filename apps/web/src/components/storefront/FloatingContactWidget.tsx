'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { usePathname } from 'next/navigation'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import {
  ChatBubbleDotsGlyph,
  ContactChannelMenuPanel,
} from '@/components/storefront/ContactChannelMenuPanel'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  isFloatingContactExternalTriggerTarget,
  notifyContactMenuOpened,
  openFloatingContactWidget,
  shouldSuppressAccidentalChannelClick,
  subscribeContactMenuOpened,
  type FloatingContactGuardState,
  type FloatingContactOpenDetail,
} from '@/lib/floating-contact-bus'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import {
  getFloatingContactLayoutMode,
  normalizeContactPathname,
  resolveFloatingContactLayoutMode,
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

  // Mutual exclusion: close floating widget immediately if an in-place PDP contact menu opens
  useEffect(() => {
    return subscribeContactMenuOpened('floating_contact_widget', () => {
      closePanel(false)
    })
  }, [closePanel])

  // Allow external triggers to open or re-focus the floating widget when explicitly requested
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
      notifyContactMenuOpened('floating_contact_widget')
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
        <ContactChannelMenuPanel
          id={panelId}
          panelRef={panelRef}
          bodyRef={bodyRef}
          pageType="floating_contact_widget"
          testIdPrefix="floating-contact"
          onClickCapture={handlePanelClickCapture}
          onNavigateLinkClick={() => closePanel(false)}
          className={`${panelMaxHeightClasses} w-[312px] sm:w-[320px] max-w-[calc(100vw-24px)]`}
        />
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
            notifyContactMenuOpened('floating_contact_widget')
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
