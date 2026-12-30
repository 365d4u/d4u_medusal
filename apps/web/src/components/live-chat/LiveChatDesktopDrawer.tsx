'use client'

import { useEffect, useState } from 'react'
import { useLiveChat } from './LiveChatProvider'
import { OmniLiveChat } from './OmniLiveChat'
import { useLiveChatDrawerMotion } from './useLiveChatDrawerMotion'

/**
 * Responsive solid Live Chat drawer overlay:
 * - Mobile (< 768px): Full-viewport opaque pure-white overlay (`fixed inset-0 h-[100dvh] z-[55]`)
 *   sitting above MobileBottomTabBar, locking body scroll while open and restoring scroll state on close.
 * - Desktop (>= 768px): Bottom-right floating drawer (~412px wide, adaptive viewport height).
 * Strictly opaque solid surface (no glassmorphism) and never renders on payment routes
 * (enforced by LiveChatProvider).
 */
export function LiveChatDesktopDrawer() {
  const liveChat = useLiveChat()
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false
  )

  const { drawerRef, motionState, transformOrigin, motionClassName, requestClose } =
    useLiveChatDrawerMotion({
      isMobileViewport,
      source: 'live-chat',
      onClose: liveChat.closeLiveChat,
    })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mql = window.matchMedia('(max-width: 767px)')
    const syncViewport = () => setIsMobileViewport(mql.matches)
    syncViewport()
    mql.addEventListener('change', syncViewport)
    return () => mql.removeEventListener('change', syncViewport)
  }, [])

  // Lock body scrolling only while the mobile full-viewport drawer is open,
  // strictly restoring the prior overflow value on close/unmount/resize to desktop.
  useEffect(() => {
    if (!isMobileViewport || typeof document === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [isMobileViewport])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        requestClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [requestClose])

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-modal={isMobileViewport ? 'true' : 'false'}
      aria-label="365D4U Support Live Chat"
      data-testid="live-chat-desktop-drawer"
      data-motion-state={motionState}
      style={transformOrigin ? { transformOrigin } : undefined}
      className={`fixed inset-0 z-[55] flex h-[100dvh] w-full flex-col overflow-hidden bg-white md:inset-auto md:right-6 md:bottom-6 lg:right-[32px] lg:bottom-[28px] xl:right-[36px] xl:bottom-[28px] md:z-[45] md:h-[min(680px,calc(100dvh-100px))] lg:h-[min(680px,calc(100dvh-96px))] md:w-[412px] md:max-w-[calc(100vw-32px)] md:rounded-[18px] md:border md:border-[#dfd9cf] md:shadow-[0_20px_54px_rgba(11,11,11,0.14)] ${motionClassName}`}
    >
      <OmniLiveChat
        variant="drawer"
        focusMessageId={liveChat.pendingFocusMessageId}
        tokenManager={liveChat.tokenManager}
        enabled={liveChat.enabled}
        initialProductContext={liveChat.pendingProductContext}
        onProductContextConsumed={liveChat.clearPendingProductContext}
        onUnreadCountChange={liveChat.setUnreadCount}
        onSessionInvalid={liveChat.markSessionExpired}
        onClose={requestClose}
      />
    </aside>
  )
}
