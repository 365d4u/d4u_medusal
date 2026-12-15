'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  MessageCircle,
  MessageSquare,
  Phone,
  X,
} from 'lucide-react'
import { TrackedLeadAnchor } from '@/components/tracking/TrackedLeadLink'
import {
  FLOATING_CONTACT_CHANNELS,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  normalizeContactPathname,
  resolveFloatingContactLayoutMode,
  type ContactChannelDefinition,
  type FloatingContactLayoutMode,
} from '@/content/pages/contact-config'

function ChannelGlyph({ id }: { id: ContactChannelDefinition['id'] }) {
  if (id === 'sms') {
    return (
      <MessageSquare
        aria-hidden="true"
        className="h-[17px] w-[17px]"
        strokeWidth={1.85}
      />
    )
  }
  if (id === 'whatsapp') {
    return (
      <MessageCircle
        aria-hidden="true"
        className="h-[17px] w-[17px]"
        strokeWidth={1.85}
      />
    )
  }
  return (
    <Phone
      aria-hidden="true"
      className="h-[17px] w-[17px]"
      strokeWidth={1.85}
    />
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
    // Reserves mobile bottom offset (78px) + trigger (44px) + gap (10px) + 12px top margin = 144px
    return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-144px)] md:max-h-[calc(100dvh-152px)]'
  }
  if (layoutMode === 'listing') {
    // Reserves mobile bottom offset (82px) + trigger (44px) + gap (10px) + 12px top margin = 148px
    return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-148px)] md:max-h-[calc(100dvh-96px)]'
  }
  // Reserves mobile bottom offset (88px) + trigger (44px) + gap (10px) + 12px top margin = 154px
  return 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-154px)] md:max-h-[calc(100dvh-96px)]'
}

/**
 * Global storefront bottom-right concierge floating contact widget.
 * - Strictly solid black & white luxury aesthetic (#FFFFFF / #0B0B0B / #F7F6F3 / #E5E2DC),
 *   zero glassmorphism.
 * - Single static configuration source (`SITE_CONTACT_CONFIG`) for iMessage/SMS,
 *   WhatsApp, Call Us, and TCPA `/sms-consent` opt-in link.
 * - Silently omitted on `/checkout`, `/pay`, `/pay/*`, `/payit/*`, `/account/*`, and `/cart`.
 * - Smart mobile anti-overlap positioning on `/product/*` (above sticky bar) and catalog
 *   listing routes (above centered `Filter & Sort` pill).
 */
export function FloatingContactWidget() {
  const pathname = usePathname()
  const [mounted, setMounted] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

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
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  const panelId = useId()
  const titleId = useId()

  const closePanel = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  // Collapse cleanly on route changes (e.g., after clicking SMS Opt-In & Consent)
  useEffect(() => {
    setOpen(false)
  }, [pathname])

  // Move focus to the panel close button when opened
  useEffect(() => {
    if (!open) return
    const frameId = requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frameId)
  }, [open])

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
      } flex flex-col items-end gap-2.5`}
    >
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-testid="floating-contact-panel"
          className={`flex flex-col ${panelMaxHeightClasses} w-[296px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white text-[#111111] shadow-[0_20px_50px_rgba(11,11,11,0.16),0_4px_14px_rgba(11,11,11,0.06)]`}
        >
          {/* Card Header (pinned visible even on short landscape viewports) */}
          <div className="shrink-0 flex items-start justify-between gap-3 border-b border-[#EFECE6] bg-white px-4 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#0B0B0B]"
                />
                <h2
                  id={titleId}
                  className="m-0 text-[15px] font-semibold tracking-[-0.015em] text-[#0B0B0B]"
                >
                  365D4U Concierge
                </h2>
              </div>
              <p className="mt-1 mb-0 text-[12px] leading-snug text-[#666666]">
                Direct client support · Fast response
              </p>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={() => closePanel(true)}
              aria-label="Close 365D4U Concierge panel"
              data-testid="floating-contact-close"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#111111] transition-colors hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
            >
              <X aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>

          {/* Scrollable Body (Direct Channels + TCPA Opt-In Footer) */}
          <div
            data-testid="floating-contact-body"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            {/* Direct Channels */}
            <div className="flex flex-col gap-2 bg-white p-3">
              {FLOATING_CONTACT_CHANNELS.map((channel) => (
                <TrackedLeadAnchor
                  key={channel.id}
                  href={channel.href}
                  leadType="contact_channel"
                  channel={channel.id}
                  pageType="floating_contact_widget"
                  target={channel.external ? '_blank' : undefined}
                  rel={channel.external ? 'noopener noreferrer' : undefined}
                  data-testid={`floating-contact-channel-${channel.id}`}
                  className="group flex items-center gap-3 rounded-xl border border-[#ECE9E2] bg-white px-3 py-2.5 text-left no-underline transition-colors hover:border-[#0B0B0B] hover:bg-[#FAF9F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] transition-colors group-hover:border-[#0B0B0B] group-hover:bg-[#0B0B0B] group-hover:text-white">
                    <ChannelGlyph id={channel.id} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold leading-tight text-[#0B0B0B]">
                      {channel.label}
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] font-medium leading-tight text-[#595959] tabular-nums">
                      {channel.displayValue}
                    </span>
                  </span>
                  {channel.external ? (
                    <ArrowUpRight
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 text-[#8A8A8A] transition-colors group-hover:text-[#0B0B0B]"
                      strokeWidth={1.9}
                    />
                  ) : (
                    <ChevronRight
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 text-[#8A8A8A] transition-colors group-hover:text-[#0B0B0B]"
                      strokeWidth={1.9}
                    />
                  )}
                </TrackedLeadAnchor>
              ))}
            </div>

            {/* TCPA Opt-In & Consent Footer */}
            <div className="border-t border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3">
              <Link
                href={SITE_CONTACT_CONFIG.smsConsent.href}
                prefetch={false}
                onClick={() => setOpen(false)}
                data-testid="floating-contact-sms-consent"
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#0B0B0B] underline underline-offset-4 decoration-[#B8B4AC] transition-colors hover:decoration-[#0B0B0B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] rounded-sm"
              >
                <span>{SITE_CONTACT_CONFIG.smsConsent.label}</span>
                <ArrowRight
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={2}
                />
              </Link>
              <p
                data-testid="floating-contact-tcpa-notice"
                className="mt-1.5 mb-0 text-[11px] leading-[1.45] text-[#595959]"
              >
                {SITE_CONTACT_CONFIG.smsConsent.tcpaNotice}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Collapsed / Toggle Trigger Button */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) {
            closePanel(true)
          } else {
            setOpen(true)
          }
        }}
        aria-label={open ? 'Close contact concierge' : 'Contact 365D4U Concierge'}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        data-testid="floating-contact-trigger"
        className="inline-flex h-11 w-11 sm:w-auto sm:px-4 items-center justify-center gap-2 rounded-full border border-white/15 bg-[#0B0B0B] text-white shadow-[0_10px_28px_rgba(11,11,11,0.24)] transition-[background-color,transform] duration-150 hover:bg-[#222222] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2 cursor-pointer"
      >
        {open ? (
          <X
            aria-hidden="true"
            className="h-[18px] w-[18px] shrink-0"
            strokeWidth={2}
          />
        ) : (
          <MessageCircle
            aria-hidden="true"
            className="h-[18px] w-[18px] shrink-0"
            strokeWidth={1.9}
          />
        )}
        <span className="hidden sm:inline text-[13px] font-semibold tracking-[0.01em] whitespace-nowrap">
          {open ? 'Close' : 'Contact'}
        </span>
      </button>
    </aside>
  )
}
