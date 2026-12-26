'use client'

export interface LiveChatMessageSkeletonProps {
  variant?: 'initial' | 'older'
}

/**
 * Haute Atelier (Direction A) conversational loading skeleton with pixel-aligned 28px circular
 * avatar placeholders matching real ChatMessageRow geometry (first message in group shows avatar,
 * consecutive follow-ups reserve an equal-width w-7 spacer).
 * Strictly opaque solid surfaces with zero glassmorphism and prefers-reduced-motion support.
 */
export function LiveChatMessageSkeleton({
  variant = 'initial',
}: LiveChatMessageSkeletonProps) {
  if (variant === 'older') {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label="Loading earlier messages"
        data-testid="live-chat-loading-older-skeleton"
        className="flex flex-col gap-2 pb-3 select-none"
      >
        <span className="sr-only">Loading earlier messages</span>
        <div className="flex items-start justify-start gap-2" aria-hidden="true">
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full"
          />
          <div className="w-[52%] max-w-[196px] rounded-[14px] rounded-bl-[4px] border border-[#ebe6dd] bg-[#faf9f7] px-3 py-2.5">
            <div className="d4u-chat-shimmer h-2.5 w-[84%] rounded-full" />
          </div>
        </div>
        <div className="flex items-start justify-end gap-2" aria-hidden="true">
          <div className="flex min-w-0 flex-1 items-end justify-end gap-1.5">
            <span className="mb-[3px] inline-block h-[10px] w-[10px] shrink-0 rounded-full bg-[#ece8e0]" />
            <div className="d4u-chat-shimmer-customer w-[42%] max-w-[160px] rounded-[14px] rounded-br-[4px] px-3 py-2.5">
              <div className="d4u-chat-shimmer-bar-light h-2.5 w-[76%] rounded-full" />
            </div>
          </div>
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full border border-[#ebe6dd]"
          />
        </div>
      </div>
    )
  }

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading messages"
      data-testid="live-chat-loading-skeleton"
      className="flex flex-col select-none"
    >
      <span className="sr-only">Loading messages</span>

      {/* Centered Date Hairline + Capsule */}
      <div className="mb-3.5 flex items-center gap-3 py-1" aria-hidden="true">
        <span className="h-px flex-1 bg-[#ece8e1]" />
        <span className="d4u-chat-shimmer h-4 w-20 rounded-full bg-[#f3f0ea]" />
        <span className="h-px flex-1 bg-[#ece8e1]" />
      </div>

      {/* Group 1: Support — 2 consecutive grouped bubbles (first shows 28px avatar, second reserves w-7 spacer) */}
      <div className="flex flex-col items-start" aria-hidden="true">
        <div className="mb-1.5 flex items-center gap-1.5 pl-9">
          <span className="d4u-chat-shimmer h-2.5 w-14 rounded-full" />
          <span className="d4u-chat-shimmer h-2.5 w-11 rounded-full opacity-75" />
        </div>
        <div className="flex w-full items-start justify-start gap-2">
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full"
          />
          <div className="w-[70%] max-w-[252px] rounded-2xl rounded-bl-[4px] border border-[#ebe6dd] bg-[#faf9f7] px-3.5 py-3 space-y-2">
            <div className="d4u-chat-shimmer h-2.5 w-[92%] rounded-full" />
            <div className="d4u-chat-shimmer h-2.5 w-[66%] rounded-full" />
          </div>
        </div>
        <div className="mt-1.5 flex w-full items-start justify-start gap-2">
          <span
            data-testid="live-chat-skeleton-avatar-spacer"
            className="w-7 shrink-0"
          />
          <div className="w-[54%] max-w-[198px] rounded-2xl rounded-bl-[4px] border border-[#ebe6dd] bg-[#faf9f7] px-3.5 py-3">
            <div className="d4u-chat-shimmer h-2.5 w-[84%] rounded-full" />
          </div>
        </div>
      </div>

      {/* Group 2: Customer — soft warm limestone bubble + right 28px monogram avatar placeholder */}
      <div className="mt-[18px] flex flex-col items-end" aria-hidden="true">
        <div className="mb-1.5 flex items-center gap-1.5 pr-9">
          <span className="d4u-chat-shimmer h-2.5 w-8 rounded-full opacity-80" />
          <span className="d4u-chat-shimmer h-2.5 w-11 rounded-full opacity-65" />
        </div>
        <div className="flex w-full items-start justify-end gap-2">
          <div className="flex min-w-0 flex-1 items-end justify-end gap-1.5">
            <span className="mb-[3px] inline-block h-[11px] w-[11px] shrink-0 rounded-full bg-[#ece8e0]" />
            <div className="d4u-chat-shimmer-customer w-[68%] max-w-[232px] rounded-2xl rounded-br-[4px] px-3.5 py-3 space-y-2">
              <div className="d4u-chat-shimmer-bar-light h-2.5 w-[88%] rounded-full" />
              <div className="d4u-chat-shimmer-bar-light h-2.5 w-[54%] rounded-full" />
            </div>
          </div>
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full border border-[#ebe6dd]"
          />
        </div>
      </div>

      {/* Group 3: Support — jewelry reference media card silhouette + left 28px avatar */}
      <div className="mt-[18px] flex flex-col items-start" aria-hidden="true">
        <div className="mb-1.5 flex items-center gap-1.5 pl-9">
          <span className="d4u-chat-shimmer h-2.5 w-14 rounded-full" />
          <span className="d4u-chat-shimmer h-2.5 w-12 rounded-full opacity-75" />
        </div>
        <div className="flex w-full items-start justify-start gap-2">
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full"
          />
          <div className="max-w-[76%] rounded-2xl rounded-bl-[4px] border border-[#ebe6dd] bg-[#faf9f7] p-2.5 space-y-2.5">
            <div className="d4u-chat-shimmer h-[110px] w-[176px] max-w-full rounded-[10px]" />
            <div className="d4u-chat-shimmer h-2.5 w-[136px] max-w-[82%] rounded-full" />
          </div>
        </div>
      </div>

      {/* Group 4: Customer — concise reply bubble + right 28px avatar */}
      <div className="mt-[18px] flex flex-col items-end" aria-hidden="true">
        <div className="flex w-full items-start justify-end gap-2">
          <div className="flex min-w-0 flex-1 items-end justify-end gap-1.5">
            <span className="mb-[3px] inline-block h-[11px] w-[11px] shrink-0 rounded-full bg-[#ece8e0]" />
            <div className="d4u-chat-shimmer-customer w-[54%] max-w-[184px] rounded-2xl rounded-br-[4px] px-3.5 py-3">
              <div className="d4u-chat-shimmer-bar-light h-2.5 w-[78%] rounded-full" />
            </div>
          </div>
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full border border-[#ebe6dd]"
          />
        </div>
      </div>

      {/* Group 5: Support — fills tall mobile 100dvh & full-screen viewports gracefully */}
      <div className="mt-[18px] flex flex-col items-start" aria-hidden="true">
        <div className="flex w-full items-start justify-start gap-2">
          <span
            data-testid="live-chat-skeleton-avatar"
            className="d4u-chat-shimmer h-7 w-7 shrink-0 rounded-full"
          />
          <div className="w-[62%] max-w-[224px] rounded-2xl rounded-bl-[4px] border border-[#ebe6dd] bg-[#faf9f7] px-3.5 py-3 space-y-2">
            <div className="d4u-chat-shimmer h-2.5 w-[86%] rounded-full" />
            <div className="d4u-chat-shimmer h-2.5 w-[58%] rounded-full" />
          </div>
        </div>
      </div>
    </div>
  )
}
