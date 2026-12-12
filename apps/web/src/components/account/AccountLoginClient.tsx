'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  fetchAccountSession,
  readLoginReturnParam,
  sanitizeAccountNextPath,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import { attachLocalCartAfterLogin } from '@/lib/cart-api'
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
  const { cart, setCartDirect, refreshCart, clearCartLocal } = useCart()
  const rawNext = readLoginReturnParam(searchParams)
  const rawNotice = searchParams.get('reason')
  const rawMode = searchParams.get('mode')
  const initialMode = rawMode === 'reset' ? 'reset' : 'email'
  const safeNext = sanitizeAccountNextPath(rawNext, '/account')
  const backLink = resolveLoginBackLink(rawNext)

  const [checkingSession, setCheckingSession] = useState(true)
  const redirectedRef = useRef(false)
  const cartRef = useRef(cart)
  cartRef.current = cart

  const notice =
    rawNotice === 'expired'
      ? 'Your session has expired. Please sign in again to continue.'
      : rawNotice === 'signed_out'
        ? 'You have signed out cleanly.'
        : rawNotice === 'already_signed_out'
          ? 'No active session was found on this browser. Local session data is cleared, and remote session revocation could not be confirmed.'
          : rawNotice === 'local_only'
            ? 'Signed out on this browser, though remote session revocation could not be confirmed.'
            : null

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const session = await fetchAccountSession()
        if (!active) return
        if (session.authenticated && session.customer) {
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
  }, [router, safeNext])

  const handleAuthenticated = async (_customer: AccountCustomerProfile) => {
    if (redirectedRef.current) return
    redirectedRef.current = true
    await attachLocalCartAfterLogin({
      hasLocalCart: Boolean(cartRef.current?.id),
      nextPath: safeNext,
      setCartDirect,
      refreshCart,
      clearCartLocal,
    })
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
          subtitle="Access custom order milestones, saved pieces, and insured checkout."
          onAuthenticated={(customer) => void handleAuthenticated(customer)}
          notice={notice}
          googleClientId={googleClientId}
          initialMode={initialMode}
        />
      )}
    </LoginAtelierShell>
  )
}
