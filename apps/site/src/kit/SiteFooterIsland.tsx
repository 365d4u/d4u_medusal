import { useRef, useState, type SyntheticEvent } from 'react'
import {
  resolveFooterSocialChannels,
  useLpContactChannels,
} from './contact-channels'
import {
  FOOTER_PAYMENT_BADGES,
  PaymentBrandBadge,
} from './PaymentBrandBadges'

export interface SiteFooterIslandProps {
  slug?: string
  disableTracking?: boolean
}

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
      { label: 'Message Us', href: '/contact' },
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
      { label: 'Product Orders', href: '/account/orders' },
    ],
  },
] as const

const NEWSLETTER_ENDPOINT = '/shop/api/newsletter'
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function SiteNewsletterForm({
  slug,
  disableTracking,
}: {
  slug: string
  disableTracking: boolean
}) {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<'idle' | 'submitting' | 'success' | 'error'>('idle')
  const [feedback, setFeedback] = useState('')
  const lastSubscribedRef = useRef<string | null>(null)

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (status === 'submitting') return

    const trimmed = email.trim()
    if (!trimmed || !EMAIL_PATTERN.test(trimmed)) {
      setStatus('error')
      setFeedback('Please enter a valid email address')
      return
    }

    const normalized = trimmed.toLowerCase()
    if (lastSubscribedRef.current === normalized) {
      setStatus('success')
      setFeedback('You are already on the list. Welcome to the 365D4U Family.')
      return
    }

    setStatus('submitting')
    setFeedback('')

    try {
      const response = await fetch(NEWSLETTER_ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: trimmed }),
      })

      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean
        message?: string
      }

      if (response.ok && data.success) {
        lastSubscribedRef.current = normalized
        setStatus('success')
        setFeedback(data.message || 'Thanks for subscribing!')
        setEmail('')
        if (!disableTracking) {
          window.__d4uTrackLpEvent?.({
            event_name: 'lead',
            slug,
            cta_id: 'footer_newsletter',
            placement: 'header_footer',
            lead_type: 'newsletter_signup',
          })
        }
      } else {
        setStatus('error')
        setFeedback(data.message || 'Subscription failed, please try again later.')
      }
    } catch {
      setStatus('error')
      setFeedback('Network error, please try again later.')
    }
  }

  return (
    <div data-clarity-mask="true">
      <form
        aria-label="newsletter"
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-col sm:flex-row gap-[10px]"
      >
        <label htmlFor="newsletter-email-dark" className="sr-only">
          Email address
        </label>
        <input
          id="newsletter-email-dark"
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            if (status !== 'idle') {
              setStatus('idle')
              setFeedback('')
            }
          }}
          disabled={status === 'submitting'}
          placeholder="Enter your email"
          className="flex-1 min-w-0 rounded-[10px] px-[14px] py-[12px] text-[14px] transition-colors focus:outline-none disabled:opacity-60 border border-[#2b2f3a] bg-[#12141b] text-white placeholder:text-[#7c8496] focus:border-white/50"
        />
        <button
          type="submit"
          disabled={status === 'submitting'}
          className="rounded-[10px] px-[16px] py-[12px] text-[14px] font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0 bg-white text-[#0b0d12] hover:bg-[#79b2f8]"
        >
          {status === 'submitting' ? 'Submitting...' : 'Subscribe'}
        </button>
      </form>

      {status === 'success' ? (
        <div
          role="status"
          className="mt-[12px] flex items-center gap-[10px] rounded-[12px] border border-[#14ae5c]/25 bg-[#eff9e6] px-[16px] py-[12px] text-[14px] leading-[1.5] text-[#2e7d32] shadow-[0_2px_4px_rgba(0,0,0,0.06)]"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#2e7d32"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-[20px] w-[20px] shrink-0"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M8.5 12.5l2.5 2.5 4.5-5" />
          </svg>
          <span>{feedback}</span>
        </div>
      ) : null}

      {status === 'error' && feedback ? (
        <p role="alert" className="mt-[10px] text-[13px] font-medium text-red-400">
          {feedback}
        </p>
      ) : null}
    </div>
  )
}

export default function SiteFooterIsland({
  slug = 'home',
  disableTracking = false,
}: SiteFooterIslandProps) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    service: true,
    information: false,
    category: true,
  })
  const contactSettings = useLpContactChannels()
  const footerSocialChannels = resolveFooterSocialChannels(contactSettings)
  const footerEmailAddress = contactSettings.channels.email?.address || 'support@365d4u.com'

  const toggleSection = (id: string) => {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <footer
      role="contentinfo"
      data-testid="site-footer"
      className="bg-[#0f1014] text-white pt-[48px] px-[14px] sm:pt-[64px] sm:px-[18px] lg:pt-[96px] lg:px-[24px] pb-[88px] md:pb-[32px] lg:pb-[48px]"
    >
      <div className="mx-auto max-w-[1200px] grid grid-cols-1 lg:grid-cols-[1fr_1fr_1fr_1.3fr] gap-[12px] lg:gap-[32px] items-start">
        {FOOTER_COLUMNS.map((col) => {
          const isOpen = Boolean(openSections[col.id])
          return (
            <section
              key={col.id}
              data-footer-column={col.id}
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
                  isOpen
                    ? 'max-h-[600px] mt-[6px] lg:mt-[8px]'
                    : 'max-h-0 lg:max-h-none lg:mt-[8px]'
                }`}
              >
                {col.links.map((item) => (
                  <li key={item.label} className="my-[8px] font-medium">
                    <a
                      href={item.href}
                      className="text-[14px] leading-[1.6] text-[#cbd5e1] no-underline hover:text-white hover:underline transition-colors"
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}

        {/* Column 4: JOIN 365D4U FAMILY (Newsletter + Social) */}
        <section
          data-footer-column="newsletter"
          className="rounded-[14px] p-[14px] sm:p-[18px] lg:p-[24px]"
        >
          <h3 className="m-0 mb-[12px] text-[20px] font-bold text-white">
            JOIN 365D4U FAMILY
          </h3>
          <p className="mb-[16px] text-[14px] leading-[1.5] text-[#a3a9b7]">
            Subscribe to get new arrivals, member exclusives, and special offers.
          </p>

          <SiteNewsletterForm slug={slug} disableTracking={disableTracking} />

          {footerSocialChannels.length > 0 ? (
            <div className="mt-[14px] flex flex-wrap lg:flex-nowrap gap-[8px] lg:gap-[10px]">
              {footerSocialChannels.map((channel) => (
                <a
                  key={channel.network}
                  href={channel.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={channel.name}
                  data-d4u-cta={`footer_social_${channel.network}`}
                  data-d4u-event="contact"
                  data-d4u-placement="header_footer"
                  data-d4u-channel={channel.network}
                  className="inline-block rounded-full border border-white/15 px-[11px] py-[7px] text-[13px] text-[#cbd5e1] no-underline hover:text-white hover:border-white/35 transition-colors whitespace-nowrap"
                >
                  {channel.name}
                </a>
              ))}
            </div>
          ) : null}
        </section>
      </div>

      {/* Payment & Security Trust Badges (14 badges) */}
      <div
        aria-label="Accepted payment methods and security badges"
        data-testid="footer-payment-badges"
        className="mx-auto max-w-[1200px] mt-6 lg:mt-8 flex flex-wrap items-center justify-start md:justify-end gap-[8px] sm:gap-[10px]"
      >
        {FOOTER_PAYMENT_BADGES.map((badge) => (
          <div key={badge.id} className="shrink-0">
            <PaymentBrandBadge id={badge.id} label={badge.label} />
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
            <a
              href="/custom365d"
              className="text-white/70 underline decoration-white/30 underline-offset-[3px] hover:text-white hover:decoration-white transition-colors"
            >
              custom365d.com
            </a>{' '}
            are operated by Masterpiece Innovation Design Co., Limited.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-white/65">
          {footerEmailAddress ? (
            <>
              <a
                href={`mailto:${footerEmailAddress}`}
                data-d4u-cta="footer_email"
                data-d4u-event="contact"
                data-d4u-placement="header_footer"
                data-d4u-channel="email"
                data-track-id="lp_footer_email"
                className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
              >
                {footerEmailAddress}
              </a>
              <span aria-hidden="true" className="text-white/35 select-none">
                ·
              </span>
            </>
          ) : null}
          <a
            href="/privacy-policy"
            className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
          >
            Privacy
          </a>
          <span aria-hidden="true" className="text-white/35 select-none">
            ·
          </span>
          <a
            href="/terms-conditions"
            className="text-white/65 no-underline hover:text-white transition-colors whitespace-nowrap"
          >
            Terms
          </a>
        </div>
      </div>
    </footer>
  )
}
