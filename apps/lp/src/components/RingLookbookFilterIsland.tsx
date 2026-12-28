import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'

export interface RingLookbookCard {
  id: string
  style: 'signet' | 'pave' | 'sculptural' | 'milestone'
  styleLabel: string
  title: string
  caption: string
  metal: string
  widthMm: string
  startingPriceUsd: number
  imageUrl: string
  href: string
  tall?: boolean
}

const STYLE_FILTERS: ReadonlyArray<{ id: 'all' | RingLookbookCard['style']; label: string }> = [
  { id: 'all', label: 'All Styles' },
  { id: 'signet', label: 'Signet' },
  { id: 'pave', label: 'Pavé & Eternity' },
  { id: 'sculptural', label: 'Sculptural' },
  { id: 'milestone', label: 'Milestone' },
]

const RING_CARDS: readonly RingLookbookCard[] = [
  {
    id: 'look_signet_01',
    style: 'signet',
    styleLabel: 'Signet',
    title: 'Architectural Cushion Signet',
    caption: 'Deep-engraved family crest or monogram table with brushed bevel shoulders.',
    metal: '14K Solid Yellow Gold',
    widthMm: '12.5 mm table',
    startingPriceUsd: 1290,
    imageUrl: '/lp/images/ring-signet.svg',
    href: '/product-category/high-custom',
    tall: true,
  },
  {
    id: 'look_pave_02',
    style: 'pave',
    styleLabel: 'Pavé & Eternity',
    title: 'Emerald & Baguette Eternity',
    caption: 'Continuous calibrated baguette and emerald-cut stones set low for daily stackability.',
    metal: '18K Solid White Gold',
    widthMm: '4.8 mm band',
    startingPriceUsd: 1850,
    imageUrl: '/lp/images/ring-eternity.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'look_milestone_03',
    style: 'milestone',
    styleLabel: 'Milestone',
    title: 'Legacy Championship Signet',
    caption: 'Custom side reliefs, engraved dates, and bezel-locked center stone.',
    metal: '14K Two-Tone Gold',
    widthMm: '16.0 mm crown',
    startingPriceUsd: 2150,
    imageUrl: '/lp/images/ring-legacy.svg',
    href: '/product-category/high-custom',
    tall: true,
  },
  {
    id: 'look_sculptural_04',
    style: 'sculptural',
    styleLabel: 'Sculptural',
    title: 'Sculptural Initial Ribbon Band',
    caption: 'Organic bridged contour crafted to wrap seamlessly around a custom initial.',
    metal: '14K Rose or Yellow Gold',
    widthMm: '6.2 mm profile',
    startingPriceUsd: 980,
    imageUrl: '/lp/images/ring-sculptural.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'look_signet_05',
    style: 'signet',
    styleLabel: 'Signet',
    title: 'Monolith Bezel Statement Ring',
    caption: 'Heavy solid-back band tailored to your exact finger size with flush VVS accent.',
    metal: '18K Solid Gold',
    widthMm: '11.0 mm table',
    startingPriceUsd: 1640,
    imageUrl: '/lp/images/ring-hero.svg',
    href: '/contact?intent=custom-ring&style=signet',
  },
  {
    id: 'look_pave_06',
    style: 'pave',
    styleLabel: 'Pavé & Eternity',
    title: 'Triple-Row Micro-Pavé Dome',
    caption: 'Honeycomb under-gallery engineered for effortless comfort and bright fire.',
    metal: '14K White Gold',
    widthMm: '7.4 mm dome',
    startingPriceUsd: 1520,
    imageUrl: '/lp/images/ring-eternity.svg',
    href: '/contact?intent=custom-ring&style=pave',
  },
]

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value)
}

export default function RingLookbookFilterIsland() {
  const [activeStyle, setActiveStyle] = useState<'all' | RingLookbookCard['style']>('all')

  const filtered =
    activeStyle === 'all'
      ? RING_CARDS
      : RING_CARDS.filter((card) => card.style === activeStyle)

  return (
    <div className="space-y-8">
      {/* Filter pills */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter ring styles">
          {STYLE_FILTERS.map((filter) => {
            const active = filter.id === activeStyle
            return (
              <button
                key={filter.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveStyle(filter.id)}
                className={`rounded-full px-4 py-2 text-[13px] font-medium transition-colors cursor-pointer border ${
                  active
                    ? 'bg-[#0B0B0B] text-white border-[#0B0B0B]'
                    : 'bg-[#FFFFFF] text-[#595959] border-[#E5E5E5] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                }`}
              >
                {filter.label}
              </button>
            )
          })}
        </div>
        <p className="m-0 text-[13px] text-[#737373] tabular-nums">
          Showing {filtered.length} bespoke silhouettes
        </p>
      </div>

      {/* Pinterest-inspired vertical editorial grid */}
      <div className="columns-1 sm:columns-2 lg:columns-3 gap-6 space-y-6">
        {filtered.map((card) => (
          <article
            key={card.id}
            className="break-inside-avoid rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] overflow-hidden"
          >
            <div className={`w-full bg-[#F6F6F6] overflow-hidden ${card.tall ? 'aspect-[4/5]' : 'aspect-[4/4.3]'}`}>
              <img
                src={card.imageUrl}
                alt={card.title}
                width={600}
                height={760}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover block"
              />
            </div>

            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                <span>{card.styleLabel}</span>
                <span className="tabular-nums">{card.widthMm}</span>
              </div>

              <h3 className="m-0 text-[18px] font-semibold leading-snug text-[#0B0B0B]">
                {card.title}
              </h3>

              <p className="m-0 text-[13px] leading-relaxed text-[#595959]">
                {card.caption}
              </p>

              <div className="pt-3 border-t border-[#E5E5E5] flex items-center justify-between gap-3">
                <div>
                  <p className="m-0 text-[11px] text-[#737373]">{card.metal}</p>
                  <p className="m-0 text-[14px] font-semibold text-[#0B0B0B] tabular-nums">
                    From {formatUsd(card.startingPriceUsd)}
                  </p>
                </div>

                <a
                  href={card.href}
                  data-d4u-cta={`ring_lookbook_${card.id}`}
                  data-d4u-event="lead"
                  data-d4u-placement="pdp_custom_cta"
                  data-track-id="lp_primary_cta"
                  className="inline-flex items-center gap-1 rounded-full bg-[#0B0B0B] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#262626] transition-colors no-underline whitespace-nowrap"
                >
                  <span>Customize</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
