import { Suspense } from 'react'
import type { Metadata } from 'next'
import { AccountLoginClient } from '@/components/account/AccountLoginClient'
import { LoginAtelierShell } from '@/components/account/LoginAtelierShell'
import { readLoginReturnParam } from '@/lib/account-api'
import { resolveRuntimeGoogleClientId } from '@/lib/google-auth-config'
import {
  resolveLoginBackLink,
  resolveLoginShowcaseImage,
} from '@/lib/login-showcase'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Sign In | 365D4U Account',
  description:
    'Sign in to your 365D4U fine jewelry account with a one-time email code, password, or Google.',
  referrer: 'no-referrer-when-downgrade',
  robots: { index: false, follow: false },
}

export default async function AccountLoginPage({
  searchParams,
}: {
  searchParams?: Promise<{
    next?: string | string[]
    redirect?: string | string[]
    returnTo?: string | string[]
    mode?: string | string[]
  }>
}) {
  const [resolvedSearchParams, showcaseImageUrl] = await Promise.all([
    searchParams ?? Promise.resolve(undefined),
    resolveLoginShowcaseImage(),
  ])
  const googleClientId = resolveRuntimeGoogleClientId()
  const rawNext = readLoginReturnParam(resolvedSearchParams)
  const fallbackBackLink = resolveLoginBackLink(rawNext)

  return (
    <Suspense
      fallback={
        <LoginAtelierShell
          showcaseImageUrl={showcaseImageUrl}
          backLink={fallbackBackLink}
        >
          <div role="status" className="py-12 text-center space-y-3">
            <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0D0D0D] animate-spin" />
            <p className="text-xs text-[#595959]">Preparing sign-in…</p>
          </div>
        </LoginAtelierShell>
      }
    >
      <AccountLoginClient
        googleClientId={googleClientId}
        showcaseImageUrl={showcaseImageUrl}
      />
    </Suspense>
  )
}
