import { useEffect, useState } from 'react'
import { canQuerySameOriginStorefrontApi } from './contact-channels'

export interface StorefrontClientSessionState {
  authenticated: boolean
  customerEmail: string | null
  chatAccess: 'guest' | 'eligible' | 'order_required'
  cartItemCount: number
}

const DEFAULT_STATE: StorefrontClientSessionState = {
  authenticated: false,
  customerEmail: null,
  chatAccess: 'guest',
  cartItemCount: 0,
}

let cachedSession: StorefrontClientSessionState | null = null
let inflightSession: Promise<StorefrontClientSessionState> | null = null

async function fetchLiveSessionState(): Promise<StorefrontClientSessionState> {
  if (cachedSession) return cachedSession
  if (inflightSession) return inflightSession

  inflightSession = (async () => {
    const state: StorefrontClientSessionState = { ...DEFAULT_STATE }
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId =
      typeof window !== 'undefined'
        ? window.setTimeout(() => controller?.abort(), 3500)
        : null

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
          state.authenticated = true
          state.customerEmail =
            typeof body.customer.email === 'string' ? body.customer.email : null
          state.chatAccess =
            body.customer.live_chat_eligible === false
              ? 'order_required'
              : 'eligible'
        }
      }

      // Secondary confirmation against `/account/api/chat-session` when authenticated
      if (state.authenticated && state.chatAccess === 'eligible') {
        try {
          const chatRes = await fetch('/account/api/chat-session', {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
          })
          if (chatRes.status === 403) {
            state.chatAccess = 'order_required'
          } else if (chatRes.ok) {
            const chatJson = (await chatRes.json().catch(() => null)) as {
              eligible?: boolean
              code?: string
            } | null
            if (
              chatJson?.eligible === false ||
              chatJson?.code === 'ORDER_REQUIRED'
            ) {
              state.chatAccess = 'order_required'
            }
          }
        } catch {
          // Keep auth-derived eligibility on transient error
        }
      }

      if (cartRes.status === 'fulfilled' && cartRes.value.ok) {
        const cartBody = (await cartRes.value.json().catch(() => null)) as {
          item_count?: number
          itemCount?: number
          cart?: {
            items?: Array<{ quantity?: number }>
          } | null
        } | null
        if (typeof cartBody?.itemCount === 'number' && Number.isFinite(cartBody.itemCount)) {
          state.cartItemCount = Math.max(0, Math.floor(cartBody.itemCount))
        } else if (
          typeof cartBody?.item_count === 'number' &&
          Number.isFinite(cartBody.item_count)
        ) {
          state.cartItemCount = Math.max(0, Math.floor(cartBody.item_count))
        } else if (Array.isArray(cartBody?.cart?.items)) {
          state.cartItemCount = cartBody.cart.items.reduce(
            (sum, item) => sum + (typeof item?.quantity === 'number' ? item.quantity : 1),
            0,
          )
        }
      }
    } catch {
      // Silently degrade to guest state
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId)
      }
      cachedSession = state
      inflightSession = null
    }

    return state
  })()

  return inflightSession
}

export function useStorefrontClientSession(): StorefrontClientSessionState {
  const [state, setState] = useState<StorefrontClientSessionState>(
    () => cachedSession ?? DEFAULT_STATE,
  )

  useEffect(() => {
    if (!canQuerySameOriginStorefrontApi()) return
    let cancelled = false
    void fetchLiveSessionState().then((resolved) => {
      if (!cancelled) setState(resolved)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
