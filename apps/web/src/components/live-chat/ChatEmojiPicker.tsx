'use client'

import { useState } from 'react'
import {
  CHAT_EMOJI_CATEGORIES,
  QUICK_REACTION_EMOJIS,
  type ChatEmojiCategory,
} from '@/lib/live-chat'

export { CHAT_EMOJI_CATEGORIES, QUICK_REACTION_EMOJIS }

const CATEGORY_TAB_LABELS: Readonly<Record<ChatEmojiCategory['id'], string>> = {
  popular: 'POPULAR',
  jewelry_gifts: 'JEWELRY',
  hands_ok: 'HANDS',
  time_shipping: 'STATUS',
}

export interface ChatEmojiPickerProps {
  mode: 'composer' | 'reaction'
  onSelect: (emoji: string) => void
  selectedEmoji?: string | null
  className?: string
}

export function ChatEmojiPicker({
  mode,
  onSelect,
  selectedEmoji = null,
  className = '',
}: ChatEmojiPickerProps) {
  const [activeCategoryId, setActiveCategoryId] =
    useState<ChatEmojiCategory['id']>('popular')

  const activeCategory =
    CHAT_EMOJI_CATEGORIES.find((cat) => cat.id === activeCategoryId) ??
    CHAT_EMOJI_CATEGORIES[0]

  const isReaction = mode === 'reaction'

  return (
    <div
      role="dialog"
      aria-label={isReaction ? 'Choose a reaction' : 'Emoji picker'}
      data-testid={
        isReaction ? 'live-chat-reaction-emoji-picker' : 'live-chat-composer-emoji-picker'
      }
      className={`overflow-hidden rounded-[14px] border border-[#dfd9cf] bg-white text-[#0b0b0b] shadow-[0_14px_34px_rgba(11,11,11,0.10)] ${
        isReaction ? 'w-[min(284px,calc(100vw-40px))]' : 'w-full'
      } ${className}`}
    >
      {/* Haute Atelier Uppercase Wide-Tracked Category Tabs */}
      <div
        role="tablist"
        aria-label="Emoji categories"
        className="flex items-center gap-1 overflow-x-auto border-b border-[#ebe6de] bg-[#fcfbf9] px-2.5 pt-1.5"
      >
        {CHAT_EMOJI_CATEGORIES.map((category) => {
          const active = category.id === activeCategory.id
          return (
            <button
              key={category.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={category.label}
              data-testid={`live-chat-emoji-tab-${category.id}`}
              onClick={() => setActiveCategoryId(category.id)}
              className={`shrink-0 border-b-[1.5px] px-2 pb-1.5 pt-1 text-[10px] font-medium uppercase tracking-[0.11em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${
                active
                  ? 'border-[#0b0b0b] text-[#0b0b0b]'
                  : 'border-transparent text-[#8a8278] hover:text-[#0b0b0b]'
              }`}
            >
              {CATEGORY_TAB_LABELS[category.id]}
            </button>
          )
        })}
      </div>

      {/* Emoji Grid */}
      <div
        role="tabpanel"
        aria-label={activeCategory.label}
        className={`grid grid-cols-7 sm:grid-cols-8 gap-0.5 overflow-y-auto overscroll-contain bg-white p-2 ${
          isReaction ? 'max-h-[168px]' : 'max-h-[196px]'
        }`}
      >
        {activeCategory.emojis.map((emoji) => {
          const isSelected = isReaction && selectedEmoji === emoji
          return (
            <button
              key={`${activeCategory.id}-${emoji}`}
              type="button"
              aria-label={isReaction ? `React with ${emoji}` : `Insert ${emoji}`}
              aria-pressed={isReaction ? isSelected : undefined}
              data-testid={`live-chat-emoji-item-${emoji}`}
              onClick={() => onSelect(emoji)}
              className={`inline-flex h-8 w-full items-center justify-center rounded-[8px] text-[18px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${
                isSelected
                  ? 'border border-[#0b0b0b] bg-[#faf9f6]'
                  : 'border border-transparent hover:bg-[#f4f2ee]'
              }`}
            >
              <span aria-hidden="true">{emoji}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
