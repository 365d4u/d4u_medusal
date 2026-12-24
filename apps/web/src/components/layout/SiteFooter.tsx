'use client'

import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { useEffect, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { NewsletterForm } from '@/components/layout/NewsletterForm'
import {
  resolveMobileBottomTabBarVisibility,
  shouldShowMobileBottomTabBar,
} from '@/lib/mobile-tabbar'
import { getActiveFooterPaymentBadges } from '@/lib/payment-methods-registry'
import {
  isHighIntentPublicPrefetchHref,
  resolveDirectPrimaryNavHref,
} from '@/lib/site-header-layout'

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
      { label: 'Custom365D Notice', href: '/custom365d' },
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
      { label: 'Custom', href: '/product-category/high-custom' },
      { label: 'Ready To Ship', href: '/product-category/ready-to-ship' },
      { label: 'Woman', href: '/shop?tag=woman' },
      { label: 'Product Orders', href: '/account/products' },
    ],
  },
]

export interface SiteFooterProps {
  previewMode?: boolean
}

export function SiteFooter({ previewMode = false }: SiteFooterProps = {}) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    service: true,
    information: false,
    category: true,
  })
  const pathname = usePathname()
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  useEffect(() => {
    const syncPath = () => {
      if (typeof window !== 'undefined') {
        setBrowserPathname(window.location.pathname)
      }
    }
    syncPath()
    window.addEventListener('popstate', syncPath)
    return () => window.removeEventListener('popstate', syncPath)
  }, [pathname])
  const showMobileTabBar =
    !previewMode &&
    (browserPathname !== null
      ? resolveMobileBottomTabBarVisibility(pathname, browserPathname)
      : shouldShowMobileBottomTabBar(pathname))
  const contactChannels = useContactChannels()
  const paymentBadges = getActiveFooterPaymentBadges()
  const footerSocialChannels = contactChannels.surfaces.footer_social
    .map((network) => contactChannels.social[network])
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
  const footerEmail = contactChannels.email
  const previewBlockedTitle = previewMode ? '仅支持客户只读预览' : undefined
  const blockPreviewClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!previewMode) return
    e.preventDefault()
  }

  const toggleSection = (id: string) => {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <footer
      role="contentinfo"
      data-mobile-tabbar-clearance={showMobileTabBar ? 'true' : 'false'}
      className={`bg-[#0f1014] text-white pt-[48px] px-[14px] sm:pt-[64px] sm:px-[18px] lg:pt-[96px] lg:px-[24px] ${
        showMobileTabBar
          ? 'pb-[calc(112px+env(safe-area-inset-bottom,0px))] md:pb-[32px] lg:pb-[48px]'
          : 'pb-[24px] sm:pb-[32px] lg:pb-[48px]'
      }`}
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
                {col.links.map((item) => {
                  const resolvedHref = resolveDirectPrimaryNavHref(item.href)
                  const allowPrefetch = isHighIntentPublicPrefetchHref(resolvedHref)
                  return (
                    <li key={item.label} className="my-[8px] font-medium">
                      <Link
                        href={resolvedHref}
                        prefetch={!previewMode && allowPrefetch ? undefined : false}
                        title={previewBlockedTitle}
                        onClick={previewMode ? blockPreviewClick : undefined}
                        className="text-[14px] leading-[1.6] text-[#cbd5e1] no-underline hover:text-white hover:underline transition-colors"
                      >
                        {item.label}
                      </Link>
                    </li>
                  )
                })}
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
            <NewsletterForm variant="dark" previewMode={previewMode} />
          </div>

          {footerSocialChannels.length > 0 ? (
            <div className="mt-[14px] flex flex-wrap lg:flex-nowrap gap-[8px] lg:gap-[10px]">
              {footerSocialChannels.map((channel) =>
                previewMode ? (
                  <a
                    key={channel.network}
                    href={channel.url}
                    aria-label={channel.name}
                    title={previewBlockedTitle}
                    onClick={blockPreviewClick}
                    className="inline-block rounded-full border border-white/15 px-[11px] py-[7px] text-[13px] text-[#cbd5e1] no-underline hover:text-white hover:border-white/35 transition-colors whitespace-nowrap"
                  >
                    {channel.name}
                  </a>
                ) : (
                  <TrackedContactLink
                    placement="header_footer"
                    channel={channel.network}
                    key={channel.network}
                    href={channel.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={channel.name}
                    className="inline-block rounded-full border border-white/15 px-[11px] py-[7px] text-[13px] text-[#cbd5e1] no-underline hover:text-white hover:border-white/35 transition-colors whitespace-nowrap"
                  >
                    {channel.name}
                  </TrackedContactLink>
                )
              )}
            </div>
          ) : null}
        </section>
      </div>

      {/* Payment & Security Trust Badges */}
      <div
        aria-label="Accepted payment methods and security badges"
        data-testid="footer-payment-badges"
        className="mx-auto max-w-[1200px] mt-6 lg:mt-8 flex flex-wrap items-center justify-start md:justify-end gap-[8px] sm:gap-[10px]"
      >
        {paymentBadges.map((badge) => (
          <div key={badge.id} className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={badge.src}
              alt={badge.alt}
              width={100}
              height={64}
              loading="lazy"
              decoding="async"
              className="w-[50px] md:w-[60px] aspect-[100/64] h-auto block rounded-[5px]"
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
            365d4u.com &amp;{' '}
            <Link
              href="/custom365d"
              prefetch={false}
              title={previewBlockedTitle}
              onClick={previewMode ? blockPreviewClick : undefined}
              className="text-white/70 underline decoration-white/30 underline-offset-[3px] hover:text-white hover:decoration-white transition-colors"
            >
              custom365d.com
            </Link>{' '}
            are operated by Masterpiece Innovation Design Co., Limited.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-white/65">
          {footerEmail ? (
            <>
              {previewMode ? (
                <a
                  href={footerEmail.href}
                  title={previewBlockedTitle}
                  onClick={blockPreviewClick}
                  className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
                >
                  {footerEmail.address}
                </a>
              ) : (
                <TrackedContactLink
                  placement="header_footer"
                  channel="email"
                  href={footerEmail.href}
                  className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
                >
                  {footerEmail.address}
                </TrackedContactLink>
              )}
              <span aria-hidden="true" className="text-white/35 select-none">
                ·
              </span>
            </>
          ) : null}
          <Link
            href="/privacy-policy"
            prefetch={false}
            title={previewBlockedTitle}
            onClick={previewMode ? blockPreviewClick : undefined}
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
            title={previewBlockedTitle}
            onClick={previewMode ? blockPreviewClick : undefined}
            className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
          >
            Terms
          </Link>
        </div>
      </div>
    </footer>
  )
}
