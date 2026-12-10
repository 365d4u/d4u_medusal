'use client'

import { Fragment } from 'react'
import Link from 'next/link'
import { resolveOverviewUnpaidBalances } from '@/lib/account-api'
import { AccountShell } from './AccountShell'
import { Card } from '@/components/ui/Card'
import { ButtonLink } from '@/components/ui/Button'
import { MoneyText } from '@/components/ui/MoneyText'

const QUICK_LINKS = [
  {
    title: 'Custom Jewelry Orders',
    description:
      'Review sketches & 3D CAD renders, monitor studio milestones, and fund flexible payments.',
    href: '/account/custom-orders',
    cta: 'View custom orders',
  },
  {
    title: 'Standard Orders',
    description:
      'Inspect ready-to-wear fine jewelry orders placed on the new 365D4U storefront.',
    href: '/account/orders',
    cta: 'View standard orders',
  },
  {
    title: 'Address Book',
    description:
      'Manage your saved insured delivery and billing addresses across 249 countries and territories.',
    href: '/account/addresses',
    cta: 'Manage addresses',
  },
  {
    title: 'Profile & Security',
    description:
      'Update your contact details, configure a password, and review active signed-in devices.',
    href: '/account/profile',
    cta: 'Security settings',
  },
] as const

export function AccountOverviewClient() {
  return (
    <AccountShell activeTab="overview">
      {({ customer }) => {
        const greetingName = customer.first_name?.trim()
          ? `Welcome back, ${customer.first_name.trim()}`
          : 'Welcome to your 365D4U Account'
        const summary = customer.custom_orders_summary
        const unpaidBalances = resolveOverviewUnpaidBalances(summary)
        const hasUnpaidBalance = unpaidBalances.length > 0
        const hasPendingAction =
          summary.pending_review_count > 0 || hasUnpaidBalance

        return (
          <div className="space-y-8">
            <div className="border-b border-[#E5E5E5] pb-6 space-y-2">
              <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
                Account Overview
              </p>
              <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
                {greetingName}
              </h1>
              <p className="text-sm text-[#595959]">
                Manage your bespoke fine jewelry commissions, saved addresses, and account security in one private space.
              </p>
            </div>

            {/* 3 Luxury KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Card padding="md" className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  Active Custom Orders
                </p>
                <p className="text-3xl font-semibold text-[#0D0D0D] tabular-nums">
                  {summary.active_count}
                </p>
                <p className="text-xs text-[#595959]">
                  Pieces currently in studio stages
                </p>
              </Card>

              <Card
                padding="md"
                className={`space-y-2 ${
                  summary.pending_review_count > 0
                    ? 'border-[#C9A96E]/60 bg-[#FAF7F0]/60'
                    : ''
                }`}
              >
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  Pending Approvals
                </p>
                <p
                  className={`text-3xl font-semibold tabular-nums ${
                    summary.pending_review_count > 0
                      ? 'text-[#9A783A]'
                      : 'text-[#0D0D0D]'
                  }`}
                >
                  {summary.pending_review_count}
                </p>
                <p className="text-xs text-[#595959]">
                  Design sketches or 3D renders awaiting review
                </p>
              </Card>

              <Card padding="md" className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  Outstanding Balance
                </p>
                {unpaidBalances.length === 0 ? (
                  <p className="text-3xl font-semibold text-[#0D0D0D] tabular-nums">
                    $0.00
                  </p>
                ) : unpaidBalances.length === 1 ? (
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <p className="text-3xl font-semibold text-[#0D0D0D] tabular-nums">
                      <MoneyText
                        cents={unpaidBalances[0].amount_cents}
                        currencyCode={unpaidBalances[0].currency_code}
                      />
                    </p>
                    <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                      {unpaidBalances[0].currency_code}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {unpaidBalances.map((item) => (
                      <div
                        key={item.currency_code}
                        className="flex items-baseline justify-between gap-2"
                      >
                        <span className="text-xl font-semibold text-[#0D0D0D] tabular-nums">
                          <MoneyText
                            cents={item.amount_cents}
                            currencyCode={item.currency_code}
                          />
                        </span>
                        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                          {item.currency_code}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-xs text-[#595959]">
                  {unpaidBalances.length === 0
                    ? 'All open custom orders paid'
                    : 'Remaining across open custom orders'}
                </p>
              </Card>
            </div>

            {/* Champagne Gold Action Banner when approvals or balance need attention */}
            {hasPendingAction ? (
              <div className="rounded-xl border border-[#C9A96E]/55 bg-[#FAF7F0] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9A783A]">
                    Studio Action Needed
                  </p>
                  <p className="text-sm font-medium text-[#0D0D0D]">
                    {summary.pending_review_count > 0 && hasUnpaidBalance ? (
                      <>
                        You have{' '}
                        <span className="font-semibold tabular-nums">
                          {summary.pending_review_count}
                        </span>{' '}
                        design deliverable
                        {summary.pending_review_count === 1 ? '' : 's'} awaiting
                        your review and an outstanding balance of{' '}
                        <span className="font-semibold">
                          {unpaidBalances.map((item, idx) => (
                            <Fragment key={item.currency_code}>
                              {idx > 0 ? ' + ' : null}
                              <MoneyText
                                cents={item.amount_cents}
                                currencyCode={item.currency_code}
                              />
                            </Fragment>
                          ))}
                        </span>
                        .
                      </>
                    ) : summary.pending_review_count > 0 ? (
                      <>
                        You have{' '}
                        <span className="font-semibold tabular-nums">
                          {summary.pending_review_count}
                        </span>{' '}
                        complimentary design preview
                        {summary.pending_review_count === 1 ? '' : 's'} ready for
                        your confirmation.
                      </>
                    ) : (
                      <>
                        Your open custom orders have a remaining balance of{' '}
                        <span className="font-semibold">
                          {unpaidBalances.map((item, idx) => (
                            <Fragment key={item.currency_code}>
                              {idx > 0 ? ' + ' : null}
                              <MoneyText
                                cents={item.amount_cents}
                                currencyCode={item.currency_code}
                              />
                            </Fragment>
                          ))}
                        </span>
                        .
                      </>
                    )}
                  </p>
                </div>
                <ButtonLink
                  href="/account/custom-orders"
                  variant="primary"
                  size="sm"
                  className="shrink-0 bg-[#0D0D0D] hover:bg-[#262626]"
                >
                  Open Custom Orders →
                </ButtonLink>
              </div>
            ) : null}

            {/* Quick Access Cards */}
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#595959]">
                Quick Access
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {QUICK_LINKS.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="group rounded-xl border border-[#E5E5E5] bg-white p-5 flex flex-col justify-between gap-4 hover:border-[#0D0D0D] transition-colors"
                  >
                    <div className="space-y-1.5">
                      <h3 className="text-base font-semibold text-[#0D0D0D] group-hover:underline underline-offset-4">
                        {item.title}
                      </h3>
                      <p className="text-xs sm:text-sm text-[#595959] leading-relaxed">
                        {item.description}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-[#0D0D0D] inline-flex items-center gap-1">
                      {item.cta}{' '}
                      <span
                        aria-hidden="true"
                        className="transition-transform group-hover:translate-x-0.5"
                      >
                        →
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        )
      }}
    </AccountShell>
  )
}
