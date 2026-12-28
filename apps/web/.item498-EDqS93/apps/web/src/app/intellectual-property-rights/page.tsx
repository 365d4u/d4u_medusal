import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Mail, Scale, ShieldAlert } from 'lucide-react'
import { EditorialCallout, EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/intellectual-property-rights',
  title: 'Intellectual Property Rights',
  description:
    'Intellectual property, trademark, copyright, and DMCA takedown notice policy for 365D4U | Custom365D (operated by Masterpiece Innovation Design Co., Limited).',
})

const IP_TOC = [
  { id: 'ownership', label: 'Brand & Content Ownership' },
  { id: 'custom-submissions', label: 'Custom Order Artwork & Rights' },
  { id: 'infringement-notice', label: 'Reporting Infringement (DMCA / Trademark)' },
  { id: 'contact-legal', label: 'Designated Contact' },
] as const

export default function IntellectualPropertyRightsPage() {
  return (
    <EditorialPageShell
      eyebrow="Legal & Brand Protection"
      title="Intellectual Property Rights"
      subtitle="365D4U | Custom365D respects the intellectual property rights of creators, brands, and rights holders worldwide and expects every client and visitor to do the same."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Information', href: '/about' },
        { label: 'Intellectual Property Rights' },
      ]}
      toc={IP_TOC}
    >
      <EditorialSection id="ownership" title="Brand & Content Ownership">
        <p className="m-0">
          This storefront, along with its original editorial text, photography, 3D CAD
          renders, studio videos, graphics, logos, and brand identifiers—including{' '}
          <strong className="text-[#0B0B0B]">365D4U</strong> and{' '}
          <strong className="text-[#0B0B0B]">Custom365D</strong>—is owned or licensed by{' '}
          <strong className="text-[#0B0B0B]">
            Masterpiece Innovation Design Co., Limited
          </strong>{' '}
          and is protected by applicable copyright, trademark, and unfair competition laws.
        </p>
        <p className="m-0">
          No portion of this website or its media assets may be reproduced, copied,
          republished, scraped, or commercially exploited without our prior express written
          permission, as further set forth in our{' '}
          <Link
            href="/terms-conditions"
            prefetch={false}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            Terms &amp; Conditions
          </Link>
          .
        </p>
      </EditorialSection>

      <EditorialSection id="custom-submissions" title="Custom Order Artwork & Client Responsibility">
        <p className="m-0">
          When you submit custom sketches, logos, emblems, lettering, or reference artwork
          to our design studio, you represent and warrant that you own the necessary rights
          or hold valid authorization from the rights holder to commission the piece, and
          that your submission does not infringe any third-party copyright, trademark,
          publicity, or proprietary right.
        </p>
        <p className="m-0">
          We reserve the right to decline, pause, or remove any custom request or catalog
          listing that we reasonably believe may infringe upon the intellectual property
          rights of any third party.
        </p>
      </EditorialSection>

      <EditorialSection
        id="infringement-notice"
        title="Reporting Copyright or Trademark Infringement (DMCA & Takedown Notices)"
      >
        <p className="m-0">
          If you are a rights holder—or an authorized agent acting on behalf of a rights
          holder—and believe that any content or listing on 365D4U infringes your copyright,
          trademark, or other intellectual property rights, please submit a written notice
          containing the following details so our compliance team can review and respond
          promptly:
        </p>
        <ol className="m-0 pl-5 space-y-2.5 list-decimal marker:font-semibold marker:text-[#0B0B0B]">
          <li>
            Your full legal name, organization (if applicable), mailing address, telephone
            number, and valid email address.
          </li>
          <li>
            A clear description of the copyrighted work, registered trademark, or
            intellectual property right you claim has been infringed (including registration
            numbers where applicable).
          </li>
          <li>
            The exact URL(s) or product reference on 365d4u.com identifying the material you
            request to be reviewed or removed.
          </li>
          <li>
            A statement that you have a good-faith belief that the disputed use is not
            authorized by the rights owner, its agent, or applicable law.
          </li>
          <li>
            A statement, made under penalty of perjury, that the information in your notice
            is accurate and that you are the rights holder or authorized to act on the
            rights holder’s behalf, accompanied by your physical or electronic signature.
          </li>
        </ol>
      </EditorialSection>

      <EditorialSection id="contact-legal" title="Designated IP & Legal Contact">
        <EditorialCallout tone="neutral" title="Submit Intellectual Property Inquiries">
          <div className="space-y-2">
            <p className="m-0 flex items-center gap-2">
              <Scale aria-hidden="true" className="h-4 w-4 shrink-0 text-[#0B0B0B]" />
              <span>
                <strong>Operator:</strong> Masterpiece Innovation Design Co., Limited
                (365D4U / Custom365D)
              </span>
            </p>
            <p className="m-0 flex items-center gap-2">
              <Mail aria-hidden="true" className="h-4 w-4 shrink-0 text-[#0B0B0B]" />
              <span>
                <strong>Email:</strong>{' '}
                <TrackedContactLink placement="policy"
                  href={`${SITE_CONTACT_CONFIG.email.href}?subject=Intellectual%20Property%20Notice`}
                  className="font-medium text-[#0B0B0B] underline underline-offset-4"
                >
                  {SITE_CONTACT_CONFIG.email.displayValue}
                </TrackedContactLink>{' '}
                (Subject line: “Intellectual Property Notice”)
              </span>
            </p>
            <p className="m-0 flex items-start gap-2 text-[13px] text-[#595959]">
              <ShieldAlert aria-hidden="true" className="h-4 w-4 shrink-0 mt-0.5 text-[#737373]" />
              <span>
                Verified takedown requests are reviewed promptly and handled in accordance
                with applicable intellectual property laws.
              </span>
            </p>
          </div>
        </EditorialCallout>
      </EditorialSection>
    </EditorialPageShell>
  )
}
