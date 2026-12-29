import type { Metadata } from 'next'
import { QuickContacts } from './QuickContacts'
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

export default function Custom365dNoticePage() {
  return (
    <main id="main-content" className="w-full flex-1 bg-white text-[#343438]">
      <section
        aria-labelledby="title"
        data-track-id="custom_process_section"
        className="mx-auto max-w-[960px] px-5 pt-7 pb-10 text-center text-[#111] md:pt-10 md:pb-14"
      >
        <div data-behavior-module="first_screen">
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
            aria-label="Message Us about your order"
            className={`${SECTION_SCROLL_MARGIN} mt-5 md:mt-7`}
          >
            <QuickContacts />
          </section>
        </div>

        {SHOW_RETURNING_CUSTOMER_GIFT_OFFER ? (
          <figure
            data-behavior-module="custom365d_gift_offer"
            className="mx-auto mt-4 max-w-[620px] md:mt-5"
          >
            <img
              loading="lazy"
              decoding="async"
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
    </main>
  )
}
