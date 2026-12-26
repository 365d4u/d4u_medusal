'use client'

import { useEffect, useRef } from 'react'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import { CloseIcon } from '@/components/live-chat/ChatIcons'
import { formatNotificationPreviewText, type OmniChatMessage } from '@/lib/live-chat'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'

export interface LiveChatToastProps {
  message: OmniChatMessage
  onOpen: () => void
  onDismiss: () => void
  durationMs?: number
}

/**
 * Haute Atelier (Direction A) in-page live message toast.
 * Strictly opaque pure-white solid card (zero glassmorphism), single-slot (replaces in place),
 * pauses auto-dismiss countdown on hover, and opens Live Chat drawer in-place on click.
 */
export function LiveChatToast({
  message,
  onOpen,
  onDismiss,
  durationMs = 6000,
}: LiveChatToastProps) {
  const remainingRef = useRef(durationMs)
  const startedAtRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pausedRef = useRef(false)
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss

  useEffect(() => {
    remainingRef.current = durationMs
    pausedRef.current = false

    const startTimer = () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      startedAtRef.current = Date.now()
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        onDismissRef.current()
      }, Math.max(0, remainingRef.current))
    }

    startTimer()
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [durationMs, message.id])

  const handlePause = () => {
    if (pausedRef.current) return
    pausedRef.current = true
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const elapsed = Date.now() - startedAtRef.current
    remainingRef.current = Math.max(400, remainingRef.current - elapsed)
  }

  const handleResume = () => {
    if (!pausedRef.current) return
    pausedRef.current = false
    startedAtRef.current = Date.now()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      onDismissRef.current()
    }, Math.max(400, remainingRef.current))
  }

  const previewText = formatNotificationPreviewText(message)

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="live-chat-toast"
      data-message-id={message.id}
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      className="fixed top-[max(0.75rem,env(safe-area-inset-top,0px))] inset-x-3 z-[52] mx-auto max-w-[366px] md:top-auto md:left-auto md:right-6 md:bottom-[88px] md:mx-0 md:w-[344px]"
    >
      <div className="relative flex items-start gap-2.5 rounded-[14px] border border-[#e5dfd6] bg-white p-3 pr-9 shadow-[0_14px_36px_rgba(11,11,11,0.12)]">
        <button
          type="button"
          data-testid="live-chat-toast-body"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-start gap-2.5 bg-transparent p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] rounded-[8px] cursor-pointer"
        >
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={SITE_BRAND_ASSETS.logoLight}
              alt=""
              aria-hidden="true"
              draggable={false}
              width={BRAND_LOGO_INTRINSIC_SIZE.width}
              height={BRAND_LOGO_INTRINSIC_SIZE.height}
              className="block h-[13px] w-[15px] object-contain select-none pointer-events-none"
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 leading-tight">
              <span className="truncate text-[12.5px] font-medium text-[#0b0b0b]">
                365D4U Support
              </span>
              <span aria-hidden="true" className="text-[#ccc5ba]">·</span>
              <span className="shrink-0 text-[10.5px] text-[#8a8278]">
                Just now
              </span>
            </span>
            <span className="mt-1 line-clamp-2 text-[12.5px] leading-[1.42] text-[#4e4942] [overflow-wrap:anywhere]">
              {previewText}
            </span>
          </span>
        </button>

        <button
          type="button"
          aria-label="Dismiss notification"
          data-testid="live-chat-toast-close"
          onClick={(e) => {
            e.stopPropagation()
            onDismiss()
          }}
          className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer"
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
