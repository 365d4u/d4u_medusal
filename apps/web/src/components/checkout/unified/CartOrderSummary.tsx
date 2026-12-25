'use client'

import type { FormEvent } from 'react'
import { ChevronDown, Tag, X } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { Button } from '@/components/ui/Button'
import { checkoutUI } from '../CheckoutLayout'
import { CheckoutTrustPillars } from './CheckoutTrustPillars'
import type { StorefrontCartView } from '@/lib/cart-api'
import { formatMajorDecimalCurrency } from '@/lib/format'

export interface CartOrderSummaryProps {
  cart: StorefrontCartView
  cartMutating: boolean
  promoCode: string
  onPromoCodeChange: (value: string) => void
  promoFeedback: { kind: 'success' | 'error'; text: string } | null
  onPromoSubmit: (e: FormEvent<HTMLFormElement>) => void
  onRemovePromo: (code: string) => void
}

export function CartOrderSummary({
  cart,
  cartMutating,
  promoCode,
  onPromoCodeChange,
  promoFeedback,
  onPromoSubmit,
  onRemovePromo,
}: CartOrderSummaryProps) {
  return (
    <aside className={checkoutUI.summaryAside}>
      <div className={`${checkoutUI.summary} order-1 lg:order-none`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className={checkoutUI.summaryTitle}>Order summary</h2>
        </div>
        <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee] max-h-[300px] overflow-y-auto pr-1 pt-1.5">
          {cart.items.map((item) => (
            <li key={item.id} className="py-3 first:pt-0 flex gap-3">
              <div className="relative h-12 w-12 shrink-0 rounded-[6px] border border-[#ebebeb] bg-[#f5f5f5]">
                <SafeMediaImage
                  src={item.thumbnail}
                  alt={item.product_title}
                  className="h-full w-full rounded-[5px] object-cover block"
                />
                <span className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#111111] px-1 text-[10px] font-semibold text-white tabular-nums">
                  {item.quantity}
                </span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="m-0 text-sm lg:text-base font-semibold text-[#111111] [overflow-wrap:anywhere] line-clamp-3 leading-snug">
                  {item.product_title}
                </p>
                <p className="m-0 mt-2 text-sm lg:text-base font-medium">
                  {formatMajorDecimalCurrency(item.unit_price, cart.currency_code)}
                </p>
                {item.variant_title ? (
                  <p className="m-0 mt-0.5 text-sm lg:text-base text-[#666666] break-words">
                    {item.variant_title}
                  </p>
                ) : null}
              </div>
              <span className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                {formatMajorDecimalCurrency(item.line_total, cart.currency_code)}
              </span>
            </li>
          ))}
        </ul>

        <details
          className="group space-y-3 border-y border-[#ddd] py-3"
          open={Boolean(promoFeedback) || cart.promotions.length > 0}
        >
          <summary className="flex items-center justify-between cursor-pointer font-medium text-sm lg:text-base">
            Add coupons <ChevronDown className="size-4 group-open:rotate-180" />
          </summary>
          <form onSubmit={onPromoSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Tag
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#737373]"
                strokeWidth={1.75}
              />
              <input
                type="text"
                value={promoCode}
                onChange={(e) => onPromoCodeChange(e.target.value)}
                placeholder="Promo code"
                aria-label="Promo code"
                maxLength={64}
                className="w-full rounded-lg border border-[#d4d4d4] bg-white pl-9 pr-3 py-2 text-xs text-[#111111] placeholder:text-[#8c8c8c] focus:border-[#111111] focus:outline-none"
              />
            </div>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={cartMutating || !promoCode.trim()}
            >
              Apply
            </Button>
          </form>

          {promoFeedback ? (
            <p
              role="status"
              className={`m-0 text-xs font-medium ${
                promoFeedback.kind === 'error'
                  ? 'text-[#b91c1c]'
                  : 'text-[#15803d]'
              }`}
            >
              {promoFeedback.text}
            </p>
          ) : null}

          {cart.promotions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {cart.promotions.map((promo) => (
                <span
                  key={promo.code}
                  className="inline-flex items-center gap-1 rounded-full border border-[#d4d4d4] bg-[#f8f9fa] px-2.5 py-0.5 text-[11px] font-semibold text-[#111111]"
                >
                  <span>{promo.code}</span>
                  {!promo.is_automatic ? (
                    <button
                      type="button"
                      disabled={cartMutating}
                      onClick={() => onRemovePromo(promo.code)}
                      aria-label={`Remove promo ${promo.code}`}
                      className="text-[#737373] hover:text-[#111111] cursor-pointer"
                    >
                      <X className="h-3 w-3" strokeWidth={2} />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </details>

        <dl className="m-0 space-y-2 text-sm lg:text-base">
          <div className="flex items-center justify-between text-[#595959]">
            <dt>Subtotal</dt>
            <dd className="m-0 font-medium text-[#111111] tabular-nums">
              {formatMajorDecimalCurrency(cart.item_subtotal, cart.currency_code)}
            </dd>
          </div>

          {cart.discount_total !== '0.00' ? (
            <div className="flex items-center justify-between text-[#15803d]">
              <dt>Discount</dt>
              <dd className="m-0 font-medium tabular-nums">
                -{formatMajorDecimalCurrency(cart.discount_total, cart.currency_code)}
              </dd>
            </div>
          ) : null}

          <div className="flex items-center justify-between text-[#595959]">
            <dt>Free shipping</dt>
            <dd
              data-testid="checkout-shipping-total"
              className="m-0 font-medium text-[#111111] tabular-nums"
            >
              {cart.shipping_methods.length > 0
                ? cart.shipping_total === '0.00'
                  ? 'FREE'
                  : formatMajorDecimalCurrency(cart.shipping_total, cart.currency_code)
                : 'FREE'}
            </dd>
          </div>

          {cart.tax_total !== '0.00' ? (
            <div className="flex items-center justify-between text-[#595959]">
              <dt>Tax</dt>
              <dd className="m-0 font-medium text-[#111111] tabular-nums">
                {formatMajorDecimalCurrency(cart.tax_total, cart.currency_code)}
              </dd>
            </div>
          ) : null}

          <div className="border-t border-[#e5e5e5] pt-3 flex items-baseline justify-between">
            <dt className="text-base font-bold text-[#0B0B0B]">Total</dt>
            <dd data-testid="checkout-total" className={checkoutUI.total}>
              {formatMajorDecimalCurrency(cart.total, cart.currency_code)}
            </dd>
          </div>
        </dl>
      </div>
      <CheckoutTrustPillars className="order-3 lg:order-none" />
    </aside>
  )
}
;(CartOrderSummary as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
