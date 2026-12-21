import type { Metadata } from 'next'
import Link from 'next/link'
import { QuickContacts } from './QuickContacts'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Link2,
  ShieldCheck,
} from 'lucide-react'
import {
  Custom365dBottomEmailCta,
  Custom365dCareChannelsList,
  Custom365dCurrentInstagramCard,
  Custom365dOrderCheckAnswer,
} from '@/components/contact/DynamicContactSurfaces'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

// Temporary offer — set to false when ended; brand & support info remain.
const SHOW_RETURNING_CUSTOMER_GIFT_OFFER = true

export const metadata: Metadata = buildEditorialMetadata({
  path: '/custom365d',
  title: 'A Note to Our Custom365D Customers',
  description:
    'Official notice for Custom365D customers: 365D4U and Custom365D refer to the same jewelry brand operated by Masterpiece Innovation Design Co., Limited. Existing orders are being processed as usual. Text, WhatsApp or call us for an update.',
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

export default function Custom365dNoticePage() {
  return (
    <main id="main-content" className="w-full flex-1 bg-white text-[#343438]">
      <section aria-labelledby="title" className="mx-auto max-w-[960px] px-5 pt-7 text-center text-[#111] md:pt-10">
        <h1
          id="title"
          className="m-0 text-[clamp(26px,8.5vw,64px)] font-semibold leading-[1.1] tracking-[-0.035em]"
        >
          <span className="mb-2 block pl-[0.18em] text-[12px] font-semibold uppercase tracking-[0.18em] text-[#484848] md:text-[16px]">
            To our
          </span>{' '}
          Custom365D Clients
        </h1>
        <div className="mt-4 text-[clamp(15px,4.1vw,22px)] leading-[1.35] tracking-[-0.015em] text-balance md:mt-5">
          <p className="m-0 text-[#333]">Our original Instagram account is currently unavailable.</p>
          <p className="mt-1 mb-0 font-semibold">We’re processing orders as usual.</p>
        </div>

        <section
          id="contact"
          aria-label="Contact us about your order"
          className={`${SECTION_SCROLL_MARGIN} mt-5 md:mt-7`}
        >
          <QuickContacts />
        </section>

        {SHOW_RETURNING_CUSTOMER_GIFT_OFFER ? (
          <figure className="mx-auto mt-4 max-w-[620px] md:mt-5">
            <img
              src="/images/custom365d-cross.webp"
              width={1002}
              height={1002}
              alt="Silver cross pendant set with round moissanite stones"
              className="mx-auto block h-auto w-[clamp(122px,min(43vw,21svh),222px)] brightness-[1.012] md:w-[clamp(166px,26svh,270px)]"
            />
            <figcaption className="mx-auto mt-3 max-w-[34em] text-[clamp(14px,3.85vw,19px)] leading-[1.4] tracking-[-0.01em] text-balance text-[#3d3d3d]">
              If you’ve contacted us and ordered before,{' '}
              <span className="md:block">your next shipment includes a complimentary</span>{' '}
              <strong className="block font-semibold text-[#111]">
                1.4″ silver cross pendant set with moissanite.
              </strong>
            </figcaption>
          </figure>
        ) : null}
      </section>

      <details className="mx-auto mt-8 mb-10 max-w-[820px] px-5 md:mt-10">
        <summary
          className={`flex cursor-pointer list-none items-center justify-center gap-2 border-t border-[#e8e6e1] py-4 text-sm font-medium text-[#494949] [&::-webkit-details-marker]:hidden [[open]>&>svg]:rotate-180 ${FOCUS_RING}`}
        >
          Brand information &amp; order FAQs
          <ChevronDown aria-hidden="true" className="size-4" />
        </summary>
        <div className="mt-4 space-y-[30px] md:space-y-[38px]">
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
              {/* Current Instagram Account (dynamic) */}
              <Custom365dCurrentInstagramCard
                focusRingClass={FOCUS_RING}
                inlineLinkClass={INLINE_LINK_CLASS}
              />

              {/* Desktop Link Bridge */}
              <div
                aria-hidden="true"
                className="hidden md:grid place-items-center m-auto w-[33px] h-[33px] rounded-full bg-[#f7f6f3] border border-[#e5e2dc] text-[#343438]"
              >
                <Link2 strokeWidth={1.65} className="h-[18px] w-[18px]" />
              </div>

              {/* Previous Instagram Account (locked historical reference) */}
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
            id="customer-care"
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

            <Custom365dCareChannelsList focusRingClass={FOCUS_RING} />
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
                <Custom365dOrderCheckAnswer inlineLinkClass={INLINE_LINK_CLASS} />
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
              <Custom365dBottomEmailCta primaryButtonClass={PRIMARY_BUTTON_CLASS} />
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
      </details>
    </main>
  )
}
