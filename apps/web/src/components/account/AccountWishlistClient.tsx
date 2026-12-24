'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Copy, Share2, Trash2 } from 'lucide-react'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'
import { ProductCard } from '@/components/storefront/ProductCard'
import {
  createAccountWishlistShare,
  fetchAccountWishlist,
  getWishlistSessionEpoch,
  invalidateWishlistSessionState,
  isWishlistSessionEpochCurrent,
  mergeGuestFavoritesAfterAuth,
  seedHydratedWishlistProductIds,
  updateAccountWishlist,
  writeConfirmedWishlistState,
  type AccountWishlistResponse,
} from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { formatDateTime, normalizeFavoritesCount } from '@/lib/format'

const WISHLIST_LOGIN_REDIRECT = '/account/login?next=%2Faccount%2Fwishlist'

function AccountWishlistContent({ ctx }: { ctx: AccountShellContext }) {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [products, setProducts] = useState<AccountWishlistResponse['products']>([])
  const [removingId, setRemovingId] = useState<string | null>(null)

  const [sharing, setSharing] = useState(false)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [shareExpiresAt, setShareExpiresAt] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const mountedRef = useRef(true)
  const activeCustomerIdRef = useRef(ctx.customer.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleUnauthorized = (err: unknown, shouldRedirect = true): boolean => {
    if (err instanceof StoreApiError && err.status === 401) {
      invalidateWishlistSessionState()
      if (shouldRedirect) {
        router.replace(WISHLIST_LOGIN_REDIRECT)
      }
      return true
    }
    return false
  }

  useEffect(() => {
    let active = true
    activeCustomerIdRef.current = ctx.customer.id
    setProducts([])
    setShareUrl(null)
    setShareExpiresAt(null)
    setCopied(false)
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        await mergeGuestFavoritesAfterAuth({ customerId: ctx.customer.id })
        if (!active || !mountedRef.current || activeCustomerIdRef.current !== ctx.customer.id) return
        const reqEpoch = getWishlistSessionEpoch()
        const res = await fetchAccountWishlist()
        if (!active || !mountedRef.current || activeCustomerIdRef.current !== ctx.customer.id) return
        if (Array.isArray(res.ids)) {
          seedHydratedWishlistProductIds(res.ids, { mode: 'member', reqEpoch })
        }
        setProducts(Array.isArray(res.products) ? res.products : [])
      } catch (err) {
        const isCurrent =
          active && mountedRef.current && activeCustomerIdRef.current === ctx.customer.id
        if (handleUnauthorized(err, isCurrent)) return
        if (!isCurrent) return
        setError('Unable to load your saved items right now. Please refresh.')
      } finally {
        if (active && mountedRef.current && activeCustomerIdRef.current === ctx.customer.id) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [ctx.customer.id, router])

  const handleRemove = async (productId: string) => {
    if (removingId) return
    const requestCustomerId = activeCustomerIdRef.current
    const reqEpoch = getWishlistSessionEpoch()
    setRemovingId(productId)
    setError(null)
    try {
      const res = await updateAccountWishlist(productId, 'remove')
      if (!isWishlistSessionEpochCurrent(reqEpoch)) {
        return
      }
      writeConfirmedWishlistState(
        productId,
        {
          saved: false,
          favoritesCount: normalizeFavoritesCount(res.favorites_count),
        },
        reqEpoch
      )
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      setProducts((prev) => prev.filter((p) => p.id !== productId))
      setShareUrl(null)
    } catch (err) {
      const isCurrent =
        mountedRef.current && activeCustomerIdRef.current === requestCustomerId
      if (handleUnauthorized(err, isCurrent)) return
      if (!isCurrent) return
      setError('Unable to remove item right now. Please try again.')
    } finally {
      if (mountedRef.current && activeCustomerIdRef.current === requestCustomerId) {
        setRemovingId(null)
      }
    }
  }

  const handleShare = async () => {
    if (sharing || products.length === 0) return
    const requestCustomerId = activeCustomerIdRef.current
    setSharing(true)
    setError(null)
    setCopied(false)
    try {
      const res = await createAccountWishlistShare()
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      const origin =
        typeof window !== 'undefined' ? window.location.origin : 'https://www.365d4u.com'
      setShareUrl(`${origin}/share-collection?token=${encodeURIComponent(res.token)}`)
      setShareExpiresAt(new Date(res.expires_at).toISOString())
    } catch (err) {
      const isCurrent =
        mountedRef.current && activeCustomerIdRef.current === requestCustomerId
      if (handleUnauthorized(err, isCurrent)) return
      if (!isCurrent) return
      setError('Unable to create a shareable link right now. Please try again.')
    } finally {
      if (mountedRef.current && activeCustomerIdRef.current === requestCustomerId) {
        setSharing(false)
      }
    }
  }

  const handleCopyShareUrl = async () => {
    if (!shareUrl) return
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // Fallback: user can select text directly
    }
  }

  return (
        <div className="space-y-6">
          <div className="border-b border-[#E5E5E5] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
                Curated Pieces
              </p>
              <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
                Saved Items
              </h1>
              <p className="text-sm text-[#595959]">
                Your private collection of bookmarked 365D4U fine jewelry designs.
              </p>
            </div>

            {products.length > 0 ? (
              <button
                type="button"
                onClick={handleShare}
                disabled={sharing}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#111111] px-5 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#333333] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
              >
                <Share2 className="h-4 w-4" strokeWidth={1.75} />
                <span>{sharing ? 'Creating Link...' : 'Share Collection'}</span>
              </button>
            ) : null}
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-[12px] border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-[13.5px] text-[#b91c1c]"
            >
              {error}
            </div>
          ) : null}

          {shareUrl ? (
            <div className="rounded-[14px] border border-[#e5e5e5] bg-[#f8f9fa] p-4 sm:p-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="m-0 text-[13.5px] font-semibold text-[#111111]">
                  Shareable 7-Day Collection Link Ready
                </p>
                {shareExpiresAt ? (
                  <span className="text-[12px] text-[#666666]">
                    Expires {formatDateTime(shareExpiresAt)}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label="Shareable collection link"
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2 text-[13px] font-mono text-[#111111]"
                />
                <button
                  type="button"
                  onClick={handleCopyShareUrl}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] bg-[#111111] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#333333] cursor-pointer shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Link</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : null}

          {loading ? (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-5">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div
                  key={idx}
                  className="rounded-[12px] border border-[#ebebeb] p-3 space-y-3 animate-pulse"
                >
                  <div className="aspect-square rounded-[10px] bg-[#f3f4f6]" />
                  <div className="h-4 w-3/4 rounded bg-[#f3f4f6]" />
                  <div className="h-3.5 w-1/2 rounded bg-[#f3f4f6]" />
                </div>
              ))}
            </div>
          ) : products.length === 0 ? (
            <Card padding="lg" className="text-center space-y-5">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#C9A96E]/45 bg-[#FAF7F0] text-[#9A783A]">
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
              </div>
              <div className="space-y-2 max-w-md mx-auto">
                <h2 className="font-serif-luxury text-2xl font-semibold text-[#0D0D0D]">
                  Your Wishlist Is Empty
                </h2>
                <p className="text-sm text-[#595959] leading-relaxed">
                  Tap the heart icon on any 365D4U piece to bookmark your favorites and
                  share curated collections with friends or our custom atelier.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <ButtonLink
                  href="/shop"
                  variant="primary"
                  size="sm"
                  className="bg-[#0D0D0D] hover:bg-[#262626]"
                >
                  Explore Catalog
                </ButtonLink>
                <ButtonLink href="/account/products" variant="secondary" size="sm">
                  View Custom Orders
                </ButtonLink>
              </div>
            </Card>
          ) : (
            <WaterfallVideoProvider>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-7 sm:gap-x-6 items-start">
                {products.map((product, idx) => (
                  <div key={product.id} className="relative flex flex-col">
                    <ProductCard product={product} layout="grid" order={idx} />
                    <button
                      type="button"
                      disabled={removingId === product.id}
                      onClick={() => handleRemove(product.id)}
                      className="mt-1 inline-flex items-center justify-center gap-1.5 rounded-full border border-[#e5e5e5] bg-white px-3 py-1.5 text-[12px] font-medium text-[#595959] hover:border-[#111111] hover:text-[#111111] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>
                        {removingId === product.id ? 'Removing...' : 'Remove'}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </WaterfallVideoProvider>
          )}
        </div>
  )
}

export function AccountWishlistClient() {
  return (
    <AccountShell activeTab="wishlist" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <AccountWishlistContent ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}
