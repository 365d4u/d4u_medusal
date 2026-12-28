'use client'

import { formatWhatsHotTabLabel } from '@/lib/whats-hot'

export interface EditorialTabRailItem {
  id: string
  key: string
  label: string
}

export interface EditorialTabRailProps<T extends EditorialTabRailItem> {
  sectionKey: 'whats-hot' | 'collections' | 'fresh-drops'
  ariaLabel: string
  tabs: T[]
  activeTabKey: string
  onSelect: (tab: T) => void
  shelfKind?: 'tag' | 'collection'
  className?: string
}

/**
 * Shared standalone second-row pill tab rail for homepage `What's Hot` and `Collections`.
 * - Sits on its own dedicated row below `EditorialSectionHeader`, left-aligned
 * - Adapts width to content up to container width, then smoothly scrolls horizontally
 * - Strictly single-row (`flex-nowrap`, `whitespace-nowrap shrink-0`), zero line-wrapping,
 *   solid warm-stone surface (#F7F6F3 + #ECE9E2 hairline), zero backdrop-blur
 */
export function EditorialTabRail<T extends EditorialTabRailItem>({
  sectionKey,
  ariaLabel,
  tabs,
  activeTabKey,
  onSelect,
  shelfKind,
  className = 'mb-6 sm:mb-7',
}: EditorialTabRailProps<T>) {
  if (tabs.length === 0) return null

  return (
    <div
      data-editorial-tab-row={sectionKey}
      className={`${className} flex items-center min-w-0 max-w-full`}
    >
      <div
        role="tablist"
        aria-label={ariaLabel}
        data-editorial-tab-rail={sectionKey}
        data-whats-hot-tabs={sectionKey === 'whats-hot' ? 'true' : undefined}
        data-shelf-tabs={
          sectionKey === 'collections' ? (shelfKind ?? 'default') : undefined
        }
        className="bg-[#F7F6F3] border border-[#ECE9E2] rounded-full p-1 inline-flex flex-nowrap min-w-0 max-w-full items-center gap-1 overflow-x-auto no-scrollbar whitespace-nowrap"
      >
        {tabs.map((tab) => {
          const isActive = tab.key === activeTabKey
          const displayLabel = formatWhatsHotTabLabel(tab.label)
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-editorial-tab={tab.key}
              data-whats-hot-tab={
                sectionKey === 'whats-hot' ? tab.key : undefined
              }
              data-shelf-tab={
                sectionKey === 'collections' ? tab.key : undefined
              }
              onClick={() => onSelect(tab)}
              className={`rounded-full px-4 sm:px-5 py-2 text-[13px] leading-[1.2] whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1 ${
                isActive
                  ? 'bg-[#111111] text-white font-medium'
                  : 'bg-transparent text-[#525252] font-normal hover:text-[#111111]'
              }`}
            >
              {displayLabel}
            </button>
          )
        })}
      </div>
    </div>
  )
}
