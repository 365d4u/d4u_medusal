import Link from 'next/link'
import { BrandHeader } from '@/components/BrandHeader'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { ConciergeCardLookup } from '@/components/ConciergeCardLookup'

const CRAFTSMANSHIP_STAGES = [
  {
    step: '01',
    title: 'Concept Sketch',
    detail:
      'Complimentary hand-drawn silhouettes, proportions, and gemstone pairing tailored to your story.',
  },
  {
    step: '02',
    title: '3D CAD Design',
    detail:
      'Complimentary high-resolution 3D studio renderings so you can inspect every setting angle before casting.',
  },
  {
    step: '03',
    title: 'Fine Jewelry Production',
    detail:
      'Master bench casting, hand stone-setting, and mirror polishing in recycled gold or platinum.',
  },
  {
    step: '04',
    title: 'Final Inspection & Insured Delivery',
    detail:
      'Detailed quality photography and video review followed by fully insured physical signature delivery.',
  },
]

export default function StudioPortalHomePage() {
  return (
    <>
      <BrandHeader active="home" />

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-10 sm:py-16 space-y-14">
        {/* Hero */}
        <section className="maison-card overflow-hidden p-7 sm:p-12 lg:p-14 relative">
          <div className="max-w-3xl space-y-6">
            <p className="text-[11px] font-semibold tracking-[0.24em] uppercase text-[#A88443]">
              365D4U Bespoke Fine Jewelry Portal
            </p>
            <h1 className="font-editorial text-3xl sm:text-5xl leading-[1.14] text-[#171513]">
              Bespoke Fine Jewelry, Crafted Stage by Stage With Transparent Milestones.
            </h1>
            <p className="text-base sm:text-lg text-[#5D564E] leading-relaxed max-w-2xl">
              Follow your handcrafted piece from complimentary concept sketches and 3D previews through insured physical delivery—with flexible payments via PayPal, PayPal Pay Later, Credit Card, and Apple Pay.
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
              <Link
                href="/account/custom-orders"
                className="maison-btn-primary text-base px-6 py-3.5"
              >
                Sign In to My Custom Orders
              </Link>
              <a
                href="#concierge-card-entry"
                className="maison-btn-secondary text-base px-6 py-3.5"
              >
                Open Concierge Payment Card
              </a>
            </div>
          </div>

          <div className="mt-10 pt-8 border-t border-[#E8E2D8] grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm">
            <div>
              <p className="font-editorial text-base text-[#171513]">
                Insured Physical Delivery
              </p>
              <p className="mt-1 text-xs text-[#5D564E] leading-relaxed">
                Every commission is a physical fine jewelry creation delivered with full transit insurance and adult signature.
              </p>
            </div>
            <div>
              <p className="font-editorial text-base text-[#171513]">
                PayPal &amp; Pay Later Supported
              </p>
              <p className="mt-1 text-xs text-[#5D564E] leading-relaxed">
                Contribute toward milestones at your pace or settle your full bespoke balance via PayPal, Pay Later, Card, or Apple Pay.
              </p>
            </div>
            <div>
              <p className="font-editorial text-base text-[#171513]">
                Complimentary Design Previews
              </p>
              <p className="mt-1 text-xs text-[#5D564E] leading-relaxed">
                Concept sketches and 3D CAD previews are complimentary milestones included with your custom jewelry commission.
              </p>
            </div>
          </div>
        </section>

        {/* Concierge Payment Card Quick Entry */}
        <section
          id="concierge-card-entry"
          className="maison-card p-6 sm:p-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center"
        >
          <div className="lg:col-span-5 space-y-2">
            <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
              Direct Concierge Checkout
            </p>
            <h2 className="font-editorial text-2xl text-[#171513]">
              Have a Concierge Payment Card Link?
            </h2>
            <p className="text-sm text-[#5D564E] leading-relaxed">
              Paste the private payment card link or token shared by your jewelry advisor to review selected pieces and complete checkout in one step.
            </p>
          </div>
          <div className="lg:col-span-7">
            <ConciergeCardLookup />
          </div>
        </section>

        {/* Four-Stage Craftsmanship Promise */}
        <section className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
                The Atelier Process
              </p>
              <h2 className="mt-1 font-editorial text-2xl sm:text-3xl text-[#171513]">
                Four Stages From Sketch to Insured Arrival
              </h2>
            </div>
            <Link
              href="/account/custom-orders"
              className="text-sm font-medium text-[#A88443] hover:underline"
            >
              Track an existing piece →
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {CRAFTSMANSHIP_STAGES.map((stage) => (
              <div
                key={stage.step}
                className="maison-card p-6 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#F7F1E4] border border-[#C4A265]/40 text-xs font-semibold text-[#A88443] tabular-nums">
                    {stage.step}
                  </span>
                  <h3 className="font-editorial text-lg text-[#171513]">
                    {stage.title}
                  </h3>
                  <p className="text-xs sm:text-sm text-[#5D564E] leading-relaxed">
                    {stage.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <ComplianceAssurance />
      </main>
    </>
  )
}
