import { unifiedCardEnabled } from '@/lib/unified-payment-bff'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { CardCheckoutClient } from '@/components/CardCheckoutClient'
import { PageContainer } from '@/components/layout/PageContainer'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { readCartSalesChannelFromCookieHeader } from '@/lib/cart-checkout-bff'
import { isSelfServeDepositEligible } from '@/lib/custom-product-pricing'
import {
  buildDepositCheckoutPath,
  fetchDepositCardPolicy,
} from '@/lib/deposit-checkout-policy'
import { loadCachedProductDetail } from '@/lib/pdp-server-loader'

export const dynamic = 'force-dynamic'

/**
 * Static brand-only metadata: NEVER expose customer email, deposit amounts,
 * or private payment credentials in HTML metadata or Open Graph previews.
 */
export const metadata: Metadata = {
  title: 'Custom Design Deposit · 365D4U | Custom365D',
  description: 'Complete your 365D4U custom jewelry design deposit securely.',
  openGraph: {
    title: 'Custom Design Deposit · 365D4U | Custom365D',
    description: 'Complete your 365D4U custom jewelry design deposit securely.',
    type: 'website',
    siteName: '365D4U | Custom365D',
  },
  twitter: {
    card: 'summary',
    title: 'Custom Design Deposit · 365D4U | Custom365D',
    description: 'Complete your 365D4U custom jewelry design deposit securely.',
  },
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function DirectDepositCheckoutPage({
  params,
}: {
  params: Promise<{ handle: string }>
}) {
  const [{ handle }, reqHeaders] = await Promise.all([params, headers()])
  if (await unifiedCardEnabled()) return <CardCheckoutClient key={handle} depositHandle={handle} unified />
  const cartSalesChannelId = readCartSalesChannelFromCookieHeader(
    reqHeaders.get('cookie')
  )

  const [resolution, paymentPolicy] = await Promise.all([
    loadCachedProductDetail(handle, cartSalesChannelId),
    fetchDepositCardPolicy(),
  ])

  if (resolution.kind === 'redirect') {
    const dest = resolution.destination
    if (dest.startsWith('/product/')) {
      const targetHandle = decodeURIComponent(
        dest.slice('/product/'.length).split(/[?#]/, 1)[0] ?? ''
      )
      const nextDepositPath = buildDepositCheckoutPath(targetHandle)
      if (nextDepositPath) {
        redirect(nextDepositPath)
      }
    }
  }

  if (resolution.kind !== 'match') {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Card
          padding="lg"
          className="mx-auto my-10 max-w-xl text-center space-y-5"
          data-testid="deposit-checkout-unavailable"
        >
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Custom Design Deposit
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            {resolution.kind === 'not_found'
              ? 'Custom Piece Not Found'
              : 'Unable to Load Deposit Checkout'}
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            {resolution.kind === 'not_found'
              ? 'This custom design could not be found or is no longer available for online deposit checkout.'
              : 'We could not load this custom piece right now. Please try again or request a custom quote from our concierge.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink href="/contact" variant="primary" className="w-full sm:w-auto">
              Request a Custom Quote
            </ButtonLink>
            <ButtonLink href="/shop" variant="secondary" className="w-full sm:w-auto">
              Browse Jewelry
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  const { product } = resolution
  const depositCents = product.customPricing?.deposit_cents ?? null
  if (
    !isSelfServeDepositEligible(product) ||
    typeof depositCents !== 'number' ||
    depositCents <= 0
  ) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Card
          padding="lg"
          className="mx-auto my-10 max-w-xl text-center space-y-5"
          data-testid="deposit-checkout-unavailable"
        >
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Custom Design Deposit
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Online Deposit Unavailable
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            Online deposit checkout is not currently enabled for this piece. Request a custom quote and our jewelry concierge will assist you directly.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink href="/contact" variant="primary" className="w-full sm:w-auto">
              Request a Custom Quote
            </ButtonLink>
            <ButtonLink
              href={`/product/${encodeURIComponent(product.handle)}`}
              variant="secondary"
              className="w-full sm:w-auto"
            >
              Back to Piece
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  const thumbnail =
    product.media.find((m) => m.type === 'image')?.url ??
    product.media.find((m) => m.posterUrl)?.posterUrl ??
    null

  return (
    <CardCheckoutClient
      key={`deposit:${product.id}`}
      depositProduct={{
        id: product.id,
        handle: product.handle,
        title: product.title,
        thumbnail,
        depositCents,
        estimatedTotalMinCents:
          product.customPricing?.estimated_total_min_cents ?? null,
        estimatedTotalMaxCents:
          product.customPricing?.estimated_total_max_cents ?? null,
        currencyCode: (
          product.customPricing?.currency_code ||
          product.currencyCode ||
          'usd'
        ).toLowerCase(),
        paymentPolicy: paymentPolicy ?? undefined,
      }}
    />
  )
}
