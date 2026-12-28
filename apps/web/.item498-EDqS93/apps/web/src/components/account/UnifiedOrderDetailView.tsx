'use client'

import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, CreditCard, Package, Truck, Wallet } from 'lucide-react'
import type { StoreUnifiedOrderDetail } from '@/lib/account-api'
import {
  formatBigIntMinorMoney,
  formatUnifiedOrderStatusBadge,
  projectUnifiedOrderDisplay,
  resolveSelectedStageMediaVersion,
} from '@/lib/store-unified-orders-ui'
import { Badge } from '@/components/ui/Badge'
import { StudioMediaPreview } from './StudioOrderMedia'

function FormattedOrderDate({ value }: { value: string }) {
  const options: Intl.DateTimeFormatOptions =
    value.length === 10
      ? { dateStyle: 'medium', timeZone: 'UTC' }
      : { dateStyle: 'medium', timeStyle: 'short' }
  return (
    <time dateTime={value} className="tabular-nums">
      {new Date(value).toLocaleString('en-US', options)}
    </time>
  )
}

export interface UnifiedOrderDetailViewProps {
  order: StoreUnifiedOrderDetail
  readOnlyPreview?: boolean
  compact?: boolean
}

export function UnifiedOrderDetailView({
  order,
  readOnlyPreview = false,
  compact = false,
}: UnifiedOrderDetailViewProps) {
  const [selectedMediaVersions, setSelectedMediaVersions] = useState<Record<string, number>>({})
  const display = projectUnifiedOrderDisplay(order, { readOnlyPreview })
  const carrier = formatStorefrontCarrier(order.shipping_carrier)
  const hasShipping = Boolean(carrier || order.tracking_number || order.shipping_at || order.delivered_at)
  const statusBadge = formatUnifiedOrderStatusBadge(order.status)

  return (
    <div
      data-testid={`unified-order-detail-${order.id}`}
      data-fulfillment-mode={order.fulfillment_mode}
      className={compact ? 'space-y-4' : 'space-y-5'}
    >
      {/* Order Overview Header + Bespoke 6-Step Milestones (Bespoke Only) */}
      {!compact ? (
        <div className="space-y-5 rounded-2xl border border-[#E5E2DC] bg-white p-5 sm:p-6">
          <header className="flex items-start gap-4">
            {display.coverUrl ? (
              <StudioMediaPreview
                label={order.title || order.order_no}
                item={{ type: 'image', url: display.coverUrl }}
              />
            ) : null}
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#9A783A] tabular-nums">
                  {order.order_no}
                </span>
                <Badge variant={order.fulfillment_mode === 'bespoke' ? 'dark' : 'neutral'}>
                  {order.fulfillment_mode === 'bespoke' ? 'Custom' : 'Ready-to-Ship'}
                </Badge>
                <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
              </div>
              <h1 className="text-xl font-semibold leading-tight text-[#0B0B0B] sm:text-2xl break-words">
                {order.title || (order.fulfillment_mode === 'bespoke' ? 'Custom Jewelry' : 'Jewelry Order')}
              </h1>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#6E6A63]">
                <span>
                  Placed <FormattedOrderDate value={order.created_at} />
                </span>
                {order.legacy_order_no && order.legacy_order_no !== order.order_no ? (
                  <span className="tabular-nums">Ref {order.legacy_order_no}</span>
                ) : null}
                {display.productPublicUrl ? (
                  <Link
                    href={display.productPublicUrl}
                    prefetch={readOnlyPreview ? false : undefined}
                    data-testid="unified-order-product-link"
                    className="inline-flex items-center gap-1 font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75"
                  >
                    <span>{order.product_title || 'View Product'}</span>
                    <ArrowUpRight size={13} aria-hidden />
                  </Link>
                ) : order.product_title && !display.isGenericCustomProduct ? (
                  <span data-testid="unified-order-product-text" className="text-[#595959]">
                    {order.product_title}
                  </span>
                ) : null}
              </div>
            </div>
          </header>

          {display.showMilestones ? (
            <section
              data-testid="unified-bespoke-milestones"
              className="border-t border-[#E5E2DC] pt-5"
            >
              <h2 className="mb-4 text-sm font-semibold text-[#0B0B0B]">
                Order Progress
              </h2>
              <ol className="sm:flex">
                {display.milestones.map((step, index) => {
                  const isCurrent = step.state === 'current'
                  const isCompleted = step.state === 'completed'
                  return (
                    <li
                      key={step.stage}
                      aria-current={isCurrent ? 'step' : undefined}
                      className="relative flex items-start gap-3 pb-4 last:pb-0 sm:flex-1 sm:flex-col sm:items-center sm:gap-2 sm:pb-0 sm:text-center"
                    >
                      {index < display.milestones.length - 1 ? (
                        <span
                          aria-hidden="true"
                          className={`absolute left-[9px] top-[10px] h-full w-0.5 sm:left-1/2 sm:top-[9px] sm:h-0.5 sm:w-full ${
                            isCompleted ? 'bg-[#B79759]' : 'bg-[#E5E2DC]'
                          }`}
                        />
                      ) : null}
                      <span
                        aria-hidden="true"
                        className={`relative flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${
                          isCurrent
                            ? 'border-[#0B0B0B] bg-[#0B0B0B] ring-4 ring-[#F1E9DA]'
                            : isCompleted
                              ? 'border-[#B79759] bg-[#B79759]'
                              : 'border-[#D8D4CC] bg-white'
                        }`}
                      >
                        {isCurrent ? (
                          <span className="size-2 rounded-full bg-[#E5C485]" />
                        ) : null}
                      </span>
                      <div className="flex flex-1 flex-wrap items-center justify-between gap-x-3 sm:block">
                        <p
                          className={
                            isCurrent
                              ? 'text-xs font-semibold text-[#0B0B0B]'
                              : 'text-xs text-[#595959]'
                          }
                        >
                          {step.label}
                        </p>
                        {step.timestamp ? (
                          <p className="text-[11px] text-[#737373] sm:mt-0.5">
                            <FormattedOrderDate value={step.timestamp} />
                          </p>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ol>
            </section>
          ) : null}
        </div>
      ) : display.showMilestones ? (
        <section
          data-testid="unified-bespoke-milestones"
          className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3"
        >
          <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Order Progress
          </h3>
          <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {display.milestones.map((step) => (
              <li
                key={step.stage}
                aria-current={step.state === 'current' ? 'step' : undefined}
                className={`rounded-lg border px-2.5 py-2 text-xs ${
                  step.state === 'current'
                    ? 'border-[#0B0B0B] bg-[#F7F6F3] font-semibold text-[#0B0B0B]'
                    : step.state === 'completed'
                      ? 'border-[#C9A96E] bg-[#FCFBF8] text-[#0B0B0B]'
                      : 'border-[#E5E2DC] bg-white text-[#737373]'
                }`}
              >
                <div className="truncate">{step.label}</div>
                <div className="mt-0.5 text-[11px] font-normal text-[#737373]">
                  {step.timestamp ? <FormattedOrderDate value={step.timestamp} /> : '—'}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* Bespoke Minimalist Payment Progress (NEVER shown for Ready-to-Ship standard orders; 4-cell thresholds removed on storefront) */}
      {display.showBespokeProgress ? (
        <section
          data-testid="unified-bespoke-payment-progress"
          className="rounded-2xl border border-[#E5E2DC] bg-white p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#0B0B0B]">
              Payment Progress
            </h2>
            <span
              data-testid="unified-bespoke-paid-headline"
              className={`text-sm font-semibold tabular-nums ${
                display.paymentSummary.isSettled ? 'text-[#15803D]' : 'text-[#0B0B0B]'
              }`}
            >
              {display.bespokeProgressPercentLabel}
            </span>
          </div>

          <div
            data-testid="unified-bespoke-progress-bar"
            className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E2DC]"
          >
            <div
              className={`h-full rounded-full transition-all ${
                display.paymentSummary.isSettled ? 'bg-[#15803D]' : 'bg-[#0B0B0B]'
              }`}
              style={{ width: `${display.barFillPercent}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
            <p
              data-testid="unified-bespoke-payment-summary-line"
              className="font-medium text-[#595959] tabular-nums"
            >
              {display.bespokePaymentSummaryLine}
            </p>
            {display.refundedTotalText ? (
              <p
                data-testid="unified-bespoke-refund-summary"
                className="font-medium text-[#B91C1C] tabular-nums"
              >
                Refunded -{display.refundedTotalText}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Published media, newest version first */}
      {display.showStageMedia ? (
        <section
          data-testid={order.fulfillment_mode === 'standard' ? 'unified-standard-stage-media' : 'unified-bespoke-stage-media'}
          className="space-y-4 rounded-2xl border border-[#E5E2DC] bg-white p-5 sm:p-6"
        >
          {order.fulfillment_mode === 'bespoke' ? (
            <h2 className="text-base font-semibold text-[#0B0B0B]">
              Studio Photos &amp; Videos
            </h2>
          ) : null}
          {display.stageMediaGroups.map((group) => {
            const selectionKey = `${order.id}:${group.stage}`
            const activeVersion = resolveSelectedStageMediaVersion(
              group,
              selectedMediaVersions[selectionKey]
            )
            const hasMultipleVersions = group.versions.length > 1
            return (
              <div
                key={group.stage}
                data-testid={`unified-media-group-${group.stage}`}
                className="space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#595959]">
                    {group.label}
                  </h3>
                  {hasMultipleVersions ? (
                    <div
                      data-testid={`unified-media-version-tabs-${group.stage}`}
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {group.versions.map((ver) => {
                        const isSelected = ver.versionNo === activeVersion.versionNo
                        return (
                          <button
                            key={ver.versionNo}
                            type="button"
                            aria-pressed={isSelected}
                            data-testid={`unified-media-version-tab-${group.stage}-v${ver.versionNo}`}
                            onClick={() =>
                              setSelectedMediaVersions((prev) => ({
                                ...prev,
                                [selectionKey]: ver.versionNo,
                              }))
                            }
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                              isSelected
                                ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                                : 'border-[#E5E2DC] bg-white text-[#595959] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                            }`}
                          >
                            v{ver.versionNo}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {activeVersion.media.map((item, idx) => (
                    <StudioMediaPreview
                      key={`${group.stage}-v${activeVersion.versionNo}-${item.url}-${idx}`}
                      item={item}
                      label={
                        hasMultipleVersions
                          ? `${group.label} · v${activeVersion.versionNo} · ${idx + 1}`
                          : `${group.label} · ${idx + 1}`
                      }
                      triggerClassName="group relative block aspect-[4/3] w-full cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F5F4F1] text-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B]"
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </section>
      ) : null}

      {/* Order Items / Line Items (when present) */}
      {display.displayItems.length > 0 ? (
        <section
          data-testid="unified-order-items"
          className="rounded-2xl border border-[#E5E2DC] bg-white p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B]">
              <Package size={16} aria-hidden />
              Items
            </h2>
            {compact && display.productPublicUrl ? (
              <Link
                href={display.productPublicUrl}
                prefetch={readOnlyPreview ? false : undefined}
                data-testid="unified-order-product-link"
                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75"
              >
                <span>View Product</span>
                <ArrowUpRight size={13} aria-hidden />
              </Link>
            ) : null}
          </div>
          <ul className="divide-y divide-[#EFECE6] text-sm">
            {display.displayItems.map((item, idx) => (
              <li
                key={`${item.sku ?? item.title}-${idx}`}
                className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {item.thumbnail ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={item.thumbnail}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 shrink-0 rounded-lg border border-[#EFECE6] object-cover bg-[#F7F6F3]"
                    />
                  ) : null}
                  <div className="min-w-0">
                    <p className="font-medium text-[#0B0B0B] break-words">
                      {item.isGenericCustomProduct ? 'Custom Jewelry' : item.title}
                    </p>
                    {item.sku && !item.isGenericCustomProduct ? (
                      <p className="text-xs text-[#737373] tabular-nums">{item.sku}</p>
                    ) : null}
                  </div>
                </div>
                <span className="shrink-0 text-xs font-medium text-[#595959] tabular-nums">
                  Qty {item.quantity}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Payments / Order Summary + Shipping Grid */}
      <div className={hasShipping ? 'grid gap-4 md:grid-cols-2' : 'grid gap-4'}>
        {order.fulfillment_mode === 'standard' ? (
          <section
            data-testid="unified-standard-order-summary"
            className="space-y-4 rounded-2xl border border-[#E5E2DC] bg-white p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B]">
                <Wallet size={16} aria-hidden />
                Order Summary
              </h2>
              <Badge variant={display.standardPaymentVariant}>
                {display.standardPaymentLabel}
              </Badge>
            </div>

            <dl className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Subtotal</dt>
                <dd className="font-medium text-[#0B0B0B] tabular-nums">
                  {display.paymentSummary.productTotalText}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Shipping</dt>
                <dd className="font-medium text-[#0B0B0B] tabular-nums">
                  {display.paymentSummary.shippingFeeText}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-[#EFECE6] pt-2.5">
                <dt className="font-medium text-[#0B0B0B]">Total</dt>
                <dd
                  data-testid="standard-detail-total"
                  className="font-semibold text-[#0B0B0B] tabular-nums"
                >
                  {display.paymentSummary.grandTotalText}
                </dd>
              </div>
              {display.refundedTotalText ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Refunded</dt>
                  <dd
                    data-testid="standard-detail-refunded"
                    className="font-semibold text-[#B91C1C] tabular-nums"
                  >
                    -{display.refundedTotalText}
                  </dd>
                </div>
              ) : null}
            </dl>

            {display.refundPayments.length > 0 ? (
              <div className="space-y-2 border-t border-[#EFECE6] pt-3">
                <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#737373]">
                  Refunds
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {display.refundPayments.map((entry, idx) => (
                    <li
                      key={`${entry.occurred_at}-${entry.amount_cents}-${idx}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="text-[#595959]">
                        <FormattedOrderDate value={entry.occurred_at} />
                        <span className="ml-1.5 font-medium text-[#0B0B0B]">Refund</span>
                      </span>
                      <span className="font-semibold text-[#B91C1C] tabular-nums">
                        -
                        {formatBigIntMinorMoney(
                          entry.amount_cents,
                          order.currency_code,
                          order.minor_digits
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {!readOnlyPreview && display.pendingPayments.length > 0 ? (
              <div
                data-testid="unified-pending-payments"
                className="space-y-2.5 border-t border-[#EFECE6] pt-3"
              >
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-[#9A783A]">
                  <CreditCard size={13} aria-hidden />
                  Complete Payment
                </h3>
                {display.pendingPayments.map((pending) => {
                  const amountText = formatBigIntMinorMoney(
                    pending.amount_cents,
                    order.currency_code,
                    order.minor_digits
                  )
                  return (
                    <div
                      key={pending.payment_path}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C9A96E] bg-[#F7F6F3] px-3.5 py-2.5"
                    >
                      <p className="text-xs font-semibold text-[#0B0B0B] tabular-nums">
                        {amountText}
                      </p>
                      <Link
                        href={pending.payment_path}
                        data-testid="unified-pending-pay-link"
                        className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-1.5 text-xs font-semibold text-white no-underline hover:bg-[#262626] transition-colors"
                      >
                        Pay Now →
                      </Link>
                    </div>
                  )
                })}
              </div>
            ) : null}
          </section>
        ) : (
          <section
            data-testid="unified-order-payments"
            className="space-y-4 rounded-2xl border border-[#E5E2DC] bg-white p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B]">
                <Wallet size={16} aria-hidden />
                Payments
              </h2>
              <Badge variant={display.paymentSummary.paymentStateVariant}>
                {display.paymentSummary.paymentStateLabel}
              </Badge>
            </div>

            <dl className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Product Total</dt>
                <dd className="font-medium text-[#0B0B0B] tabular-nums">
                  {display.paymentSummary.productTotalText}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Shipping</dt>
                <dd className="font-medium text-[#0B0B0B] tabular-nums">
                  {display.paymentSummary.shippingFeeText}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-[#EFECE6] pt-2">
                <dt className="text-[#595959]">Order Total</dt>
                <dd className="font-semibold text-[#0B0B0B] tabular-nums">
                  {display.paymentSummary.grandTotalText}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Paid</dt>
                <dd
                  data-testid="unified-detail-net-paid"
                  className="font-semibold text-[#15803D] tabular-nums"
                >
                  {display.paymentSummary.netPaidText}
                </dd>
              </div>
              {display.refundedTotalText ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Refunded</dt>
                  <dd
                    data-testid="unified-detail-refunded"
                    className="font-semibold text-[#B91C1C] tabular-nums"
                  >
                    -{display.refundedTotalText}
                  </dd>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#595959]">Remaining</dt>
                <dd
                  data-testid="unified-detail-balance"
                  className="font-semibold text-[#0B0B0B] tabular-nums"
                >
                  {display.paymentSummary.balanceText}
                </dd>
              </div>
            </dl>

            {display.payments.length > 0 ? (
              <div className="space-y-2 border-t border-[#EFECE6] pt-3">
                <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#737373]">
                  Payment Activity
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {display.payments.map((entry, idx) => (
                    <li
                      key={`${entry.occurred_at}-${entry.amount_cents}-${idx}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="text-[#595959]">
                        <FormattedOrderDate value={entry.occurred_at} />
                        <span className="ml-1.5 font-medium text-[#0B0B0B]">
                          {entry.kind === 'refunded' ? 'Refund' : 'Payment'}
                        </span>
                      </span>
                      <span
                        className={`font-semibold tabular-nums ${
                          entry.kind === 'refunded' ? 'text-[#B91C1C]' : 'text-[#15803D]'
                        }`}
                      >
                        {entry.kind === 'refunded' ? '-' : '+'}
                        {formatBigIntMinorMoney(
                          entry.amount_cents,
                          order.currency_code,
                          order.minor_digits
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {!readOnlyPreview && display.pendingPayments.length > 0 ? (
              <div
                data-testid="unified-pending-payments"
                className="space-y-2.5 border-t border-[#EFECE6] pt-3"
              >
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-[#9A783A]">
                  <CreditCard size={13} aria-hidden />
                  Available Payment
                </h3>
                {display.pendingPayments.map((pending) => {
                  const amountText = formatBigIntMinorMoney(
                    pending.amount_cents,
                    order.currency_code,
                    order.minor_digits
                  )
                  const billTotalText = formatBigIntMinorMoney(
                    pending.bill_total_cents,
                    order.currency_code,
                    order.minor_digits
                  )
                  const isCombinedBill = pending.bill_total_cents !== pending.amount_cents
                  return (
                    <div
                      key={pending.payment_path}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C9A96E] bg-[#F7F6F3] px-3.5 py-2.5"
                    >
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-[#0B0B0B] tabular-nums">
                          {amountText}
                        </p>
                        {isCombinedBill ? (
                          <p className="text-[11px] text-[#595959] tabular-nums">
                            Combined bill total {billTotalText}
                          </p>
                        ) : null}
                      </div>
                      <Link
                        href={pending.payment_path}
                        data-testid="unified-pending-pay-link"
                        className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-1.5 text-xs font-semibold text-white no-underline hover:bg-[#262626] transition-colors"
                      >
                        Pay Now →
                      </Link>
                    </div>
                  )
                })}
              </div>
            ) : null}
          </section>
        )}

        {hasShipping ? (
          <section
            data-testid="unified-order-shipping"
            className="space-y-4 rounded-2xl border border-[#E5E2DC] bg-white p-5"
          >
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B]">
              <Truck size={16} aria-hidden />
              Shipping &amp; Tracking
            </h2>
            <dl className="space-y-2.5 text-sm">
              {carrier ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Carrier</dt>
                  <dd className="font-medium text-[#0B0B0B]">
                    {carrier}
                  </dd>
                </div>
              ) : null}
              {order.tracking_number ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Tracking Number</dt>
                  <dd className="select-all font-mono text-xs font-semibold text-[#0B0B0B]">
                    {order.tracking_number}
                  </dd>
                </div>
              ) : null}
              {order.shipping_at ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Shipped</dt>
                  <dd className="text-[#0B0B0B]">
                    <FormattedOrderDate value={order.shipping_at} />
                  </dd>
                </div>
              ) : null}
              {order.delivered_at ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#595959]">Delivered</dt>
                  <dd className="text-[#15803D] font-medium">
                    <FormattedOrderDate value={order.delivered_at} />
                  </dd>
                </div>
              ) : null}
            </dl>
          </section>
        ) : null}
      </div>
    </div>
  )
}
