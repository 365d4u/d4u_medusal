import type { Metadata } from 'next'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { ConciergeCardLookup } from '@/components/ConciergeCardLookup'
import { PageContainer } from '@/components/layout/PageContainer'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

export const metadata: Metadata = {
  title: 'Secure Payment · 365D4U | Custom365D',
  description:
    'Enter your 365D4U fine jewelry payment link or access token to review your pieces and complete payment securely.',
  openGraph: {
    title: 'Secure Payment · 365D4U | Custom365D',
    description:
      'Complete your 365D4U fine jewelry order payment securely.',
    type: 'website',
    siteName: '365D4U | Custom365D',
  },
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function PayEntryPage() {
  return (
    <PageContainer width="narrow" className="space-y-8">
      <Card padding="lg" className="space-y-6">
        <div className="space-y-3">
          <Badge variant="dark">Direct Concierge Checkout</Badge>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-[-0.03em] text-[#0B0B0B]">
            Open Your Payment Link
          </h1>
          <p className="text-sm sm:text-base text-[#595959] leading-relaxed">
            Paste the private payment link (for example{' '}
            <span className="font-mono text-xs text-[#111111]">/pay/&lt;token&gt;</span>)
            or access token shared by your 365D4U jewelry advisor to review your order or custom pieces and complete payment securely.
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6]/75 p-4 sm:p-5">
          <ConciergeCardLookup />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#E5E5E5] text-xs text-[#595959]">
          <div className="space-y-1">
            <p className="font-semibold text-[#0B0B0B]">
              Accepted Link Formats
            </p>
            <p className="leading-relaxed">
              Paste either the complete <span className="font-mono text-[#111111]">/pay/&lt;token&gt;</span> payment card or invoice URL sent by your concierge, or the access token directly.
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-[#0B0B0B]">
              Tracking an Existing Order?
            </p>
            <p className="leading-relaxed">
              Sign in with the order owner&apos;s email to view 4-stage progress, 3D previews, shipping details, and remaining balances.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
          <ButtonLink href="/account/custom-orders" variant="secondary" size="md">
            Go to My Custom Orders
          </ButtonLink>
          <a
            href="mailto:support@custom365d.com"
            className="text-xs font-medium text-[#595959] underline underline-offset-4 hover:text-[#0B0B0B] text-center sm:text-right"
          >
            Need a fresh link? Contact support@custom365d.com
          </a>
        </div>
      </Card>

      <ComplianceAssurance compact />
    </PageContainer>
  )
}
