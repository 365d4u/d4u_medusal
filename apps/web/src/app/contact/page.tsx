import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ArrowUpRight,
  Clock,
  FileQuestion,
  Mail,
  MessageCircle,
  MessageSquare,
  PackageCheck,
  Phone,
  ShieldCheck,
} from 'lucide-react'
import { ContactLiveChatCard } from '@/components/chat/ContactLiveChatCard'
import {
  SmsContactDisplayValue,
  SmsTrackedContactLink,
} from '@/components/contact/SmsContactProvider'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { CONTACT_CHANNELS, SITE_CONTACT_CONFIG } from '@/content/pages/brand'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/contact',
  title: 'Contact Us',
  description:
    'Reach the 365D4U | Custom365D concierge team 24/7 via iMessage/SMS, WhatsApp, phone, email, or Instagram for custom jewelry quotes, order updates, and warranty support.',
})

function ChannelIcon({ id }: { id: string }) {
  if (id === 'email') return <Mail aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  if (id === 'sms') {
    return <MessageSquare aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  }
  if (id === 'whatsapp') {
    return <MessageCircle aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  }
  if (id === 'phone') return <Phone aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5 text-[#0B0B0B]"
    >
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  )
}

const DIRECT_RESOURCES = [
  {
    title: 'Frequently Asked Questions',
    description:
      'Learn about custom order deposits, 2–4 week turnaround times, gold plating durability, and GRA certificates.',
    href: '/faqs',
    cta: 'Browse FAQs',
    icon: FileQuestion,
  },
  {
    title: 'Track Custom Orders',
    description:
      'Sign in to review your custom order milestones, payment records, and invoice history.',
    href: '/account/custom-orders',
    cta: 'View Custom Orders',
    icon: PackageCheck,
  },
] as const

export default function ContactPage() {
  return (
    <EditorialPageShell
      eyebrow="24/7 Client Concierge"
      title="Contact 365D4U"
      subtitle="If you have any questions about a bespoke quote, an active custom piece, or after-sales care, reach us via the channels below. For faster assistance, please include your order number or design reference."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Service', href: '/faqs' },
        { label: 'Contact' },
      ]}
      showHelpStrip={false}
    >
      {/* Multi-Channel Contact Grid */}
      <section aria-label="Contact Channels">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
          <ContactLiveChatCard />
          {CONTACT_CHANNELS.map((channel) =>
            channel.id === 'sms' ? (
              <SmsTrackedContactLink
                key={channel.id}
                placement="contact_page"
                pageType="contact"
                className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 no-underline hover:border-[#0B0B0B] hover:shadow-[0_6px_24px_rgba(0,0,0,0.05)] transition-all"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
                    <ChannelIcon id={channel.id} />
                  </span>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="h-4 w-4 text-[#737373] group-hover:text-[#0B0B0B] transition-colors"
                  />
                </div>
                <p className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  {channel.label}
                </p>
                <p className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B] break-words tabular-nums">
                  <SmsContactDisplayValue />
                </p>
                <p className="mt-2.5 mb-0 text-[14px] leading-[1.6] text-[#595959]">
                  {channel.helper}
                </p>
              </SmsTrackedContactLink>
            ) : (
              <TrackedContactLink
                key={channel.id}
                href={channel.href}
                placement="contact_page"
                channel={channel.id}
                pageType="contact"
                target={channel.external ? '_blank' : undefined}
                rel={channel.external ? 'noopener noreferrer' : undefined}
                className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 no-underline hover:border-[#0B0B0B] hover:shadow-[0_6px_24px_rgba(0,0,0,0.05)] transition-all"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
                    <ChannelIcon id={channel.id} />
                  </span>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="h-4 w-4 text-[#737373] group-hover:text-[#0B0B0B] transition-colors"
                  />
                </div>
                <p className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  {channel.label}
                </p>
                <p className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B] break-words tabular-nums">
                  {channel.value}
                </p>
                <p className="mt-2.5 mb-0 text-[14px] leading-[1.6] text-[#595959]">
                  {channel.helper}
                </p>
              </TrackedContactLink>
            )
          )}
        </div>
      </section>

      {/* Support Hours & Entity Disclosure */}
      <section
        aria-label="Customer Support Hours"
        className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5"
      >
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6">
          <div className="flex items-center gap-2.5 text-[#0B0B0B]">
            <Clock aria-hidden="true" className="h-5 w-5" />
            <h2 className="m-0 text-[17px] font-semibold tracking-[-0.015em]">
              Customer Support Hours
            </h2>
          </div>
          <p className="mt-3 mb-1.5 text-[15px] font-medium text-[#111111]">
            Monday–Sunday, 24 hours a day.
          </p>
          <p className="m-0 text-[14px] leading-[1.65] text-[#525252]">
            Average response time: within 24 hours. Live agent support is available every day.
          </p>
        </div>

        <div className="rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6">
          <div className="flex items-center gap-2.5 text-[#0B0B0B]">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <h2 className="m-0 text-[17px] font-semibold tracking-[-0.015em]">
              Official Brand &amp; Messaging Notice
            </h2>
          </div>
          <p className="mt-3 mb-2 text-[14px] leading-[1.65] text-[#525252]">
            365D4U / Custom365D is operated by{' '}
            <strong className="font-medium text-[#111111]">
              Masterpiece Innovation Design Co., Limited
            </strong>
            .
          </p>
          <p className="m-0 text-[13px] leading-[1.6] text-[#666666]">
            By contacting us via iMessage, SMS, or WhatsApp, your messaging preferences are covered by our{' '}
            <Link
              href={SITE_CONTACT_CONFIG.smsConsent.href}
              prefetch={false}
              className="text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.smsConsent.label}
            </Link>{' '}
            and{' '}
            <Link
              href="/privacy-policy"
              prefetch={false}
              className="text-[#0B0B0B] underline underline-offset-4"
            >
              Privacy Policy
            </Link>
            . {SITE_CONTACT_CONFIG.smsConsent.tcpaNotice}
          </p>
        </div>
      </section>

      {/* Direct Helpful Cards */}
      <section aria-label="Self-Service & Order Resources" className="mt-12">
        <div className="mb-5">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Quick Access
          </p>
          <h2 className="mt-1 mb-0 text-[22px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            Helpful Client Links
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
          {DIRECT_RESOURCES.map((item) => {
            const Icon = item.icon
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={false}
                className="group flex flex-col rounded-2xl border border-[#E5E5E5] bg-white p-6 no-underline hover:border-[#0B0B0B] transition-colors"
              >
                <Icon aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
                <h3 className="mt-4 mb-2 text-[16px] font-semibold text-[#0B0B0B]">
                  {item.title}
                </h3>
                <p className="m-0 text-[14px] leading-[1.6] text-[#595959]">
                  {item.description}
                </p>
                <span className="mt-auto pt-4 inline-flex items-center gap-1 text-[13px] font-semibold text-[#0B0B0B] group-hover:underline underline-offset-4">
                  {item.cta}
                  <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
              </Link>
            )
          })}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[#EFEFEF] pt-6 text-[14px] text-[#595959]">
          <span className="font-medium text-[#111111]">Additional guides:</span>
          <Link
            href="/custom-jewelry-process"
            prefetch={false}
            className="text-[#333333] hover:text-[#0B0B0B] underline underline-offset-4"
          >
            Custom Jewelry Process
          </Link>
          <Link
            href="/shipping-policy"
            prefetch={false}
            className="text-[#333333] hover:text-[#0B0B0B] underline underline-offset-4"
          >
            Shipping Policy
          </Link>
          <Link
            href="/refund_returns"
            prefetch={false}
            className="text-[#333333] hover:text-[#0B0B0B] underline underline-offset-4"
          >
            Refund &amp; Returns
          </Link>
          <Link
            href={SITE_CONTACT_CONFIG.smsConsent.href}
            prefetch={false}
            className="text-[#333333] hover:text-[#0B0B0B] underline underline-offset-4"
          >
            {SITE_CONTACT_CONFIG.smsConsent.label}
          </Link>
        </div>
      </section>
    </EditorialPageShell>
  )
}
