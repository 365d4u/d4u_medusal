import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { LpMediaGalleryItem } from '../../../../../packages/contracts/src/lp-blocks'

export interface MediaGalleryIslandProps {
  items: readonly LpMediaGalleryItem[]
  filters?: ReadonlyArray<{ id: string; label: string }>
  enableFilters?: boolean
  countUnitLabel?: string
}

export default function MediaGalleryIsland({
  items,
  filters = [],
  enableFilters = true,
  countUnitLabel = 'bespoke silhouettes',
}: MediaGalleryIslandProps) {
  const [activeFilter, setActiveFilter] = useState<string>('all')

  const showFilterBar = enableFilters && filters.length > 0
  const filtered =
    !showFilterBar || activeFilter === 'all'
      ? items
      : items.filter((item) => item.category === activeFilter)

  return (
    <div className="space-y-8">
      {showFilterBar && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter styles">
            {filters.map((filter) => {
              const active = filter.id === activeFilter
              return (
                <button
                  key={filter.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveFilter(filter.id)}
                  className={`rounded-full px-4 py-2 text-[13px] font-medium transition-colors cursor-pointer border ${
                    active
                      ? 'bg-[#0B0B0B] text-white border-[#0B0B0B]'
                      : 'bg-[#FFFFFF] text-[#555555] border-[#E7E2DA] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                  }`}
                >
                  {filter.label}
                </button>
              )
            })}
          </div>
          <p className="m-0 text-[13px] text-[#737373] tabular-nums">
            Showing {filtered.length} {countUnitLabel}
          </p>
        </div>
      )}

      <div className="columns-1 sm:columns-2 lg:columns-3 gap-6 space-y-6">
        {filtered.map((card) => (
          <article
            key={card.id}
            className="break-inside-avoid rounded-xl border border-[#E7E2DA] bg-[#FFFFFF] overflow-hidden"
          >
            <div className={`w-full bg-[#F7F6F3] overflow-hidden ${card.tall ? 'aspect-[4/5]' : 'aspect-[4/4.3]'}`}>
              <img
                src={card.imageUrl}
                alt={card.imageAlt || card.title}
                width={600}
                height={760}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover block"
              />
            </div>

            <div className="p-5 space-y-3">
              {(card.categoryLabel || card.metaSecondary) && (
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8A6C34]">
                  <span>{card.categoryLabel || ''}</span>
                  {card.metaSecondary && <span className="tabular-nums text-[#737373]">{card.metaSecondary}</span>}
                </div>
              )}

              <h3 className="m-0 text-[18px] font-semibold leading-snug text-[#0B0B0B]">
                {card.title}
              </h3>

              <p className="m-0 text-[13px] leading-relaxed text-[#555555]">
                {card.caption}
              </p>

              <div className="pt-3 border-t border-[#EFECE6] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="m-0 text-[11px] text-[#737373] truncate">{card.metaPrimary}</p>
                  <p className="m-0 text-[14px] font-semibold text-[#0B0B0B] tabular-nums">
                    {card.priceLabel}
                  </p>
                </div>

                <a
                  href={card.href}
                  data-d4u-cta={card.ctaId || `gallery_${card.id}`}
                  data-d4u-event={card.ctaEvent || 'lead'}
                  data-d4u-placement={card.placement || 'pdp_custom_cta'}
                  data-d4u-product-handle={card.productHandle}
                  data-track-id="lp_primary_cta"
                  className="inline-flex items-center gap-1 rounded-full bg-[#0B0B0B] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#222222] transition-colors no-underline whitespace-nowrap shrink-0"
                >
                  <span>{card.ctaLabel || 'Customize'}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
