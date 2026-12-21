import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { ChevronRight, Mail, MessageCircle, ArrowUpRight } from 'lucide-react'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export interface BreadcrumbItem {
  label: string
  href?: string
}

export interface TocItem {
  id: string
  label: string
}

export interface HighlightMetric {
  label: string
  value: string
  note?: string
}

export interface EditorialPageShellProps {
  eyebrow: string
  title: string
  subtitle?: string
  metaNote?: string
  breadcrumbs: readonly BreadcrumbItem[]
  highlights?: readonly HighlightMetric[]
  toc?: readonly TocItem[]
  maxWidth?: 'narrow' | 'standard' | 'wide'
  showHelpStrip?: boolean
  children: ReactNode
}

export function EditorialPageShell({
  eyebrow,
  title,
  subtitle,
  metaNote,
  breadcrumbs,
  highlights,
  toc,
  maxWidth = 'standard',
  showHelpStrip = true,
  children,
}: EditorialPageShellProps) {
  const hasToc = Boolean(toc && toc.length > 0)
  const containerClass =
    maxWidth === 'narrow'
      ? 'max-w-[820px]'
      : maxWidth === 'wide'
        ? 'max-w-[1200px]'
        : 'max-w-[1140px]'

  return (
    <main id="main-content" className="w-full flex-1 bg-white text-[#111111]">
      {/* Editorial Hero Header Band */}
      <header className="border-b border-[#E5E5E5] bg-[#F8F9FA]">
        <div className={`mx-auto ${containerClass} px-4 sm:px-6 lg:px-8 py-9 sm:py-12 lg:py-14`}>
          {/* Breadcrumbs */}
          <nav aria-label="Breadcrumb" className="mb-5">
            <ol className="flex flex-wrap items-center gap-1.5 text-[13px] text-[#666666] list-none p-0 m-0">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1
                return (
                  <li key={`${crumb.label}-${idx}`} className="inline-flex items-center gap-1.5">
                    {idx > 0 ? (
                      <ChevronRight
                        aria-hidden="true"
                        className="h-3.5 w-3.5 text-[#999999] shrink-0"
                      />
                    ) : null}
                    {crumb.href && !isLast ? (
                      <Link
                        href={crumb.href}
                        prefetch={false}
                        className="text-[#595959] hover:text-[#0B0B0B] transition-colors no-underline"
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span
                        aria-current={isLast ? 'page' : undefined}
                        className="text-[#111111] font-medium"
                      >
                        {crumb.label}
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          </nav>

          {/* Eyebrow + Title + Subtitle */}
          <p className="m-0 mb-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
            {eyebrow}
          </p>
          <h1 className="m-0 text-[28px] sm:text-[36px] lg:text-[42px] font-semibold tracking-[-0.025em] leading-[1.14] text-[#0B0B0B] max-w-[820px]">
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-3.5 mb-0 text-[15px] sm:text-[16px] leading-[1.65] text-[#525252] max-w-[720px]">
              {subtitle}
            </p>
          ) : null}
          {metaNote ? (
            <p className="mt-4 mb-0 text-[13px] text-[#737373]">{metaNote}</p>
          ) : null}

          {/* Optional Highlight Strip */}
          {highlights && highlights.length > 0 ? (
            <div className="mt-7 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {highlights.map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-[#E5E5E5] bg-white px-4 py-3.5"
                >
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#737373]">
                    {item.label}
                  </div>
                  <div className="mt-1 text-[17px] font-semibold tracking-[-0.015em] text-[#0B0B0B] tabular-nums">
                    {item.value}
                  </div>
                  {item.note ? (
                    <div className="mt-0.5 text-[12px] leading-[1.45] text-[#666666]">
                      {item.note}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </header>

      {/* Main Content Area (Optional Sticky Desktop TOC + Mobile Compact Jump Nav) */}
      <div className={`mx-auto ${containerClass} px-4 sm:px-6 lg:px-8 py-10 sm:py-12 lg:py-16`}>
        {hasToc && toc ? (
          <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-12 xl:gap-16 items-start">
            {/* Mobile Compact Jump Nav */}
            <div className="lg:hidden mb-8">
              <details className="group rounded-xl border border-[#E5E5E5] bg-[#F8F9FA]">
                <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-[13px] font-semibold text-[#111111] select-none list-none">
                  <span>On this page ({toc.length} sections)</span>
                  <ChevronRight
                    aria-hidden="true"
                    className="h-4 w-4 text-[#666666] transition-transform duration-200 group-open:rotate-90"
                  />
                </summary>
                <nav
                  aria-label="Table of contents"
                  className="border-t border-[#E5E5E5] px-4 py-3"
                >
                  <ol className="m-0 p-0 list-none space-y-2">
                    {toc.map((item) => (
                      <li key={item.id}>
                        <a
                          href={`#${item.id}`}
                          className="block text-[13px] leading-[1.45] text-[#525252] hover:text-[#0B0B0B] no-underline"
                        >
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ol>
                </nav>
              </details>
            </div>

            {/* Sticky Desktop TOC Sidebar */}
            <aside
              aria-label="Table of contents"
              className="hidden lg:block lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] max-h-[calc(100dvh-var(--d4u-header-height,158px)-40px)] overflow-y-auto pr-2"
            >
              <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F9FA] p-5">
                <h2 className="m-0 mb-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  On This Page
                </h2>
                <nav>
                  <ol className="m-0 p-0 list-none space-y-2">
                    {toc.map((item) => (
                      <li key={item.id}>
                        <a
                          href={`#${item.id}`}
                          className="block text-[13px] leading-[1.45] text-[#525252] hover:text-[#0B0B0B] hover:underline underline-offset-4 transition-colors no-underline"
                        >
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ol>
                </nav>
              </div>
            </aside>

            <div className="min-w-0">{children}</div>
          </div>
        ) : (
          <div className="min-w-0">{children}</div>
        )}
      </div>

      {/* Bottom Concierge Help Strip */}
      {showHelpStrip ? (
        <section
          aria-label="Concierge Support"
          className="border-t border-[#E5E5E5] bg-[#F8F9FA]"
        >
          <div className={`mx-auto ${containerClass} px-4 sm:px-6 lg:px-8 py-10 sm:py-12`}>
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-6 rounded-2xl border border-[#E5E5E5] bg-white p-6 sm:p-8">
              <div className="max-w-[560px]">
                <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  365D4U Client Concierge
                </p>
                <h2 className="mt-1.5 mb-2 text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
                  Questions about your custom piece or order?
                </h2>
                <p className="m-0 text-[14px] leading-[1.6] text-[#595959]">
                  Our live support team is available Monday through Sunday, 24 hours a day.
                  Include your order number or design reference for the fastest reply.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/contact"
                  prefetch={false}
                  className="inline-flex items-center gap-2 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[14px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
                >
                  <MessageCircle aria-hidden="true" className="h-4 w-4" />
                  <span>Contact Support</span>
                </Link>
                <TrackedContactLink placement="editorial_help"
                  href={SITE_CONTACT_CONFIG.email.href}
                  className="inline-flex items-center gap-2 rounded-full border border-[#D4D4D4] bg-white px-5 py-2.5 text-[14px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
                >
                  <Mail aria-hidden="true" className="h-4 w-4" />
                  <span>{SITE_CONTACT_CONFIG.email.displayValue}</span>
                </TrackedContactLink>
                <Link
                  href="/account/custom-orders"
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E5E5] bg-[#F8F9FA] px-4 py-2.5 text-[13px] font-medium text-[#333333] no-underline hover:border-[#0B0B0B] hover:text-[#0B0B0B] transition-colors"
                >
                  <span>My Custom Orders</span>
                  <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </main>
  )
}
