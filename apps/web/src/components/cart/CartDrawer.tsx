'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import { Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import { ButtonLink } from '@/components/ui/Button'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { trackViewCart } from '@/lib/tracking'
import { FreeShippingProgress } from './FreeShippingProgress'
import { useCart } from './CartProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'

export function CartDrawer() {
  const {
    cart,
    itemCount,
    loading,
    mutating,
    error,
    drawerOpen,
    setDrawerOpen,
    updateItemQuantity,
    removeItem,
    clearError,
  } = useCart()
  const contactChannels = useContactChannels()
  const supportHeadline = /24\s*hours/i.test(contactChannels.support.hours_detail)
    ? '24/7 Support'
    : contactChannels.support.concierge_title

  const hasItems = Boolean(cart && cart.items.length > 0)
  const viewed = useRef(false)
  useEffect(() => {
    if (!drawerOpen) {
      viewed.current = false
    } else if (!viewed.current && !loading && cart?.items.length) {
      viewed.current = true
      trackViewCart('drawer', cart)
    }
  }, [drawerOpen, loading, cart])

  return (
    <Drawer
      open={drawerOpen}
      onOpenChange={(open) => {
        setDrawerOpen(open)
        if (!open) clearError()
      }}
      side="right"
      className="max-md:!z-[60]"
      title={itemCount > 0 ? `Your shopping bag (${itemCount})` : 'Your shopping bag'}
      description="Insured delivery & taxes calculated at checkout."
    >
      <div
        data-testid="cart-drawer"
        className="flex flex-1 flex-col min-h-0 justify-between"
      >
        {hasItems && cart ? (
          <>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <FreeShippingProgress
                preDiscountSubtotal={cart.pre_discount_subtotal}
                freeIntlRemaining={cart.free_intl_shipping_remaining}
                currencyCode={cart.currency_code}
                compact
              />

              {error ? (
                <div
                  role="alert"
                  className="rounded-[10px] border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#991b1b]"
                >
                  {error}
                </div>
              ) : null}

              <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee]">
                {cart.items.map((item) => {
                  const productHref = item.product_handle
                    ? `/product/${encodeURIComponent(item.product_handle)}`
                    : '/shop'
                  return (
                    <li
                      key={item.id}
                      data-testid="cart-drawer-item"
                      className="py-4 first:pt-1 flex gap-3.5"
                    >
                      <Link
                        href={productHref}
                        onClick={() => setDrawerOpen(false)}
                        className="h-[78px] w-[78px] shrink-0 overflow-hidden rounded-[10px] border border-[#ebebeb] bg-[#f5f5f5] block"
                      >
                        <SafeMediaImage
                          src={item.thumbnail}
                          alt={item.product_title}
                          className="h-full w-full object-cover block"
                        />
                      </Link>

                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <Link
                              href={productHref}
                              onClick={() => setDrawerOpen(false)}
                              className="text-[13.5px] font-semibold text-[#111111] hover:underline line-clamp-2 leading-snug no-underline"
                            >
                              {item.product_title}
                            </Link>
                            {item.variant_title ? (
                              <p className="m-0 mt-0.5 text-[12px] text-[#666666] truncate">
                                {item.variant_title}
                              </p>
                            ) : null}
                          </div>

                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void removeItem(item.id)}
                            aria-label={`Remove ${item.product_title}`}
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#737373] hover:bg-[#f5f5f5] hover:text-[#111111] transition-colors cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <div className="inline-flex items-center rounded-full border border-[#e0e0e0] bg-white">
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() =>
                                void updateItemQuantity(item.id, item.quantity - 1)
                              }
                              aria-label="Decrease quantity"
                              className="inline-flex h-7 w-7 items-center justify-center text-[#111111] hover:bg-[#f5f5f5] rounded-l-full cursor-pointer disabled:opacity-40"
                            >
                              <Minus className="h-3 w-3" strokeWidth={2} />
                            </button>
                            <span
                              data-testid="drawer-item-qty"
                              className="w-7 text-center text-[12.5px] font-semibold text-[#111111] tabular-nums"
                            >
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              disabled={mutating || item.quantity >= 20}
                              onClick={() =>
                                void updateItemQuantity(item.id, item.quantity + 1)
                              }
                              aria-label="Increase quantity"
                              className="inline-flex h-7 w-7 items-center justify-center text-[#111111] hover:bg-[#f5f5f5] rounded-r-full cursor-pointer disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" strokeWidth={2} />
                            </button>
                          </div>

                          <span className="text-[13.5px] font-semibold text-[#111111] tabular-nums">
                            {formatMajorDecimalCurrency(
                              item.line_total,
                              cart.currency_code
                            )}
                          </span>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className="border-t border-[#e8e8e8] bg-white px-5 py-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3.5">
              <div className="space-y-1.5 text-[13.5px]">
                <div className="flex items-center justify-between text-[#595959]">
                  <span>Subtotal</span>
                  <span
                    data-testid="drawer-subtotal"
                    className="font-semibold text-[#111111] tabular-nums text-[15px]"
                  >
                    {formatMajorDecimalCurrency(
                      cart.item_subtotal,
                      cart.currency_code
                    )}
                  </span>
                </div>
                {cart.discount_total !== '0.00' ? (
                  <div className="flex items-center justify-between text-[#15803d] text-[12.5px]">
                    <span>Discount</span>
                    <span className="font-medium tabular-nums">
                      -
                      {formatMajorDecimalCurrency(
                        cart.discount_total,
                        cart.currency_code
                      )}
                    </span>
                  </div>
                ) : null}
                <p className="m-0 text-[11.5px] text-[#737373]">
                  Shipping and promo codes finalized in shopping bag or checkout.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <ButtonLink
                  href="/checkout"
                  variant="primary"
                  size="md"
                  fullWidth
                  onClick={() => setDrawerOpen(false)}
                >
                  Proceed to Checkout
                </ButtonLink>
                <ButtonLink
                  href="/cart"
                  variant="secondary"
                  size="md"
                  fullWidth
                  onClick={() => setDrawerOpen(false)}
                >
                  View Shopping Bag
                </ButtonLink>
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col justify-between p-6">
            <div className="flex flex-1 flex-col items-center justify-center text-center py-10 space-y-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111]">
                <ShoppingBag className="h-6 w-6" strokeWidth={1.6} />
              </div>
              <div className="space-y-1.5 max-w-xs">
                <p className="text-base font-semibold text-[#111]">
                  Your bag is empty.
                </p>
                <p className="text-xs text-[#666] leading-relaxed">
                  Explore our jewelry collections or check on your custom orders.
                </p>
              </div>
              <div className="flex flex-col w-full max-w-[260px] gap-2.5 pt-2">
                <ButtonLink
                  href="/shop"
                  variant="primary"
                  size="md"
                  fullWidth
                  onClick={() => setDrawerOpen(false)}
                >
                  Continue shopping
                </ButtonLink>
                <ButtonLink
                  href="/account/custom-orders"
                  prefetch={false}
                  variant="secondary"
                  size="md"
                  fullWidth
                  onClick={() => setDrawerOpen(false)}
                >
                  View Custom Orders
                </ButtonLink>
              </div>
            </div>

            <div className="border-t border-[#e8e8e8] pt-4 text-[12px] text-[#666]">
              <p className="font-medium text-[#111]">
                {supportHeadline} · 1.5 Years Free Warranty
              </p>
              <p className="mt-0.5">
                {contactChannels.email ? (
                  <>Questions? Email {contactChannels.email.address}</>
                ) : (
                  <>
                    Questions? Visit our{' '}
                    <Link
                      href="/contact"
                      prefetch={false}
                      onClick={() => setDrawerOpen(false)}
                      className="underline text-[#111]"
                    >
                      Contact page
                    </Link>
                  </>
                )}
              </p>
            </div>
          </div>
        )}
      </div>
    </Drawer>
  )
}
