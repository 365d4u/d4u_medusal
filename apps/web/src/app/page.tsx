import Link from 'next/link'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { ConciergeCardLookup } from '@/components/ConciergeCardLookup'
import { PageContainer } from '@/components/layout/PageContainer'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink, buttonClassName } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

const CRAFTSMANSHIP_STAGES = [
  {
    step: '01',
    title: 'Concept Sketch',
    detail:
      'Complimentary hand-drawn silhouettes, proportions, and stone layout direction tailored to your design.',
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
      'Master bench casting, precision hand stone-setting, and mirror polishing in precious metals.',
  },
  {
    step: '04',
    title: 'Final Inspection & Insured Delivery',
    detail:
      'Quality photography and inspection video followed by insured worldwide physical signature delivery.',
  },
]

export default function StudioPortalHomePage() {
  return (
    <PageContainer className="space-y-12 sm:space-y-16">
      {/* Hero */}
      <Card padding="lg" className="relative overflow-hidden">
        <div className="max-w-3xl space-y-6">
          <Badge variant="dark">365D4U Custom Jewelry Portal</Badge>
          <h1 className="text-3xl sm:text-5xl font-bold tracking-[-0.03em] leading-[1.1] text-[#0B0B0B]">
            Custom Fine Jewelry, Crafted Stage by Stage With Transparent Milestones.
          </h1>
          <p className="text-sm sm:text-base text-[#595959] leading-relaxed max-w-2xl">
            Follow your custom piece from complimentary concept sketches and 3D CAD previews through insured worldwide physical delivery—with flexible payments via PayPal, Credit Card, and Apple Pay.
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1">
            <ButtonLink href="/account/custom-orders" variant="primary" size="lg">
              Sign In to My Custom Orders
            </ButtonLink>
            <a
              href="#concierge-card-entry"
              className={buttonClassName({ variant: 'secondary', size: 'lg' })}
            >
              Open Payment Card
            </a>
          </div>
        </div>

        <div className="mt-10 pt-8 border-t border-[#E5E5E5] grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm">
          <div>
            <p className="font-semibold text-[#0B0B0B]">
              Insured Worldwide Delivery
            </p>
            <p className="mt-1 text-xs text-[#595959] leading-relaxed">
              Every commission is a physical fine jewelry piece delivered with full transit insurance and signature confirmation.
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#0B0B0B]">
              Flexible Milestone Payments
            </p>
            <p className="mt-1 text-xs text-[#595959] leading-relaxed">
              Fund milestones at your pace or settle your full custom balance via PayPal (including Pay Later inside PayPal), Card, or Apple Pay.
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#0B0B0B]">
              Complimentary Design Previews
            </p>
            <p className="mt-1 text-xs text-[#595959] leading-relaxed">
              Concept sketches and 3D CAD previews are complimentary milestones included with your physical custom jewelry piece.
            </p>
          </div>
        </div>
      </Card>

      {/* Direct Payment Card Lookup */}
      <section id="concierge-card-entry">
        <Card tone="subtle" padding="lg" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-5 space-y-2">
            <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
              Direct Concierge Checkout
            </p>
            <h2 className="text-2xl font-bold text-[#0B0B0B]">
              Have a Payment Card Link?
            </h2>
            <p className="text-sm text-[#595959] leading-relaxed">
              Paste the private payment card link or token shared by your 365D4U advisor to review your selected pieces and complete payment in one step.
            </p>
          </div>
          <div className="lg:col-span-7">
            <ConciergeCardLookup />
          </div>
        </Card>
      </section>

      {/* Four-Stage Process */}
      <section id="studio-process" className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
              Craftsmanship Workflow
            </p>
            <h2 className="mt-1 text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
              Four Stages From Sketch to Insured Arrival
            </h2>
          </div>
          <Link
            href="/account/custom-orders"
            className="text-sm font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75"
          >
            Track an existing piece →
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {CRAFTSMANSHIP_STAGES.map((stage) => (
            <Card key={stage.step} padding="md" className="flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#0B0B0B] text-white text-xs font-semibold tabular-nums">
                  {stage.step}
                </span>
                <h3 className="text-base font-semibold text-[#0B0B0B]">
                  {stage.title}
                </h3>
                <p className="text-xs sm:text-sm text-[#595959] leading-relaxed">
                  {stage.detail}
                </p>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <ComplianceAssurance />
    </PageContainer>
  )
}
