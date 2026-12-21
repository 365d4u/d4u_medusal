import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { EditorialCallout, EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { REFUND_RETURNS_TOC } from '@/content/pages/legal'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/refund_returns',
  title: 'Refund & Returns Policy',
  description:
    '365D4U refund, cancellation, lost package, repair scope, and 1.5-year limited warranty policies for bespoke custom fine jewelry.',
})

export default function RefundReturnsPage() {
  return (
    <EditorialPageShell
      eyebrow="Client Care & Warranty"
      title="Refund & Returns Policy"
      subtitle="At 365D4U, customer satisfaction is our top priority. Review our custom cancellation terms, 1.5-year limited warranty, repair service scope, and refund timelines below."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Service', href: '/contact' },
        { label: 'Refund & Returns' },
      ]}
      highlights={[
        {
          label: 'Limited Warranty',
          value: '1.5 Years',
          note: 'Manufacturing defects in materials or workmanship (excludes gifts)',
        },
        {
          label: 'Return Exception',
          value: '14 Days',
          note: 'Window after package signature for eligible returns or exchanges',
        },
        {
          label: 'Card Refund Timing',
          value: '3–10 Business Days',
          note: 'Transferred to your bank account after refund submission',
        },
        {
          label: 'Support Desk',
          value: '24/7 Email',
          note: `${SITE_CONTACT_CONFIG.email.displayValue} for return instructions`,
        },
      ]}
      toc={REFUND_RETURNS_TOC}
    >
      <div className="mb-8">
        <EditorialCallout tone="neutral" title="Need to start a refund or repair request?">
          <p className="m-0">
            Please email{' '}
            <TrackedContactLink placement="policy"
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>{' '}
            with your order number, and our team will provide step-by-step instructions for
            completing your refund or return shipment.
          </p>
        </EditorialCallout>
      </div>

      <EditorialSection id="cancellations" title="Cancellations for Custom Designs">
        <p className="m-0">
          Every piece of jewelry we create is 100% custom, which means we cannot take it
          back and put it in stock for another customer.
        </p>
        <ul className="m-0 pl-5 space-y-2.5 list-disc marker:text-[#999999]">
          <li>
            We do not offer full refunds, returns, or cancellations after you have approved
            your final proposal and once the mold process has started (all design previews,
            3D mock-ups, mold and production videos, and final videos are sent to you for
            confirmation).
          </li>
          <li>
            Once the design process has started, we cannot issue a full refund because we
            have already paid the designer to begin creating your custom product.
          </li>
          <li>
            We can offer a partial refund of <strong className="tabular-nums text-[#0B0B0B]">30%–40%</strong> based
            on the circumstances.
          </li>
          <li>
            If an order exceeds one year, we do not offer the service of canceling and
            refunding the design fee.
          </li>
          <li>
            If you do not like the custom piece, you may switch to other products, with part
            of the design fee deducted.
          </li>
          <li>
            If you do not wish to proceed immediately, you can contact us to continue your
            commission whenever you are ready.
          </li>
        </ul>
      </EditorialSection>

      <EditorialSection id="lost-package" title="Lost Package Policy">
        <p className="m-0">
          If your package goes missing during shipping, we are unable to offer a refund or
          cancel the service, as you have approved all designs and production steps, and our
          team has completed your piece and shipped it to the correct address you provided.
        </p>
        <p className="m-0">
          We will determine the cause of the lost package based on the logistics company’s
          investigation results and will then decide on a compensation plan and how the
          responsibility will be shared.
        </p>
      </EditorialSection>

      <EditorialSection id="warranty" title="1.5 Years Warranty">
        <ul className="m-0 pl-5 space-y-2.5 list-disc marker:text-[#999999]">
          <li>
            All items (excluding gifts) come with a <strong className="tabular-nums text-[#0B0B0B]">1.5-year limited warranty</strong>{' '}
            against substantive manufacturing defects in materials or workmanship and normal
            wear and tear. Customer negligence is not covered. 365D4U is not responsible for
            incidental damage on items.
          </li>
          <li>
            Repairs only cover the specific reported issue and do not include
            re-electroplating. Re-electroplating requires an additional fee.
          </li>
          <li>
            If there is any problem during normal use within 1.5 years from the delivery
            date, you can ship the piece back to us and we will fix it for you. Please
            contact our Customer Service at{' '}
            <TrackedContactLink placement="policy"
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>{' '}
            to obtain the return address and shipping instructions.
          </li>
          <li>
            All return and reshipping costs for repairs are the customer’s responsibility.
          </li>
          <li>
            Kindly be advised that complimentary gifts are not eligible for free after-sales
            support. Any servicing requested on complimentary gifts is subject to a standard
            fee.
          </li>
          <li>
            For issues such as fading, clasps, closures, or stone loss, we provide one free
            repair only within the warranty period. If more than one service is needed, we
            will determine the charge based on the complexity of the custom product. Please
            contact our customer service for confirmation.
          </li>
        </ul>

        <div className="mt-5 rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-5 sm:p-6">
          <p className="m-0 text-[13px] font-semibold uppercase tracking-[0.08em] text-[#737373]">
            Smaller &amp; Lower-Priced Items (e.g., Stud Earrings)
          </p>
          <p className="mt-2 mb-4 text-[14px] leading-[1.6] text-[#404040]">
            To make after-sales service faster and more cost-effective on smaller items, we
            offer two convenient options:
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[#E5E5E5] bg-white p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  1. Local Repair Credit
                </h3>
                <span className="text-[14px] font-semibold text-[#0B0B0B] tabular-nums">
                  $30 Credit
                </span>
              </div>
              <p className="mt-2 mb-0 text-[13.5px] leading-[1.6] text-[#525252]">
                We can offer a $30 credit so you can quickly repair the item at a local
                jewelry shop near you.
              </p>
            </div>
            <div className="rounded-xl border border-[#E5E5E5] bg-white p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  2. Full Remake Option
                </h3>
                <span className="text-[14px] font-semibold text-[#0B0B0B] tabular-nums">
                  $50 Shipping
                </span>
              </div>
              <p className="mt-2 mb-0 text-[13.5px] leading-[1.6] text-[#525252]">
                We can remake the item at no extra cost on the product while you cover the
                $50 international shipping fee—or we can ship it together with your next
                package at no separate shipping cost.
              </p>
            </div>
          </div>
        </div>
      </EditorialSection>

      <EditorialSection id="repair-scope" title="Repair Service Scope">
        <p className="m-0">
          For any repair or after-sales service, we will inspect and handle the specific
          issue(s) reported by the customer. Please note:
        </p>
        <ul className="m-0 pl-5 space-y-2.5 list-disc marker:text-[#999999]">
          <li>
            Repair service only covers the issue(s) confirmed and described by the customer
            before sending the item back.
          </li>
          <li>
            Any additional issues, damage, or defects found after receiving the item that
            were not previously reported will not be included in the original repair service.
          </li>
          <li>
            If additional repairs are required due to other causes, such as improper use,
            accidental damage, or newly discovered issues, additional repair costs may apply.
          </li>
          <li>
            Customers are responsible for any extra costs related to issues outside the
            originally confirmed repair scope.
          </li>
        </ul>
        <p className="m-0">
          We will always do our best to provide a proper solution for the reported issue and
          ensure your item is handled carefully.
        </p>
      </EditorialSection>

      <EditorialSection id="refund-methods" title="Refund Methods">
        <p className="m-0">
          After we submit a refund, we will send you a confirmation screenshot as proof.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F9FA] p-5">
            <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
              Paid via PayPal Page
            </h3>
            <ol className="mt-3 mb-3 pl-5 space-y-2 list-decimal text-[14px] leading-[1.6] text-[#404040]">
              <li>If you paid directly with PayPal, the refund returns to your PayPal account.</li>
              <li>If you paid with a card inside PayPal, PayPal refunds back to that card.</li>
            </ol>
            <a
              href="https://www.paypal.com/us/cshelp/article/where-is-my-refund-help130"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[13px] font-medium text-[#0B0B0B] underline underline-offset-4"
            >
              PayPal refund help center →
            </a>
          </div>
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F9FA] p-5">
            <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
              Paid via Website Credit / Debit Card
            </h3>
            <p className="mt-3 mb-0 text-[14px] leading-[1.65] text-[#404040]">
              Once our team submits the refund, funds are transferred back to your bank
              account in <strong className="tabular-nums text-[#0B0B0B]">3 to 10 business days</strong>,
              depending on your card issuer and bank processing times.
            </p>
          </div>
        </div>
      </EditorialSection>

      <EditorialSection id="exceptions" title="Exceptions">
        <p className="m-0">
          Consumers may apply for a return or exchange within{' '}
          <strong className="tabular-nums text-[#0B0B0B]">14 days</strong> after signing for
          the package.
        </p>
        <p className="m-0">
          If the return is caused by the consumer, the consumer is responsible for the return
          shipping fee, determined by the express carrier chosen.
        </p>
        <p className="m-0">
          If the goods received are damaged or incorrect due to our reasons, the consumer is
          not required to bear the return shipping fee.
        </p>
        <p className="m-0 pt-2 text-[14px] text-[#595959]">
          Related policies:{' '}
          <Link
            href="/shipping-policy"
            prefetch={false}
            className="text-[#0B0B0B] underline underline-offset-4"
          >
            Shipping Policy
          </Link>{' '}
          ·{' '}
          <Link
            href="/terms-conditions"
            prefetch={false}
            className="text-[#0B0B0B] underline underline-offset-4"
          >
            Terms &amp; Conditions
          </Link>
        </p>
      </EditorialSection>
    </EditorialPageShell>
  )
}
