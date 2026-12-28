import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Mail, MessageSquare, ShieldCheck } from 'lucide-react'
import { EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SmsConsentForm } from '@/components/editorial/SmsConsentForm'
import { PROTECTED_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { SMS_CONSENT_DISCLOSURES } from '@/content/pages/legal'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/sms-consent',
  title: 'Receive 365D4U Order & Design Updates',
  description:
    'Save your contact details and optionally opt in to SMS updates from 365D4U regarding custom jewelry inquiries, design progress, order status, shipping updates, and customer support.',
})

const CARRIER_SUMMARY_POINTS = [
  {
    label: 'Frequency',
    value: 'Message frequency varies',
  },
  {
    label: 'Carrier Fees',
    value: 'Msg & data rates may apply',
  },
  {
    label: 'Opt Out',
    value: 'Reply STOP to opt out',
  },
  {
    label: 'Support',
    value: 'Reply HELP for help',
  },
] as const

export default function SmsConsentPage() {
  return (
    <EditorialPageShell
      eyebrow="365D4U Messaging Preferences"
      title="Receive 365D4U Order & Design Updates"
      subtitle="Save your contact details to receive order and design updates by email, and optionally opt in to SMS updates from 365D4U. Providing a phone number and opting in to SMS are both optional."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'SMS Consent' },
      ]}
      maxWidth="narrow"
      showHelpStrip={false}
    >
      {/* Interactive Contact & Optional SMS Consent Form */}
      <section aria-label="Order and design updates form" className="mb-10 sm:mb-12">
        <SmsConsentForm />
      </section>

      {/* A2P 10DLC / Toll-Free Core Compliance Disclosures */}
      <EditorialSection
        id="disclosures"
        eyebrow="Messaging Compliance"
        title="SMS Program Disclosures"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
          {CARRIER_SUMMARY_POINTS.map((point) => (
            <div
              key={point.label}
              className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5"
            >
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#73706A]">
                {point.label}
              </div>
              <div className="mt-1 text-[14px] font-semibold text-[#0B0B0B]">
                {point.value}
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-3">
          {SMS_CONSENT_DISCLOSURES.map((item) => (
            <div
              key={item.label}
              className="rounded-xl border border-[#E5E2DC] bg-white px-5 py-4"
            >
              <div className="flex items-start gap-3">
                <MessageSquare
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#0B0B0B]"
                />
                <div className="min-w-0 flex-1">
                  <h3 className="m-0 text-[14px] font-semibold text-[#0B0B0B]">
                    {item.label}
                  </h3>
                  <p className="mt-1 mb-0 text-[14px] leading-[1.6] text-[#4A4742]">
                    {item.detail}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </EditorialSection>

      {/* Contact & Governing Policies */}
      <EditorialSection
        id="contact-policies"
        eyebrow="Support & Legal"
        title="Need Help or More Information?"
      >
        <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Mail
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-[#0B0B0B]"
            />
            <div className="text-[14px] leading-[1.65] text-[#4A4742]">
              <p className="m-0">
                Questions about your messaging preferences or an active custom jewelry
                order? Email us at{' '}
                <TrackedContactLink placement="sms_consent"
                  href={PROTECTED_CONTACT_CONFIG.email.href}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  {PROTECTED_CONTACT_CONFIG.email.displayValue}
                </TrackedContactLink>
                , text us via iMessage / SMS at{' '}
                <TrackedContactLink placement="sms_consent"
                  href={PROTECTED_CONTACT_CONFIG.imessageSms.href}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  {PROTECTED_CONTACT_CONFIG.imessageSms.displayValue}
                </TrackedContactLink>
                , or message us on WhatsApp at{' '}
                <TrackedContactLink placement="sms_consent"
                  href={PROTECTED_CONTACT_CONFIG.whatsapp.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  {PROTECTED_CONTACT_CONFIG.whatsapp.displayValue}
                </TrackedContactLink>
                .
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 border-t border-[#E5E2DC] pt-4">
            <ShieldCheck
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-[#0B0B0B]"
            />
            <div className="space-y-1.5 text-[14px] leading-[1.65] text-[#4A4742]">
              <p className="m-0">
                365D4U / Custom365D is operated by{' '}
                <strong className="text-[#0B0B0B]">
                  Masterpiece Innovation Design Co., Limited
                </strong>
                .
              </p>
              <p className="m-0">
                Review our{' '}
                <Link
                  href="/privacy-policy"
                  prefetch={false}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  Privacy Policy
                </Link>{' '}
                (including{' '}
                <Link
                  href="/privacy-policy#section-10"
                  prefetch={false}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  Section 10 – SMS/MMS Program
                </Link>
                ) and our{' '}
                <Link
                  href="/terms-conditions"
                  prefetch={false}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  Terms of Service
                </Link>{' '}
                (including{' '}
                <Link
                  href="/terms-conditions#messaging-terms"
                  prefetch={false}
                  className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
                >
                  Messaging Terms
                </Link>
                ).
              </p>
            </div>
          </div>
        </div>
      </EditorialSection>
    </EditorialPageShell>
  )
}
