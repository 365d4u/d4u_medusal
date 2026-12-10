import Link from 'next/link'

const SERVICE_LINKS = [
  { label: 'Custom Jewelry Process', href: '/#studio-process' },
  { label: 'Insured Shipping', href: '/#studio-process' },
  { label: 'Refund & Returns', href: 'https://www.365d4u.com', external: true },
  { label: 'FAQs', href: 'https://www.365d4u.com', external: true },
  { label: 'Contact Support', href: 'mailto:support@custom365d.com', external: true },
]

const INFO_LINKS = [
  { label: 'About 365D4U', href: 'https://www.365d4u.com', external: true },
  { label: 'Terms & Conditions', href: 'https://www.365d4u.com', external: true },
  { label: 'Privacy Policy', href: 'https://www.365d4u.com', external: true },
  { label: 'Intellectual Property Rights', href: 'https://www.365d4u.com', external: true },
]

const CATEGORY_LINKS = [
  { label: 'My Account', href: '/account' },
  { label: 'Custom Orders', href: '/account/custom-orders' },
  { label: 'Payment Card', href: '/pay' },
  { label: 'Studio Home', href: '/' },
]

const SOCIAL_CHANNELS = ['Instagram', 'TikTok', 'Facebook', 'YouTube'] as const

const PAYMENT_BADGES = [
  'PayPal',
  'Apple Pay',
  'Visa',
  'Mastercard',
  'SSL Secure',
] as const

export function SiteFooter() {
  return (
    <footer className="mt-16">
      {/* Deep Black Four-Column Footer */}
      <div className="bg-[#0D0D0D] text-white">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-12 sm:py-16">
          <div className="grid grid-cols-2 md:grid-cols-12 gap-8 lg:gap-10">
            <div className="col-span-1 md:col-span-3 space-y-3.5">
              <p className="text-xs font-semibold tracking-[0.04em] text-white">
                Service
              </p>
              <ul className="space-y-2.5 text-xs text-[#A3A3A3]">
                {SERVICE_LINKS.map((item) => (
                  <li key={item.label}>
                    {item.external ? (
                      <a
                        href={item.href}
                        target={item.href.startsWith('http') ? '_blank' : undefined}
                        rel={
                          item.href.startsWith('http')
                            ? 'noopener noreferrer'
                            : undefined
                        }
                        className="hover:text-white transition-colors"
                      >
                        {item.label}
                      </a>
                    ) : (
                      <Link
                        href={item.href}
                        className="hover:text-white transition-colors"
                      >
                        {item.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            <div className="col-span-1 md:col-span-3 space-y-3.5">
              <p className="text-xs font-semibold tracking-[0.04em] text-white">
                Information
              </p>
              <ul className="space-y-2.5 text-xs text-[#A3A3A3]">
                {INFO_LINKS.map((item) => (
                  <li key={item.label}>
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-white transition-colors"
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            <div className="col-span-2 sm:col-span-1 md:col-span-2 space-y-3.5">
              <p className="text-xs font-semibold tracking-[0.04em] text-white">
                Category
              </p>
              <ul className="space-y-2.5 text-xs text-[#A3A3A3]">
                {CATEGORY_LINKS.map((item) => (
                  <li key={item.label}>
                    <Link
                      href={item.href}
                      className="hover:text-white transition-colors"
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="col-span-2 sm:col-span-1 md:col-span-4 space-y-4">
              <p className="text-xs font-bold tracking-[0.08em] uppercase text-white">
                JOIN 365D4U FAMILY
              </p>
              <p className="text-xs text-[#A3A3A3] leading-relaxed">
                Follow studio drops, custom jewelry craftsmanship, and private client highlights across our official channels.
              </p>
              <div className="flex flex-wrap gap-2">
                {SOCIAL_CHANNELS.map((channel) => (
                  <a
                    key={channel}
                    href="https://www.365d4u.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center rounded-full border border-[#333333] px-3.5 py-1.5 text-[11px] font-medium text-[#E5E5E5] hover:border-white hover:text-white transition-colors"
                  >
                    {channel}
                  </a>
                ))}
              </div>
            </div>
          </div>

          {/* Copyright & Payment Security Badges */}
          <div className="mt-12 pt-7 border-t border-[#262626] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <p className="text-xs text-[#8C8C8C]">
              © 2026 365D4U. All rights reserved.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {PAYMENT_BADGES.map((badge) => (
                <span
                  key={badge}
                  className="inline-flex items-center rounded bg-white px-2.5 py-1 text-[11px] font-semibold tracking-tight text-[#0B0B0B]"
                >
                  {badge}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* White Brand Compliance Entity Strip */}
      <div className="bg-white border-t border-[#E5E5E5] text-[#111111]">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 space-y-1.5 text-xs sm:text-sm">
          <p className="font-semibold text-[#0B0B0B]">365D4U | Custom365D</p>
          <p className="text-[#595959]">
            365D4U is a custom jewelry brand operated by Masterpiece Innovation Design Co., Limited.
          </p>
          <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-5 text-xs text-[#595959] pt-0.5">
            <span>
              Official Website:{' '}
              <a
                href="https://www.365d4u.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#111111] underline underline-offset-2 hover:opacity-75"
              >
                https://www.365d4u.com
              </a>
            </span>
            <span>
              Customer Support:{' '}
              <a
                href="mailto:support@custom365d.com"
                className="text-[#111111] underline underline-offset-2 hover:opacity-75"
              >
                support@custom365d.com
              </a>
            </span>
          </div>
        </div>
      </div>
    </footer>
  )
}
