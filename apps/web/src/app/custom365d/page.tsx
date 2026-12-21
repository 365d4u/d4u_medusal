import {
  SmsContactDisplayValue,
  SmsTrackedContactLink,
} from '@/components/contact/SmsContactProvider'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Gift,
  Link2,
  Mail,
  ShieldCheck,
} from 'lucide-react'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

// Temporary offer — set to false when ended; brand & support info remain.
const SHOW_RETURNING_CUSTOMER_GIFT_OFFER = true

export const metadata: Metadata = buildEditorialMetadata({
  path: '/custom365d',
  title: 'A Note to Our Custom365D Customers',
  description:
    'Official notice for Custom365D customers: 365D4U and Custom365D refer to the same jewelry brand operated by Masterpiece Innovation Design Co., Limited. Existing orders are processing as usual—contact support@365d4u.com for order updates.',
})

const SECTION_SCROLL_MARGIN = 'scroll-mt-[calc(var(--d4u-header-height,105px)+24px)]'

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-[#925813] focus-visible:outline-offset-4'

const PRIMARY_BUTTON_CLASS = `inline-flex items-center justify-center gap-[6px] md:gap-[9px] min-h-[44px] px-[15px] md:px-[20px] py-[10px] rounded-full border border-[#0b0b0b] bg-[#0b0b0b] text-white no-underline font-semibold text-[12.5px] md:text-[13px] leading-[1.4] hover:bg-[#303030] transition-colors max-[365px]:flex-1 max-[365px]:basis-full ${FOCUS_RING}`

const SECONDARY_BUTTON_CLASS = `inline-flex items-center justify-center gap-[6px] md:gap-[9px] min-h-[44px] px-[15px] md:px-[20px] py-[10px] rounded-full border border-[#d6d2c9] bg-white text-[#0b0b0b] no-underline font-semibold text-[12.5px] md:text-[13px] leading-[1.4] hover:bg-[#efede8] transition-colors max-[365px]:flex-1 max-[365px]:basis-full ${FOCUS_RING}`

const INLINE_LINK_CLASS = `text-[#0b0b0b] underline underline-offset-[3px] decoration-1 hover:decoration-2 ${FOCUS_RING}`

const EYEBROW_CLASS =
  'm-0 mb-[6px] text-[10.5px] md:text-[11px] font-bold leading-[1.5] uppercase tracking-[0.135em] text-[#5e5c58]'

const SECTION_HEADING_CLASS =
  'm-0 text-[20px] md:text-[22px] font-bold leading-[1.26] tracking-[-0.023em] text-[#0b0b0b] [text-wrap:balance]'

const CARE_CHANNELS = [
  {
    id: 'email',
    label: 'Order support',
    displayValue: SITE_CONTACT_CONFIG.email.displayValue,
    href: SITE_CONTACT_CONFIG.email.href,
    external: false,
    icon: 'mail',
  },
  {
    id: 'sms',
    label: SITE_CONTACT_CONFIG.imessageSms.label,
    displayValue: SITE_CONTACT_CONFIG.imessageSms.displayValue,
    href: SITE_CONTACT_CONFIG.imessageSms.href,
    external: false,
    icon: 'out',
  },
  {
    id: 'whatsapp',
    label: SITE_CONTACT_CONFIG.whatsapp.label,
    displayValue: SITE_CONTACT_CONFIG.whatsapp.displayValue,
    href: SITE_CONTACT_CONFIG.whatsapp.href,
    external: true,
    icon: 'out',
  },
  {
    id: 'phone',
    label: 'Phone',
    displayValue: SITE_CONTACT_CONFIG.call.displayValue,
    href: SITE_CONTACT_CONFIG.call.href,
    external: false,
    icon: 'out',
  },
] as const

export default function Custom365dNoticePage() {
  return (
    <main id="main-content" className="w-full flex-1 bg-white text-[#343438]">
      {/* Hero Band */}
      <section
        aria-labelledby="title"
        className="w-full bg-[#f7f6f3] border-y border-[#e5e2dc] px-[21px] pt-[31px] pb-[29px] md:px-[32px] md:pt-[46px] md:pb-[42px]"
      >
        <div className="mx-auto max-w-[780px]">
          <p className="m-0 mb-[10px] md:mb-[12px] flex items-center gap-[10px] text-[10.5px] md:text-[11px] font-bold leading-[1.5] uppercase tracking-[0.135em] text-[#5e5c58]">
            <span
              aria-hidden="true"
              className="inline-block w-[25px] h-px bg-current shrink-0"
            />
            <span>A note to our Custom365D customers</span>
          </p>
          <h1
            id="title"
            className="m-0 text-[clamp(28px,7.95vw,35px)] md:text-[40px] font-bold leading-[1.14] tracking-[-0.038em] text-[#0b0b0b] [text-wrap:balance]"
          >
            We’re still here for you.
          </h1>
          <p className="mt-[13px] mb-[19px] md:mt-[15px] md:mb-[23px] max-w-[662px] text-[15px] md:text-[16px] leading-[1.6] text-[#343438] [text-wrap:pretty]">
            We’re sorry you’ve had trouble reaching us on Instagram.{' '}
            <strong className="font-semibold text-[#0b0b0b]">
              We’re processing existing orders as usual.
            </strong>{' '}
            If you’d like an update, our team at 365D4U can help.
          </p>
          <div className="flex flex-wrap items-center gap-[8px] md:gap-[10px]">
            <a href="#contact" className={PRIMARY_BUTTON_CLASS}>
              <span>Get order support</span>
              <ArrowRight
                aria-hidden="true"
                strokeWidth={1.7}
                className="h-4 w-4 shrink-0"
              />
            </a>
            <a href="#brand" className={SECONDARY_BUTTON_CLASS}>
              Our Instagram
            </a>
          </div>
        </div>
      </section>

      {/* Main Body */}
      <div className="px-[20px] pt-[22px] pb-[32px] md:px-[32px] md:pt-[32px] md:pb-[50px]">
        <div className="mx-auto max-w-[780px] space-y-[30px] md:space-y-[38px]">
          {/* Temporary Returning-Customer Gift Offer */}
          {SHOW_RETURNING_CUSTOMER_GIFT_OFFER ? (
            <section
              aria-labelledby="gift-title"
              className="rounded-xl border border-[#e5e2dc] bg-white p-[19px] grid grid-cols-[auto_1fr] items-center gap-x-[12px] gap-y-[10px] md:flex md:items-start md:gap-[19px] md:px-[26px] md:pt-[23px] md:pb-[24px]"
            >
              <div className="grid place-items-center w-[39px] h-[39px] md:w-[52px] md:h-[52px] shrink-0 rounded-full bg-[#f7f6f3] border border-[#e5e2dc] text-[#0b0b0b]">
                <Gift
                  aria-hidden="true"
                  strokeWidth={1.45}
                  className="h-[21px] w-[21px] md:h-[26px] md:w-[26px]"
                />
              </div>
              <div className="contents md:block min-w-0">
                <h2
                  id="gift-title"
                  className="m-0 text-[18px] md:text-[20px] font-bold leading-[1.26] tracking-[-0.023em] text-[#0b0b0b] [text-wrap:pretty] md:[text-wrap:balance]"
                >
                  A gift for returning customers
                </h2>
                <p className="col-span-full m-0 md:mt-[7px] text-[14px] md:text-[15px] leading-[1.62] text-[#343438] [text-wrap:pretty]">
                  If you’ve contacted us and placed an order before, we’ll include a{' '}
                  <strong className="font-semibold text-[#0b0b0b]">
                    1.4-inch silver cross pendant set with moissanite
                  </strong>{' '}
                  in your next shipment{' '}
                  <strong className="font-semibold text-[#0b0b0b]">
                    at no extra charge
                  </strong>
                  .
                </p>
              </div>
            </section>
          ) : null}

          {/* Instagram Accounts & Brand Entity */}
          <section
            id="brand"
            aria-labelledby="brand-title"
            className={SECTION_SCROLL_MARGIN}
          >
            <p className={EYEBROW_CLASS}>Instagram accounts</p>
            <h2 id="brand-title" className={SECTION_HEADING_CLASS}>
              365D4U and Custom365D
            </h2>

            <div className="mt-[14px] mb-[12px] md:mt-[17px] grid grid-cols-1 gap-[9px] md:grid-cols-[1fr_auto_1fr] md:items-stretch md:gap-[13px]">
              {/* Current Instagram Account */}
              <div className="min-w-0 rounded-xl border border-[#0b0b0b] bg-white px-[18px] py-[16px] md:px-[21px] md:py-[19px]">
                <span className="inline-block rounded-full bg-[#0b0b0b] px-[10px] py-[4px] text-[10px] font-bold uppercase tracking-[0.085em] leading-[1.45] text-white">
                  Current account
                </span>
                <div className="mt-[7px] md:mt-[10px] text-[19px] md:text-[21px] font-bold leading-[1.4] tracking-[-0.018em] text-[#0b0b0b]">
                  <TrackedContactLink placement="custom365d_notice"
                    href={SITE_CONTACT_CONFIG.instagram.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex items-center gap-1 text-[#0b0b0b] no-underline hover:underline underline-offset-[3px] ${FOCUS_RING}`}
                  >
                    <span>{SITE_CONTACT_CONFIG.instagram.displayValue}</span>
                    <ArrowUpRight
                      aria-hidden="true"
                      strokeWidth={1.7}
                      className="h-[17px] w-[17px] shrink-0"
                    />
                  </TrackedContactLink>
                </div>
                <p className="mt-[4px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58]">
                  Message us about custom jewelry or share a design reference.
                </p>
              </div>

              {/* Desktop Link Bridge */}
              <div
                aria-hidden="true"
                className="hidden md:grid place-items-center m-auto w-[33px] h-[33px] rounded-full bg-[#f7f6f3] border border-[#e5e2dc] text-[#343438]"
              >
                <Link2 strokeWidth={1.65} className="h-[18px] w-[18px]" />
              </div>

              {/* Previous Instagram Account */}
              <div className="min-w-0 rounded-xl border border-[#e5e2dc] bg-[#f7f6f3] px-[18px] py-[16px] md:px-[21px] md:py-[19px]">
                <span className="inline-block rounded-full bg-[#e9e6e0] px-[10px] py-[4px] text-[10px] font-bold uppercase tracking-[0.085em] leading-[1.45] text-[#44413b]">
                  Previous account
                </span>
                <div className="mt-[7px] md:mt-[10px] text-[19px] md:text-[21px] font-bold leading-[1.4] tracking-[-0.018em] text-[#0b0b0b]">
                  @custom365d
                </div>
                <p className="mt-[4px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58]">
                  For help with an order discussed here, please{' '}
                  <a href="#contact" className={INLINE_LINK_CLASS}>
                    contact our team
                  </a>{' '}
                  directly.
                </p>
              </div>
            </div>

            <p className="m-0 text-[13.5px] leading-[1.55] text-[#494849]">
              Both names refer to the same jewelry brand.{' '}
              <strong className="font-semibold text-[#0b0b0b]">
                Masterpiece Innovation Design Co., Limited
              </strong>{' '}
              operates our official store at{' '}
              <Link href="/" prefetch={false} className={INLINE_LINK_CLASS}>
                www.365d4u.com
              </Link>
              .
            </p>
          </section>

          {/* Customer Care */}
          <section
            id="contact"
            aria-labelledby="contact-title"
            className={SECTION_SCROLL_MARGIN}
          >
            <p className={EYEBROW_CLASS}>Customer care</p>
            <h2 id="contact-title" className={SECTION_HEADING_CLASS}>
              Get help with your order
            </h2>
            <p className="mt-[10px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58] [text-wrap:pretty]">
              Include your order number or design reference when you contact us privately.
            </p>

            <dl className="mt-[16px] mb-0 rounded-xl border border-[#e5e2dc] bg-white overflow-hidden divide-y divide-[#e5e2dc]">
              {CARE_CHANNELS.map((channel) => (
                <div
                  key={channel.label}
                  className="first:bg-[#f7f6f3] px-[16px] py-[13px] md:px-[20px] md:py-[14px] grid grid-cols-[1fr_auto] md:grid-cols-[1fr_1.35fr] max-[365px]:grid-cols-1 gap-[10px] md:gap-[14px] max-[365px]:gap-[2px] items-baseline"
                >
                  <dt className="font-medium text-[13px] md:text-[14px] text-[#343438] max-[365px]:text-[#5e5c58]">
                    {channel.label}
                  </dt>
                  <dd className="m-0 text-[13px] md:text-[14px] font-semibold text-[#0b0b0b]">
                    {channel.id === 'sms' ? (
                      <SmsTrackedContactLink
                        placement="custom365d_notice"
                        className={`inline-flex items-center gap-[6px] min-h-[44px] -my-[11px] text-[#0b0b0b] no-underline hover:underline underline-offset-[3px] tabular-nums ${FOCUS_RING}`}
                      >
                        <span>
                          <SmsContactDisplayValue />
                        </span>
                        <ArrowUpRight
                          aria-hidden="true"
                          strokeWidth={1.7}
                          className="h-[14px] w-[14px] shrink-0"
                        />
                      </SmsTrackedContactLink>
                    ) : (
                      <TrackedContactLink placement="custom365d_notice"
                        href={channel.href}
                        target={channel.external ? '_blank' : undefined}
                        rel={channel.external ? 'noopener noreferrer' : undefined}
                        className={`inline-flex items-center gap-[6px] min-h-[44px] -my-[11px] text-[#0b0b0b] no-underline hover:underline underline-offset-[3px] tabular-nums ${FOCUS_RING}`}
                      >
                        <span>{channel.displayValue}</span>
                        {channel.icon === 'mail' ? (
                          <Mail
                            aria-hidden="true"
                            strokeWidth={1.7}
                            className="h-[14px] w-[14px] shrink-0"
                          />
                        ) : (
                          <ArrowUpRight
                            aria-hidden="true"
                            strokeWidth={1.7}
                            className="h-[14px] w-[14px] shrink-0"
                          />
                        )}
                      </TrackedContactLink>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {/* Before You Pay */}
          <section
            id="verification"
            aria-labelledby="safety-title"
            className={`${SECTION_SCROLL_MARGIN} rounded-xl border border-[#e5e2dc] bg-[#f7f6f3] p-[18px] md:p-[24px]`}
          >
            <h2
              id="safety-title"
              className="m-0 flex items-center gap-[10px] text-[18px] md:text-[20px] font-bold leading-[1.26] tracking-[-0.023em] text-[#0b0b0b] [text-wrap:balance]"
            >
              <ShieldCheck
                aria-hidden="true"
                strokeWidth={1.65}
                className="h-[23px] w-[23px] shrink-0"
              />
              <span>Before you pay</span>
            </h2>
            <ul className="list-none p-0 mt-[13px] mb-0 grid gap-[9px]">
              <li className="flex items-start gap-[10px] text-[13.5px] md:text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty]">
                <Check
                  aria-hidden="true"
                  strokeWidth={2}
                  className="h-[15px] w-[15px] shrink-0 mt-[4px]"
                />
                <span>
                  If you receive an unexpected invoice or a change in payment instructions,
                  pause before paying.
                </span>
              </li>
              <li className="flex items-start gap-[10px] text-[13.5px] md:text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty]">
                <Check
                  aria-hidden="true"
                  strokeWidth={2}
                  className="h-[15px] w-[15px] shrink-0 mt-[4px]"
                />
                <span>
                  Type <strong className="font-semibold text-[#0b0b0b]">www.365d4u.com</strong>{' '}
                  into your browser and open{' '}
                  <strong className="font-semibold text-[#0b0b0b]">Contact</strong>. Start a new
                  conversation there to confirm the request. Avoid using links or phone numbers
                  in the message.
                </span>
              </li>
              <li className="flex items-start gap-[10px] text-[13.5px] md:text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty]">
                <Check
                  aria-hidden="true"
                  strokeWidth={2}
                  className="h-[15px] w-[15px] shrink-0 mt-[4px]"
                />
                <span>
                  Never share your password, verification codes or full card number by email,
                  text or direct message.
                </span>
              </li>
            </ul>
          </section>

          {/* Frequently Asked Questions */}
          <section
            id="faq"
            aria-labelledby="faq-title"
            className={SECTION_SCROLL_MARGIN}
          >
            <p className={EYEBROW_CLASS}>Orders &amp; aftercare</p>
            <h2 id="faq-title" className={SECTION_HEADING_CLASS}>
              Frequently asked questions
            </h2>

            <div className="mt-[16px] grid gap-[10px]">
              <details
                open
                className="group rounded-xl border border-[#e5e2dc] bg-white open:bg-[#fcfbf9]"
              >
                <summary
                  className={`flex cursor-pointer items-center justify-between gap-[16px] p-[15px] md:px-[19px] md:py-[15px] font-semibold text-[14px] leading-[1.45] text-[#0b0b0b] list-none select-none [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
                >
                  <span>How can I check on my custom order?</span>
                  <span
                    aria-hidden="true"
                    className="text-[20px] font-normal leading-none shrink-0 group-open:hidden"
                  >
                    +
                  </span>
                  <span
                    aria-hidden="true"
                    className="hidden text-[20px] font-normal leading-none shrink-0 group-open:inline"
                  >
                    −
                  </span>
                </summary>
                <p className="m-0 px-[15px] md:px-[19px] pb-[17px] text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty] [overflow-wrap:anywhere]">
                  Email{' '}
                  <TrackedContactLink placement="custom365d_notice" href={SITE_CONTACT_CONFIG.email.href} className={INLINE_LINK_CLASS}>
                    {SITE_CONTACT_CONFIG.email.displayValue}
                  </TrackedContactLink>{' '}
                  with your order number or design reference. We’ll check how far along your
                  piece is and let you know what comes next.
                </p>
              </details>

              <details className="group rounded-xl border border-[#e5e2dc] bg-white open:bg-[#fcfbf9]">
                <summary
                  className={`flex cursor-pointer items-center justify-between gap-[16px] p-[15px] md:px-[19px] md:py-[15px] font-semibold text-[14px] leading-[1.45] text-[#0b0b0b] list-none select-none [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
                >
                  <span>Why do my older receipts mention Custom365D?</span>
                  <span
                    aria-hidden="true"
                    className="text-[20px] font-normal leading-none shrink-0 group-open:hidden"
                  >
                    +
                  </span>
                  <span
                    aria-hidden="true"
                    className="hidden text-[20px] font-normal leading-none shrink-0 group-open:inline"
                  >
                    −
                  </span>
                </summary>
                <p className="m-0 px-[15px] md:px-[19px] pb-[17px] text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty] [overflow-wrap:anywhere]">
                  You may recognize our previous store address, custom365d.com, or our earlier
                  support address, support@custom365d.com. We now use{' '}
                  <Link href="/" prefetch={false} className={INLINE_LINK_CLASS}>
                    www.365d4u.com
                  </Link>{' '}
                  for our store. If you’re unsure about a message,{' '}
                  <a href="#verification" className={INLINE_LINK_CLASS}>
                    check the request independently
                  </a>{' '}
                  before paying.
                </p>
              </details>

              <details className="group rounded-xl border border-[#e5e2dc] bg-white open:bg-[#fcfbf9]">
                <summary
                  className={`flex cursor-pointer items-center justify-between gap-[16px] p-[15px] md:px-[19px] md:py-[15px] font-semibold text-[14px] leading-[1.45] text-[#0b0b0b] list-none select-none [&::-webkit-details-marker]:hidden ${FOCUS_RING}`}
                >
                  <span>What happens to my warranty or trade-in eligibility?</span>
                  <span
                    aria-hidden="true"
                    className="text-[20px] font-normal leading-none shrink-0 group-open:hidden"
                  >
                    +
                  </span>
                  <span
                    aria-hidden="true"
                    className="hidden text-[20px] font-normal leading-none shrink-0 group-open:inline"
                  >
                    −
                  </span>
                </summary>
                <p className="m-0 px-[15px] md:px-[19px] pb-[17px] text-[14px] leading-[1.6] text-[#343438] [text-wrap:pretty] [overflow-wrap:anywhere]">
                  We honor existing warranties under the terms of your original purchase. Our{' '}
                  <Link href="/refund_returns" prefetch={false} className={INLINE_LINK_CLASS}>
                    limited warranty
                  </Link>{' '}
                  excludes complimentary gifts. Trade-in eligibility and credit depend on the{' '}
                  <Link
                    href="/trade-in-program-for-returning-customers"
                    prefetch={false}
                    className={INLINE_LINK_CLASS}
                  >
                    program terms
                  </Link>{' '}
                  and an assessment of your piece.
                </p>
              </details>
            </div>
          </section>

          {/* Bottom CTA Strip */}
          <section
            aria-labelledby="help-title"
            className="rounded-xl border border-[#e5e2dc] bg-white p-[18px] md:px-[22px] md:py-[20px] flex flex-wrap items-center justify-between gap-[16px]"
          >
            <div>
              <h2
                id="help-title"
                className="m-0 text-[17px] font-bold leading-[1.26] tracking-[-0.023em] text-[#0b0b0b] [text-wrap:balance]"
              >
                Unsure about a message?
              </h2>
              <p className="mt-[3px] mb-0 text-[13.5px] leading-[1.6] text-[#5e5c58]">
                Check with our team before you pay.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-[8px] md:gap-[10px] max-[365px]:w-full">
              <TrackedContactLink placement="custom365d_notice"
                href={SITE_CONTACT_CONFIG.email.href}
                className={PRIMARY_BUTTON_CLASS}
              >
                <Mail
                  aria-hidden="true"
                  strokeWidth={1.7}
                  className="h-4 w-4 shrink-0"
                />
                <span>Email support</span>
              </TrackedContactLink>
              <Link
                href="/contact"
                prefetch={false}
                className={SECONDARY_BUTTON_CLASS}
              >
                <span>Contact page</span>
                <ArrowUpRight
                  aria-hidden="true"
                  strokeWidth={1.7}
                  className="h-4 w-4 shrink-0"
                />
              </Link>
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
