import { useEffect, useRef } from 'react'
import { CheckCircle2, Globe2, Minus, Plus, ShoppingBag, Trash2, Truck, X } from 'lucide-react'
import { useLpContactChannels } from './contact-channels'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeImageUrl } from './site-assets'
import {
  clearCartError,
  closeCartDrawer,
  removeCartItem,
  updateCartItemQuantity,
  useStorefrontClientSession,
} from './storefront-session'

const FREE_INTL_THRESHOLD_CENTS = 30_000

function formatMoney(raw: string | undefined, currencyCode = 'USD'): string {
  if (!raw) return '$0.00'
  const num = Number(raw)
  if (!Number.isFinite(num)) return raw.startsWith('$') ? raw : `$${raw}`
  const code = /^[A-Z]{3}$/.test(currencyCode.toUpperCase())
    ? currencyCode.toUpperCase()
    : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

function parseMajorToCents(raw: string | undefined): number {
  if (!raw) return 0
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.round(num * 100)
}

function formatVariantLabel(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed || /^default(?:\s+title)?$/i.test(trimmed)) return ''
  return trimmed
}

/**
 * Shared solid-surface slide-over shopping bag drawer mounted in `SiteBaseLayout.astro`.
 *
 * - Strictly solid `#FFFFFF` surface + solid `#0B0B0B/45` overlay (ZERO `backdrop-blur`).
 * - Syncs synchronously across all Astro islands via `storefront-session.ts`.
 * - "Proceed to Checkout" (`/checkout`) and "View Shopping Bag" (`/cart`) use full-document
 *   `<a href>` hard navigations into the protected `apps/web` transactional zone.
 */
export default function CartDrawerIsland() {
  const session = useStorefrontClientSession()
  const contactChannels = useLpContactChannels()
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  const { drawerOpen, cart, cartItemCount, cartMutating, cartError } = session
  const hasItems = Boolean(cart && cart.items.length > 0)

  const supportHeadline = /24\s*hours/i.test(contactChannels.support.hours_detail)
    ? '24/7 Support'
    : contactChannels.support.concierge_title
  const supportEmail = contactChannels.channels.email?.address || null

  useEffect(() => {
    if (!drawerOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const focusTimer = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true })
    })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        closeCartDrawer()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(focusTimer)
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
    }
  }, [drawerOpen])

  if (!drawerOpen) return null

  const subtotalCents = parseMajorToCents(cart?.pre_discount_subtotal ?? cart?.item_subtotal)
  const remainingCents =
    cart?.free_intl_shipping_remaining !== undefined
      ? parseMajorToCents(cart.free_intl_shipping_remaining)
      : Math.max(0, FREE_INTL_THRESHOLD_CENTS - subtotalCents)
  const freeIntlUnlocked = remainingCents <= 0
  const freeIntlProgressPct = Math.min(
    100,
    Math.max(0, Math.round((subtotalCents / FREE_INTL_THRESHOLD_CENTS) * 100)),
  )

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={cartItemCount > 0 ? `Your shopping bag (${cartItemCount})` : 'Your shopping bag'}
      data-testid="cart-drawer"
      className="fixed inset-0 z-[60] flex justify-end"
    >
      {/* Solid dark scrim — zero blur */}
      <div
        aria-hidden="true"
        data-testid="cart-drawer-backdrop"
        onClick={() => closeCartDrawer()}
        className="fixed inset-0 bg-[#0B0B0B]/45 d4u-overlay-animate"
      />

      {/* Solid white right slide-over panel */}
      <div className="relative z-10 flex h-full w-full max-w-[420px] flex-col bg-white text-[#111111] shadow-[0_24px_60px_rgba(11,11,11,0.24)] border-l border-[#ece9e2]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#e8e8e8] px-5 py-4 bg-white">
          <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-[#0B0B0B] tabular-nums">
            {cartItemCount > 0 ? `Your shopping bag (${cartItemCount})` : 'Your shopping bag'}
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={() => closeCartDrawer()}
            aria-label="Close shopping bag"
            data-testid="cart-drawer-close"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-[#f5f5f5] transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col min-h-0 justify-between bg-white">
          {hasItems && cart ? (
            <>
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {cartError ? (
                  <div
                    role="alert"
                    className="flex items-start justify-between gap-2 rounded-[10px] border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#991b1b]"
                  >
                    <span>{cartError}</span>
                    <button
                      type="button"
                      onClick={() => clearCartError()}
                      aria-label="Dismiss error"
                      className="shrink-0 text-[#991b1b] hover:opacity-70 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : null}

                {/* Free International Shipping Progress */}
                <div className="rounded-[12px] border border-[#ece9e2] bg-[#f7f6f3] p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2 text-[12.5px] leading-snug">
                    <div className="flex items-start gap-2 min-w-0">
                      {freeIntlUnlocked ? (
                        <CheckCircle2
                          className="h-4 w-4 shrink-0 text-[#15803d] mt-0.5"
                          strokeWidth={2}
                        />
                      ) : (
                        <Globe2
                          className="h-4 w-4 shrink-0 text-[#111111] mt-0.5"
                          strokeWidth={1.8}
                        />
                      )}
                      <p className="m-0 text-[#111111]">
                        {freeIntlUnlocked ? (
                          <span className="font-semibold text-[#15803d]">
                            Free International Standard Shipping Unlocked
                          </span>
                        ) : (
                          <>
                            Add{' '}
                            <span className="font-semibold tabular-nums">
                              {formatMoney(
                                (remainingCents / 100).toFixed(2),
                                cart.currency_code,
                              )}
                            </span>{' '}
                            more for{' '}
                            <span className="font-semibold">Free International Shipping</span>
                          </>
                        )}
                      </p>
                    </div>
                    <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#737373] tabular-nums">
                      {freeIntlProgressPct}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={freeIntlProgressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Free international shipping progress"
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[#e5e2dc]"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        freeIntlUnlocked ? 'bg-[#15803d]' : 'bg-[#0B0B0B]'
                      }`}
                      style={{ width: `${freeIntlProgressPct}%` }}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[#595959]">
                    <Truck className="h-3.5 w-3.5 shrink-0 text-[#111111]" strokeWidth={1.75} />
                    <span>US orders always enjoy Free Standard Shipping.</span>
                  </div>
                </div>

                {/* Line Items */}
                <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee]">
                  {cart.items.map((item) => {
                    const productHref = item.product_handle
                      ? `/product/${encodeURIComponent(item.product_handle)}`
                      : '/shop'
                    const thumbSrc = toSafeImageUrl(item.thumbnail) ?? PLACEHOLDER_JEWELRY_IMAGE
                    const variantDisplay = formatVariantLabel(item.variant_title)

                    return (
                      <li
                        key={item.id}
                        data-testid="cart-drawer-item"
                        className="py-4 first:pt-1 flex gap-3.5"
                      >
                        <a
                          href={productHref}
                          onClick={() => closeCartDrawer()}
                          className="h-[78px] w-[78px] shrink-0 overflow-hidden rounded-[10px] border border-[#ebebeb] bg-[#f7f6f3] block"
                        >
                          <img
                            src={thumbSrc}
                            alt={item.product_title}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover block"
                          />
                        </a>

                        <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <a
                                href={productHref}
                                onClick={() => closeCartDrawer()}
                                className="text-[13.5px] font-semibold text-[#111111] hover:underline line-clamp-2 leading-snug no-underline"
                              >
                                {item.product_title}
                              </a>
                              {variantDisplay ? (
                                <p className="m-0 mt-0.5 text-[12px] text-[#666666] truncate">
                                  {variantDisplay}
                                </p>
                              ) : null}
                            </div>

                            <button
                              type="button"
                              disabled={cartMutating}
                              onClick={() => void removeCartItem(item.id)}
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
                                disabled={cartMutating}
                                onClick={() =>
                                  void updateCartItemQuantity(item.id, item.quantity - 1)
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
                                disabled={cartMutating || item.quantity >= 20}
                                onClick={() =>
                                  void updateCartItemQuantity(item.id, item.quantity + 1)
                                }
                                aria-label="Increase quantity"
                                className="inline-flex h-7 w-7 items-center justify-center text-[#111111] hover:bg-[#f5f5f5] rounded-r-full cursor-pointer disabled:opacity-40"
                              >
                                <Plus className="h-3 w-3" strokeWidth={2} />
                              </button>
                            </div>

                            <span className="text-[13.5px] font-semibold text-[#111111] tabular-nums">
                              {formatMoney(item.line_total, cart.currency_code)}
                            </span>
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>

              {/* Footer Totals & Full-Document Navigation CTAs */}
              <div className="border-t border-[#e8e8e8] bg-white px-5 py-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3.5">
                <div className="space-y-1.5 text-[13.5px]">
                  <div className="flex items-center justify-between text-[#595959]">
                    <span>Subtotal</span>
                    <span
                      data-testid="drawer-subtotal"
                      className="font-semibold text-[#111111] tabular-nums text-[15px]"
                    >
                      {formatMoney(cart.item_subtotal, cart.currency_code)}
                    </span>
                  </div>
                  {cart.discount_total && cart.discount_total !== '0.00' ? (
                    <div className="flex items-center justify-between text-[#15803d] text-[12.5px]">
                      <span>Discount</span>
                      <span className="font-medium tabular-nums">
                        -{formatMoney(cart.discount_total, cart.currency_code)}
                      </span>
                    </div>
                  ) : null}
                  <p className="m-0 text-[11.5px] text-[#737373]">
                    Shipping and promo codes finalized in shopping bag or checkout.
                  </p>
                </div>

                <div className="flex flex-col gap-2">
                  <a
                    href="/checkout"
                    data-testid="cart-drawer-checkout-link"
                    className="inline-flex w-full items-center justify-center rounded-full bg-[#0B0B0B] px-5 py-3 text-[13.5px] font-semibold text-white no-underline hover:bg-[#222222] transition-colors"
                  >
                    Proceed to Checkout
                  </a>
                  <a
                    href="/cart"
                    data-testid="cart-drawer-view-cart-link"
                    className="inline-flex w-full items-center justify-center rounded-full border border-[#d4cdc2] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] hover:bg-[#f7f6f3] transition-colors"
                  >
                    View Shopping Bag
                  </a>
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col justify-between p-6">
              {cartError ? (
                <div
                  role="alert"
                  className="mb-3 rounded-[10px] border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[12.5px] text-[#991b1b]"
                >
                  {cartError}
                </div>
              ) : null}

              <div className="flex flex-1 flex-col items-center justify-center text-center py-10 space-y-4">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f7f6f3] text-[#0B0B0B]">
                  <ShoppingBag className="h-6 w-6" strokeWidth={1.6} />
                </div>
                <div className="space-y-1.5 max-w-xs">
                  <p className="m-0 text-base font-semibold text-[#0B0B0B]">
                    Your bag is empty.
                  </p>
                  <p className="m-0 text-xs text-[#666666] leading-relaxed">
                    Explore our jewelry collections or check on your custom orders.
                  </p>
                </div>
                <div className="flex flex-col w-full max-w-[260px] gap-2.5 pt-2">
                  <a
                    href="/shop"
                    onClick={() => closeCartDrawer()}
                    className="inline-flex w-full items-center justify-center rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-semibold text-white no-underline hover:bg-[#222222] transition-colors"
                  >
                    Continue shopping
                  </a>
                  <a
                    href="/account/products"
                    className="inline-flex w-full items-center justify-center rounded-full border border-[#d4cdc2] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] hover:bg-[#f7f6f3] transition-colors"
                  >
                    View Custom Orders
                  </a>
                  <a
                    href="/cart"
                    data-testid="cart-drawer-view-cart-link"
                    className="inline-flex w-full items-center justify-center rounded-full px-4 py-1.5 text-[12.5px] font-medium text-[#555555] no-underline hover:text-[#0B0B0B] hover:underline transition-colors"
                  >
                    Open Full Cart Page
                  </a>
                </div>
              </div>

              <div className="border-t border-[#e8e8e8] pt-4 text-[12px] text-[#666666]">
                <p className="m-0 font-medium text-[#111111]">
                  {supportHeadline} · 1.5 Years Free Warranty
                </p>
                <p className="m-0 mt-0.5">
                  {supportEmail ? (
                    <>Questions? Email {supportEmail}</>
                  ) : (
                    <>
                      Questions? Visit our{' '}
                      <a
                        href="/contact"
                        onClick={() => closeCartDrawer()}
                        className="underline text-[#111111]"
                      >
                        Contact page
                      </a>
                    </>
                  )}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
