import {
  SmsContactDisplayValue,
  SmsTrackedContactLink,
} from '@/components/contact/SmsContactProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Mail, MessageCircle, Package } from 'lucide-react'
import { EditorialCallout } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SITE_CONTACT_CONFIG, TRADE_IN_STEPS } from '@/content/pages/brand'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/trade-in-program-for-returning-customers',
  title: 'Trade-In Program for Returning Customers',
  description:
    'Returning 365D4U customers can trade in eligible past custom pieces over $500 for $80–$200 credit toward a new custom piece over $800.',
})

export default function TradeInProgramPage() {
  return (
    <EditorialPageShell
      eyebrow="Returning Client Privilege"
      title="Trade-In Program for Returning Customers"
      subtitle="All returning 365D4U customers are welcome to join our Trade-In Program and apply $80 to $200 in verified trade-in credit toward your next custom piece."
      metaNote="Program validity window: Valid now through Feb 28."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Information', href: '/about' },
        { label: 'Trade-In Program' },
      ]}
      highlights={[
        {
          label: 'Eligibility Floor',
          value: 'Over $500',
          note: 'Original single item or combined orders',
        },
        {
          label: 'Trade-In Credit',
          value: '$80 – $200',
          note: 'Determined by condition inspection',
        },
        {
          label: 'New Order Minimum',
          value: 'Over $800',
          note: 'Single-use credit on a new custom piece',
        },
        {
          label: 'Gift Stacking',
          value: 'Chain Gift OK',
          note: 'Pairs with free stainless steel chain gifts',
        },
      ]}
      maxWidth="narrow"
    >
      {/* Structured Eligibility & Rules Cards */}
      <section aria-label="Trade-In Program Rules" className="space-y-4">
        {TRADE_IN_STEPS.map((step) => (
          <div
            key={step.number}
            className="rounded-2xl border border-[#E5E5E5] bg-white p-6"
          >
            <div className="flex items-start gap-4">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-[13px] font-semibold text-white tabular-nums">
                {step.number}
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.015em] text-[#0B0B0B]">
                  {step.title}
                </h2>
                <ul className="mt-3 mb-0 pl-5 space-y-2 list-disc text-[14.5px] leading-[1.68] text-[#404040] marker:text-[#999999]">
                  {step.bullets.map((bullet, idx) => (
                    <li key={idx}>{bullet}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ))}
      </section>

      {/* Return Shipping Callout */}
      <section aria-label="Return Shipping Terms" className="mt-8">
        <EditorialCallout tone="neutral" title="Return Shipping">
          <div className="flex items-start gap-2.5">
            <Package aria-hidden="true" className="h-4 w-4 shrink-0 mt-1 text-[#0B0B0B]" />
            <p className="m-0">
              We can help arrange the return shipping method for your trade-in piece, while
              the return shipping cost is covered by the customer. Please wait for our
              photo/video eligibility and credit confirmation before shipping your item.
            </p>
          </div>
        </EditorialCallout>
      </section>

      {/* CTA Box */}
      <section aria-label="Start Your Trade-In" className="mt-8">
        <div className="rounded-2xl border border-[#111111] bg-[#0F1014] p-6 sm:p-8 text-white">
          <h2 className="m-0 text-[21px] sm:text-[24px] font-semibold tracking-[-0.02em] text-white">
            Ready to check your eligibility and start your trade-in?
          </h2>
          <p className="mt-2.5 mb-5 text-[14.5px] leading-[1.65] text-[#CBD5E1]">
            Send us clear photos and a short video of your previous 365D4U custom piece
            along with your original order reference so our team can confirm your trade-in
            credit.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/contact"
              prefetch={false}
              className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-[14px] font-semibold text-[#0B0B0B] no-underline hover:bg-[#F2F2F2] transition-colors"
            >
              <span>Check Eligibility</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
            <SmsTrackedContactLink
              placement="trade_in"
              className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors"
            >
              <MessageCircle aria-hidden="true" className="h-4 w-4" />
              <span>
                {SITE_CONTACT_CONFIG.imessageSms.label}{' '}
                <SmsContactDisplayValue />
              </span>
            </SmsTrackedContactLink>
            <TrackedContactLink placement="trade_in"
              href={SITE_CONTACT_CONFIG.whatsapp.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors"
            >
              <MessageCircle aria-hidden="true" className="h-4 w-4" />
              <span>
                {SITE_CONTACT_CONFIG.whatsapp.label}{' '}
                {SITE_CONTACT_CONFIG.whatsapp.displayValue}
              </span>
            </TrackedContactLink>
            <TrackedContactLink placement="trade_in"
              href={SITE_CONTACT_CONFIG.email.href}
              className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors"
            >
              <Mail aria-hidden="true" className="h-4 w-4" />
              <span>{SITE_CONTACT_CONFIG.email.displayValue}</span>
            </TrackedContactLink>
          </div>
        </div>
      </section>
    </EditorialPageShell>
  )
}
