'use client'

import { Lock, Truck } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { MoneyText } from '@/components/ui/MoneyText'
import { toSafeImageUrl } from '@/lib/media-url'
import {
  describeConflictReason,
  formatPaymentCardItemKind,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  isFlowMilestoneItem,
  isInternalCustomOrderNo,
  isInternalPaymentRef,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  resolvePaymentCardItemTitle,
  type CombinedPaymentConflictItem,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { checkoutUI } from '../CheckoutLayout'
import { CheckoutFieldErrorText } from '../CheckoutValidationUI'
import { CheckoutTrustPillars } from './CheckoutTrustPillars'

export interface CardCompositionSummary {
  hasShipping: boolean
  hasCustom: boolean
  isShippingOnly: boolean
  isMixed: boolean
  allShippingUpgrades: boolean
  isSingleCustomDeposit: boolean
}

export interface CardSelectionTotals {
  totalCents: number
  customTotalCents: number
  shippingTotalCents: number
  selectedCustomCount: number
  selectedShippingCount: number
}

export interface CardOrderSummaryProps {
  card: PublicPaymentCard
  selectedIds: string[]
  formBusy: boolean
  cardComposition: CardCompositionSummary
  computedSelection: CardSelectionTotals
  conflictByOrderId: Map<string, CombinedPaymentConflictItem>
  conflictedShippingIds: string[]
  isShippingConflictBlockingCurrentSelection: boolean
  visibleItemsError: string | null
  onToggleItem: (item: PublicPaymentCardItem) => void
}

export function CardOrderSummary({
  card,
  selectedIds,
  formBusy,
  cardComposition,
  computedSelection,
  conflictByOrderId,
  conflictedShippingIds,
  isShippingConflictBlockingCurrentSelection,
  visibleItemsError,
  onToggleItem,
}: CardOrderSummaryProps) {
  const summarySubcopy =
    selectedIds.length === 0
      ? 'Select at least one item above to continue.'
      : computedSelection.selectedCustomCount === 0 &&
          computedSelection.selectedShippingCount > 0
        ? 'Covers shipping & delivery arrangements only.'
        : computedSelection.selectedCustomCount > 0 &&
            computedSelection.selectedShippingCount > 0
          ? 'Custom piece amount is 100% credited toward your custom piece · Shipping fee covers delivery arrangements only.'
          : '100% credited toward your custom piece · Insured worldwide delivery.'
  const shippingOnlySelection =
    computedSelection.selectedCustomCount === 0 &&
    computedSelection.selectedShippingCount > 0

  return (
    <aside className={checkoutUI.summaryAside}>
      <div
        data-testid="card-order-summary"
        className={checkoutUI.summary}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className={checkoutUI.summaryTitle}>Order summary</h2>
          {card.items.length > 1 ? (
            <span className="text-xs text-[#737373] tabular-nums">
              {selectedIds.length} of {card.items.length} selected
            </span>
          ) : null}
        </div>

        <div
          id="card-items"
          tabIndex={-1}
          aria-invalid={visibleItemsError ? true : undefined}
          aria-describedby={visibleItemsError ? 'card-items-error' : undefined}
          className={`divide-y divide-[#EEEEEE] min-w-0 scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0 ${
            visibleItemsError
              ? 'rounded-lg border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] p-2.5'
              : ''
          }`}
        >
          {card.items.map((item) => {
            const targetId = paymentTargetId(item)
            const isSelected = selectedIds.includes(targetId)
            const itemConflict = conflictByOrderId.get(targetId)
            const isShipping = isShippingFeeBillItem(item)
            const showCheckbox = card.items.length > 1 || item.allow_customer_deselect
            const lockedAmountCents = item.amount_cents ?? item.suggested_amount_cents

            if (isShipping) {
              const shippingBadge = formatShippingFeeBillBadge(item)
              const upgrade = isShippingUpgrade(item)
              const methodDisplay = formatShippingMethodTransition(item)
              const isShippingRowConflicted =
                isShippingConflictBlockingCurrentSelection &&
                conflictedShippingIds.includes(targetId)

              return (
                <div
                  key={targetId}
                  data-testid={`card-item-${targetId}`}
                  data-item-type="shipping_fee_bill"
                  className={`py-3 first:pt-0 last:pb-0 transition-colors min-w-0 ${
                    itemConflict || isShippingRowConflicted
                      ? 'rounded-lg border border-[#B45309] bg-[#FFFBEB] p-3'
                      : isSelected
                        ? ''
                        : 'opacity-65'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {showCheckbox ? (
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!item.allow_customer_deselect || formBusy}
                        onChange={() => onToggleItem(item)}
                        aria-label={
                          !isInternalPaymentRef(item.source_order_no)
                            ? `Select ${shippingBadge} ${item.bill_no} for Order #${item.source_order_no}`
                            : `Select ${resolvePaymentCardItemTitle(item)}`
                        }
                        className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                      />
                    ) : null}

                    <div className="flex-1 min-w-0 space-y-2.5">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={upgrade ? 'dark' : 'neutral'}>
                              <Truck className="h-3 w-3" aria-hidden="true" />
                              {shippingBadge}
                            </Badge>
                            <span className="text-[11px] text-[#737373]">
                              Separate delivery charge · not a jewelry charge
                            </span>
                          </div>
                          <p className="text-sm lg:text-base font-semibold text-[#111111] break-words [overflow-wrap:anywhere]">
                            {resolvePaymentCardItemTitle(item)}
                          </p>
                        </div>
                        <p className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                          <MoneyText
                            cents={lockedAmountCents}
                            currencyCode={card.currency_code}
                          />
                        </p>
                      </div>

                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 space-y-0.5 min-w-0">
                        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                          {upgrade ? 'Requested Delivery Upgrade' : 'Shipping Method'}
                        </p>
                        <p className="text-xs font-semibold text-[#111111] break-words [overflow-wrap:anywhere]">
                          {methodDisplay}
                        </p>
                      </div>

                      {(!isInternalPaymentRef(item.source_order_no) ||
                        !isInternalPaymentRef(item.bill_no)) && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#595959] tabular-nums min-w-0 max-w-full">
                          {!isInternalPaymentRef(item.source_order_no) ? (
                            <span className="min-w-0 max-w-full font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                              Order #{item.source_order_no}
                            </span>
                          ) : null}
                          {!isInternalPaymentRef(item.source_order_no) &&
                          !isInternalPaymentRef(item.bill_no) ? (
                            <span aria-hidden="true" className="text-[#D4D4D4]">
                              ·
                            </span>
                          ) : null}
                          {!isInternalPaymentRef(item.bill_no) ? (
                            <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
                              Bill {item.bill_no}
                            </span>
                          ) : null}
                        </div>
                      )}

                      {itemConflict ? (
                        <p className="text-xs font-medium text-[#B45309]">
                          {describeConflictReason(itemConflict.reason)}
                          {item.allow_customer_deselect
                            ? ' You may uncheck this item to proceed with the remaining items.'
                            : ' Contact your advisor for an updated payment card.'}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            }

            if (isFlowMilestoneItem(item)) {
              const flowThumbnail = toSafeImageUrl(item.thumbnail_url)
              const milestoneBadge =
                item.milestone_label ||
                formatPaymentCardItemKind(item.item_kind)
              return (
                <div
                  key={targetId}
                  data-testid={`card-item-${targetId}`}
                  data-item-type="flow_order_milestone"
                  className={`py-3 first:pt-0 last:pb-0 transition-colors min-w-0 ${
                    itemConflict
                      ? 'rounded-lg border border-[#B45309] bg-[#FFFBEB] p-3'
                      : ''
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {showCheckbox ? (
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled
                        onChange={() => {}}
                        aria-label={`Locked milestone item ${item.order_no}`}
                        className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-not-allowed opacity-70 shrink-0"
                      />
                    ) : null}

                    {flowThumbnail ? (
                      <img
                        loading="lazy"
                        decoding="async"
                        key={flowThumbnail}
                        src={flowThumbnail}
                        alt=""
                        width={48}
                        height={48}
                        referrerPolicy="no-referrer"
                        onError={(event) => {
                          event.currentTarget.hidden = true
                        }}
                        className="size-12 shrink-0 rounded-[6px] border border-[#EBEBEB] object-cover"
                      />
                    ) : null}

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-2.5 gap-y-1">
                        <div className="min-w-[min(100%,7rem)] sm:min-w-0 flex-1 space-y-1">
                          <p className="text-sm lg:text-base font-semibold text-[#111111] [overflow-wrap:anywhere]">
                            {resolvePaymentCardItemTitle(item)}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="neutral">
                              {milestoneBadge}
                            </Badge>
                            <span className="inline-flex items-center gap-1 text-[11px] text-[#595959]">
                              <Lock
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              Locked
                            </span>
                          </div>
                          <p className="text-xs text-[#737373] tabular-nums">
                            Order {item.order_no}
                          </p>
                        </div>
                        <p className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                          <MoneyText
                            cents={lockedAmountCents}
                            currencyCode={card.currency_code}
                          />
                        </p>
                      </div>

                      {itemConflict ? (
                        <p className="text-xs font-medium text-[#B45309]">
                          {describeConflictReason(itemConflict.reason)}{' '}
                          Contact your advisor for an updated payment link.
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            }

            const thumbnail =
              item.item_kind === 'new_draft_deposit'
                ? toSafeImageUrl(item.thumbnail, { allowQuery: true })
                : null
            return (
              <div
                key={targetId}
                data-testid={`card-item-${targetId}`}
                data-item-type="custom_order"
                className={`py-3 first:pt-0 last:pb-0 transition-colors min-w-0 ${
                  itemConflict
                    ? 'rounded-lg border border-[#B45309] bg-[#FFFBEB] p-3'
                    : isSelected
                      ? ''
                      : 'opacity-65'
                }`}
              >
                <div className="flex items-start gap-3">
                  {showCheckbox ? (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={!item.allow_customer_deselect || formBusy}
                      onChange={() => onToggleItem(item)}
                      aria-label={`Select ${
                        !isInternalPaymentRef(resolvePaymentCardItemTitle(item))
                          ? resolvePaymentCardItemTitle(item)
                          : formatPaymentCardItemKind(item.item_kind)
                      }`}
                      className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                    />
                  ) : null}

                  {thumbnail && (
                    <img
                      loading="lazy"
                      decoding="async"
                      key={thumbnail}
                      src={thumbnail}
                      alt=""
                      width={48}
                      height={48}
                      referrerPolicy="no-referrer"
                      onError={(event) => {
                        event.currentTarget.hidden = true
                      }}
                      className="size-12 shrink-0 rounded-[6px] border border-[#EBEBEB] object-cover"
                    />
                  )}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-2.5 gap-y-1">
                      <div className="min-w-[min(100%,7rem)] sm:min-w-0 flex-1 space-y-0.5">
                        <p className="text-sm lg:text-base font-semibold text-[#111111] [overflow-wrap:anywhere]">
                          {resolvePaymentCardItemTitle(item)}
                        </p>
                        <p className="text-xs text-[#595959]">
                          {formatPaymentCardItemKind(item.item_kind)}
                        </p>
                        {!isInternalCustomOrderNo(item.custom_order_no) &&
                        !isInternalPaymentRef(item.custom_order_no) ? (
                          <p className="text-xs text-[#737373] tabular-nums">
                            Order {item.custom_order_no}
                          </p>
                        ) : null}
                      </div>
                      <p className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                        <MoneyText
                          cents={lockedAmountCents}
                          currencyCode={card.currency_code}
                        />
                      </p>
                    </div>

                    {itemConflict ? (
                      <p className="text-xs font-medium text-[#B45309]">
                        {describeConflictReason(itemConflict.reason)}
                        {item.allow_customer_deselect
                          ? ' You may uncheck this item to proceed with the remaining pieces.'
                          : ' Contact your advisor for an updated payment card.'}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            )
          })}
          <CheckoutFieldErrorText
            id="card-items-error"
            message={visibleItemsError}
          />
        </div>

        <dl className="m-0 space-y-2 text-sm lg:text-base border-t border-[#E5E5E5] pt-4">
          {cardComposition.isMixed ? (
            <>
              <div className="flex items-center justify-between text-[#595959]">
                <dt>Custom Jewelry ({computedSelection.selectedCustomCount})</dt>
                <dd className="m-0 font-medium text-[#111111] tabular-nums">
                  <MoneyText
                    cents={computedSelection.customTotalCents}
                    currencyCode={card.currency_code}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between text-[#595959]">
                <dt>
                  {cardComposition.allShippingUpgrades
                    ? 'Logistics Upgrade'
                    : 'Shipping Fee'}{' '}
                  ({computedSelection.selectedShippingCount})
                </dt>
                <dd className="m-0 font-medium text-[#111111] tabular-nums">
                  <MoneyText
                    cents={computedSelection.shippingTotalCents}
                    currencyCode={card.currency_code}
                  />
                </dd>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between text-[#595959]">
              <dt>
                {cardComposition.isShippingOnly
                  ? cardComposition.allShippingUpgrades
                    ? 'Logistics Upgrade Subtotal'
                    : 'Shipping Fee Subtotal'
                  : 'Subtotal'}
              </dt>
              <dd className="m-0 font-medium text-[#111111] tabular-nums">
                <MoneyText
                  cents={computedSelection.totalCents}
                  currencyCode={card.currency_code}
                />
              </dd>
            </div>
          )}
          {shippingOnlySelection ? (
            <div className="flex items-center justify-between text-[#595959]">
              <dt>Applies To</dt>
              <dd className="m-0 font-medium text-[#111111]">
                Shipping &amp; Delivery Only
              </dd>
            </div>
          ) : null}
          <div className="border-t border-[#E5E5E5] pt-3 flex items-baseline justify-between gap-2">
            <dt className="text-base font-bold text-[#0B0B0B]">Total</dt>
            <dd className={checkoutUI.total} data-testid="card-summary-total">
              <MoneyText
                cents={computedSelection.totalCents}
                currencyCode={card.currency_code}
              />
            </dd>
          </div>
        </dl>

        <p
          className="text-center text-[11px] text-[#737373] leading-relaxed"
          data-testid="card-summary-subcopy"
        >
          {summarySubcopy}
        </p>
        <CheckoutTrustPillars />
      </div>
    </aside>
  )
}
