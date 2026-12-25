import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { EditorialCallout, EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import {
  NON_US_SHIPPING_RATES,
  SHIPPING_CUSTOMS_BULLETS,
  SHIPPING_TOC,
  US_SHIPPING_RATES,
  type ShippingRateRow,
} from '@/content/pages/shipping'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/shipping-policy',
  title: 'Shipping Policy',
  description:
    '365D4U custom production lead times, US and international FedEx/DHL/UPS shipping fees, transit times, customs clearance instructions, and duties policy.',
})

function ShippingRateTable({
  rows,
  caption,
}: {
  rows: readonly ShippingRateRow[]
  caption: string
}) {
  return (
    <div className="w-full overflow-x-auto rounded-xl border border-[#E5E5E5] bg-white">
      <table className="w-full min-w-[580px] border-collapse text-left text-[14px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-[#E5E5E5] bg-[#F8F9FA] text-[11px] font-semibold uppercase tracking-[0.08em] text-[#595959]">
            <th scope="col" className="px-4 py-3.5 w-[108px]">Order Total</th>
            <th scope="col" className="px-4 py-3.5 w-[160px]">Carrier &amp; Tier</th>
            <th scope="col" className="px-4 py-3.5 w-[72px]">Fee</th>
            <th scope="col" className="px-4 py-3.5 w-[148px]">Transit &amp; Signature</th>
            <th scope="col" className="px-4 py-3.5">Service Notes</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EFEFEF]">
          {rows.map((row, idx) => (
            <tr
              key={`${row.orderValue}-${row.carrier}-${row.fee}-${idx}`}
              className={row.advisory ? 'bg-[#FFFDF5]' : 'bg-white'}
            >
              <td className="px-4 py-3.5 align-top font-medium text-[#0B0B0B] whitespace-nowrap tabular-nums">
                {row.orderValue}
              </td>
              <td className="px-4 py-3.5 align-top">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-[#0B0B0B]">
                    {row.carrier.split(' or ').map(formatStorefrontCarrier).filter(Boolean).join(' or ')}
                  </span>
                  {row.recommended ? (
                    <span className="inline-flex items-center rounded-full bg-[#F2F2F2] px-2 py-0.5 text-[11px] font-medium text-[#111111]">
                      Recommended
                    </span>
                  ) : null}
                  {row.advisory ? (
                    <span className="inline-flex items-center rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-medium text-[#92400E]">
                      Delay Advisory
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 text-[12px] text-[#737373]">{row.service}</div>
              </td>
              <td className="px-4 py-3.5 align-top font-semibold text-[#0B0B0B] whitespace-nowrap tabular-nums">
                {row.fee}
              </td>
              <td className="px-4 py-3.5 align-top">
                <div className="text-[#111111] font-medium whitespace-nowrap tabular-nums">
                  {row.transitTime}
                </div>
                <div className="mt-0.5 text-[12px] text-[#737373]">
                  Signature: {row.signature}
                </div>
              </td>
              <td className="px-4 py-3.5 align-top text-[13px] leading-[1.58] text-[#525252]">
                {row.notes}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function ShippingPolicyPage() {
  return (
    <EditorialPageShell
      eyebrow="Fulfillment & Global Delivery"
      title="Shipping Policy"
      subtitle="Clear production timelines, United States and international express courier rates, signature options, and customs clearance guidelines for every 365D4U shipment."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Service', href: '/contact' },
        { label: 'Shipping Policy' },
      ]}
      highlights={[
        {
          label: 'Custom Production',
          value: '3–4 Weeks',
          note: 'Handcrafted to order with QC & videos',
        },
        {
          label: 'US Express (Over $300)',
          value: '$25–$28',
          note: 'FedEx (7–9d) or DHL (3–5d)',
        },
        {
          label: 'Non-US (Over $300)',
          value: 'Free Express',
          note: 'FedEx or DHL (4–6 business days)',
        },
        {
          label: 'Address Requirement',
          value: 'Street Only',
          note: 'No USPS, P.O. Box, or APO/FPO',
        },
      ]}
      toc={SHIPPING_TOC}
    >
      <EditorialSection id="production-time" title="Production Time">
        <p className="m-0">
          Custom orders take up to{' '}
          <strong className="tabular-nums text-[#0B0B0B]">3–4 weeks</strong> for production
          as these products are made to order and undergo handcrafted finishing, stone
          setting, and quality control.
        </p>
        <p className="m-0 text-[14px] text-[#595959]">
          Looking for expedited production options? Compare our Standard, Priority, and Full
          Payment timelines on our{' '}
          <Link
            href="/process-detail-page"
            prefetch={false}
            className="text-[#0B0B0B] font-medium underline underline-offset-4"
          >
            Process &amp; Payment Plan Details
          </Link>{' '}
          page.
        </p>
      </EditorialSection>

      <EditorialSection id="us-shipping" title="United States Address">
        <ShippingRateTable
          rows={US_SHIPPING_RATES}
          caption="United States shipping rates, carriers, and transit times"
        />

        <div className="space-y-3 pt-2">
          <EditorialCallout
            tone="warning"
            title="Important Advisory on UPS Free Shipping & Customs Clearance"
          >
            <p className="m-0">
              <strong>UPS Free Shipping Delay Notice:</strong> UPS Free Shipping (orders of
              $300 or more) is currently experiencing significant delays (several weeks) due to
              limited flight availability and customs clearance issues. We strongly recommend
              choosing an upgraded FedEx ($25) or DHL ($28) shipping option instead. If you
              choose the Free Shipping option, any shipping delays, package loss, or
              customs-related issues will be the customer’s responsibility and will not be
              covered by us.
            </p>
            <p className="m-0">
              <strong>Customs Clearance Instructions:</strong> For all FedEx and DHL
              shipments, customers must follow our customs clearance instructions only and
              must not submit any documents without checking with us first. Any delays or
              additional duties caused by unauthorized document submissions will need to be
              handled by the customer.
            </p>
          </EditorialCallout>

          <EditorialCallout tone="neutral" title="Unsupported US Delivery Addresses">
            <p className="m-0">
              USPS, P.O. Box, and APO/FPO addresses are not supported. Please provide a valid
              physical street address for courier delivery.
            </p>
          </EditorialCallout>
        </div>
      </EditorialSection>

      <EditorialSection id="international-shipping" title="Non-US Address">
        <ShippingRateTable
          rows={NON_US_SHIPPING_RATES}
          caption="International (Non-US) shipping rates, carriers, and transit times"
        />
        <p className="m-0 text-[14px] text-[#525252]">
          Signature upon delivery is optional. USPS, P.O. Box, and APO/FPO addresses are not
          supported—please provide a physical street address.
        </p>
      </EditorialSection>

      <EditorialSection id="customs-duties" title="Customs, Duties & Taxes">
        <p className="m-0">
          Customs duties, import taxes, and related fees may be required by your local
          customs authority. These charges are not assessed or calculated by custom365d and
          are not included in your order total.
        </p>
        <ul className="m-0 pl-5 space-y-2 list-disc marker:text-[#999999]">
          {SHIPPING_CUSTOMS_BULLETS.map((item, idx) => (
            <li key={idx}>{item}</li>
          ))}
        </ul>
      </EditorialSection>

      <EditorialSection id="additional-notes" title="Additional Notes">
        <p className="m-0">
          Due to external factors (including public health events or carrier disruptions),
          delivery times may be subject to delays.
        </p>
        <p className="m-0">
          For shipping fee confirmation or special delivery requests, please contact{' '}
          <TrackedContactLink placement="policy"
            href={SITE_CONTACT_CONFIG.email.href}
            className="font-medium text-[#0B0B0B] underline underline-offset-4"
          >
            {SITE_CONTACT_CONFIG.email.displayValue}
          </TrackedContactLink>
          .
        </p>
      </EditorialSection>
    </EditorialPageShell>
  )
}
