import { OurServiceSupportPhrase } from '@/components/contact/DynamicContactSurfaces'

/**
 * Refined 3-card trust & service band on `#f8f9fa` preserving the exact 1:1
 * layout and core copy without redundant system Emojis in card headings.
 */
export function OurServiceSection() {
  return (
    <section
      aria-label="Our Service"
      data-track-id="custom_process_section"
      className="w-full py-[28px] md:py-[60px] bg-[#f8f9fa]"
    >
      <div className="max-w-[1200px] mx-auto px-[16px] md:px-[20px] flex flex-col md:flex-row justify-between items-stretch gap-[14px] md:gap-[28px]">
        {/* Card 1 */}
        <div className="flex-1 text-center px-[20px] py-[22px] md:px-[28px] md:py-[34px] bg-white rounded-xl border border-[#ececec] shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <div className="mb-[14px] md:mb-[20px] flex justify-center">
            <span className="inline-flex items-center justify-center w-[44px] h-[44px] md:w-[52px] md:h-[52px] rounded-full bg-[#f5f5f5] border border-[#eaeaea] text-[#111111]">
              <svg
                aria-hidden="true"
                fill="none"
                viewBox="0 0 24 24"
                className="w-[20px] h-[20px] md:w-[24px] md:h-[24px]"
              >
                <path
                  d="M12 2L13.09 8.26L20 9L13.09 9.74L12 16L10.91 9.74L4 9L10.91 8.26L12 2Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.6"
                />
              </svg>
            </span>
          </div>
          <h3 className="text-[15px] md:text-[16px] font-semibold tracking-[-0.01em] text-[#111111] mb-[8px] md:mb-[12px] leading-[1.35]">
            Reliable Bespoke Fine Jewelry
          </h3>
          <p className="m-0 text-[13px] md:text-[14px] text-[#555555] leading-relaxed">
            Trusted by thousands worldwide. Top quality brings over 50 times repurchases from single customer.
          </p>
        </div>

        {/* Card 2 */}
        <div className="flex-1 text-center px-[20px] py-[22px] md:px-[28px] md:py-[34px] bg-white rounded-xl border border-[#ececec] shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <div className="mb-[14px] md:mb-[20px] flex justify-center">
            <span className="inline-flex items-center justify-center w-[44px] h-[44px] md:w-[52px] md:h-[52px] rounded-full bg-[#f5f5f5] border border-[#eaeaea] text-[#111111]">
              <svg
                aria-hidden="true"
                fill="none"
                viewBox="0 0 24 24"
                className="w-[20px] h-[20px] md:w-[24px] md:h-[24px]"
              >
                <path
                  d="M9 12L11 14L15 10M21 12C21 16.9706 16.9706 21 12 21C7.02944 21 3 16.9706 3 12C3 7.02944 7.02944 3 12 3C16.9706 3 21 7.02944 21 12Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.6"
                />
              </svg>
            </span>
          </div>
          <h3 className="text-[15px] md:text-[16px] font-semibold tracking-[-0.01em] text-[#111111] mb-[8px] md:mb-[12px] leading-[1.35]">
            Collaborative Design &amp; Transparent Craftsmanship
          </h3>
          <p className="m-0 text-[13px] md:text-[14px] text-[#555555] leading-relaxed">
            You’re part of every step — we share real updates, refine designs with your approval, and ensure the final piece matches your vision exactly
          </p>
        </div>

        {/* Card 3 */}
        <div className="flex-1 text-center px-[20px] py-[22px] md:px-[28px] md:py-[34px] bg-white rounded-xl border border-[#ececec] shadow-[0_2px_12px_rgba(0,0,0,0.04)]">
          <div className="mb-[14px] md:mb-[20px] flex justify-center">
            <span className="inline-flex items-center justify-center w-[44px] h-[44px] md:w-[52px] md:h-[52px] rounded-full bg-[#f5f5f5] border border-[#eaeaea] text-[#111111]">
              <svg
                aria-hidden="true"
                fill="none"
                viewBox="0 0 24 24"
                className="w-[20px] h-[20px] md:w-[24px] md:h-[24px]"
              >
                <path
                  d="M12 8V16M8 12H16M22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.6"
                />
              </svg>
            </span>
          </div>
          <h3 className="text-[15px] md:text-[16px] font-semibold tracking-[-0.01em] text-[#111111] mb-[8px] md:mb-[12px] leading-[1.35]">
            Concierge Service &amp; Guaranteed Care
          </h3>
          <p className="m-0 text-[13px] md:text-[14px] text-[#555555] leading-relaxed">
            Enjoy 1.5 years of free warranty and <OurServiceSupportPhrase /> — premium service that keeps your jewelry shining beyond delivery
          </p>
        </div>
      </div>
    </section>
  )
}
