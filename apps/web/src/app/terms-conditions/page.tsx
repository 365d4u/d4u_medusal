import type { Metadata } from 'next'
import Link from 'next/link'
import { EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { TERMS_SECTIONS } from '@/content/pages/legal'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/terms-conditions',
  title: 'Terms & Conditions',
  description:
    'Official Terms and Conditions governing 365D4U | Custom365D online storefront services, custom orders, billing accuracy, SMS/WhatsApp messaging terms, and legal notices.',
})

export default function TermsConditionsPage() {
  const toc = TERMS_SECTIONS.map((section) => ({
    id: section.id,
    label: section.tocLabel,
  }))

  return (
    <EditorialPageShell
      eyebrow="Legal Documentation"
      title="Terms & Conditions"
      subtitle="Please read these Terms & Conditions carefully before accessing or using 365D4U | Custom365D (operated by Masterpiece Innovation Design Co., Limited)."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Information', href: '/about' },
        { label: 'Terms & Conditions' },
      ]}
      toc={toc}
    >
      {TERMS_SECTIONS.map((section) => (
        <EditorialSection key={section.id} id={section.id} title={section.heading}>
          {section.paragraphs.map((paragraph, pIdx) => (
            <p key={pIdx} className="m-0">
              {paragraph}
            </p>
          ))}

          {section.bullets ? (
            <ul className="m-0 pl-5 space-y-2.5 list-disc marker:text-[#999999]">
              {section.bullets.map((bullet, bIdx) => (
                <li key={bIdx}>
                  {bullet.label ? (
                    <strong className="text-[#0B0B0B]">{bullet.label}: </strong>
                  ) : null}
                  <span>{bullet.text}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {section.id === 'section-6' ? (
            <p className="m-0 text-[14px] text-[#595959]">
              See our full{' '}
              <Link
                href="/refund_returns"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                Refund &amp; Returns Policy
              </Link>
              .
            </p>
          ) : null}

          {section.id === 'section-10' ? (
            <p className="m-0 text-[14px] text-[#595959]">
              Review our{' '}
              <Link
                href="/privacy-policy"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                Privacy Policy
              </Link>{' '}
              for full details on personal data handling.
            </p>
          ) : null}

          {section.id === 'messaging-terms' ? (
            <p className="m-0 pt-1">
              By providing your phone number during conversations with 365D4U through
              Instagram, WhatsApp, or customer support channels, you explicitly agree to
              receive SMS messages from 365D4U regarding your inquiry, order updates, design
              updates, shipping updates, and customer support. Review our dedicated{' '}
              <Link
                href="/sms-consent"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                SMS Consent Policy
              </Link>{' '}
              and{' '}
              <Link
                href="/privacy-policy"
                prefetch={false}
                className="font-medium text-[#0B0B0B] underline underline-offset-4"
              >
                Privacy Policy
              </Link>
              .
            </p>
          ) : null}
        </EditorialSection>
      ))}
    </EditorialPageShell>
  )
}
