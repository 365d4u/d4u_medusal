import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Check, MessageCircle, PackageCheck } from 'lucide-react'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { PROCESS_PAYMENT_PLANS } from '@/content/pages/brand'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/process-detail-page',
  title: 'Process & Payment Plan Details',
  description:
    'Compare 365D4U Standard Plan, Priority Plan (10-day production), and Full Payment direct production timelines for bespoke custom jewelry orders.',
})

export default function ProcessDetailPage() {
  return (
    <EditorialPageShell
      eyebrow="Payment & Production Speeds"
      title="Process Details"
      subtitle="Choose the deposit and production pace that fits your timeline—whether you want milestone approvals with a $100 deposit or direct factory production."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Custom Jewelry Process', href: '/custom-jewelry-process' },
        { label: 'Process Details' },
      ]}
    >
      <section aria-label="Payment and Production Plans" data-track-id="custom_process_section">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {PROCESS_PAYMENT_PLANS.map((plan) => (
            <div
              key={plan.id}
              className={`flex flex-col rounded-2xl border p-6 sm:p-7 ${
                plan.highlighted
                  ? 'border-[#0B0B0B] bg-[#FAFAFA] shadow-[0_6px_24px_rgba(0,0,0,0.06)]'
                  : 'border-[#E5E5E5] bg-white'
              }`}
            >
              <span
                className={`inline-flex w-fit items-center rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] ${
                  plan.highlighted
                    ? 'bg-[#0B0B0B] text-white'
                    : 'bg-[#F3F4F6] text-[#525252]'
                }`}
              >
                {plan.badge}
              </span>
              <h2 className="mt-4 mb-2 text-[22px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                {plan.title}
              </h2>
              <p className="m-0 text-[14px] leading-[1.6] text-[#595959]">
                {plan.summary}
              </p>

              <ol className="mt-6 mb-0 p-0 list-none space-y-3.5 border-t border-[#EAEAEA] pt-5 flex-1">
                {plan.steps.map((step, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-[14px] leading-[1.6] text-[#262626]">
                    <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F0F0F0] text-[#0B0B0B]">
                      <Check aria-hidden="true" className="h-3 w-3" />
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6">
          <div>
            <h2 className="m-0 text-[17px] font-semibold text-[#0B0B0B]">
              Want the full 10-step crafting overview?
            </h2>
            <p className="mt-1 mb-0 text-[14px] text-[#595959]">
              Review every design preview, 3D mock-up, casting, and after-sales stage.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/custom-jewelry-process"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-4 py-2 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
            >
              <span>10-Step Process</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/contact"
              prefetch={false}
              data-track-id="get_price_cta"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0B0B0B] px-4 py-2 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
            >
              <MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Confirm Your Plan</span>
            </Link>
            <Link
              href="/account/products"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-4 py-2 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
            >
              <PackageCheck aria-hidden="true" className="h-3.5 w-3.5" />
              <span>View Custom Orders</span>
            </Link>
          </div>
        </div>
      </section>
    </EditorialPageShell>
  )
}
