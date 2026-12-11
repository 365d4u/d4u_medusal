'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  fetchAccountSession,
  sanitizeAccountNextPath,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { EmailFirstAuthCard } from './EmailFirstAuthCard'

export interface AccountLoginClientProps {
  googleClientId?: string | null
}

export function AccountLoginClient({
  googleClientId,
}: AccountLoginClientProps = {}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const rawNext = searchParams.get('next')
  const rawNotice = searchParams.get('reason')
  const safeNext = sanitizeAccountNextPath(rawNext, '/account')

  const [checkingSession, setCheckingSession] = useState(true)
  const redirectedRef = useRef(false)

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
        // Proceed to sign-in card if session probe fails.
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

  const handleAuthenticated = (_customer: AccountCustomerProfile) => {
    if (redirectedRef.current) return
    redirectedRef.current = true
    router.replace(safeNext)
    router.refresh()
  }

  return (
    <PageContainer width="narrow" className="space-y-8">
      {checkingSession ? (
        <div className="mx-auto w-full max-w-[440px]">
          <Card padding="lg" className="text-center space-y-3">
            <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
            <p className="text-xs text-[#595959]">Checking your session…</p>
          </Card>
        </div>
      ) : (
        <>
          <EmailFirstAuthCard
            onAuthenticated={handleAuthenticated}
            notice={notice}
            googleClientId={googleClientId}
          />
          <div className="mx-auto w-full max-w-[440px]">
            <ComplianceAssurance compact />
          </div>
        </>
      )}
    </PageContainer>
  )
}
