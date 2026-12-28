'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useCart } from '@/components/cart/CartProvider'
import { clearCheckoutDraft, clearCheckoutDraftsByKind } from '@/lib/checkout-draft'
import { bindCartToAccount, clearCart, describeCheckoutError } from '@/lib/cart-api'
import { notifyCartSynced, StoreApiError } from '@/lib/store-api'

export function CheckoutResumeClient() {
  const router = useRouter()
  const { cart, setCartDirect, beginCartWrite, getSessionEpoch, clearCartLocal } = useCart()
  const cartIdRef = useRef<string | null>(cart?.id ?? null)
  cartIdRef.current = cart?.id ?? null
  const startedRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const [conflictError, setConflictError] = useState<string | null>(null)
  const [resettingBag, setResettingBag] = useState(false)
  const [fatalError, setFatalError] = useState<string | null>(null)

  const handleStartFreshBag = async () => {
    if (resettingBag) return
    const epoch = beginCartWrite()
    const activeCartId = cartIdRef.current
    setResettingBag(true)
    try {
      await clearCart()
    } catch {
      // Clear local state and proceed to /shop even if cookie was already cleared
    } finally {
      setResettingBag(false)
      if (!mountedRef.current || getSessionEpoch() !== epoch) return
      if (activeCartId) {
        clearCheckoutDraft?.({ kind: 'cart', target: activeCartId })
      } else {
        clearCheckoutDraftsByKind?.('cart')
      }
      clearCartLocal()
      router.push('/shop')
    }
  }

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true

    void (async () => {
      const epoch = beginCartWrite()
      const interrupted = () => {
        if (!mountedRef.current) return true
        if (getSessionEpoch() === epoch) return false
        setFatalError('Your account changed. Please review your shopping bag before continuing.')
        return true
      }
      try {
        const res = await bindCartToAccount()
        if (interrupted()) return
        setCartDirect(res.cart, epoch)
        notifyCartSynced()
        router.replace('/checkout')
      } catch (err) {
        if (interrupted()) return
        if (err instanceof StoreApiError && err.status === 401) {
          router.replace('/account/login?next=%2Faccount%2Fcheckout-resume')
          return
        }
        if (
          err instanceof StoreApiError &&
          err.code === 'CART_OWNERSHIP_CONFLICT'
        ) {
          const activeCartId = cartIdRef.current
          if (activeCartId) {
            clearCheckoutDraft?.({ kind: 'cart', target: activeCartId })
          } else {
            clearCheckoutDraftsByKind?.('cart')
          }
          clearCartLocal()
          setConflictError(describeCheckoutError(err))
          return
        }
        setFatalError(describeCheckoutError(err))
      }
    })()
  }, [router, setCartDirect, beginCartWrite, getSessionEpoch, clearCartLocal])

  if (conflictError) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5">
          <div className="space-y-1.5">
            <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
              Shopping Bag Linked to Another Account
            </h1>
            <p className="m-0 text-sm text-[#595959] leading-relaxed">
              {conflictError}
            </p>
          </div>
          <Alert variant="warning" title="Choose How to Continue">
            To protect customer privacy, a bag already owned by another account
            cannot be transferred automatically.
          </Alert>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="primary"
              size="md"
              loading={resettingBag}
              data-testid="start-fresh-bag-button"
              onClick={() => void handleStartFreshBag()}
            >
              Start a Fresh Bag
            </Button>
            <ButtonLink href="/cart" variant="secondary" size="md">
              Return to Bag
            </ButtonLink>
            <ButtonLink href="/account" variant="secondary" size="md">
              Go to My Account
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  if (fatalError) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5">
          <Alert variant="danger" title="Could Not Resume Checkout">
            {fatalError}
          </Alert>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              size="md"
              onClick={() => router.replace('/checkout')}
            >
              Continue to Checkout
            </Button>
            <ButtonLink href="/cart" variant="secondary" size="md">
              Return to Bag
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  return (
    <PageContainer width="narrow">
      <Card padding="lg" className="my-12 text-center space-y-3">
        <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
        <p className="m-0 text-base font-semibold text-[#111111]">
          Connecting your shopping bag to your account…
        </p>
        <p className="m-0 text-xs text-[#666666]">
          You will be redirected to secure checkout automatically.
        </p>
      </Card>
    </PageContainer>
  )
}
