'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  fetchAccountSession,
  mergeGuestFavoritesAfterAuth,
  readLoginReturnParam,
  sanitizeAccountNextPath,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import { attachLocalCartAfterLogin } from '@/lib/cart-api'
import {
  resolveLoginNotice,
  stripLoginReasonFromUrl,
  type LoginNotice,
} from '@/lib/login-notice'
import { resolveLoginBackLink } from '@/lib/login-showcase'
import { useCart } from '@/components/cart/CartProvider'
import { EmailFirstAuthCard } from './EmailFirstAuthCard'
import { LoginAtelierShell } from './LoginAtelierShell'

export interface AccountLoginClientProps {
  googleClientId?: string | null
  showcaseImageUrl?: string | null
}

export function AccountLoginClient({
  googleClientId,
  showcaseImageUrl,
}: AccountLoginClientProps = {}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setCartDirect, refreshCart, clearCartLocal, beginCartWrite, getSessionEpoch } = useCart()
  const rawNext = readLoginReturnParam(searchParams)
  const rawReason = searchParams.get('reason')
  const hasReasonParam = searchParams.has('reason')
  const rawMode = searchParams.get('mode')
  const initialMode = rawMode === 'reset' ? 'reset' : 'email'
  const safeNext = sanitizeAccountNextPath(rawNext, '/account')
  const backLink = resolveLoginBackLink(rawNext)

  const [loginNotice, setLoginNotice] = useState<LoginNotice | null>(() =>
    resolveLoginNotice(rawReason)
  )
  const [checkingSession, setCheckingSession] = useState(true)
  const redirectedRef = useRef(false)

  useEffect(() => {
    if (!hasReasonParam) return
    const resolved = resolveLoginNotice(rawReason)
    if (resolved) {
      setLoginNotice((prev) =>
        prev &&
        prev.message === resolved.message &&
        prev.variant === resolved.variant
          ? prev
          : resolved
      )
    }
    if (typeof window === 'undefined') return
    const cleanedUrl = stripLoginReasonFromUrl(window.location.href)
    if (cleanedUrl) {
      window.history.replaceState(window.history.state, '', cleanedUrl)
    }
  }, [hasReasonParam, rawReason])

  const handleDismissNotice = useCallback(() => {
    setLoginNotice(null)
  }, [])

  useEffect(() => {
    let active = true
    const epoch = getSessionEpoch()
    void (async () => {
      try {
        const session = await fetchAccountSession()
        if (!active || epoch !== getSessionEpoch()) return
        if (session.authenticated && session.customer) {
          void mergeGuestFavoritesAfterAuth({ customerId: session.customer.id })
          redirectedRef.current = true
          router.replace(safeNext)
          return
        }
      } catch {
        // Proceed to sign-in workspace if session probe fails.
      } finally {
        if (active && !redirectedRef.current) {
          setCheckingSession(false)
        }
      }
    })()
    return () => {
      active = false
    }
  }, [getSessionEpoch, router, safeNext])

  const handleAuthenticated = async (customer: AccountCustomerProfile) => {
    if (redirectedRef.current) return
    redirectedRef.current = true
    const epoch = beginCartWrite()
    const sessionChanged = () => getSessionEpoch() !== epoch
    void mergeGuestFavoritesAfterAuth({ customerId: customer.id })
    await attachLocalCartAfterLogin({
      nextPath: safeNext,
      sessionChanged,
      setCartDirect: (cart) => setCartDirect(cart, epoch),
      refreshCart,
      clearCartLocal: reason => reason === 'conflict' ? setCartDirect(null, epoch) : clearCartLocal(),
    })
    if (sessionChanged()) {
      redirectedRef.current = false
      return
    }
    router.replace(safeNext)
    router.refresh()
  }

  return (
    <LoginAtelierShell
      showcaseImageUrl={showcaseImageUrl}
      backLink={backLink}
    >
      {checkingSession ? (
        <div
          role="status"
          className="py-12 text-center space-y-3"
        >
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0D0D0D] animate-spin" />
          <p className="text-xs text-[#595959]">Checking your session…</p>
        </div>
      ) : (
        <EmailFirstAuthCard
          variant="frameless"
          subtitle="Track your orders, saved pieces, and checkout faster."
          existingOrderHint={
            <>
              <strong className="font-semibold text-[#0D0D0D]">Already ordered with us?</strong>{' '}
              Simply sign in with the email registered to your order—no password needed.
            </>
          }
          onAuthenticated={(customer) => void handleAuthenticated(customer)}
          notice={loginNotice?.message ?? null}
          noticeVariant={loginNotice?.variant ?? 'warning'}
          onDismissNotice={handleDismissNotice}
          googleClientId={googleClientId}
          initialMode={initialMode}
        />
      )}
    </LoginAtelierShell>
  )
}
