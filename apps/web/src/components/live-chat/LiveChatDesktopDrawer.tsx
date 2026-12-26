'use client'

import { useEffect } from 'react'
import { useLiveChat } from './LiveChatProvider'
import { OmniLiveChat } from './OmniLiveChat'

/**
 * Desktop-only solid right-hand Live Chat drawer (~412px wide, adaptive viewport height).
 * Strictly opaque solid surface (no glassmorphism), never renders on mobile (< 768px),
 * and never obscures payment pages (enforced by LiveChatProvider).
 */
export function LiveChatDesktopDrawer() {
  const liveChat = useLiveChat()

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        liveChat.closeLiveChat()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [liveChat])

  return (
    <aside
      role="dialog"
      aria-modal="false"
      aria-label="365D4U Concierge Live Chat"
      data-testid="live-chat-desktop-drawer"
      className="fixed right-6 bottom-6 z-[45] hidden md:flex h-[min(680px,calc(100dvh-100px))] w-[412px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-[18px] border border-[#dfd9cf] bg-white shadow-[0_20px_54px_rgba(11,11,11,0.14)]"
    >
      <OmniLiveChat
        variant="drawer"
        tokenManager={liveChat.tokenManager}
        enabled={liveChat.enabled}
        initialProductContext={liveChat.pendingProductContext}
        onProductContextConsumed={liveChat.clearPendingProductContext}
        onUnreadCountChange={liveChat.setUnreadCount}
        onSessionInvalid={liveChat.markSessionExpired}
        onClose={liveChat.closeLiveChat}
      />
    </aside>
  )
}
