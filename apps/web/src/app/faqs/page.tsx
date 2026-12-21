import {
  SmsContactDisplayValue,
  SmsTrackedContactLink,
} from '@/components/contact/SmsContactProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'
import { EditorialCallout } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import {
  buildFaqJsonLd,
  FAQ_ITEMS,
  FAQ_OVERVIEW_PARAGRAPHS,
  type FaqItem,
} from '@/content/pages/faqs'
import { buildEditorialMetadata, serializeJsonLd } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/faqs',
  title: 'Frequently Asked Questions',
  description:
    'Answers on starting a custom jewelry order with 365D4U, milestone payment plans, 2–4 week turnaround times, 14K/18K gold plating durability, GRA certificates, and chain care.',
})

const FAQ_CATEGORIES: readonly FaqItem['category'][] = [
  'Custom Orders & Design',
  'Payment & Production',
  'Materials & Care',
] as const

export default function FaqsPage() {
  const faqJsonLd = buildFaqJsonLd()

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqJsonLd) }}
      />
      <EditorialPageShell
        eyebrow="Client Support & Knowledge Base"
        title="Frequently Asked Questions"
        subtitle="Everything you need to know about commissioning a custom piece, our milestone payment schedule, turnaround times, gold plating longevity, and care."
        breadcrumbs={[
          { label: 'Home', href: '/' },
          { label: 'Service', href: '/contact' },
          { label: 'FAQs' },
        ]}
        highlights={[
          {
            label: 'First Deposit',
            value: '$100',
            note: 'Starts design preview in 3 days',
          },
          {
            label: 'Usual Turnaround',
            value: '2–4 Weeks',
            note: 'Confirmed once production begins',
          },
          {
            label: 'Plating Durability',
            value: '1.5–2.5+ Years',
            note: 'Thick 14K/18K gold + Rhodium + vacuum film',
          },
          {
            label: 'GRA Certificate',
            value: 'On Request',
            note: 'Notify us prior to shipment',
          },
        ]}
        maxWidth="narrow"
      >
        {/* Overview Card */}
        <section aria-label="Custom Order Overview" className="mb-10">
          <EditorialCallout tone="gold" title="How 365D4U Custom Craftsmanship Works">
            {FAQ_OVERVIEW_PARAGRAPHS.map((paragraph, idx) => (
              <p key={idx} className="m-0">
                {paragraph}
              </p>
            ))}
          </EditorialCallout>
        </section>

        {/* Grouped Native Accessible Accordions */}
        <div className="space-y-10">
          {FAQ_CATEGORIES.map((category) => {
            const items = FAQ_ITEMS.filter((item) => item.category === category)
            return (
              <section key={category} aria-label={category}>
                <h2 className="m-0 mb-4 text-[13px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  {category}
                </h2>
                <div className="divide-y divide-[#E5E5E5] rounded-2xl border border-[#E5E5E5] bg-white overflow-hidden">
                  {items.map((item) => (
                    <details
                      key={item.id}
                      id={item.id}
                      className="group scroll-mt-[calc(var(--d4u-header-height,158px)+20px)]"
                    >
                      <summary className="flex cursor-pointer items-center justify-between gap-4 px-5 py-4 sm:px-6 sm:py-5 text-left text-[16px] sm:text-[17px] font-semibold leading-[1.4] text-[#0B0B0B] hover:bg-[#FAFAFA] transition-colors list-none select-none">
                        <span>{item.question}</span>
                        <ChevronDown
                          aria-hidden="true"
                          className="h-5 w-5 shrink-0 text-[#737373] transition-transform duration-200 group-open:rotate-180 group-open:text-[#0B0B0B]"
                        />
                      </summary>
                      <div className="border-t border-[#F0F0F0] bg-[#FCFCFD] px-5 py-5 sm:px-6 sm:py-6 space-y-3.5 text-[15px] leading-[1.72] text-[#333333]">
                        {item.answerParagraphs.map((para, pIdx) => (
                          <p key={pIdx} className="m-0">
                            {para}
                          </p>
                        ))}

                        {item.steps ? (
                          <ol className="m-0 pl-5 space-y-3 list-decimal marker:font-semibold marker:text-[#0B0B0B]">
                            {item.steps.map((step, sIdx) => (
                              <li key={sIdx} className="pl-1">
                                <span className="font-semibold text-[#0B0B0B]">
                                  {step.label}:
                                </span>{' '}
                                <span>{step.detail}</span>
                                {step.subItems ? (
                                  <ul className="mt-2 mb-0 pl-5 space-y-1 list-disc marker:text-[#999999]">
                                    {step.subItems.map((sub, subIdx) => (
                                      <li key={subIdx}>{sub}</li>
                                    ))}
                                  </ul>
                                ) : null}
                              </li>
                            ))}
                          </ol>
                        ) : null}

                        {item.bullets ? (
                          <ul className="m-0 pl-5 space-y-1.5 list-disc marker:text-[#999999]">
                            {item.bullets.map((bullet, bIdx) => (
                              <li key={bIdx}>{bullet}</li>
                            ))}
                          </ul>
                        ) : null}

                        {item.closingNote ? (
                          <p className="m-0 pt-1 font-medium text-[#111111]">
                            {item.closingNote}
                          </p>
                        ) : null}

                        {item.id === 'start-process' ? (
                          <div className="pt-2 flex flex-wrap gap-3 text-[13px]">
                            <TrackedContactLink placement="faq"
                              href={SITE_CONTACT_CONFIG.instagram.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-medium text-[#0B0B0B] underline underline-offset-4"
                            >
                              Instagram {SITE_CONTACT_CONFIG.instagram.displayValue}
                            </TrackedContactLink>
                            <span className="text-[#CCCCCC]">·</span>
                            <SmsTrackedContactLink
                              placement="faq"
                              className="font-medium text-[#0B0B0B] underline underline-offset-4"
                            >
                              {SITE_CONTACT_CONFIG.imessageSms.label}{' '}
                              <SmsContactDisplayValue />
                            </SmsTrackedContactLink>
                            <span className="text-[#CCCCCC]">·</span>
                            <TrackedContactLink placement="faq"
                              href={SITE_CONTACT_CONFIG.whatsapp.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-medium text-[#0B0B0B] underline underline-offset-4"
                            >
                              {SITE_CONTACT_CONFIG.whatsapp.label}{' '}
                              {SITE_CONTACT_CONFIG.whatsapp.displayValue}
                            </TrackedContactLink>
                            <span className="text-[#CCCCCC]">·</span>
                            <Link
                              href="/custom-jewelry-process"
                              prefetch={false}
                              className="font-medium text-[#0B0B0B] underline underline-offset-4"
                            >
                              Full 10-step process →
                            </Link>
                          </div>
                        ) : null}
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      </EditorialPageShell>
    </>
  )
}
