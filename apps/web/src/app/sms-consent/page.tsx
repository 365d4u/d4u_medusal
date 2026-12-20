import type { Metadata } from 'next'
import Link from 'next/link'
import { MessageSquareCheck, ShieldCheck } from 'lucide-react'
import { EditorialCallout, EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { SMS_CONSENT_DISCLOSURES } from '@/content/pages/legal'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/sms-consent',
  title: 'SMS Consent Policy',
  description:
    'TCPA and North American SMS/MMS consent, opt-in, STOP opt-out, HELP instructions, and mobile privacy disclosures for 365D4U | Custom365D order and design updates.',
})

export default function SmsConsentPage() {
  return (
    <EditorialPageShell
      eyebrow="North American Messaging Compliance"
      title="SMS Consent & Opt-In Policy"
      subtitle="Clear disclosures explaining how 365D4U | Custom365D uses SMS and WhatsApp messaging for custom jewelry inquiries, design previews, order updates, shipping alerts, and client support."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Privacy Policy', href: '/privacy-policy' },
        { label: 'SMS Consent Policy' },
      ]}
      highlights={[
        {
          label: 'Opt-Out Anytime',
          value: 'Reply STOP',
          note: 'Immediate unsubscribe from SMS messages',
        },
        {
          label: 'Live Help',
          value: 'Reply HELP',
          note: `Or email ${SITE_CONTACT_CONFIG.email.displayValue}`,
        },
        {
          label: 'Third-Party Sharing',
          value: 'Never Sold',
          note: 'Opt-in data never shared for marketing',
        },
        {
          label: 'Purchase Condition',
          value: 'Optional',
          note: 'Not required to place an order',
        },
      ]}
      maxWidth="narrow"
    >
      <div className="mb-8">
        <EditorialCallout
          tone="gold"
          title="365D4U Order & Design Updates Consent Statement"
        >
          <p className="m-0">
            By opting in or providing your phone number during conversations with 365D4U
            through Instagram, WhatsApp, SMS, or customer support channels, you explicitly
            agree to receive SMS messages from 365D4U regarding your custom jewelry
            inquiries, design updates, order updates, shipping updates, and customer support.
          </p>
          <p className="m-0">
            Message frequency varies. Message and data rates may apply. Reply{' '}
            <strong>HELP</strong> for help or <strong>STOP</strong> to opt out. Consent to
            receive SMS messages is not a condition of purchase.
          </p>
        </EditorialCallout>
      </div>

      <EditorialSection id="disclosures" title="Key TCPA & Carrier Compliance Disclosures">
        <div className="space-y-4">
          {SMS_CONSENT_DISCLOSURES.map((item) => (
            <div
              key={item.label}
              className="rounded-xl border border-[#E5E5E5] bg-[#F8F9FA] p-5"
            >
              <div className="flex items-start gap-3">
                <MessageSquareCheck
                  aria-hidden="true"
                  className="h-5 w-5 shrink-0 text-[#0B0B0B] mt-0.5"
                />
                <div>
                  <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                    {item.label}
                  </h3>
                  <p className="mt-1.5 mb-0 text-[14px] leading-[1.65] text-[#404040]">
                    {item.detail}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </EditorialSection>

      <EditorialSection id="manage-preferences" title="Managing Your Messaging Preferences">
        <p className="m-0">
          To opt in, update your preferred phone number, or withdraw consent for SMS or
          WhatsApp order notifications at any time:
        </p>
        <ul className="m-0 pl-5 space-y-2 list-disc marker:text-[#999999]">
          <li>
            <strong>SMS Opt-Out:</strong> Reply <strong className="text-[#0B0B0B]">STOP</strong>{' '}
            to any SMS message from 365D4U to immediately stop receiving SMS updates.
          </li>
          <li>
            <strong>SMS Help:</strong> Reply <strong className="text-[#0B0B0B]">HELP</strong>{' '}
            for immediate support contact details.
          </li>
          <li>
            <strong>WhatsApp:</strong> Ask our concierge team to pause messaging or use
            WhatsApp’s built-in mute/block controls.
          </li>
          <li>
            <strong>Direct Concierge Contact:</strong> Text us via iMessage / SMS at{' '}
            <a
              href={SITE_CONTACT_CONFIG.imessageSms.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.imessageSms.displayValue}
            </a>
            , message us on WhatsApp at{' '}
            <a
              href={SITE_CONTACT_CONFIG.whatsapp.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.whatsapp.displayValue}
            </a>
            , call{' '}
            <a
              href={SITE_CONTACT_CONFIG.call.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.call.displayValue}
            </a>
            , or email{' '}
            <a
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </a>
            .
          </li>
        </ul>
      </EditorialSection>

      <EditorialSection id="legal-links" title="Governing Policies & Entity Disclosure">
        <div className="rounded-xl border border-[#E5E5E5] bg-white p-5 flex items-start gap-3">
          <ShieldCheck aria-hidden="true" className="h-5 w-5 shrink-0 text-[#0B0B0B] mt-0.5" />
          <div className="space-y-2 text-[14px] leading-[1.65] text-[#404040]">
            <p className="m-0">
              365D4U / Custom365D is operated by{' '}
              <strong className="text-[#0B0B0B]">
                Masterpiece Innovation Design Co., Limited
              </strong>
              .
            </p>
            <p className="m-0">
              Your use of our messaging channels is also governed by our{' '}
              <Link
                href="/terms-conditions#messaging-terms"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                Terms &amp; Conditions (Messaging Terms)
              </Link>{' '}
              and our{' '}
              <Link
                href="/privacy-policy#section-10"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                Privacy Policy (Section 10 – SMS/MMS Program)
              </Link>
              .
            </p>
          </div>
        </div>
      </EditorialSection>
    </EditorialPageShell>
  )
}
