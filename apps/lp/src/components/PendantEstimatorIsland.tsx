import { useState } from 'react'
import { ArrowRight, Check, ShieldCheck } from 'lucide-react'
import type { LpCtaConfig, LpEstimatorOption } from '../../../../packages/contracts/src/lp-blocks'

export interface PendantEstimatorIslandProps {
  variant?: 'split-calculator' | 'compact-card'
  eyebrow?: string
  title?: string
  subtitle?: string
  intent?: string
  metalHeading?: string
  stoneHeading?: string
  sizeHeading?: string
  metals?: readonly LpEstimatorOption[]
  stones?: readonly LpEstimatorOption[]
  sizes?: readonly LpEstimatorOption[]
  defaultMetalId?: string
  defaultStoneId?: string
  defaultSizeId?: string
  standardLeadTime?: string
  extendedLeadTime?: string
  guarantees?: readonly string[]
  primaryCtaLabel?: string
  primaryCtaId?: string
  secondaryCta?: LpCtaConfig
  disclaimer?: string
}

const DEFAULT_METALS: readonly LpEstimatorOption[] = [
  { id: 'silver925', label: '925 Sterling Silver', detail: 'Rhodium or 18K vermeil finish', minUsd: 480, maxUsd: 720 },
  { id: 'gold14k', label: '14K Solid Gold', detail: 'Yellow, White, or Rose · 585 Hallmark', minUsd: 1380, maxUsd: 2150 },
  { id: 'gold18k', label: '18K Solid Gold', detail: 'Rich luxury tone · 750 Hallmark', minUsd: 1920, maxUsd: 2980 },
]

const DEFAULT_STONES: readonly LpEstimatorOption[] = [
  { id: 'moissanite', label: 'VVS1 Moissanite', detail: 'D-color diamond tester pass', minUsd: 220, maxUsd: 480 },
  { id: 'lab_diamond', label: 'Lab-Grown Diamond', detail: 'DEF VVS-VS certified melee', minUsd: 680, maxUsd: 1350 },
  { id: 'natural_diamond', label: 'Natural Diamond', detail: 'Hand-matched F-G VS/VVS', minUsd: 1450, maxUsd: 2850 },
]

const DEFAULT_SIZES: readonly LpEstimatorOption[] = [
  { id: 'medium', label: '35 mm Daily', detail: 'Refined weight, pairs with 3–5mm chains', minUsd: 0, maxUsd: 120 },
  { id: 'statement', label: '50 mm Statement', detail: 'Signature silhouette, balanced bail', minUsd: 280, maxUsd: 520 },
  { id: 'oversized', label: '65 mm Showpiece', detail: 'Multi-level 3D sculptural depth', minUsd: 650, maxUsd: 1180 },
]

const DEFAULT_GUARANTEES = [
  'Includes 48-hour 3D CAD rendering & dimension check',
  'Custom bail sized to your exact chain width',
  'Insured worldwide express courier included',
] as const

function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount)
}

export default function PendantEstimatorIsland({
  variant = 'split-calculator',
  eyebrow = 'Specification Reference',
  title = 'Estimate Your Custom Pendant Range',
  subtitle = 'Select your preferred metal, stone grade, and scale to preview a typical studio reference range before starting your 3D CAD design.',
  intent = 'custom-pendant',
  metalHeading = '1. Precious Metal',
  stoneHeading = '2. Stone Setting',
  sizeHeading = '3. Pendant Scale',
  metals = DEFAULT_METALS,
  stones = DEFAULT_STONES,
  sizes = DEFAULT_SIZES,
  defaultMetalId,
  defaultStoneId,
  defaultSizeId,
  standardLeadTime = '12–18 Days',
  extendedLeadTime = '16–22 Days',
  guarantees = DEFAULT_GUARANTEES,
  primaryCtaLabel = 'Request Exact 3D Quote',
  primaryCtaId = 'pendant_estimator_quote',
  secondaryCta = {
    label: 'Explore High Custom Collection',
    href: '/product-category/high-custom',
    ctaId: 'pendant_estimator_browse',
    event: 'view_item',
    placement: 'pdp_custom_cta',
    trackId: 'lp_secondary_cta',
  },
  disclaimer = 'Indicative studio estimate. Exact quote confirmed after reviewing your artwork and final gram weight.',
}: PendantEstimatorIslandProps) {
  const initialMetal = metals.find((m) => m.id === defaultMetalId)?.id ?? metals[1]?.id ?? metals[0]?.id ?? 'gold14k'
  const initialStone = stones.find((s) => s.id === defaultStoneId)?.id ?? stones[0]?.id ?? 'moissanite'
  const initialSize = sizes.find((z) => z.id === defaultSizeId)?.id ?? sizes[1]?.id ?? sizes[0]?.id ?? 'statement'

  const [metal, setMetal] = useState<string>(initialMetal)
  const [stone, setStone] = useState<string>(initialStone)
  const [size, setSize] = useState<string>(initialSize)

  const selectedMetal = metals.find((m) => m.id === metal) ?? metals[0]!
  const selectedStone = stones.find((s) => s.id === stone) ?? stones[0]!
  const selectedSize = sizes.find((z) => z.id === size) ?? sizes[0]!

  const estMin = selectedMetal.minUsd + selectedStone.minUsd + selectedSize.minUsd
  const estMax = selectedMetal.maxUsd + selectedStone.maxUsd + selectedSize.maxUsd
  const isExtended =
    selectedStone.id === stones[stones.length - 1]?.id ||
    selectedSize.id === sizes[sizes.length - 1]?.id
  const leadTime = isExtended ? extendedLeadTime : standardLeadTime

  const quoteHref = `/contact?intent=${encodeURIComponent(intent)}&metal=${encodeURIComponent(selectedMetal.id)}&stone=${encodeURIComponent(selectedStone.id)}&size=${encodeURIComponent(selectedSize.id)}`

  if (variant === 'compact-card') {
    return (
      <div className="rounded-xl border border-[#E7E2DA] bg-[#F7F6F3] overflow-hidden">
        <div className="p-6 sm:p-8 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
            <div>
              <p className="m-0 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-[#8A6C34]">
                {eyebrow}
              </p>
              <h2 className="mt-1.5 mb-0 text-[24px] sm:text-[28px] font-semibold leading-tight text-[#0B0B0B]">
                {title}
              </h2>
            </div>
            <span className="inline-flex items-center self-start rounded-full border border-[#E5D7BC] bg-[#FAF7F0] px-3 py-1 text-[11.5px] font-medium text-[#8A6C34] tabular-nums">
              Turnaround: {leadTime}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div>
              <p className="m-0 mb-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#555555]">
                {metalHeading}
              </p>
              <div className="flex flex-wrap gap-2">
                {metals.map((item) => {
                  const active = item.id === selectedMetal.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setMetal(item.id)}
                      aria-pressed={active}
                      className={`rounded-full border px-3.5 py-2 text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E7E2DA] bg-[#FFFFFF] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      {item.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div>
              <p className="m-0 mb-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#555555]">
                {stoneHeading}
              </p>
              <div className="flex flex-wrap gap-2">
                {stones.map((item) => {
                  const active = item.id === selectedStone.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStone(item.id)}
                      aria-pressed={active}
                      className={`rounded-full border px-3.5 py-2 text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E7E2DA] bg-[#FFFFFF] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      {item.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div>
              <p className="m-0 mb-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[#555555]">
                {sizeHeading}
              </p>
              <div className="flex flex-wrap gap-2">
                {sizes.map((item) => {
                  const active = item.id === selectedSize.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSize(item.id)}
                      aria-pressed={active}
                      className={`rounded-full border px-3.5 py-2 text-[12.5px] font-medium transition-colors cursor-pointer tabular-nums ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E7E2DA] bg-[#FFFFFF] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      {item.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="bg-[#0B0B0B] text-white px-6 sm:px-8 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="m-0 text-[11px] uppercase tracking-[0.14em] text-[#C9A96E]">
              Estimated Studio Range
            </p>
            <p className="m-0 mt-0.5 text-[26px] sm:text-[30px] font-semibold text-white tabular-nums">
              {formatUsd(estMin)} – {formatUsd(estMax)}
            </p>
          </div>
          <a
            href={quoteHref}
            data-d4u-cta={primaryCtaId}
            data-d4u-event="lead"
            data-d4u-placement="pdp_custom_quote"
            data-track-id="lp_primary_cta"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-[#FFFFFF] px-6 py-3 text-[13.5px] font-semibold text-[#0B0B0B] hover:bg-[#EFECE6] transition-colors no-underline whitespace-nowrap"
          >
            <span>{primaryCtaLabel}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-[#E7E2DA] bg-[#FFFFFF] p-6 sm:p-8 lg:p-10">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10">
        <div className="lg:col-span-7 space-y-7">
          <div>
            <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#8A6C34]">
              {eyebrow}
            </p>
            <h2 className="mt-2 mb-0 text-[24px] sm:text-[30px] font-semibold leading-tight text-[#0B0B0B]">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-2 mb-0 text-[14px] sm:text-[15px] leading-relaxed text-[#555555]">
                {subtitle}
              </p>
            )}
          </div>

          <fieldset className="m-0 border-0 p-0">
            <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
              {metalHeading}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {metals.map((item) => {
                const active = item.id === selectedMetal.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMetal(item.id)}
                    aria-pressed={active}
                    className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                        : 'border-[#E7E2DA] bg-[#F7F6F3] text-[#111111] hover:border-[#0B0B0B]'
                    }`}
                  >
                    <span className="block text-[14px] font-semibold">{item.label}</span>
                    <span
                      className={`mt-1 block text-[12px] leading-snug ${
                        active ? 'text-white/75' : 'text-[#555555]'
                      }`}
                    >
                      {item.detail}
                    </span>
                  </button>
                )
              })}
            </div>
          </fieldset>

          <fieldset className="m-0 border-0 p-0">
            <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
              {stoneHeading}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {stones.map((item) => {
                const active = item.id === selectedStone.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStone(item.id)}
                    aria-pressed={active}
                    className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                        : 'border-[#E7E2DA] bg-[#F7F6F3] text-[#111111] hover:border-[#0B0B0B]'
                    }`}
                  >
                    <span className="block text-[14px] font-semibold">{item.label}</span>
                    <span
                      className={`mt-1 block text-[12px] leading-snug ${
                        active ? 'text-white/75' : 'text-[#555555]'
                      }`}
                    >
                      {item.detail}
                    </span>
                  </button>
                )
              })}
            </div>
          </fieldset>

          <fieldset className="m-0 border-0 p-0">
            <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
              {sizeHeading}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {sizes.map((item) => {
                const active = item.id === selectedSize.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSize(item.id)}
                    aria-pressed={active}
                    className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                        : 'border-[#E7E2DA] bg-[#F7F6F3] text-[#111111] hover:border-[#0B0B0B]'
                    }`}
                  >
                    <span className="block text-[14px] font-semibold tabular-nums">{item.label}</span>
                    <span
                      className={`mt-1 block text-[12px] leading-snug ${
                        active ? 'text-white/75' : 'text-[#555555]'
                      }`}
                    >
                      {item.detail}
                    </span>
                  </button>
                )
              })}
            </div>
          </fieldset>
        </div>

        {/* Summary panel */}
        <div className="lg:col-span-5 flex flex-col justify-between rounded-xl border border-[#E7E2DA] bg-[#F7F6F3] p-6 sm:p-7">
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#E7E2DA]">
              <span className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#555555]">
                Reference Estimate
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF7F0] border border-[#E5D7BC] px-3 py-1 text-[11px] font-medium text-[#8A6C34] tabular-nums">
                {leadTime}
              </span>
            </div>

            <div>
              <p className="m-0 text-[32px] sm:text-[38px] font-semibold tracking-tight text-[#0B0B0B] tabular-nums">
                {formatUsd(estMin)} – {formatUsd(estMax)}
              </p>
              {disclaimer && (
                <p className="mt-1.5 mb-0 text-[12px] text-[#555555]">{disclaimer}</p>
              )}
            </div>

            <dl className="m-0 space-y-2.5 pt-2 text-[13px] border-t border-[#E7E2DA]">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#555555]">Metal</dt>
                <dd className="m-0 font-medium text-[#111111] text-right">{selectedMetal.label}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#555555]">Stones</dt>
                <dd className="m-0 font-medium text-[#111111] text-right">{selectedStone.label}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[#555555]">Scale</dt>
                <dd className="m-0 font-medium text-[#111111] text-right tabular-nums">{selectedSize.label}</dd>
              </div>
            </dl>

            <ul className="m-0 p-0 list-none space-y-2 pt-2 text-[13px] text-[#111111]">
              {guarantees.map((line, idx) => (
                <li key={line} className="flex items-start gap-2">
                  {idx === guarantees.length - 1 ? (
                    <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" aria-hidden="true" />
                  ) : (
                    <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" aria-hidden="true" />
                  )}
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-7 space-y-3">
            <a
              href={quoteHref}
              data-d4u-cta={primaryCtaId}
              data-d4u-event="lead"
              data-d4u-placement="pdp_custom_quote"
              data-track-id="lp_primary_cta"
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-6 py-3.5 text-[14px] font-medium text-white hover:bg-[#222222] transition-colors no-underline"
            >
              <span>{primaryCtaLabel}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
            {secondaryCta && (
              <a
                href={secondaryCta.href}
                data-d4u-cta={secondaryCta.ctaId}
                data-d4u-event={secondaryCta.event ?? 'view_item'}
                data-d4u-placement={secondaryCta.placement ?? 'pdp_custom_cta'}
                data-track-id={secondaryCta.trackId ?? 'lp_secondary_cta'}
                className="w-full inline-flex items-center justify-center rounded-full border border-[#0B0B0B] bg-[#FFFFFF] px-6 py-3 text-[14px] font-medium text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-colors no-underline"
              >
                {secondaryCta.label}
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
