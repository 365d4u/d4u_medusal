'use client'

import { toSafeImageUrl } from '@/lib/media-url'
import { Truck } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { SelfServeOrderConfirmedCard } from '../SelfServeOrderConfirmedCard'
import { formatDateTime } from '@/lib/format'
import {
  formatPaymentMethodLabel,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  isFlowMilestoneItem,
  isInternalPaymentRef,
  isSelfServeDepositReceipt,
  isShippingFeeBillItem,
  isShippingUpgrade,
  resolvePaymentCardItemTitle,
  type PaymentCardReceiptItem,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'

export interface CardPaidReceiptViewProps {
  card: PublicPaymentCard
  itemById: Map<string, PublicPaymentCardItem>
  hasShipping: boolean
}

export function CardPaidReceiptView({
  card,
  itemById,
  hasShipping,
}: CardPaidReceiptViewProps) {
  const paidReceipt = card.receipt ?? null
  const paidAmountCents =
    card.settled_total_cents ??
    paidReceipt?.amount_cents ??
    card.total_amount_cents
  const paidCurrency = paidReceipt?.currency_code ?? card.currency_code
  const paidAt = paidReceipt?.paid_at ?? card.executed_at ?? null
  const paidSubtitle = [
    isInternalPaymentRef(card.card_no) ? null : `Card ${card.card_no}`,
    paidAt ? `Paid ${formatDateTime(paidAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const maskedEmail =
    paidReceipt?.masked_customer_email || card.masked_customer_email || null
  const paymentMethodLabel = paidReceipt?.payment_method
    ? formatPaymentMethodLabel(paidReceipt.payment_method)
    : null

  if (
    paidReceipt &&
    isSelfServeDepositReceipt(paidReceipt, (card.deselected_order_ids ?? []).length)
  ) {
    return (
      <SelfServeOrderConfirmedCard
        receipt={paidReceipt}
        variant="reopen"
        testId="card-paid-receipt"
        totalTestId="card-receipt-settled-total"
        fallbackAmountCents={paidAmountCents}
        fallbackCurrencyCode={paidCurrency}
        fallbackPaidAt={paidAt}
        fallbackMaskedEmail={maskedEmail}
      />
    )
  }

  const receiptItems: PaymentCardReceiptItem[] =
    paidReceipt && paidReceipt.items.length > 0
      ? paidReceipt.items
      : (card.settled_items ?? []).map((item) => {
          if (isShippingFeeBillItem(item)) {
            const matchedItem = itemById.get(item.shipping_fee_bill_id)
            return {
              item_type: 'shipping_fee_bill' as const,
              shipping_fee_bill_id: item.shipping_fee_bill_id,
              bill_no: item.bill_no,
              source_order_type: item.source_order_type,
              source_order_id: item.source_order_id,
              source_order_no: item.source_order_no,
              original_shipping_method: item.original_shipping_method,
              requested_shipping_method: item.requested_shipping_method,
              order_no: item.bill_no,
              title: matchedItem
                ? resolvePaymentCardItemTitle(matchedItem)
                : `${formatShippingFeeBillBadge(item)} · ${item.requested_shipping_method}`,
              amount_cents: item.allocated_amount_cents,
            }
          }
          if (isFlowMilestoneItem(item)) {
            const matchedItem = itemById.get(item.progress_link_item_id)
            return {
              item_type: 'flow_order_milestone' as const,
              progress_link_item_id: item.progress_link_item_id,
              order_id: item.order_id,
              order_no: item.order_no,
              focus_stage: item.focus_stage,
              milestone_label: item.milestone_label,
              title: matchedItem
                ? resolvePaymentCardItemTitle(matchedItem)
                : item.milestone_label
                  ? `${item.order_no} · ${item.milestone_label}`
                  : item.order_no,
              amount_cents: item.allocated_amount_cents,
            }
          }
          const matchedItem = itemById.get(item.custom_order_id)
          const fallbackOrderNo = isInternalPaymentRef(item.custom_order_no)
            ? ''
            : item.custom_order_no
          const matchedTitle = matchedItem
            ? resolvePaymentCardItemTitle(matchedItem)
            : ''
          return {
            item_type: 'custom_order' as const,
            order_no: item.custom_order_no,
            title:
              matchedTitle && !isInternalPaymentRef(matchedTitle)
                ? matchedTitle
                : fallbackOrderNo || 'Custom Commission',
            amount_cents: item.allocated_amount_cents,
          }
        })

  const receiptHasShipping = receiptItems.some(isShippingFeeBillItem)
  const receiptHasCustom = receiptItems.some((item) => !isShippingFeeBillItem(item))
  const settledHeading =
    receiptHasShipping && !receiptHasCustom
      ? 'Settled Shipping Fee'
      : receiptHasShipping && receiptHasCustom
        ? 'Settled Items'
        : 'Settled Jewelry Pieces'

  return (
    <div
      className="mx-auto max-w-2xl space-y-6 min-w-0"
      data-testid="card-paid-receipt"
    >
      <Card padding="lg" className="space-y-6 min-w-0 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[#E5E5E5] pb-6">
          <div>
            <Badge variant="success">✓ Paid · Payment Receipt</Badge>
            <h1 className="mt-3 text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
              Payment Confirmed
            </h1>
            {paidSubtitle ? (
              <p className="mt-1 text-xs text-[#595959] tabular-nums">
                {paidSubtitle}
              </p>
            ) : null}
            {paymentMethodLabel || maskedEmail ? (
              <p className="mt-1 text-xs text-[#737373]">
                {paymentMethodLabel ? `Method: ${paymentMethodLabel}` : ''}
                {paymentMethodLabel && maskedEmail ? ' · ' : ''}
                {maskedEmail ? `Order for ${maskedEmail}` : ''}
              </p>
            ) : null}
          </div>
          <div className="sm:text-right">
            <p className="text-[11px] uppercase tracking-[0.1em] text-[#737373]">
              Total Settled
            </p>
            <p
              className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] mt-0.5 tabular-nums"
              data-testid="card-receipt-settled-total"
            >
              <MoneyText cents={paidAmountCents} currencyCode={paidCurrency} />
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
            {settledHeading}
          </h2>
          {receiptItems.length > 0 ? (
            <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
              {receiptItems.map((item, idx) =>
                isShippingFeeBillItem(item) ? (
                  <div
                    key={`${item.bill_no}-${idx}`}
                    className="p-4 flex items-start justify-between gap-4 bg-[#F7F6F3]"
                    data-testid={`receipt-shipping-item-${item.bill_no}`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={isShippingUpgrade(item) ? 'dark' : 'neutral'}>
                          <Truck className="h-3 w-3" aria-hidden="true" />
                          {formatShippingFeeBillBadge(item)}
                        </Badge>
                        <span className="text-xs text-[#737373]">
                          Separate shipping charge
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                        {item.title || formatShippingFeeBillBadge(item)}
                      </p>
                      <p className="text-xs font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                        {formatShippingMethodTransition(item)}
                      </p>
                      {(() => {
                        const metaParts = [
                          !isInternalPaymentRef(item.source_order_no)
                            ? `Order #${item.source_order_no}`
                            : null,
                          !isInternalPaymentRef(item.bill_no)
                            ? `Bill ${item.bill_no}`
                            : null,
                        ].filter(Boolean)
                        return metaParts.length > 0 ? (
                          <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
                            {metaParts.join(' · ')}
                          </p>
                        ) : null
                      })()}
                    </div>
                    <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                      <MoneyText cents={item.amount_cents} currencyCode={paidCurrency} />
                    </p>
                  </div>
                ) : isFlowMilestoneItem(item) ? (
                  (() => {
                    const matchedFlow = itemById.get(item.progress_link_item_id)
                    const receiptThumb =
                      matchedFlow && isFlowMilestoneItem(matchedFlow)
                        ? toSafeImageUrl(matchedFlow.thumbnail_url)
                        : null
                    return (
                      <div
                        key={`${item.progress_link_item_id}-${idx}`}
                        className="p-4 flex items-center justify-between gap-4"
                        data-testid={`receipt-flow-item-${item.progress_link_item_id}`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {receiptThumb ? (
                            <img
                              loading="lazy"
                              decoding="async"
                              src={receiptThumb}
                              alt=""
                              width={48}
                              height={48}
                              referrerPolicy="no-referrer"
                              className="size-12 shrink-0 rounded-lg border border-[#E5E2DC] object-cover"
                            />
                          ) : null}
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                                {item.title || item.order_no}
                              </p>
                              {item.milestone_label ? (
                                <Badge variant="neutral">
                                  {item.milestone_label}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="text-xs text-[#595959] tabular-nums">
                              Order {item.order_no} · Insured Physical Delivery
                            </p>
                          </div>
                        </div>
                        <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                          <MoneyText
                            cents={item.amount_cents}
                            currencyCode={paidCurrency}
                          />
                        </p>
                      </div>
                    )
                  })()
                ) : (
                  (() => {
                    const visibleOrderNo = !isInternalPaymentRef(item.order_no)
                      ? item.order_no
                      : null
                    const visibleTitle =
                      item.title && !isInternalPaymentRef(item.title)
                        ? item.title
                        : visibleOrderNo || 'Custom Commission'
                    return (
                      <div
                        key={`${item.order_no}-${idx}`}
                        className="p-4 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-semibold text-[#0B0B0B]">
                            {visibleTitle}
                          </p>
                          <p className="text-xs text-[#595959] tabular-nums">
                            {visibleOrderNo
                              ? `Order ${visibleOrderNo} · Insured Physical Delivery`
                              : 'Insured Physical Delivery'}
                          </p>
                        </div>
                        <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                          <MoneyText cents={item.amount_cents} currencyCode={paidCurrency} />
                        </p>
                      </div>
                    )
                  })()
                )
              )}
            </div>
          ) : (
            <p className="text-sm text-[#595959]">
              This payment card has already been paid and recorded.
            </p>
          )}
        </div>

        {(card.deselected_order_ids ?? []).length > 0 ? (
          <Card
            tone="subtle"
            padding="sm"
            className="space-y-1"
            data-testid="card-receipt-deselected"
          >
            <p className="text-xs font-semibold text-[#111111]">
              {hasShipping
                ? 'Items Not Included in This Payment'
                : 'Pieces Not Included in This Payment'}
            </p>
            <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
              {(() => {
                const labels = (card.deselected_order_ids ?? [])
                  .map((id) => {
                    const matched = itemById.get(id)
                    if (!matched) return null
                    if (isShippingFeeBillItem(matched)) {
                      const billPart = !isInternalPaymentRef(matched.bill_no)
                        ? ` ${matched.bill_no}`
                        : ''
                      const orderPart = !isInternalPaymentRef(matched.source_order_no)
                        ? ` (Order #${matched.source_order_no})`
                        : ''
                      return `${formatShippingFeeBillBadge(matched)}${billPart}${orderPart}`
                    }
                    if (isFlowMilestoneItem(matched)) {
                      if (!isInternalPaymentRef(matched.order_no)) {
                        return `Order ${matched.order_no}`
                      }
                      const flowTitle = resolvePaymentCardItemTitle(matched)
                      return !isInternalPaymentRef(flowTitle)
                        ? flowTitle
                        : 'Custom Commission'
                    }
                    if (!isInternalPaymentRef(matched.custom_order_no)) {
                      return `Order ${matched.custom_order_no}`
                    }
                    const customTitle = resolvePaymentCardItemTitle(matched)
                    return !isInternalPaymentRef(customTitle)
                      ? customTitle
                      : 'Custom Commission'
                  })
                  .filter((label): label is string => Boolean(label))
                return labels.length > 0
                  ? `${labels.join(', ')} — these deselected items remain unpaid.`
                  : 'Deselected items on this payment card remain unpaid.'
              })()}
            </p>
          </Card>
        ) : null}

        {maskedEmail ? (
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-xs sm:text-sm text-[#595959] leading-relaxed">
            Order updates belong to{' '}
            <span className="font-semibold text-[#0B0B0B]">{maskedEmail}</span>.
            {receiptHasShipping && !receiptHasCustom
              ? ' Your delivery update has been recorded on your shipping fee bill; sign in with the order owner\u2019s email to view your orders.'
              : ' Sign in with the order owner\u2019s email to track 4-stage progress & 3D approvals.'}
          </div>
        ) : null}

        {receiptHasCustom ? (
          <ComplianceAssurance compact includesShippingFee={receiptHasShipping} />
        ) : null}

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <ButtonLink
            href={
              receiptHasShipping && !receiptHasCustom
                ? '/account/orders'
                : '/account/products'
            }
            variant="primary"
            className="flex-1"
          >
            {receiptHasShipping && !receiptHasCustom
              ? 'View My Orders'
              : 'Track Progress in My Custom Orders'}
          </ButtonLink>
          <ButtonLink href="/" variant="secondary">
            Studio Home
          </ButtonLink>
        </div>
      </Card>
    </div>
  )
}
