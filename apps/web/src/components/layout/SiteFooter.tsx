'use client'

import { useState } from 'react'
import Link from 'next/link'
import { NewsletterForm } from '@/components/layout/NewsletterForm'

interface FooterColumnConfig {
  id: 'service' | 'information' | 'category'
  title: string
  defaultMobileOpen: boolean
  links: ReadonlyArray<{ label: string; href: string }>
}

const FOOTER_COLUMNS: readonly FooterColumnConfig[] = [
  {
    id: 'service',
    title: 'Service',
    defaultMobileOpen: true,
    links: [
      { label: 'Customer Reviews', href: '/customer-says' },
      { label: 'Refund & Returns', href: '/refund_returns' },
      { label: 'Contact', href: '/contact' },
      { label: 'FAQs', href: '/faqs' },
      { label: 'Shipping Policy', href: '/shipping-policy2' },
      { label: 'Custom Jewelry Process', href: '/custom-jewelry-process' },
    ],
  },
  {
    id: 'information',
    title: 'Information',
    defaultMobileOpen: false,
    links: [
      { label: 'About', href: '/about' },
      { label: 'Terms & Conditions', href: '/terms-conditions' },
      { label: 'INTELLECTUAL PROPERTY RIGHTS', href: '/intellectual-property-rights' },
      { label: 'Privacy Policy', href: '/privacy-policy' },
      { label: 'Trade-In Program', href: '/trade-in-program-for-returning-customers' },
      { label: 'Blog', href: '/blog' },
    ],
  },
  {
    id: 'category',
    title: 'Category',
    defaultMobileOpen: true,
    links: [
      { label: 'Shop', href: '/shop' },
      { label: 'Custom', href: '/full-custom' },
      { label: 'Signature Designs', href: '/semi-custom' },
      { label: 'Payment Card', href: '/pay' },
    ],
  },
]

const SOCIAL_CHANNELS = [
  { name: 'Instagram', href: 'https://www.instagram.com/custom365d/' },
  { name: 'TikTok', href: 'https://www.tiktok.com/@custom365d' },
  {
    name: 'Facebook',
    href: 'https://www.facebook.com/p/Custom365d-100085503407078/',
  },
  { name: 'YouTube', href: 'https://www.youtube.com/@custom365d' },
] as const

const PAYMENT_BADGE_IMAGES = [
  { alt: 'PayPal', src: 'https://img.3654u.top/c365/2025/12/paypal-logoPNG.png' },
  { alt: 'Apple Pay', src: 'https://img.3654u.top/c365/2025/12/pg-logoPNG.png' },
  { alt: 'Visa', src: 'https://img.3654u.top/c365/2025/12/WISA-logoPNG.png' },
  { alt: 'Debit Card', src: 'https://img.3654u.top/c365/2025/12/Debit-Card-logoPNG.png' },
  { alt: 'Mastercard', src: 'https://img.3654u.top/c365/2025/12/logoPNG.png' },
  { alt: 'SSL Secure', src: 'https://img.3654u.top/c365/2025/12/SSL-logoPNG.png' },
  { alt: 'Secure Checkout', src: 'https://img.3654u.top/c365/2025/12/Secure-logoPNG.png' },
] as const

export function SiteFooter() {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    service: true,
    information: false,
    category: true,
  })

  const toggleSection = (id: string) => {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <footer
      role="contentinfo"
      className="bg-[#0f1014] text-white pt-[48px] px-[14px] pb-[24px] sm:pt-[64px] sm:px-[18px] sm:pb-[32px] lg:pt-[96px] lg:px-[24px] lg:pb-[48px]"
    >
      <div className="mx-auto max-w-[1200px] grid grid-cols-1 lg:grid-cols-[1fr_1fr_1fr_1.3fr] gap-[12px] lg:gap-[32px] items-start">
        {FOOTER_COLUMNS.map((col) => {
          const isOpen = Boolean(openSections[col.id])
          return (
            <section
              key={col.id}
              className="border border-white/15 rounded-[14px] p-[12px] lg:border-0 lg:rounded-none lg:p-0"
            >
              <button
                type="button"
                onClick={() => toggleSection(col.id)}
                aria-expanded={isOpen}
                className="flex w-full items-center justify-between text-left lg:hidden cursor-pointer"
              >
                <span className="text-[16px] font-bold text-white">{col.title}</span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#cbd5e1"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`h-[18px] w-[18px] transition-transform duration-200 ${
                    isOpen ? 'rotate-90' : ''
                  }`}
                >
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </button>

              <h4 className="hidden lg:block m-0 text-[16px] font-bold text-white">
                {col.title}
              </h4>

              <ul
                className={`list-none p-0 m-0 overflow-hidden transition-all duration-200 lg:max-h-none lg:overflow-visible ${
                  isOpen ? 'max-h-[600px] mt-[6px] lg:mt-[8px]' : 'max-h-0 lg:max-h-none lg:mt-[8px]'
                }`}
              >
                {col.links.map((item) => (
                  <li key={item.label} className="my-[8px] font-medium">
                    <Link
                      href={item.href}
                      prefetch={false}
                      className="text-[14px] leading-[1.6] text-[#cbd5e1] no-underline hover:text-white hover:underline transition-colors"
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}

        {/* Column 4: Newsletter + Social */}
        <section className="rounded-[14px] p-[14px] sm:p-[18px] lg:p-[24px]">
          <h3 className="m-0 mb-[12px] text-[20px] font-bold text-white">
            JOIN 365D4U FAMILY
          </h3>
          <p className="mb-[16px] text-[14px] leading-[1.5] text-[#a3a9b7]">
            Subscribe to get new arrivals, member exclusives, and special offers.
          </p>

          <NewsletterForm variant="dark" />

          <div className="mt-[14px] flex flex-wrap lg:flex-nowrap gap-[8px] lg:gap-[10px]">
            {SOCIAL_CHANNELS.map((channel) => (
              <a
                key={channel.name}
                href={channel.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={channel.name}
                className="inline-block rounded-full border border-white/15 px-[11px] py-[7px] text-[13px] text-[#cbd5e1] no-underline hover:text-white hover:border-white/35 transition-colors whitespace-nowrap"
              >
                {channel.name}
              </a>
            ))}
          </div>
        </section>
      </div>

      {/* Payment & Security Trust Badges */}
      <div className="mx-auto max-w-[1200px] mt-6 lg:mt-8 flex flex-wrap items-center justify-start md:justify-end gap-[10px]">
        {PAYMENT_BADGE_IMAGES.map((badge) => (
          <div key={badge.alt} className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={badge.src}
              alt={badge.alt}
              loading="eager"
              decoding="async"
              className="w-[50px] md:w-[60px] h-auto block"
            />
          </div>
        ))}
      </div>

      {/* Unified Brand Ownership & Official Channels Bar */}
      <div className="mx-auto max-w-[1200px] mt-8 border-t border-white/10 pt-6 flex flex-col md:flex-row md:items-end md:justify-between gap-4 text-left">
        <div>
          <p className="m-0 text-[13px] font-medium text-white/90 tracking-[0.01em] leading-[1.5]">
            © 2026 365D4U — Official Store of Custom365D
          </p>
          <p className="m-0 mt-1 text-[12px] leading-[1.6] text-white/50">
            365d4u.com & custom365d.com · Operated by Masterpiece Innovation Design Co., Limited
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center md:justify-end gap-x-3 gap-y-2 text-[12px] text-white/65">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <a
              href="https://www.instagram.com/custom365d/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-[14px] w-[14px] shrink-0"
              >
                <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
                <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
              </svg>
              <span>@custom365d</span>
            </a>
            <span aria-hidden="true" className="text-white/35 select-none">
              ·
            </span>
            <a
              href="mailto:support@custom365d.com"
              className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
            >
              support@custom365d.com
            </a>
          </div>

          <span aria-hidden="true" className="hidden sm:inline text-white/35 select-none">
            ·
          </span>

          <div className="flex items-center gap-x-3">
            <Link
              href="/privacy-policy"
              prefetch={false}
              className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
            >
              Privacy
            </Link>
            <span aria-hidden="true" className="text-white/35 select-none">
              ·
            </span>
            <Link
              href="/terms-conditions"
              prefetch={false}
              className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
            >
              Terms
            </Link>
          </div>
        </div>
      </div>
    </footer>
  )
}
