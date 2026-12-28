import Link from 'next/link'
import { Clock, Mail, ShieldCheck } from 'lucide-react'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { ORDER_TRACK_SIGN_IN_HREF } from '@/lib/order-progress-track'
import { ButtonLink } from '@/components/ui/Button'

export interface OrderTrackExpiredViewProps {
  variant?: 'expired' | 'unavailable'
}

export function OrderTrackExpiredView({
  variant = 'expired',
}: OrderTrackExpiredViewProps) {
  const isUnavailable = variant === 'unavailable'

  return (
    <main
      data-testid="track-expired-view"
      className="mx-auto w-full max-w-xl flex-1 px-4 py-10 sm:px-6 sm:py-16"
    >
      <section className="rounded-xl border border-[#E5E2DC] bg-white p-6 sm:p-8">
        <div className="mb-5 flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B]"
          >
            {isUnavailable ? <Clock size={20} /> : <ShieldCheck size={20} />}
          </span>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
            Custom Order Progress
          </p>
        </div>

        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[#0B0B0B] sm:text-[28px]">
          {isUnavailable
            ? 'Progress update is temporarily unavailable'
            : 'This progress link has expired'}
        </h1>

        <p className="mt-3 text-sm leading-6 text-[#595959] sm:text-[15px]">
          {isUnavailable
            ? 'We could not load your crafting progress right now. Please try again in a moment, or sign in with the email address from your order to view all of your orders and updates.'
            : 'To protect your privacy, order progress links automatically expire and are no longer valid. Sign in with the email address used on your order to view your complete order history and crafting milestones anytime.'}
        </p>

        <div className="mt-6">
          <ButtonLink
            href={ORDER_TRACK_SIGN_IN_HREF}
            prefetch={false}
            variant="primary"
            size="lg"
            fullWidth
            data-testid="track-expired-signin-cta"
          >
            Sign in with your order email
          </ButtonLink>
        </div>

        <div className="mt-6 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-5">
          <p className="text-sm font-semibold text-[#111111]">
            Need adjustments or have questions?
          </p>
          <p className="mt-1.5 text-sm leading-6 text-[#595959]">
            Email our jewelry concierge at{' '}
            <a
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#0B0B0B] underline underline-offset-4 hover:text-[#404040]"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </a>{' '}
            or visit{' '}
            <Link
              href="/contact"
              prefetch={false}
              className="font-medium text-[#0B0B0B] underline underline-offset-4 hover:text-[#404040]"
            >
              Contact Support
            </Link>
            .
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-[#595959]">
            <a
              href={SITE_CONTACT_CONFIG.email.href}
              className="inline-flex items-center gap-1.5 font-medium text-[#111111] hover:underline"
            >
              <Mail size={14} aria-hidden />
              {SITE_CONTACT_CONFIG.email.displayValue}
            </a>
          </div>
        </div>
      </section>
    </main>
  )
}
