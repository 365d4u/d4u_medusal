import {
  SmsContactDisplayValue,
  SmsTrackedContactLink,
} from '@/components/contact/SmsContactProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CheckCircle2, MessageCircle, PackageCheck } from 'lucide-react'
import { EditorialCallout } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  CRAFTSMANSHIP_SETTING_SHOWCASE,
  CUSTOM_PROCESS_STEPS,
  SITE_CONTACT_CONFIG,
} from '@/content/pages/brand'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { toSafeImageUrl } from '@/lib/media-url'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/custom-jewelry-process',
  title: 'Custom Jewelry Process',
  description:
    'Follow the 10-step 365D4U bespoke custom jewelry workflow from initial idea and $100 deposit to 3D mock-up, wax casting, hand stone setting, final videos, and insured delivery.',
})

export default function CustomJewelryProcessPage() {
  return (
    <EditorialPageShell
      eyebrow="Bespoke Atelier Workflow"
      title="Custom Jewelry Process"
      subtitle="Every 365D4U custom jewelry order is made to order. Our team confirms your idea, prepares design previews, shares production updates, and asks for your approval at key steps before moving forward."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Service', href: '/contact' },
        { label: 'Custom Jewelry Process' },
      ]}
      highlights={[
        {
          label: 'Start Design',
          value: '$100 Deposit',
          note: 'First design preview in ~3 days',
        },
        {
          label: 'Client Approvals',
          value: '3 Checkpoints',
          note: '2D sketch, 3D mock-up & final video',
        },
        {
          label: 'Production Updates',
          value: 'Weekly Videos',
          note: 'Follow casting & setting in real time',
        },
        {
          label: 'Warranty Included',
          value: '1.5 Years',
          note: 'Backed by 24/7 after-sales support',
        },
      ]}
    >
      {/* 10-Step Craftsmanship Timeline */}
      <section aria-label="10-Step Bespoke Process">
        <div className="mb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div>
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
              Step by Step
            </p>
            <h2 className="mt-1 mb-0 text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
              From Vision to Finished Heirloom
            </h2>
          </div>
          <Link
            href="/process-detail-page"
            prefetch={false}
            className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[#0B0B0B] no-underline hover:underline underline-offset-4"
          >
            <span>Compare Standard vs Priority Plans</span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>

        <ol className="m-0 p-0 list-none grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
          {CUSTOM_PROCESS_STEPS.map((step) => (
            <li
              key={step.stepNumber}
              className="flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#0B0B0B] text-[13px] font-semibold text-white tabular-nums">
                  {step.stepNumber}
                </span>
                <span className="rounded-full border border-[#E5E5E5] bg-[#F8F9FA] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#595959]">
                  {step.phase}
                </span>
              </div>
              <h3 className="mt-4 mb-2 text-[17px] font-semibold tracking-[-0.015em] text-[#0B0B0B]">
                {step.title}
              </h3>
              <p className="m-0 text-[14.5px] leading-[1.68] text-[#4A4A4A]">
                {step.description}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {/* Verified R2 Setting Craftsmanship Strip */}
      <section aria-label="Signature Stone Setting Techniques" className="mt-14">
        <div className="mb-6">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Studio Craftsmanship
          </p>
          <h2 className="mt-1 mb-2 text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            Signature Hand-Setting Techniques
          </h2>
          <p className="m-0 text-[14.5px] leading-[1.65] text-[#595959] max-w-[680px]">
            Every custom piece is hand-finished by experienced bench jewelers using precision
            wax modeling, casting, and micro-setting techniques tailored to your stone layout.
          </p>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {CRAFTSMANSHIP_SETTING_SHOWCASE.map((item) => {
            const safeSrc = toSafeImageUrl(item.src)
            if (!safeSrc) return null
            return (
              <figure
                key={item.name}
                className="m-0 overflow-hidden rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA]"
              >
                <div className="aspect-square w-full overflow-hidden bg-white p-3 flex items-center justify-center">
                  <SafeMediaImage
                    src={safeSrc}
                    alt={`${item.name} fine jewelry craftsmanship by 365D4U`}
                    className="h-full w-full object-contain block"
                    loading="lazy"
                  />
                </div>
                <figcaption className="border-t border-[#EFEFEF] px-3.5 py-2.5 text-center text-[13px] font-medium text-[#111111]">
                  {item.name}
                </figcaption>
              </figure>
            )
          })}
        </div>
      </section>

      {/* Order Updates & Action CTA */}
      <section aria-label="Order Updates & Getting Started" className="mt-14 space-y-6">
        <EditorialCallout tone="neutral" title="Order Updates & Communication">
          <p className="m-0">
            For active custom orders, we may contact you by email, WhatsApp, or SMS about
            quotes, design previews, 3D mock-ups, production updates, shipping updates, and
            customer support.
          </p>
          <p className="m-0">
            Reach us directly via iMessage / SMS at{' '}
            <SmsTrackedContactLink
              placement="custom_process"
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              <SmsContactDisplayValue />
            </SmsTrackedContactLink>
            , on WhatsApp at{' '}
            <TrackedContactLink placement="custom_process"
              href={SITE_CONTACT_CONFIG.whatsapp.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.whatsapp.displayValue}
            </TrackedContactLink>
            , or email{' '}
            <TrackedContactLink placement="custom_process"
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>
            .
          </p>
        </EditorialCallout>

        <div className="rounded-2xl border border-[#111111] bg-[#0F1014] p-6 sm:p-8 text-white">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
            <div className="max-w-[580px]">
              <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#CBD5E1]">
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-[#C9A96E]" />
                <span>Ready to begin your custom piece?</span>
              </div>
              <h2 className="mt-2 mb-2 text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] text-white">
                Get a free quote or track your custom order
              </h2>
              <p className="m-0 text-[14px] leading-[1.65] text-[#A3A9B7]">
                Send your reference photo to our concierge team for a tailored estimate, or
                sign in to review your order progress and remaining balance.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Link
                href="/contact"
                prefetch={false}
                className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-[14px] font-semibold text-[#0B0B0B] no-underline hover:bg-[#F2F2F2] transition-colors"
              >
                <MessageCircle aria-hidden="true" className="h-4 w-4" />
                <span>Start a Custom Quote</span>
              </Link>
              <Link
                href="/account/custom-orders"
                prefetch={false}
                className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-white/10 transition-colors"
              >
                <PackageCheck aria-hidden="true" className="h-4 w-4" />
                <span>View Custom Orders</span>
              </Link>
            </div>
          </div>
        </div>
      </section>
    </EditorialPageShell>
  )
}
