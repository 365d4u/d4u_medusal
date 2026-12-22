'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  Lock,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Tag,
  Trash2,
  X,
} from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { trackViewCart } from '@/lib/tracking'
import { useCart } from './CartProvider'
import { FreeShippingProgress } from './FreeShippingProgress'

export function CartPageClient() {
  const {
    cart,
    cartConfirmedSeq,
    loading,
    mutating,
    error,
    clearError,
    refreshCart,
    updateItemQuantity,
    removeItem,
    applyPromo,
    removePromo,
  } = useCart()

  const [promoCode, setPromoCode] = useState('')
  const [promoFeedback, setPromoFeedback] = useState<{
    kind: 'success' | 'error'
    text: string
  } | null>(null)

  const initialSeq = useRef(cartConfirmedSeq)
  const viewed = useRef(false)
  useEffect(() => {
    void refreshCart()
  }, [refreshCart])

  useEffect(() => {
    // Wait for the mount refresh or a subsequent confirmed write.
    if (viewed.current || loading || !cart?.items.length) return
    if (cartConfirmedSeq !== undefined && cartConfirmedSeq === initialSeq.current) return
    viewed.current = true
    trackViewCart('page', cart)
  }, [cart, cartConfirmedSeq, loading])

  const handlePromoSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = promoCode.trim()
    if (!trimmed) return
    setPromoFeedback(null)
    clearError()
    const res = await applyPromo(trimmed)
    if (res.ok) {
      setPromoCode('')
      setPromoFeedback({
        kind: 'success',
        text: `Promo code ${trimmed.toUpperCase()} applied.`,
      })
    } else {
      setPromoFeedback({ kind: 'error', text: res.error })
    }
  }

  const handleRemovePromo = async (code: string) => {
    setPromoFeedback(null)
    clearError()
    const res = await removePromo(code)
    if (!res.ok) {
      setPromoFeedback({ kind: 'error', text: res.error })
    }
  }

  if (loading && !cart) {
    return (
      <PageContainer width="default">
        <div className="py-12 space-y-6">
          <div className="h-9 w-56 rounded-lg bg-[#f3f4f6] animate-pulse" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 space-y-4">
              <div className="h-32 rounded-2xl bg-[#f3f4f6] animate-pulse" />
              <div className="h-32 rounded-2xl bg-[#f3f4f6] animate-pulse" />
            </div>
            <div className="lg:col-span-4 h-72 rounded-2xl bg-[#f3f4f6] animate-pulse" />
          </div>
        </div>
      </PageContainer>
    )
  }

  if (!cart || cart.items.length === 0) {
    return (
      <PageContainer width="narrow" className="pb-12 md:pb-12">
        <Card padding="lg" className="my-4 sm:my-8 text-center space-y-5">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111111]">
            <ShoppingBag className="h-7 w-7" strokeWidth={1.6} />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h1 className="m-0 font-serif-luxury text-3xl font-semibold text-[#111111]">
              Your Shopping Bag is Empty
            </h1>
            <p className="m-0 text-sm text-[#595959] leading-relaxed">
              Discover VVS moissanite chains, signature rings, and ready-to-ship
              fine jewelry crafted to order.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <ButtonLink href="/shop" variant="primary" size="md">
              Explore Collection
            </ButtonLink>
            <ButtonLink href="/ready-to-ship" variant="secondary" size="md">
              Ready to Ship
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  return (
    <PageContainer width="default" className="py-6 sm:py-12 pb-12 md:pb-12">
      <div className="space-y-6 sm:space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 sm:gap-3 border-b border-[#e5e5e5] pb-4 sm:pb-5">
          <div className="space-y-1">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#737373]">
              365D4U Boutique
            </p>
            <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#111111]">
              Shopping Bag{' '}
              <span className="text-xl font-normal text-[#737373] tabular-nums">
                ({cart.item_count})
              </span>
            </h1>
          </div>
          <Link
            href="/shop"
            className="text-sm font-medium text-[#111111] underline underline-offset-4 hover:opacity-75"
          >
            Continue Shopping
          </Link>
        </div>

        {error ? (
          <Alert variant="danger" title="Bag Notice">
            {error}
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Free Shipping Progress + Line Items */}
          <div className="lg:col-span-8 space-y-5">
            <FreeShippingProgress
              preDiscountSubtotal={cart.pre_discount_subtotal}
              freeIntlRemaining={cart.free_intl_shipping_remaining}
              currencyCode={cart.currency_code}
            />

            <Card padding="none" className="overflow-hidden">
              <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee]">
                {cart.items.map((item) => {
                  const productHref = item.product_handle
                    ? `/product/${encodeURIComponent(item.product_handle)}`
                    : '/shop'
                  return (
                    <li
                      key={item.id}
                      data-testid="cart-line-item"
                      className="p-4 sm:p-6 flex flex-row gap-3.5 sm:gap-5"
                    >
                      <Link
                        href={productHref}
                        className="h-20 w-20 sm:h-28 sm:w-28 shrink-0 overflow-hidden rounded-[12px] border border-[#ebebeb] bg-[#f5f5f5] block"
                      >
                        <SafeMediaImage
                          src={item.thumbnail}
                          alt={item.product_title}
                          className="h-full w-full object-cover block"
                        />
                      </Link>

                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <Link
                              href={productHref}
                              className="text-sm sm:text-base font-semibold text-[#111111] hover:underline no-underline block leading-snug"
                            >
                              {item.product_title}
                            </Link>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#666666]">
                              {item.variant_title ? (
                                <span>{item.variant_title}</span>
                              ) : null}
                              {item.variant_sku ? (
                                <span className="font-mono text-[#737373]">
                                  SKU: {item.variant_sku}
                                </span>
                              ) : null}
                            </div>
                            <p className="m-0 text-xs text-[#737373] tabular-nums">
                              Unit price:{' '}
                              {formatMajorDecimalCurrency(
                                item.unit_price,
                                cart.currency_code
                              )}
                            </p>
                          </div>

                          <p
                            data-testid="cart-item-total"
                            className="m-0 text-sm sm:text-base font-semibold text-[#111111] tabular-nums shrink-0"
                          >
                            {formatMajorDecimalCurrency(
                              item.line_total,
                              cart.currency_code
                            )}
                          </p>
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-1">
                          <div
                            aria-label={`Quantity for ${item.product_title}`}
                            className="inline-flex items-center rounded-full border border-[#d4d4d4] bg-white"
                          >
                            <button
                              type="button"
                              disabled={mutating}
                              data-testid="cart-qty-decrease"
                              onClick={() =>
                                void updateItemQuantity(item.id, item.quantity - 1)
                              }
                              aria-label="Decrease quantity"
                              className="inline-flex h-9 w-9 items-center justify-center text-[#111111] hover:bg-[#f5f5f5] rounded-l-full cursor-pointer disabled:opacity-40"
                            >
                              <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                            <span
                              data-testid="cart-item-qty"
                              className="w-9 text-center text-sm font-semibold text-[#111111] tabular-nums"
                            >
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              disabled={mutating || item.quantity >= 20}
                              data-testid="cart-qty-increase"
                              onClick={() =>
                                void updateItemQuantity(item.id, item.quantity + 1)
                              }
                              aria-label="Increase quantity"
                              className="inline-flex h-9 w-9 items-center justify-center text-[#111111] hover:bg-[#f5f5f5] rounded-r-full cursor-pointer disabled:opacity-40"
                            >
                              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void removeItem(item.id)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#737373] hover:text-[#111111] transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                            <span>Remove</span>
                          </button>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </Card>
          </div>

          {/* Right Column: Promo Code & Order Summary (clean single-column flow on mobile, zero sticky overlap above 5-tab bar) */}
          <div
            data-testid="cart-order-summary"
            className="lg:col-span-4 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-4 scroll-mb-[116px] md:scroll-mb-0"
          >
            <Card padding="md" className="space-y-5">
              <h2 className="m-0 text-lg font-semibold text-[#111111]">
                Order Summary
              </h2>

              {/* Promo Code Form */}
              <div className="space-y-2.5 border-b border-[#eeeeee] pb-4">
                <form
                  onSubmit={handlePromoSubmit}
                  className="flex items-center gap-2"
                >
                  <div className="relative flex-1">
                    <Tag
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#737373]"
                      strokeWidth={1.75}
                    />
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value)}
                      placeholder="Promo code"
                      aria-label="Promo code"
                      data-testid="cart-promo-input"
                      maxLength={64}
                      className="w-full rounded-lg border border-[#d4d4d4] bg-white pl-9 pr-3 py-2 text-sm text-[#111111] placeholder:text-[#8c8c8c] focus:border-[#111111] focus:outline-none"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    disabled={mutating || !promoCode.trim()}
                    data-testid="cart-promo-apply"
                  >
                    Apply
                  </Button>
                </form>

                {promoFeedback ? (
                  <p
                    role="status"
                    data-testid="cart-promo-feedback"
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
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {cart.promotions.map((promo) => (
                      <span
                        key={promo.code}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-[#f8f9fa] px-3 py-1 text-xs font-semibold text-[#111111]"
                      >
                        <span>{promo.code}</span>
                        {!promo.is_automatic ? (
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void handleRemovePromo(promo.code)}
                            aria-label={`Remove promo code ${promo.code}`}
                            className="inline-flex items-center justify-center text-[#737373] hover:text-[#111111] cursor-pointer"
                          >
                            <X className="h-3 w-3" strokeWidth={2.2} />
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Totals */}
              <dl className="m-0 space-y-2.5 text-sm">
                <div className="flex items-center justify-between text-[#595959]">
                  <dt>Items Subtotal</dt>
                  <dd
                    data-testid="cart-subtotal"
                    className="m-0 font-medium text-[#111111] tabular-nums"
                  >
                    {formatMajorDecimalCurrency(
                      cart.item_subtotal,
                      cart.currency_code
                    )}
                  </dd>
                </div>

                {cart.discount_total !== '0.00' ? (
                  <div className="flex items-center justify-between text-[#15803d]">
                    <dt>Discount</dt>
                    <dd className="m-0 font-medium tabular-nums">
                      -
                      {formatMajorDecimalCurrency(
                        cart.discount_total,
                        cart.currency_code
                      )}
                    </dd>
                  </div>
                ) : null}

                <div className="flex items-center justify-between text-[#595959]">
                  <dt>Shipping</dt>
                  <dd className="m-0 text-xs text-[#737373] tabular-nums">
                    {cart.shipping_methods.length > 0
                      ? cart.shipping_total === '0.00'
                        ? 'Free'
                        : formatMajorDecimalCurrency(
                            cart.shipping_total,
                            cart.currency_code
                          )
                      : 'Calculated at checkout'}
                  </dd>
                </div>

                {cart.tax_total !== '0.00' ? (
                  <div className="flex items-center justify-between text-[#595959]">
                    <dt>Estimated Tax</dt>
                    <dd className="m-0 font-medium text-[#111111] tabular-nums">
                      {formatMajorDecimalCurrency(
                        cart.tax_total,
                        cart.currency_code
                      )}
                    </dd>
                  </div>
                ) : null}

                <div className="border-t border-[#e5e5e5] pt-3 flex items-baseline justify-between">
                  <dt className="text-base font-semibold text-[#111111]">
                    Estimated Total
                  </dt>
                  <dd
                    data-testid="cart-total"
                    className="m-0 text-xl font-semibold text-[#111111] tabular-nums"
                  >
                    {formatMajorDecimalCurrency(cart.total, cart.currency_code)}
                  </dd>
                </div>
              </dl>

              <ButtonLink
                href="/checkout"
                variant="primary"
                size="lg"
                fullWidth
                className="scroll-mb-[116px] md:scroll-mb-0"
                data-testid="cart-proceed-checkout"
              >
                <span>Proceed to Checkout</span>
                <ArrowRight className="h-4 w-4" strokeWidth={2} />
              </ButtonLink>

              <div className="pt-1 space-y-1.5 text-[12px] text-[#666666]">
                <p className="m-0 flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-[#111111]" strokeWidth={1.75} />
                  <span>Encrypted PayPal, Credit/Debit Card &amp; Apple Pay</span>
                </p>
                <p className="m-0 flex items-center gap-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#111111]" strokeWidth={1.75} />
                  <span>Insured worldwide shipping · 1.5-year free warranty</span>
                </p>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
