'use client'

import { useState } from 'react'
import {
  CHAT_EMOJI_CATEGORIES,
  QUICK_REACTION_EMOJIS,
  type ChatEmojiCategory,
} from '@/lib/live-chat'

export { CHAT_EMOJI_CATEGORIES, QUICK_REACTION_EMOJIS }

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
      className={`overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white text-[#0B0B0B] shadow-[0_12px_32px_rgba(11,11,11,0.14)] ${
        isReaction ? 'w-[min(284px,calc(100vw-40px))]' : 'w-full'
      } ${className}`}
    >
      {/* Minimalist Category Tabs */}
      <div
        role="tablist"
        aria-label="Emoji categories"
        className="flex items-center gap-1 overflow-x-auto border-b border-[#EFECE6] bg-[#FAF9F7] px-2 py-1.5"
      >
        {CHAT_EMOJI_CATEGORIES.map((category) => {
          const active = category.id === activeCategory.id
          return (
            <button
              key={category.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`live-chat-emoji-tab-${category.id}`}
              onClick={() => setActiveCategoryId(category.id)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
                active
                  ? 'bg-[#0B0B0B] text-white'
                  : 'text-[#6E6A63] hover:bg-[#EFECE6] hover:text-[#0B0B0B]'
              }`}
            >
              {category.label}
            </button>
          )
        })}
      </div>

      {/* Emoji Grid */}
      <div
        role="tabpanel"
        aria-label={activeCategory.label}
        className={`grid grid-cols-7 sm:grid-cols-8 gap-0.5 overflow-y-auto overscroll-contain p-2 ${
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
              className={`inline-flex h-8 w-full items-center justify-center rounded-lg text-[19px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
                isSelected
                  ? 'border border-[#0B0B0B] bg-[#FAF6EE]'
                  : 'border border-transparent hover:bg-[#F4F2EE]'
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
