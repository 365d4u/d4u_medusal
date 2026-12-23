'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import {
  captureBrowserAttribution,
  isPrivateAttributionPath,
  readBrowserAttribution,
} from '@/lib/attribution'
import {
  addCartItem,
  applyCartPromoCode,
  clearCart,
  createDirectCartSetter,
  describeCheckoutError,
  fetchCart,
  reconcileCommittedCartMutation,
  removeCartItem,
  removeCartPromoCode,
  updateCartItemQuantity,
  type StorefrontCartView,
} from '@/lib/cart-api'
import { StoreApiError, subscribeCartSync, subscribeSessionChanges } from '@/lib/store-api'
import { clearCheckoutDraft, clearCheckoutDraftsByKind } from '@/lib/checkout-draft'
import { parseMajorToCents } from '@/lib/format'
import { syncAttributionToBackend, trackAddToCart, trackRemoveFromCart } from '@/lib/tracking'
import { CartDrawer } from './CartDrawer'

export interface CartContextValue {
  cart: StorefrontCartView | null
  cartConfirmedSeq?: number
  cartSignalVersion?: number
  getCartSignalVersion?: () => number
  itemCount: number
  loading: boolean
  mutating: boolean
  error: string | null
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  openDrawer: () => void
  clearError: () => void
  getSessionEpoch: () => number
  beginCartWrite: () => number
  setCartDirect: (cart: StorefrontCartView | null, expectedEpoch?: number) => void
  refreshCart: () => Promise<StorefrontCartView | null>
  addItem: (
    variantId: string,
    quantity: number,
    options?: { salesChannelId?: string | null; productHandle?: string | null }
  ) => Promise<{ ok: true; cart: StorefrontCartView } | { ok: false; error: string }>
  updateItemQuantity: (
    lineId: string,
    quantity: number
  ) => Promise<{ ok: true; cart: StorefrontCartView } | { ok: false; error: string }>
  removeItem: (
    lineId: string
  ) => Promise<{ ok: true; cart: StorefrontCartView } | { ok: false; error: string }>
  applyPromo: (
    code: string
  ) => Promise<{ ok: true; cart: StorefrontCartView } | { ok: false; error: string }>
  removePromo: (
    code: string
  ) => Promise<{ ok: true; cart: StorefrontCartView } | { ok: false; error: string }>
  clearCartLocal: () => void
  resetCart: () => Promise<void>
}

const CartContext = createContext<CartContextValue | null>(null)

export function CartProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const [cart, setCart] = useState<StorefrontCartView | null>(null)
  const [cartConfirmedSeq, setCartConfirmedSeq] = useState(0)
  const [cartSignalVersion, setCartSignalVersion] = useState(0)
  const [loading, setLoading] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const hydratedRef = useRef(false)
  const cartIdRef = useRef<string | null>(null)
  cartIdRef.current = cart?.id ?? null
  const sessionEpochRef = useRef(0)
  const cartSignalVersionRef = useRef(0)
  const cartReadSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const getSessionEpoch = useCallback(() => sessionEpochRef.current, [])
  const getCartSignalVersion = useCallback(() => cartSignalVersionRef.current, [])
  const beginCartWrite = useCallback(() => {
    // A write supersedes any outstanding read, including its loading/error state.
    cartReadSeqRef.current += 1
    setLoading(false)
    return sessionEpochRef.current
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Capture allowlisted marketing attribution (`d4u_attribution_v1`) ONLY on public routes
  // (NEVER on `/pay/*`, `/payit/*`, `/account/*`, `/checkout/*`, `/share-collection/*`, `/invoices/*`).
  // Always validates/purges any invalid previously stored touch in sessionStorage.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const currentPath = window.location.pathname
    if (
      currentPath === '/track' ||
      currentPath.startsWith('/track/') ||
      isPrivateAttributionPath(currentPath)
    ) {
      readBrowserAttribution()
      return
    }
    captureBrowserAttribution(currentPath, window.location.search)
  }, [pathname])

  const setCartDirect = useMemo(() => createDirectCartSetter(
    getSessionEpoch,
    () => mountedRef.current,
    next => {
      beginCartWrite()
      setCart(next)
      if (next) {
        setCartConfirmedSeq(prev => prev + 1)
      }
      setError(null)
      hydratedRef.current = true
    }
  ), [beginCartWrite, getSessionEpoch])

  const clearCartLocal = useCallback(() => {
    sessionEpochRef.current += 1
    setCartDirect(null)
    hydratedRef.current = false
    setMutating(false)
  }, [setCartDirect])

  const handleCartError = useCallback((err: unknown) => {
    if (err instanceof StoreApiError) {
      if (err.code === 'SESSION_REVOKED') {
        clearCheckoutDraft?.()
        clearCartLocal()
      } else if (err.code === 'CART_OWNERSHIP_CONFLICT' || err.code === 'AUTHENTICATION_REQUIRED') {
        const activeCartId = cartIdRef.current
        if (activeCartId) {
          clearCheckoutDraft?.({ kind: 'cart', target: activeCartId })
        } else {
          clearCheckoutDraftsByKind?.('cart')
        }
        setCartDirect(null)
      }
    }
    const message = describeCheckoutError(err)
    setError(message)
    return message
  }, [clearCartLocal, setCartDirect])

  const refreshCart = useCallback(async (): Promise<StorefrontCartView | null> => {
    const seq = ++cartReadSeqRef.current
    const current = () => mountedRef.current && cartReadSeqRef.current === seq
    hydratedRef.current = true
    setLoading(true)
    try {
      const res = await fetchCart()
      if (!current()) return null
      setCart(res.cart)
      if (res.cart) {
        setCartConfirmedSeq(prev => prev + 1)
      }
      setError(null)
      return res.cart
    } catch (err) {
      if (current()) handleCartError(err)
      return null
    } finally {
      if (current()) setLoading(false)
    }
  }, [handleCartError])

  // Never hydrate the bag on token-only payment or anonymous order-track routes.
  const privatePayment =
    pathname === '/pay' ||
    pathname?.startsWith('/pay/') ||
    pathname?.startsWith('/payit/') ||
    pathname === '/track' ||
    pathname?.startsWith('/track/')
  useEffect(() => {
    if (!hydratedRef.current && !privatePayment) void refreshCart()
  }, [pathname, privatePayment, refreshCart])

  useEffect(() => {
    // Invalidate immediately. Reading here can race a login still binding
    // the old cookie. A successful bind publishes the cart signal below.
    const unsubscribeSession = subscribeSessionChanges(clearCartLocal)
    const unsubscribeCart = subscribeCartSync(local => {
      // The sender already applied the bind response. Other tabs now have
      // the final HttpOnly cookie and must supersede any pre-bind GET.
      if (local) return
      // P0-2: Immediately invalidate in-flight checkout actions synchronously on signal receipt,
      // BEFORE awaiting GET /account/api/cart so an in-flight redirect never fires on stale bag state.
      cartSignalVersionRef.current += 1
      setCartSignalVersion(cartSignalVersionRef.current)
      hydratedRef.current = false
      if (!privatePayment) void refreshCart()
    })
    return () => {
      unsubscribeSession()
      unsubscribeCart()
    }
  }, [privatePayment, refreshCart, clearCartLocal])

  const openDrawer = useCallback(() => {
    setDrawerOpen(true)
    if (!hydratedRef.current && !privatePayment) void refreshCart()
  }, [privatePayment, refreshCart])

  const clearError = useCallback(() => setError(null), [])

  const resetCart = useCallback(async () => {
    const activeCartId = cartIdRef.current
    if (activeCartId) {
      clearCheckoutDraft?.({ kind: 'cart', target: activeCartId })
    } else {
      clearCheckoutDraftsByKind?.('cart')
    }
    clearCartLocal()
    const epoch = getSessionEpoch()
    try {
      await clearCart()
    } catch {
      // Clear local state regardless so UI recovers cleanly.
    }
    setCartDirect(null, epoch)
  }, [clearCartLocal, getSessionEpoch, setCartDirect])

  const mutate = useCallback(async (
    action: 'add' | 'update' | 'remove' | 'promo',
    write: () => Promise<{ cart: StorefrontCartView }>,
    onConfirmed?: (next: StorefrontCartView) => void
  ) => {
    const epoch = beginCartWrite()
    const changed = () => !mountedRef.current || getSessionEpoch() !== epoch
    const interrupted = { ok: false as const, error: 'Your session changed. Please reload your bag.' }
    setMutating(true)
    setError(null)
    try {
      const { cart } = await write()
      if (changed()) return interrupted
      setCartDirect(cart, epoch)
      onConfirmed?.(cart)
      if (action === 'add') setDrawerOpen(true)
      return { ok: true as const, cart }
    } catch (err) {
      if (changed()) return interrupted
      if (action !== 'promo' && err instanceof StoreApiError && err.cartMutated) {
        const { cart, notice } = await reconcileCommittedCartMutation(action, refreshCart)
        if (changed()) return interrupted
        setError(notice)
        if (!cart) return { ok: false as const, error: notice }
        if (action === 'add') setDrawerOpen(true)
        return { ok: true as const, cart }
      }
      return { ok: false as const, error: handleCartError(err) }
    } finally {
      if (!changed()) setMutating(false)
    }
  }, [beginCartWrite, getSessionEpoch, handleCartError, refreshCart, setCartDirect])

  const addItem = useCallback<CartContextValue['addItem']>(
    async (variantId, quantity, options) => {
      const result = await mutate('add', () =>
        addCartItem({
          variant_id: variantId,
          quantity,
          attribution: readBrowserAttribution(),
          sales_channel_id: options?.salesChannelId ?? undefined,
          product_handle: options?.productHandle ?? undefined,
        })
      )
      if (result.ok) {
        const addedLine = result.cart.items.find(
          (item) => item.variant_id === variantId
        )
        const parsedUnitPrice = addedLine?.unit_price
          ? parseMajorToCents(addedLine.unit_price, { allowZero: true })
          : null
        void syncAttributionToBackend?.({ cartId: result.cart.id })
        trackAddToCart?.({
          cartId: result.cart.id,
          productId: addedLine?.product_id ?? null,
          variantId,
          sku: addedLine?.variant_sku ?? null,
          quantity,
          unitPriceCents:
            parsedUnitPrice !== null && parsedUnitPrice >= 0
              ? parsedUnitPrice
              : null,
          currency: result.cart.currency_code,
        })
      }
      return result
    },
    [mutate]
  )

  const updateItemQuantity = useCallback<CartContextValue['updateItemQuantity']>((lineId, quantity) =>
    mutate('update', () => updateCartItemQuantity(lineId, quantity), next => {
      if (cart) trackRemoveFromCart?.(cart, next, lineId, quantity)
    }), [cart, mutate])
  const removeItem = useCallback((lineId: string) =>
    mutate('remove', () => removeCartItem(lineId), next => {
      if (cart) trackRemoveFromCart?.(cart, next, lineId, 0)
    }), [cart, mutate])
  const applyPromo = useCallback((code: string) =>
    mutate('promo', () => applyCartPromoCode(code)), [mutate])
  const removePromo = useCallback((code: string) =>
    mutate('promo', () => removeCartPromoCode(code)), [mutate])

  const itemCount = cart?.item_count ?? 0

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      cartConfirmedSeq,
      cartSignalVersion,
      getCartSignalVersion,
      itemCount,
      loading,
      mutating,
      error,
      drawerOpen,
      setDrawerOpen,
      openDrawer,
      clearError,
      getSessionEpoch,
      beginCartWrite,
      setCartDirect,
      refreshCart,
      addItem,
      updateItemQuantity,
      removeItem,
      applyPromo,
      removePromo,
      clearCartLocal,
      resetCart,
    }),
    [
      cart,
      cartConfirmedSeq,
      cartSignalVersion,
      getCartSignalVersion,
      itemCount,
      loading,
      mutating,
      error,
      drawerOpen,
      openDrawer,
      clearError,
      getSessionEpoch,
      beginCartWrite,
      setCartDirect,
      refreshCart,
      addItem,
      updateItemQuantity,
      removeItem,
      applyPromo,
      removePromo,
      clearCartLocal,
      resetCart,
    ]
  )

  return (
    <CartContext.Provider value={value}>
      {children}
      <CartDrawer />
    </CartContext.Provider>
  )
}

export function useOptionalCart(): CartContextValue | null {
  return useContext(CartContext)
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext)
  if (!ctx) {
    throw new Error('useCart must be used within a CartProvider')
  }
  return ctx
}
