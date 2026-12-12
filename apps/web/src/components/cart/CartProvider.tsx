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
import { StoreApiError, subscribeSessionChanges } from '@/lib/store-api'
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
  getSessionEpoch: () => number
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
  const [loading, setLoading] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const hydratedRef = useRef(false)
  const clearEpochRef = useRef(0)
  const mountedRef = useRef(true)
  const getSessionEpoch = useCallback(() => clearEpochRef.current, [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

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
    const capturedEpoch = clearEpochRef.current
    setLoading(true)
    try {
      const res = await fetchCart()
      if (clearEpochRef.current !== capturedEpoch) {
        return null
      }
      setCart(res.cart)
      setError(null)
      hydratedRef.current = true
      return res.cart
    } catch (err) {
      if (clearEpochRef.current !== capturedEpoch) {
        return null
      }
      if (
        err instanceof StoreApiError &&
        (err.code === 'SESSION_REVOKED' ||
          err.code === 'CART_OWNERSHIP_CONFLICT' ||
          err.code === 'AUTHENTICATION_REQUIRED')
      ) {
        clearEpochRef.current += 1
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

  // Reset hydration state and refresh bag cleanly whenever customer auth changes (same-tab or cross-tab).
  useEffect(() => {
    return subscribeSessionChanges(() => {
      clearEpochRef.current += 1
      hydratedRef.current = false
      setCart(null)
      if (pathname === '/pay' || pathname?.startsWith('/pay/')) {
        return
      }
      void refreshCart()
    })
  }, [pathname, refreshCart])

  const openDrawer = useCallback(() => {
    setDrawerOpen(true)
    if (!hydratedRef.current) {
      hydratedRef.current = true
      void refreshCart()
    }
  }, [refreshCart])

  const clearError = useCallback(() => setError(null), [])

  const setCartDirect = useMemo(() => createDirectCartSetter(
    getSessionEpoch,
    () => mountedRef.current,
    next => {
      clearEpochRef.current += 1
      setCart(next)
      setError(null)
      hydratedRef.current = true
    }
  ), [getSessionEpoch])

  const clearCartLocal = useCallback(() => {
    clearEpochRef.current += 1
    hydratedRef.current = false
    setCart(null)
    setError(null)
  }, [])

  const resetCart = useCallback(async () => {
    clearEpochRef.current += 1
    setCart(null)
    setError(null)
    try {
      await clearCart()
    } catch {
      // Clear local state regardless so UI recovers cleanly
    }
    clearEpochRef.current += 1
    setCart(null)
    setError(null)
  }, [])

  const addItem = useCallback(
    async (
      variantId: string,
      quantity: number,
      options?: { salesChannelId?: string | null; productHandle?: string | null }
    ) => {
      const capturedEpoch = clearEpochRef.current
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
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        setCart(res.cart)
        hydratedRef.current = true
        setDrawerOpen(true)
        return { ok: true as const, cart: res.cart }
      } catch (err) {
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        if (err instanceof StoreApiError && err.cartMutated === true) {
          const reconciled = await reconcileCommittedCartMutation('add', refreshCart)
          if (clearEpochRef.current !== capturedEpoch) {
            return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
          }
          setError(reconciled.notice)
          if (reconciled.cart) {
            setDrawerOpen(true)
            return { ok: true as const, cart: reconciled.cart }
          }
          return { ok: false as const, error: reconciled.notice }
        }
        if (
          err instanceof StoreApiError &&
          (err.code === 'SESSION_REVOKED' ||
            err.code === 'CART_OWNERSHIP_CONFLICT' ||
            err.code === 'AUTHENTICATION_REQUIRED')
        ) {
          clearEpochRef.current += 1
          setCart(null)
        }
        const msg = describeCheckoutError(err)
        setError(msg)
        return { ok: false as const, error: msg }
      } finally {
        setMutating(false)
      }
    },
    [refreshCart]
  )

  const updateItemQuantity = useCallback(
    async (lineId: string, quantity: number) => {
      const capturedEpoch = clearEpochRef.current
      setMutating(true)
      setError(null)
      try {
        const res = await updateCartItemQuantity(lineId, quantity)
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        setCart(res.cart)
        return { ok: true as const, cart: res.cart }
      } catch (err) {
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        if (err instanceof StoreApiError && err.cartMutated === true) {
          const reconciled = await reconcileCommittedCartMutation('update', refreshCart)
          if (clearEpochRef.current !== capturedEpoch) {
            return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
          }
          setError(reconciled.notice)
          if (reconciled.cart) {
            return { ok: true as const, cart: reconciled.cart }
          }
          return { ok: false as const, error: reconciled.notice }
        }
        if (
          err instanceof StoreApiError &&
          (err.code === 'SESSION_REVOKED' ||
            err.code === 'CART_OWNERSHIP_CONFLICT' ||
            err.code === 'AUTHENTICATION_REQUIRED')
        ) {
          clearEpochRef.current += 1
          setCart(null)
        }
        const msg = describeCheckoutError(err)
        setError(msg)
        return { ok: false as const, error: msg }
      } finally {
        setMutating(false)
      }
    },
    [refreshCart]
  )

  const removeItem = useCallback(
    async (lineId: string) => {
      const capturedEpoch = clearEpochRef.current
      setMutating(true)
      setError(null)
      try {
        const res = await removeCartItem(lineId)
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        setCart(res.cart)
        return { ok: true as const, cart: res.cart }
      } catch (err) {
        if (clearEpochRef.current !== capturedEpoch) {
          return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
        }
        if (err instanceof StoreApiError && err.cartMutated === true) {
          const reconciled = await reconcileCommittedCartMutation('remove', refreshCart)
          if (clearEpochRef.current !== capturedEpoch) {
            return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
          }
          setError(reconciled.notice)
          if (reconciled.cart) {
            return { ok: true as const, cart: reconciled.cart }
          }
          return { ok: false as const, error: reconciled.notice }
        }
        if (
          err instanceof StoreApiError &&
          (err.code === 'SESSION_REVOKED' ||
            err.code === 'CART_OWNERSHIP_CONFLICT' ||
            err.code === 'AUTHENTICATION_REQUIRED')
        ) {
          clearEpochRef.current += 1
          setCart(null)
        }
        const msg = describeCheckoutError(err)
        setError(msg)
        return { ok: false as const, error: msg }
      } finally {
        setMutating(false)
      }
    },
    [refreshCart]
  )

  const applyPromo = useCallback(async (code: string) => {
    const capturedEpoch = clearEpochRef.current
    setMutating(true)
    setError(null)
    try {
      const res = await applyCartPromoCode(code)
      if (clearEpochRef.current !== capturedEpoch) {
        return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
      }
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      if (clearEpochRef.current !== capturedEpoch) {
        return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
      }
      if (
        err instanceof StoreApiError &&
        (err.code === 'SESSION_REVOKED' ||
          err.code === 'CART_OWNERSHIP_CONFLICT' ||
          err.code === 'AUTHENTICATION_REQUIRED')
      ) {
        clearEpochRef.current += 1
        setCart(null)
      }
      const msg = describeCheckoutError(err)
      setError(msg)
      return { ok: false as const, error: msg }
    } finally {
      setMutating(false)
    }
  }, [])

  const removePromo = useCallback(async (code: string) => {
    const capturedEpoch = clearEpochRef.current
    setMutating(true)
    setError(null)
    try {
      const res = await removeCartPromoCode(code)
      if (clearEpochRef.current !== capturedEpoch) {
        return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
      }
      setCart(res.cart)
      return { ok: true as const, cart: res.cart }
    } catch (err) {
      if (clearEpochRef.current !== capturedEpoch) {
        return { ok: false as const, error: 'Your session changed. Please reload your bag.' }
      }
      if (
        err instanceof StoreApiError &&
        (err.code === 'SESSION_REVOKED' ||
          err.code === 'CART_OWNERSHIP_CONFLICT' ||
          err.code === 'AUTHENTICATION_REQUIRED')
      ) {
        clearEpochRef.current += 1
        setCart(null)
      }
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
      getSessionEpoch,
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
      getSessionEpoch,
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
