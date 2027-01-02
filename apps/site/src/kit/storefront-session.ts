import { useEffect, useState } from 'react'
import { canQuerySameOriginStorefrontApi } from './contact-channels'

export interface StorefrontCartLineItem {
  id: string
  product_id: string | null
  product_handle: string | null
  product_title: string
  variant_id: string
  variant_title: string | null
  variant_sku: string | null
  title: string
  thumbnail: string | null
  quantity: number
  unit_price: string
  compare_at_unit_price: string | null
  line_total: string
}

export interface StorefrontCartView {
  id: string
  region_id?: string
  sales_channel_id?: string
  customer_id?: string | null
  email?: string | null
  currency_code: string
  items: StorefrontCartLineItem[]
  item_count: number
  subtotal: string
  item_subtotal: string
  discount_total: string
  shipping_total?: string
  tax_total?: string
  total: string
  pre_discount_subtotal?: string
  free_intl_shipping_remaining?: string
  cart_revision?: string
}

export interface StorefrontClientSessionState {
  authenticated: boolean
  customerEmail: string | null
  chatAccess: 'guest' | 'eligible' | 'order_required'
  cartItemCount: number
  cart: StorefrontCartView | null
  cartLoading: boolean
  cartMutating: boolean
  cartError: string | null
  drawerOpen: boolean
  favoriteIds: ReadonlySet<string>
}

export interface AddCartItemPayload {
  variant_id: string
  quantity: number
  sales_channel_id?: string | null
  product_handle?: string | null
  openDrawer?: boolean
}

export type CartMutationResult =
  | { ok: true; cart: StorefrontCartView }
  | { ok: false; error: string }

export const STOREFRONT_CART_OPEN_EVENT = '365d4u:cart:open' as const
export const STOREFRONT_CART_CLOSE_EVENT = '365d4u:cart:close' as const
export const STOREFRONT_CART_UPDATED_EVENT = '365d4u:cart:updated' as const
export const STOREFRONT_SESSION_UPDATED_EVENT = '365d4u:session:updated' as const
export const STOREFRONT_WISHLIST_UPDATED_EVENT = '365d4u:wishlist:updated' as const

const CART_SYNC_STORAGE_KEY = 'd4u_cart_sync_v1'
const SESSION_SYNC_STORAGE_KEY = 'd4u_session_sync_v1'

const DEFAULT_STATE: StorefrontClientSessionState = {
  authenticated: false,
  customerEmail: null,
  chatAccess: 'guest',
  cartItemCount: 0,
  cart: null,
  cartLoading: false,
  cartMutating: false,
  cartError: null,
  drawerOpen: false,
  favoriteIds: new Set<string>(),
}

let currentState: StorefrontClientSessionState = { ...DEFAULT_STATE }
let initialHydrated = false
let inflightSession: Promise<StorefrontClientSessionState> | null = null
let inflightCart: Promise<StorefrontCartView | null> | null = null
let favoritesHydrated = false
let listenersAttached = false

const subscribers = new Set<() => void>()

function emitChange(): void {
  for (const listener of subscribers) {
    listener()
  }
}

function updateState(patch: Partial<StorefrontClientSessionState>): void {
  currentState = { ...currentState, ...patch }
  emitChange()
}

function deriveCartItemCount(cart: StorefrontCartView | null, fallbackCount = 0): number {
  if (!cart) return Math.max(0, fallbackCount)
  if (typeof cart.item_count === 'number' && Number.isFinite(cart.item_count)) {
    return Math.max(0, Math.floor(cart.item_count))
  }
  if (Array.isArray(cart.items)) {
    return cart.items.reduce(
      (sum, item) => sum + (typeof item?.quantity === 'number' ? Math.max(0, item.quantity) : 1),
      0,
    )
  }
  return Math.max(0, fallbackCount)
}

function parseCartPayload(raw: unknown): {
  cart: StorefrontCartView | null
  itemCount: number
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { cart: null, itemCount: 0 }
  }
  const body = raw as {
    item_count?: number
    itemCount?: number
    cart?: StorefrontCartView | null
  }
  const cart =
    body.cart && typeof body.cart === 'object' && Array.isArray(body.cart.items)
      ? body.cart
      : null
  let fallbackCount = 0
  if (typeof body.itemCount === 'number' && Number.isFinite(body.itemCount)) {
    fallbackCount = Math.max(0, Math.floor(body.itemCount))
  } else if (typeof body.item_count === 'number' && Number.isFinite(body.item_count)) {
    fallbackCount = Math.max(0, Math.floor(body.item_count))
  }
  return {
    cart,
    itemCount: deriveCartItemCount(cart, fallbackCount),
  }
}

function broadcastCrossTabSync(key: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, String(Date.now()))
  } catch {
    // Ignore restricted storage contexts
  }
}

function dispatchWindowEvent<T>(name: string, detail?: T): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<T>(name, { detail }))
}

function extractApiErrorMessage(raw: unknown, status: number): string {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as { code?: unknown; message?: unknown; error?: unknown }
    if (typeof rec.code === 'string') {
      switch (rec.code) {
        case 'CART_RETIRED':
        case 'CART_REFRESH_REQUIRED':
        case 'CART_BUSY':
          return 'We could not update your shopping bag. Please reload it and try again.'
        case 'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT':
          return 'This piece is not eligible for standard online checkout. Please request a custom quote.'
        case 'SALE_EXPIRED':
          return 'This promotional offer has ended. We refreshed your bag with current pricing.'
        case 'SALE_QUOTA_EXHAUSTED':
          return 'This limited-edition offer has sold out of its promotional allocation.'
        case 'CART_OWNERSHIP_CONFLICT':
        case 'AUTHENTICATION_REQUIRED':
          return 'This shopping bag belongs to another account. Please sign in or start a fresh bag.'
        case 'RATE_LIMITED':
          return 'Too many updates at once. Please wait a moment and try again.'
      }
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message.trim()
    }
    if (typeof rec.error === 'string' && rec.error.trim()) {
      return rec.error.trim()
    }
  }
  if (status === 401) return 'Please sign in to continue.'
  if (status === 429) return 'Please wait a moment and try again.'
  return 'Unable to update your shopping bag right now. Please try again.'
}

export function getStorefrontSessionSnapshot(): StorefrontClientSessionState {
  return currentState
}

export function openCartDrawer(): void {
  updateState({ drawerOpen: true, cartError: null })
  dispatchWindowEvent(STOREFRONT_CART_OPEN_EVENT)
  if (canQuerySameOriginStorefrontApi()) {
    void refreshCart()
  }
}

export function closeCartDrawer(): void {
  updateState({ drawerOpen: false, cartError: null })
  dispatchWindowEvent(STOREFRONT_CART_CLOSE_EVENT)
}

export function clearCartError(): void {
  if (currentState.cartError !== null) {
    updateState({ cartError: null })
  }
}

export async function refreshCart(options?: { force?: boolean }): Promise<StorefrontCartView | null> {
  if (!canQuerySameOriginStorefrontApi()) {
    return currentState.cart
  }
  if (inflightCart && !options?.force) {
    return inflightCart
  }

  updateState({ cartLoading: true })

  let task: Promise<StorefrontCartView | null> | null = null
  task = (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId =
      typeof window !== 'undefined' ? window.setTimeout(() => controller?.abort(), 5000) : null
    try {
      const res = await fetch('/account/api/cart', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      })
      if (!res.ok) {
        updateState({ cartLoading: false })
        return currentState.cart
      }
      const parsed = parseCartPayload(await res.json().catch(() => null))
      updateState({
        cart: parsed.cart,
        cartItemCount: parsed.itemCount,
        cartLoading: false,
        cartError: null,
      })
      dispatchWindowEvent(STOREFRONT_CART_UPDATED_EVENT, {
        cart: parsed.cart,
        itemCount: parsed.itemCount,
      })
      return parsed.cart
    } catch {
      updateState({ cartLoading: false })
      return currentState.cart
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId)
      }
      if (inflightCart === task) {
        inflightCart = null
      }
    }
  })()

  inflightCart = task
  return task
}

export async function addCartItem(payload: AddCartItemPayload): Promise<CartMutationResult> {
  if (!canQuerySameOriginStorefrontApi()) {
    const error = 'Shopping bag checkout is available on www.365d4u.com.'
    updateState({ cartError: error, drawerOpen: payload.openDrawer !== false })
    return { ok: false, error }
  }

  updateState({ cartMutating: true, cartError: null })

  try {
    const res = await fetch('/account/api/cart/items', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        variant_id: payload.variant_id,
        quantity: Math.max(1, Math.floor(payload.quantity)),
        ...(payload.sales_channel_id ? { sales_channel_id: payload.sales_channel_id } : {}),
        ...(payload.product_handle ? { product_handle: payload.product_handle } : {}),
      }),
    })

    const raw = await res.json().catch(() => null)
    if (!res.ok) {
      const error = extractApiErrorMessage(raw, res.status)
      updateState({ cartMutating: false, cartError: error })
      if (raw && typeof raw === 'object' && (raw as { cart_mutated?: boolean }).cart_mutated) {
        void refreshCart({ force: true })
      }
      return { ok: false, error }
    }

    const parsed = parseCartPayload(raw)
    if (!parsed.cart) {
      const refreshed = await refreshCart({ force: true })
      if (refreshed) {
        updateState({
          cartMutating: false,
          drawerOpen: payload.openDrawer !== false ? true : currentState.drawerOpen,
        })
        broadcastCrossTabSync(CART_SYNC_STORAGE_KEY)
        return { ok: true, cart: refreshed }
      }
      const error = 'Item added, but we could not refresh your bag. Please reload.'
      updateState({ cartMutating: false, cartError: error })
      return { ok: false, error }
    }

    updateState({
      cart: parsed.cart,
      cartItemCount: parsed.itemCount,
      cartMutating: false,
      cartError: null,
      drawerOpen: payload.openDrawer !== false ? true : currentState.drawerOpen,
    })
    dispatchWindowEvent(STOREFRONT_CART_UPDATED_EVENT, {
      cart: parsed.cart,
      itemCount: parsed.itemCount,
    })
    broadcastCrossTabSync(CART_SYNC_STORAGE_KEY)
    return { ok: true, cart: parsed.cart }
  } catch {
    const error = 'Network error while updating your shopping bag. Please try again.'
    updateState({ cartMutating: false, cartError: error })
    return { ok: false, error }
  }
}

export async function updateCartItemQuantity(
  lineId: string,
  quantity: number,
): Promise<CartMutationResult> {
  if (quantity <= 0) {
    return removeCartItem(lineId)
  }
  if (!canQuerySameOriginStorefrontApi()) {
    return { ok: false, error: 'Shopping bag updates are available on www.365d4u.com.' }
  }

  updateState({ cartMutating: true, cartError: null })

  try {
    const res = await fetch(`/account/api/cart/items/${encodeURIComponent(lineId)}`, {
      method: 'PATCH',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ quantity: Math.max(1, Math.min(20, Math.floor(quantity))) }),
    })

    const raw = await res.json().catch(() => null)
    if (!res.ok) {
      const error = extractApiErrorMessage(raw, res.status)
      updateState({ cartMutating: false, cartError: error })
      return { ok: false, error }
    }

    const parsed = parseCartPayload(raw)
    updateState({
      cart: parsed.cart,
      cartItemCount: parsed.itemCount,
      cartMutating: false,
      cartError: null,
    })
    dispatchWindowEvent(STOREFRONT_CART_UPDATED_EVENT, {
      cart: parsed.cart,
      itemCount: parsed.itemCount,
    })
    broadcastCrossTabSync(CART_SYNC_STORAGE_KEY)
    if (!parsed.cart) {
      return { ok: false, error: 'Bag updated. Please refresh to view the latest total.' }
    }
    return { ok: true, cart: parsed.cart }
  } catch {
    const error = 'Network error while updating quantity. Please try again.'
    updateState({ cartMutating: false, cartError: error })
    return { ok: false, error }
  }
}

export async function removeCartItem(lineId: string): Promise<CartMutationResult> {
  if (!canQuerySameOriginStorefrontApi()) {
    return { ok: false, error: 'Shopping bag updates are available on www.365d4u.com.' }
  }

  updateState({ cartMutating: true, cartError: null })

  try {
    const res = await fetch(`/account/api/cart/items/${encodeURIComponent(lineId)}`, {
      method: 'DELETE',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })

    const raw = await res.json().catch(() => null)
    if (!res.ok) {
      const error = extractApiErrorMessage(raw, res.status)
      updateState({ cartMutating: false, cartError: error })
      return { ok: false, error }
    }

    const parsed = parseCartPayload(raw)
    updateState({
      cart: parsed.cart,
      cartItemCount: parsed.itemCount,
      cartMutating: false,
      cartError: null,
    })
    dispatchWindowEvent(STOREFRONT_CART_UPDATED_EVENT, {
      cart: parsed.cart,
      itemCount: parsed.itemCount,
    })
    broadcastCrossTabSync(CART_SYNC_STORAGE_KEY)
    if (!parsed.cart) {
      return {
        ok: true,
        cart: {
          id: '',
          currency_code: 'usd',
          items: [],
          item_count: 0,
          subtotal: '0.00',
          item_subtotal: '0.00',
          discount_total: '0.00',
          total: '0.00',
        },
      }
    }
    return { ok: true, cart: parsed.cart }
  } catch {
    const error = 'Network error while removing item. Please try again.'
    updateState({ cartMutating: false, cartError: error })
    return { ok: false, error }
  }
}

export async function ensureFavoritesLoaded(): Promise<ReadonlySet<string>> {
  if (favoritesHydrated || !canQuerySameOriginStorefrontApi()) {
    return currentState.favoriteIds
  }
  favoritesHydrated = true
  try {
    const res = await fetch('/account/api/favorites', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return currentState.favoriteIds
    const body = (await res.json().catch(() => null)) as {
      product_ids?: unknown[]
      favorites?: Array<{ product_id?: string }>
    } | null
    const next = new Set<string>()
    if (Array.isArray(body?.product_ids)) {
      for (const id of body.product_ids) {
        if (typeof id === 'string' && id.trim()) next.add(id.trim())
      }
    } else if (Array.isArray(body?.favorites)) {
      for (const entry of body.favorites) {
        if (typeof entry?.product_id === 'string' && entry.product_id.trim()) {
          next.add(entry.product_id.trim())
        }
      }
    }
    updateState({ favoriteIds: next })
    dispatchWindowEvent(STOREFRONT_WISHLIST_UPDATED_EVENT, { count: next.size })
  } catch {
    // Keep silent guest state
  }
  return currentState.favoriteIds
}

export async function toggleWishlistProduct(
  productId: string,
): Promise<{ saved: boolean; authenticated: boolean }> {
  const cleanId = productId.trim()
  const currentlySaved = currentState.favoriteIds.has(cleanId)
  const nextSaved = !currentlySaved

  if (!canQuerySameOriginStorefrontApi()) {
    const next = new Set(currentState.favoriteIds)
    if (nextSaved) next.add(cleanId)
    else next.delete(cleanId)
    updateState({ favoriteIds: next })
    dispatchWindowEvent(STOREFRONT_WISHLIST_UPDATED_EVENT, {
      productId: cleanId,
      saved: nextSaved,
    })
    return { saved: nextSaved, authenticated: false }
  }

  // Optimistic toggle
  const optimistic = new Set(currentState.favoriteIds)
  if (nextSaved) optimistic.add(cleanId)
  else optimistic.delete(cleanId)
  updateState({ favoriteIds: optimistic })

  try {
    const res = await fetch('/account/api/favorites', {
      method: nextSaved ? 'POST' : 'DELETE',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ product_id: cleanId }),
    })
    if (res.status === 401) {
      // Revert optimistic toggle for unauthenticated guest
      const reverted = new Set(currentState.favoriteIds)
      if (currentlySaved) reverted.add(cleanId)
      else reverted.delete(cleanId)
      updateState({ favoriteIds: reverted })
      return { saved: currentlySaved, authenticated: false }
    }
    if (!res.ok) {
      const reverted = new Set(currentState.favoriteIds)
      if (currentlySaved) reverted.add(cleanId)
      else reverted.delete(cleanId)
      updateState({ favoriteIds: reverted })
      return { saved: currentlySaved, authenticated: currentState.authenticated }
    }
    dispatchWindowEvent(STOREFRONT_WISHLIST_UPDATED_EVENT, {
      productId: cleanId,
      saved: nextSaved,
    })
    return { saved: nextSaved, authenticated: true }
  } catch {
    const reverted = new Set(currentState.favoriteIds)
    if (currentlySaved) reverted.add(cleanId)
    else reverted.delete(cleanId)
    updateState({ favoriteIds: reverted })
    return { saved: currentlySaved, authenticated: currentState.authenticated }
  }
}

export async function refreshStorefrontSession(options?: {
  force?: boolean
}): Promise<StorefrontClientSessionState> {
  if (!canQuerySameOriginStorefrontApi()) {
    initialHydrated = true
    return currentState
  }
  if (initialHydrated && !options?.force) return currentState
  if (inflightSession && !options?.force) return inflightSession

  inflightSession = (async () => {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId =
      typeof window !== 'undefined'
        ? window.setTimeout(() => controller?.abort(), 3500)
        : null

    let authenticated = false
    let customerEmail: string | null = null
    let chatAccess: 'guest' | 'eligible' | 'order_required' = 'guest'
    let cart: StorefrontCartView | null = currentState.cart
    let cartItemCount = currentState.cartItemCount

    try {
      const [authRes, cartRes] = await Promise.allSettled([
        fetch('/account/api/auth/session', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        }),
        fetch('/account/api/cart', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        }),
      ])

      if (authRes.status === 'fulfilled' && authRes.value.ok) {
        const body = (await authRes.value.json().catch(() => null)) as {
          authenticated?: boolean
          customer?: {
            id?: string
            email?: string | null
            live_chat_eligible?: boolean
          } | null
        } | null
        if (body?.authenticated && body.customer?.id) {
          authenticated = true
          customerEmail =
            typeof body.customer.email === 'string' ? body.customer.email : null
          chatAccess =
            body.customer.live_chat_eligible === false
              ? 'order_required'
              : 'eligible'
        }
      }

      if (authenticated && chatAccess === 'eligible') {
        try {
          const chatRes = await fetch('/account/api/chat-session', {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
          })
          if (chatRes.status === 403) {
            chatAccess = 'order_required'
          } else if (chatRes.ok) {
            const chatJson = (await chatRes.json().catch(() => null)) as {
              eligible?: boolean
              code?: string
            } | null
            if (
              chatJson?.eligible === false ||
              chatJson?.code === 'ORDER_REQUIRED'
            ) {
              chatAccess = 'order_required'
            }
          }
        } catch {
          // Keep auth-derived eligibility on transient error
        }
      }

      if (cartRes.status === 'fulfilled' && cartRes.value.ok) {
        const parsed = parseCartPayload(await cartRes.value.json().catch(() => null))
        cart = parsed.cart
        cartItemCount = parsed.itemCount
      }
    } catch {
      // Silently degrade to guest state
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId)
      }
      initialHydrated = true
      inflightSession = null
      updateState({
        authenticated,
        customerEmail,
        chatAccess,
        cart,
        cartItemCount,
      })
      dispatchWindowEvent(STOREFRONT_SESSION_UPDATED_EVENT, {
        authenticated,
        cartItemCount,
      })
    }

    return currentState
  })()

  return inflightSession
}

function attachGlobalListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return
  listenersAttached = true

  window.addEventListener('storage', (event) => {
    if (event.key === CART_SYNC_STORAGE_KEY) {
      void refreshCart({ force: true })
    } else if (event.key === SESSION_SYNC_STORAGE_KEY) {
      void refreshStorefrontSession({ force: true })
    }
  })

  window.addEventListener('pageshow', (event) => {
    if (event.persisted && canQuerySameOriginStorefrontApi()) {
      void refreshStorefrontSession({ force: true })
    }
  })
}

export function useStorefrontClientSession(): StorefrontClientSessionState {
  const [state, setState] = useState<StorefrontClientSessionState>(() => currentState)

  useEffect(() => {
    attachGlobalListeners()
    const sync = () => setState(currentState)
    subscribers.add(sync)
    sync()

    if (!initialHydrated && canQuerySameOriginStorefrontApi()) {
      void refreshStorefrontSession()
    }

    return () => {
      subscribers.delete(sync)
    }
  }, [])

  return state
}
