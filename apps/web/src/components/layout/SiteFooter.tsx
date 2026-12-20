'use client'

import { useState } from 'react'
import Link from 'next/link'
import { NewsletterForm } from '@/components/layout/NewsletterForm'
import { SITE_UI_ASSETS } from '@/lib/site-assets'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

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
      { label: 'Shipping Policy', href: '/shipping-policy' },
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
      { label: 'Ready To Ship', href: '/ready-to-ship' },
      { label: 'Woman', href: '/shop?tag=woman' },
      { label: 'My Custom Orders', href: '/account/custom-orders' },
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
  { alt: 'PayPal', src: SITE_UI_ASSETS.paymentBadges.paypal },
  { alt: 'Apple Pay', src: SITE_UI_ASSETS.paymentBadges.applePay },
  { alt: 'Visa', src: SITE_UI_ASSETS.paymentBadges.visa },
  { alt: 'Debit Card', src: SITE_UI_ASSETS.paymentBadges.debitCard },
  { alt: 'Mastercard', src: SITE_UI_ASSETS.paymentBadges.mastercard },
  { alt: 'SSL Secure', src: SITE_UI_ASSETS.paymentBadges.sslSecure },
  { alt: 'Secure Checkout', src: SITE_UI_ASSETS.paymentBadges.secureCheckout },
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

          <div data-clarity-mask="true">
            <NewsletterForm variant="dark" />
          </div>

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

      {/* Unified Brand Ownership & Legal Bar */}
      <div className="mx-auto max-w-[1200px] mt-8 border-t border-white/10 pt-6 flex flex-col md:flex-row md:items-end md:justify-between gap-4 text-left">
        <div>
          <p className="m-0 text-[13px] font-medium text-white/90 tracking-[0.01em] leading-[1.5]">
            © 2026 365D4U · Custom365D
          </p>
          <p className="m-0 mt-1 text-[12px] leading-[1.6] text-white/50">
            365d4u.com & custom365d.com are operated by Masterpiece Innovation Design Co., Limited.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-white/65">
          <a
            href={SITE_CONTACT_CONFIG.email.href}
            className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
          >
            {SITE_CONTACT_CONFIG.email.displayValue}
          </a>
          <span aria-hidden="true" className="text-white/35 select-none">
            ·
          </span>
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
    </footer>
  )
}
