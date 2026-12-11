import { Suspense } from 'react'
import type { Metadata } from 'next'
import { AccountLoginClient } from '@/components/account/AccountLoginClient'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'
import { resolveRuntimeGoogleClientId } from '@/lib/google-auth-config'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Sign In | 365D4U Account',
  description:
    'Sign in to your 365D4U fine jewelry account with a one-time email code, password, or Google.',
  referrer: 'no-referrer-when-downgrade',
  robots: { index: false, follow: false },
}

export default function AccountLoginPage() {
  const googleClientId = resolveRuntimeGoogleClientId()

  return (
    <Suspense
      fallback={
        <PageContainer width="narrow">
          <div className="mx-auto w-full max-w-[440px]">
            <Card padding="lg" className="text-center space-y-3">
              <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
              <p className="text-xs text-[#595959]">Preparing sign-in…</p>
            </Card>
          </div>
        </PageContainer>
      }
    >
      <AccountLoginClient googleClientId={googleClientId} />
    </Suspense>
  )
}
