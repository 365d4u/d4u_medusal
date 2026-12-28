import { useState } from 'react'
import { ArrowRight, Check, ChevronDown, ShieldCheck } from 'lucide-react'

type MetalId = 'silver925' | 'gold14k' | 'gold18k'
type StoneId = 'moissanite' | 'lab_diamond' | 'natural_diamond'
type SizeId = 'medium' | 'statement' | 'oversized'

interface OptionItem<T extends string> {
  id: T
  label: string
  detail: string
  minUsd: number
  maxUsd: number
}

const METALS: readonly OptionItem<MetalId>[] = [
  { id: 'silver925', label: '925 Sterling Silver', detail: 'Rhodium or 18K vermeil finish', minUsd: 480, maxUsd: 720 },
  { id: 'gold14k', label: '14K Solid Gold', detail: 'Yellow, White, or Rose · 585 Hallmark', minUsd: 1380, maxUsd: 2150 },
  { id: 'gold18k', label: '18K Solid Gold', detail: 'Rich luxury tone · 750 Hallmark', minUsd: 1920, maxUsd: 2980 },
]

const STONES: readonly OptionItem<StoneId>[] = [
  { id: 'moissanite', label: 'VVS1 Moissanite', detail: 'D-color diamond tester pass', minUsd: 220, maxUsd: 480 },
  { id: 'lab_diamond', label: 'Lab-Grown Diamond', detail: 'DEF VVS-VS certified melee', minUsd: 680, maxUsd: 1350 },
  { id: 'natural_diamond', label: 'Natural Diamond', detail: 'Hand-matched F-G VS/VVS', minUsd: 1450, maxUsd: 2850 },
]

const SIZES: readonly OptionItem<SizeId>[] = [
  { id: 'medium', label: '35 mm Daily', detail: 'Refined weight, pairs with 3–5mm chains', minUsd: 0, maxUsd: 120 },
  { id: 'statement', label: '50 mm Statement', detail: 'Signature silhouette, balanced bail', minUsd: 280, maxUsd: 520 },
  { id: 'oversized', label: '65 mm Showpiece', detail: 'Multi-level 3D sculptural depth', minUsd: 650, maxUsd: 1180 },
]

const FAQS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: 'How does the 3D CAD approval work before casting?',
    answer:
      'Within 48 hours of receiving your sketch, logo, or photo, our bench modelers deliver multi-angle 3D renders showing exact dimensions, bail clearance, and stone layout. You can request revisions until every proportion is signed off—production never starts without your written approval.',
  },
  {
    question: 'What is the full turnaround time from concept to delivery?',
    answer:
      'Most custom pendants are completed in 12 to 20 days after 3D CAD sign-off, depending on stone setting complexity. You receive workshop progress photos at wax, raw metal casting, and final polish milestones.',
  },
  {
    question: 'Are precious metals hallmarked and stones verified?',
    answer:
      'Yes. Every 14K (585) and 18K (750) solid gold commission is stamped and XRF-verified prior to dispatch. All VVS moissanite and diamond pavé settings undergo loupe inspection and thermal/optical verification before leaving the studio.',
  },
  {
    question: 'Is worldwide shipping insured and trackable?',
    answer:
      'Every bespoke order ships via express courier with full transit insurance and signature confirmation. You receive live tracking updates directly from our studio concierge.',
  },
]

function formatUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount)
}

export default function PendantEstimatorIsland() {
  const [metal, setMetal] = useState<MetalId>('gold14k')
  const [stone, setStone] = useState<StoneId>('moissanite')
  const [size, setSize] = useState<SizeId>('statement')
  const [openFaq, setOpenFaq] = useState<number>(0)

  const selectedMetal = METALS.find((m) => m.id === metal) ?? METALS[1]!
  const selectedStone = STONES.find((s) => s.id === stone) ?? STONES[0]!
  const selectedSize = SIZES.find((z) => z.id === size) ?? SIZES[1]!

  const estMin = selectedMetal.minUsd + selectedStone.minUsd + selectedSize.minUsd
  const estMax = selectedMetal.maxUsd + selectedStone.maxUsd + selectedSize.maxUsd
  const leadTime = stone === 'natural_diamond' || size === 'oversized' ? '16–22 Days' : '12–18 Days'

  const quoteHref = `/contact?intent=custom-pendant&metal=${encodeURIComponent(metal)}&stone=${encodeURIComponent(stone)}&size=${encodeURIComponent(size)}`

  return (
    <div className="space-y-16 sm:space-y-20">
      {/* Interactive Custom Spec Reference Estimator */}
      <div className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-6 sm:p-8 lg:p-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10">
          <div className="lg:col-span-7 space-y-7">
            <div>
              <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                Specification Reference
              </p>
              <h2 className="mt-2 mb-0 text-[24px] sm:text-[30px] font-semibold leading-tight text-[#0B0B0B]">
                Estimate Your Custom Pendant Range
              </h2>
              <p className="mt-2 mb-0 text-[14px] sm:text-[15px] leading-relaxed text-[#595959]">
                Select your preferred metal, stone grade, and scale to preview a typical studio reference range before starting your 3D CAD design.
              </p>
            </div>

            {/* Metal selector */}
            <fieldset className="m-0 border-0 p-0">
              <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
                1. Precious Metal
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {METALS.map((item) => {
                  const active = item.id === metal
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setMetal(item.id)}
                      aria-pressed={active}
                      className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E5E5E5] bg-[#F6F6F6] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      <span className="block text-[14px] font-semibold">{item.label}</span>
                      <span
                        className={`mt-1 block text-[12px] leading-snug ${
                          active ? 'text-white/75' : 'text-[#595959]'
                        }`}
                      >
                        {item.detail}
                      </span>
                    </button>
                  )
                })}
              </div>
            </fieldset>

            {/* Stone selector */}
            <fieldset className="m-0 border-0 p-0">
              <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
                2. Stone Setting
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {STONES.map((item) => {
                  const active = item.id === stone
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStone(item.id)}
                      aria-pressed={active}
                      className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E5E5E5] bg-[#F6F6F6] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      <span className="block text-[14px] font-semibold">{item.label}</span>
                      <span
                        className={`mt-1 block text-[12px] leading-snug ${
                          active ? 'text-white/75' : 'text-[#595959]'
                        }`}
                      >
                        {item.detail}
                      </span>
                    </button>
                  )
                })}
              </div>
            </fieldset>

            {/* Size selector */}
            <fieldset className="m-0 border-0 p-0">
              <legend className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111] mb-3">
                3. Pendant Scale
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {SIZES.map((item) => {
                  const active = item.id === size
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSize(item.id)}
                      aria-pressed={active}
                      className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E5E5E5] bg-[#F6F6F6] text-[#111111] hover:border-[#0B0B0B]'
                      }`}
                    >
                      <span className="block text-[14px] font-semibold tabular-nums">{item.label}</span>
                      <span
                        className={`mt-1 block text-[12px] leading-snug ${
                          active ? 'text-white/75' : 'text-[#595959]'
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
          <div className="lg:col-span-5 flex flex-col justify-between rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-6 sm:p-7">
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#E5E5E5]">
                <span className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#595959]">
                  Reference Estimate
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFFFFF] border border-[#E5E5E5] px-3 py-1 text-[11px] font-medium text-[#111111] tabular-nums">
                  {leadTime}
                </span>
              </div>

              <div>
                <p className="m-0 text-[32px] sm:text-[38px] font-semibold tracking-tight text-[#0B0B0B] tabular-nums">
                  {formatUsd(estMin)} – {formatUsd(estMax)}
                </p>
                <p className="mt-1.5 mb-0 text-[12px] text-[#595959]">
                  Indicative studio estimate. Exact quote confirmed after reviewing your artwork and final gram weight.
                </p>
              </div>

              <dl className="m-0 space-y-2.5 pt-2 text-[13px] border-t border-[#E5E5E5]">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-[#595959]">Metal</dt>
                  <dd className="m-0 font-medium text-[#111111] text-right">{selectedMetal.label}</dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-[#595959]">Stones</dt>
                  <dd className="m-0 font-medium text-[#111111] text-right">{selectedStone.label}</dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-[#595959]">Scale</dt>
                  <dd className="m-0 font-medium text-[#111111] text-right tabular-nums">{selectedSize.label}</dd>
                </div>
              </dl>

              <ul className="m-0 p-0 list-none space-y-2 pt-2 text-[13px] text-[#111111]">
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" />
                  <span>Includes 48-hour 3D CAD rendering &amp; dimension check</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" />
                  <span>Custom bail sized to your exact chain width</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]" />
                  <span>Insured worldwide express courier included</span>
                </li>
              </ul>
            </div>

            <div className="mt-7 space-y-3">
              <a
                href={quoteHref}
                data-d4u-cta="pendant_estimator_quote"
                data-d4u-event="lead"
                data-d4u-placement="pdp_custom_quote"
                data-track-id="lp_primary_cta"
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-6 py-3.5 text-[14px] font-medium text-white hover:bg-[#262626] transition-colors no-underline"
              >
                <span>Request Exact 3D Quote</span>
                <ArrowRight className="h-4 w-4" />
              </a>
              <a
                href="/product-category/high-custom"
                data-d4u-cta="pendant_estimator_browse"
                data-d4u-event="view_item"
                data-d4u-placement="pdp_custom_cta"
                data-track-id="lp_secondary_cta"
                className="w-full inline-flex items-center justify-center rounded-full border border-[#0B0B0B] bg-[#FFFFFF] px-6 py-3 text-[14px] font-medium text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-colors no-underline"
              >
                Explore High Custom Collection
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible FAQ Accordion */}
      <div data-track-id="lp_faq_section" className="max-w-3xl mx-auto">
        <div className="text-center mb-8">
          <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
            Bespoke Questions
          </p>
          <h2 className="mt-2 mb-0 text-[24px] sm:text-[30px] font-semibold text-[#0B0B0B]">
            Before You Commission Your Piece
          </h2>
        </div>

        <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5] bg-[#FFFFFF]">
          {FAQS.map((faq, idx) => {
            const isOpen = openFaq === idx
            return (
              <div key={faq.question} className="p-5 sm:p-6">
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                  aria-expanded={isOpen}
                  className="w-full flex items-center justify-between gap-4 text-left bg-transparent border-0 p-0 cursor-pointer"
                >
                  <span className="text-[15px] sm:text-[16px] font-semibold text-[#0B0B0B]">
                    {faq.question}
                  </span>
                  <ChevronDown
                    className={`h-5 w-5 shrink-0 text-[#595959] transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <p className="mt-3 mb-0 text-[14px] leading-relaxed text-[#595959]">
                    {faq.answer}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
