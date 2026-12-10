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
  describeCheckoutError,
  fetchCart,
  removeCartItem,
  removeCartPromoCode,
  updateCartItemQuantity,
  type StorefrontCartView,
} from '@/lib/cart-api'
import { StoreApiError } from '@/lib/store-api'
import { CartDrawer } from './CartDrawer'

export interface CartContextValue {
  cart: StorefrontCartView | null
  itemCount: number
  loading: boolean
  mutating: boolean
  error: string | null
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  openDrawer: () => void
  clearError: () => void
  setCartDirect: (cart: StorefrontCartView | null) => void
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
  const [loading, setLoading] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const hydratedRef = useRef(false)

  // Capture allowlisted marketing attribution (`d4u_attribution_v1`) ONLY on public routes
  // (NEVER on `/pay/*`, `/payit/*`, `/account/*`, `/checkout/*`, `/share-collection/*`, `/invoices/*`).
  // Always validates/purges any invalid previously stored touch in sessionStorage.
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (isPrivateAttributionPath(window.location.pathname)) {
      readBrowserAttribution()
      return
    }
    captureBrowserAttribution(window.location.pathname, window.location.search)
  }, [pathname])

  const refreshCart = useCallback(async (): Promise<StorefrontCartView | null> => {
    setLoading(true)
    try {
      const res = await fetchCart()
      setCart(res.cart)
      setError(null)
      hydratedRef.current = true
      return res.cart
    } catch (err) {
      if (
        err instanceof StoreApiError &&
        (err.code === 'SESSION_REVOKED' ||
          err.code === 'CART_OWNERSHIP_CONFLICT' ||
          err.code === 'AUTHENTICATION_REQUIRED')
      ) {
        setCart(null)
      }
      setError(describeCheckoutError(err))
      return null
    } finally {
      setLoading(false)
    }
  }, [])

  // Hydrate bag once on non-`/pay` routes (fast-path <1ms `{ cart: null }` with zero upstream calls if no cart cookie).
  // Strictly never probes the customer auth session endpoint.
  useEffect(() => {
    if (hydratedRef.current) return
    if (pathname === '/pay' || pathname?.startsWith('/pay/')) return
    hydratedRef.current = true
    void refreshCart()
  }, [pathname, refreshCart])

  const openDrawer = useCallback(() => {
    setDrawerOpen(true)
    if (!hydratedRef.current) {
      hydratedRef.current = true
      void refreshCart()
    }
  }, [refreshCart])

  const clearError = useCallback(() => setError(null), [])

  const setCartDirect = useCallback((next: StorefrontCartView | null) => {
    setCart(next)
    hydratedRef.current = true
  }, [])

  const clearCartLocal = useCallback(() => {
    setCart(null)
    setError(null)
  }, [])

  const resetCart = useCallback(async () => {
    try {
      await clearCart()
    } catch {
      // Clear local state regardless so UI recovers cleanly
    }
    setCart(null)
    setError(null)
  }, [])

  const addItem = useCallback(
    async (
      variantId: string,
      quantity: number,
      options?: { salesChannelId?: string | null; productHandle?: string | null }
    ) => {
      setMutating(true)
      setError(null)
      try {
        const attribution = readBrowserAttribution()
        const res = await addCartItem({
          variant_id: variantId,
          quantity,
          attribution,
          sales_channel_id: options?.salesChannelId ?? undefined,
          product_handle: options?.productHandle ?? undefined,
        })
        setCart(res.cart)
        hydratedRef.current = true
        setDrawerOpen(true)
        return { ok: true as const, cart: res.cart }
      } catch (err) {
        const msg = describeCheckoutError(err)
        setError(msg)
        return { ok: false as const, error: msg }
      } finally {
        setMutating(false)
      }
    },
    []
  )

  const updateItemQuantity = useCallback(async (lineId: string, quantity: number) => {
    setMutating(true)
    setError(null)
    try {
      const res = await updateCartItemQuantity(lineId, quantity)
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      const msg = describeCheckoutError(err)
      setError(msg)
      return { ok: false as const, error: msg }
    } finally {
      setMutating(false)
    }
  }, [])

  const removeItem = useCallback(async (lineId: string) => {
    setMutating(true)
    setError(null)
    try {
      const res = await removeCartItem(lineId)
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      const msg = describeCheckoutError(err)
      setError(msg)
      return { ok: false as const, error: msg }
    } finally {
      setMutating(false)
    }
  }, [])

  const applyPromo = useCallback(async (code: string) => {
    setMutating(true)
    setError(null)
    try {
      const res = await applyCartPromoCode(code)
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      const msg = describeCheckoutError(err)
      setError(msg)
      return { ok: false as const, error: msg }
    } finally {
      setMutating(false)
    }
  }, [])

  const removePromo = useCallback(async (code: string) => {
    setMutating(true)
    setError(null)
    try {
      const res = await removeCartPromoCode(code)
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      const msg = describeCheckoutError(err)
      setError(msg)
      return { ok: false as const, error: msg }
    } finally {
      setMutating(false)
    }
  }, [])

  const itemCount = cart?.item_count ?? 0

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      itemCount,
      loading,
      mutating,
      error,
      drawerOpen,
      setDrawerOpen,
      openDrawer,
      clearError,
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
      itemCount,
      loading,
      mutating,
      error,
      drawerOpen,
      openDrawer,
      clearError,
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

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext)
  if (!ctx) {
    throw new Error('useCart must be used within a CartProvider')
  }
  return ctx
}
