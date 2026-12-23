'use client'

import Link from 'next/link'
import { Check, Mail, MessageSquare, Sparkles } from 'lucide-react'
import { studioStages } from '@d4u/contracts/studio-order'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import {
  ORDER_TRACK_SIGN_IN_HREF,
  ORDER_TRACK_STAGE_LABELS,
  formatTrackMilestoneDate,
  orderGalleriesWithFocus,
  selectDistinctHeaderPreview,
  type ActiveOrderProgressTrackData,
} from '@/lib/order-progress-track'
import { StudioMediaPreview } from '@/components/account/StudioOrderMedia'
import { ButtonLink } from '@/components/ui/Button'

export interface OrderTrackViewProps {
  data: ActiveOrderProgressTrackData
}

export function OrderTrackView({ data }: OrderTrackViewProps) {
  const { order, focus_stage } = data
  const currentIndex = order.current_stage ? studioStages.indexOf(order.current_stage) : -1
  const orderedGalleries = orderGalleriesWithFocus(order.galleries, focus_stage)
  const headerPreviewUrl = selectDistinctHeaderPreview(order)
  const statusLabel =
    order.status ||
    (order.current_stage ? ORDER_TRACK_STAGE_LABELS[order.current_stage] : 'In Progress')

  return (
    <main
      data-testid="track-order-view"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10"
    >
      <div className="space-y-5 sm:space-y-6">
        {/* 1. Product status header card */}
        <section
          data-testid="track-order-header"
          className="rounded-xl border border-[#E5E2DC] bg-white p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
              CUSTOM ORDER PROGRESS
            </p>
            <span
              data-testid="track-status-badge"
              className="inline-flex items-center rounded-full bg-[#0B0B0B] px-3 py-1 text-xs font-medium text-white"
            >
              {statusLabel}
            </span>
          </div>

          <div className="mt-4 flex items-center gap-4">
            {headerPreviewUrl ? (
              <StudioMediaPreview
                item={{ type: 'image', url: headerPreviewUrl }}
                label={`${order.title} preview`}
                triggerClassName="relative h-16 w-16 shrink-0 cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] sm:h-20 sm:w-20"
              />
            ) : null}
            <div className="min-w-0 flex-1 space-y-1.5">
              <h1 className="break-words text-2xl font-semibold leading-tight tracking-[-0.02em] text-[#0B0B0B] sm:text-3xl">
                {order.title || 'Custom jewelry'}
              </h1>
              {order.order_no ? (
                <p className="text-sm text-[#595959]">
                  Order No.{' '}
                  <span
                    data-testid="track-order-number"
                    className="font-mono font-medium tracking-[0.02em] text-[#111111] tabular-nums"
                  >
                    {order.order_no}
                  </span>
                </p>
              ) : null}
            </div>
          </div>
        </section>

        {/* 2. 6-step crafting progress stepper */}
        <section
          data-testid="track-progress-stepper"
          aria-labelledby="track-progress-heading"
          className="rounded-xl border border-[#E5E2DC] bg-white p-5 sm:p-6"
        >
          <h2
            id="track-progress-heading"
            className="text-base font-semibold tracking-[-0.01em] text-[#0B0B0B] sm:text-lg"
          >
            Crafting Milestones
          </h2>

          <ol className="mt-5 sm:grid sm:grid-cols-6 sm:gap-2">
            {studioStages.map((stage, index) => {
              const isActive = currentIndex === index
              const isCompleted = currentIndex > index
              const updatedRaw = order.stage_updates[stage]
              const formattedDate = updatedRaw ? formatTrackMilestoneDate(updatedRaw) : ''
              const stepState = isActive ? 'active' : isCompleted ? 'completed' : 'upcoming'

              return (
                <li
                  key={stage}
                  data-stage={stage}
                  data-state={stepState}
                  aria-current={isActive ? 'step' : undefined}
                  className="relative flex items-start gap-3.5 pb-5 last:pb-0 sm:flex-col sm:items-center sm:gap-2.5 sm:pb-0 sm:text-center"
                >
                  {index < studioStages.length - 1 ? (
                    <span
                      aria-hidden="true"
                      className={
                        'absolute left-[11px] top-[24px] h-[calc(100%-12px)] w-0.5 sm:left-[calc(50%+12px)] sm:top-[11px] sm:h-0.5 sm:w-[calc(100%-16px)] ' +
                        (isCompleted ? 'bg-[#B79759]' : 'bg-[#E5E2DC]')
                      }
                    />
                  ) : null}

                  <span
                    aria-hidden="true"
                    className={
                      'relative z-[1] flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ' +
                      (isActive
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] ring-4 ring-[#F1E9DA]'
                        : isCompleted
                          ? 'border-[#B79759] bg-[#B79759] text-white'
                          : 'border-[#D8D3CA] bg-white')
                    }
                  >
                    {isActive ? (
                      <span className="h-2 w-2 rounded-full bg-[#E5C485]" />
                    ) : isCompleted ? (
                      <Check size={12} strokeWidth={2.75} />
                    ) : null}
                  </span>

                  <div className="flex min-w-0 flex-1 items-baseline justify-between gap-2 pt-0.5 sm:block sm:w-full sm:pt-0">
                    <p
                      className={
                        isActive
                          ? 'text-sm font-semibold text-[#0B0B0B]'
                          : isCompleted
                            ? 'text-sm font-medium text-[#111111]'
                            : 'text-sm text-[#737373]'
                      }
                    >
                      {ORDER_TRACK_STAGE_LABELS[stage]}
                    </p>
                    {formattedDate ? (
                      <p className="shrink-0 text-xs text-[#696969] tabular-nums sm:mt-1">
                        <span className="sr-only">Updated </span>
                        <time dateTime={updatedRaw}>{formattedDate}</time>
                      </p>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>
        </section>

        {/* 3. Studio stage media galleries */}
        <section
          data-testid="track-studio-galleries"
          aria-labelledby="track-galleries-heading"
          className="rounded-xl border border-[#E5E2DC] bg-white p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="track-galleries-heading"
              className="text-base font-semibold tracking-[-0.01em] text-[#0B0B0B] sm:text-lg"
            >
              Studio Previews
            </h2>
            {orderedGalleries.length > 0 ? (
              <p className="text-xs text-[#696969]">
                Tap any photo or video to view full screen
              </p>
            ) : null}
          </div>

          {orderedGalleries.length === 0 ? (
            <div
              data-testid="track-galleries-empty"
              className="mt-4 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-5 py-8 text-center"
            >
              <p className="text-sm text-[#595959]">
                Studio previews will appear here as each crafting stage completes.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-5">
              {orderedGalleries.map((group) => (
                <div
                  key={group.kind}
                  data-testid={
                    group.isLatestUpdate ? 'track-gallery-focus' : `track-gallery-${group.kind}`
                  }
                  data-gallery-kind={group.kind}
                  className={
                    group.isLatestUpdate
                      ? 'rounded-xl border border-[#D8C7A6] bg-[#FAF7F0] p-4 sm:p-5'
                      : 'rounded-xl border border-[#E5E2DC] bg-white p-4 sm:p-5'
                  }
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#0B0B0B] sm:text-[15px]">
                        {group.label}
                      </h3>
                      {group.isLatestUpdate ? (
                        <span
                          data-testid="track-latest-update-badge"
                          className="inline-flex items-center gap-1 rounded-full bg-[#0B0B0B] px-2.5 py-0.5 text-[11px] font-medium text-white"
                        >
                          <Sparkles size={11} aria-hidden />
                          Latest Update
                        </span>
                      ) : null}
                    </div>
                    <span className="text-xs text-[#696969] tabular-nums">
                      {group.media.length === 1 ? '1 item' : `${group.media.length} items`}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                    {group.media.map((item, index) => (
                      <StudioMediaPreview
                        key={item.url}
                        item={item}
                        label={`${group.label} · ${index + 1}`}
                        videoLabel="Play video"
                        triggerClassName="relative aspect-square w-full cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#111111] text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B]"
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 4. Warm-stone sign-in & concierge guidance card */}
        <section
          data-testid="track-account-cta"
          className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-5 sm:p-6"
        >
          <div className="space-y-2">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[#0B0B0B] sm:text-lg">
              View full order details in your account
            </h2>
            <p className="text-sm leading-6 text-[#595959]">
              Sign in with the email address from your order to review payment milestones,
              shipping updates, and your complete custom jewelry collection anytime.
            </p>
          </div>

          <div className="mt-4">
            <ButtonLink
              href={ORDER_TRACK_SIGN_IN_HREF}
              prefetch={false}
              variant="primary"
              size="lg"
              className="w-full sm:w-auto"
              data-testid="track-signin-cta"
            >
              Sign in with your order email
            </ButtonLink>
          </div>

          <div className="mt-5 border-t border-[#E5E2DC] pt-4">
            <p className="text-sm font-semibold text-[#111111]">
              Need adjustments or have questions?
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <a
                href={SITE_CONTACT_CONFIG.email.href}
                className="inline-flex items-center gap-1.5 font-medium text-[#0B0B0B] underline underline-offset-4 hover:text-[#404040]"
              >
                <Mail size={15} aria-hidden />
                {SITE_CONTACT_CONFIG.email.displayValue}
              </a>
              <Link
                href="/contact"
                prefetch={false}
                className="inline-flex items-center gap-1.5 font-medium text-[#0B0B0B] underline underline-offset-4 hover:text-[#404040]"
              >
                <MessageSquare size={15} aria-hidden />
                Contact Support
              </Link>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
