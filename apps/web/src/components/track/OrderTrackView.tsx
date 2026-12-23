'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as Dialog from '@radix-ui/react-dialog'
import {
  AlertCircle,
  Check,
  Copy,
  Mail,
  MessageSquare,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import { studioStages } from '@d4u/contracts/studio-order'
import { StudioMediaPreview } from '@/components/account/StudioOrderMedia'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { Button, ButtonLink } from '@/components/ui/Button'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import {
  ORDER_TRACK_SIGN_IN_HREF,
  ORDER_TRACK_STAGE_LABELS,
  computeTrackSummary,
  formatTrackMilestoneDate,
  formatTrackUsd,
  orderGalleriesWithFocus,
  sanitizeConfirmResponse,
  sanitizeTrackPaymentUrl,
  type ActiveOrderProgressTrackData,
  type OrderProgressTrackItem,
} from '@/lib/order-progress-track'

export interface OrderTrackViewProps {
  trackKey: string
  data: ActiveOrderProgressTrackData
}

interface ContactTarget {
  orderNo: string
  productTitle: string
}

type BannerState =
  | null
  | { kind: 'payment_pending'; message: string }
  | { kind: 'error'; message: string }

function getItemContinueTotal(
  item: OrderProgressTrackItem,
  allItems: readonly OrderProgressTrackItem[]
): { amountCents: number; combinedCount: number } {
  if (!item.payment_url) {
    return { amountCents: item.next_amount_cents, combinedCount: 1 }
  }
  const shared = allItems.filter(
    (candidate) =>
      candidate.status === 'confirmed_unpaid' &&
      candidate.payment_url !== null &&
      candidate.payment_url === item.payment_url
  )
  if (shared.length <= 1) {
    return { amountCents: item.next_amount_cents, combinedCount: 1 }
  }
  return {
    amountCents: shared.reduce((sum, entry) => sum + entry.next_amount_cents, 0),
    combinedCount: shared.length,
  }
}

export function OrderTrackView({ trackKey, data }: OrderTrackViewProps) {
  const router = useRouter()
  const [trackData, setTrackData] = useState<ActiveOrderProgressTrackData>(data)
  const [busyScope, setBusyScope] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [banner, setBanner] = useState<BannerState>(null)
  const [contactTarget, setContactTarget] = useState<ContactTarget | null>(null)
  const [copiedOrderNo, setCopiedOrderNo] = useState(false)
  const navigatedToPayRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setTrackData(data)
    setRefreshing(false)
  }, [data])

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted || navigatedToPayRef.current) {
        navigatedToPayRef.current = false
        setBusyScope(null)
        setRefreshing(true)
        router.refresh()
      }
    }
    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        navigatedToPayRef.current
      ) {
        navigatedToPayRef.current = false
        setBusyScope(null)
        setRefreshing(true)
        router.refresh()
      }
    }
    window.addEventListener('pageshow', handlePageShow)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('pageshow', handlePageShow)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [router])

  const summary = useMemo(
    () => computeTrackSummary(trackData.items),
    [trackData.items]
  )
  const isMulti = trackData.items.length > 1
  const allCompleted = useMemo(
    () =>
      trackData.items.every(
        (item) => item.status === 'paid' || item.status === 'confirmed_no_payment'
      ),
    [trackData.items]
  )
  const remainingUnpaidCount = summary.pending_count + summary.confirmed_unpaid_count

  const handleRefreshStatus = useCallback(() => {
    setBanner(null)
    setRefreshing(true)
    router.refresh()
  }, [router])

  const navigateToPayment = useCallback((rawUrl: string) => {
    const safeUrl = sanitizeTrackPaymentUrl(rawUrl)
    if (!safeUrl) {
      setBanner({
        kind: 'error',
        message: 'Unable to open checkout right now. Please refresh and try again.',
      })
      return
    }
    navigatedToPayRef.current = true
    window.location.assign(safeUrl)
  }, [])

  const submitConfirmation = useCallback(
    async (
      mode: 'single' | 'all',
      itemId?: string
    ) => {
      const scope = mode === 'all' ? 'all' : (itemId ?? 'single')
      if (busyScope !== null) return
      setBusyScope(scope)
      setBanner(null)

      try {
        const requestBody =
          mode === 'single' && itemId
            ? { token: trackKey, mode: 'single' as const, item_ids: [itemId] }
            : { token: trackKey, mode: 'all' as const }

        const response = await fetch('/api/track/confirm', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(requestBody),
        })

        if (response.status === 410 || response.status === 404) {
          router.replace('/track/expired')
          return
        }

        if (response.status === 409) {
          const errBody = (await response.json().catch(() => null)) as {
            code?: string
          } | null
          if (errBody?.code === 'OWNER_CHANGED') {
            setBanner({
              kind: 'error',
              message:
                'This order update has changed. Please refresh to view the latest status.',
            })
          } else {
            setBanner({
              kind: 'payment_pending',
              message:
                'A payment is currently in progress. Please wait a moment for it to finish, then refresh to check the latest status.',
            })
          }
          setBusyScope(null)
          return
        }

        if (response.status === 429) {
          setBanner({
            kind: 'error',
            message: 'Too many requests in a short time. Please wait a moment and try again.',
          })
          setBusyScope(null)
          return
        }

        if (!response.ok) {
          setBanner({
            kind: 'error',
            message:
              'We could not complete your confirmation right now. Please try again in a moment.',
          })
          setBusyScope(null)
          return
        }

        const rawJson: unknown = await response.json().catch(() => null)
        const confirmed = sanitizeConfirmResponse(rawJson)
        if (!confirmed) {
          setBanner({
            kind: 'error',
            message: 'Received an unexpected response. Please refresh and try again.',
          })
          setBusyScope(null)
          return
        }

        const confirmedSet = new Set(confirmed.item_ids)
        const nowIso = new Date().toISOString()

        if (confirmed.status === 'confirmed_unpaid' && confirmed.payment_url) {
          setTrackData((prev) => {
            const nextItems = prev.items.map((item) => {
              if (!confirmedSet.has(item.item_id) || item.status === 'paid') {
                return item
              }
              if (item.next_amount_cents === 0) {
                return {
                  ...item,
                  status: 'confirmed_no_payment' as const,
                  confirmed_at: item.confirmed_at ?? nowIso,
                  payment_url: null,
                }
              }
              return {
                ...item,
                status: 'confirmed_unpaid' as const,
                confirmed_at: item.confirmed_at ?? nowIso,
                payment_url: confirmed.payment_url,
              }
            })
            return {
              ...prev,
              items: nextItems,
              summary: computeTrackSummary(nextItems),
            }
          })
          navigateToPayment(confirmed.payment_url)
          return
        }

        if (confirmed.status === 'confirmed_no_payment') {
          setTrackData((prev) => {
            const nextItems = prev.items.map((item) => {
              if (!confirmedSet.has(item.item_id) || item.status === 'paid') {
                return item
              }
              return {
                ...item,
                status: 'confirmed_no_payment' as const,
                confirmed_at: item.confirmed_at ?? nowIso,
                payment_url: null,
              }
            })
            return {
              ...prev,
              items: nextItems,
              summary: computeTrackSummary(nextItems),
            }
          })
          setBusyScope(null)
          return
        }

        if (confirmed.status === 'paid') {
          setTrackData((prev) => {
            const nextItems = prev.items.map((item) => {
              if (!confirmedSet.has(item.item_id)) return item
              return {
                ...item,
                status: 'paid' as const,
                paid_at: item.paid_at ?? nowIso,
                payment_url: null,
              }
            })
            return {
              ...prev,
              items: nextItems,
              summary: computeTrackSummary(nextItems),
            }
          })
          setBusyScope(null)
          return
        }

        setBusyScope(null)
      } catch {
        setBanner({
          kind: 'error',
          message:
            'Network connection was interrupted. Please check your connection and try again.',
        })
        setBusyScope(null)
      }
    },
    [busyScope, navigateToPayment, router, trackKey]
  )

  const handleCopyOrderNo = useCallback(async (orderNo: string) => {
    if (!orderNo) return
    try {
      await navigator.clipboard.writeText(orderNo)
      setCopiedOrderNo(true)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedOrderNo(false), 2200)
    } catch {
      // Fallback: keep order number selectable in the dialog.
    }
  }, [])

  const openContactDialog = useCallback((item: OrderProgressTrackItem) => {
    setCopiedOrderNo(false)
    setContactTarget({
      orderNo: item.order_no,
      productTitle: item.product_title,
    })
  }, [])

  const approveAllLabel = useMemo(() => {
    if (summary.remaining_amount_cents > 0) {
      if (summary.pending_count === 0 && summary.confirmed_unpaid_count > 0) {
        return `Continue to Payment (${formatTrackUsd(summary.remaining_amount_cents)})`
      }
      return `Approve All & Pay ${formatTrackUsd(summary.remaining_amount_cents)}`
    }
    return 'Approve All Designs'
  }, [summary])

  return (
    <main
      data-testid="track-order-view"
      className={`mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10 ${
        isMulti && !allCompleted ? 'pb-28 sm:pb-10' : ''
      }`}
    >
      <div className="space-y-5 sm:space-y-6">
        {/* Multi-piece summary bar (shown when 2+ pieces are in this update) */}
        {isMulti ? (
          <section
            data-testid="track-multi-summary"
            className="rounded-xl border border-[#E5E2DC] bg-white p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
                CUSTOM ORDER PROGRESS
              </p>
              <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-1 text-xs font-medium text-[#0B0B0B] tabular-nums">
                {summary.total_items} Pieces
              </span>
            </div>

            <h1 className="mt-2.5 text-2xl font-semibold leading-tight tracking-[-0.02em] text-[#0B0B0B] sm:text-3xl">
              Your Custom Jewelry Updates
            </h1>

            <div className="mt-4 grid grid-cols-3 gap-2.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 sm:p-4">
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#696969]">
                  Pieces
                </p>
                <p
                  data-testid="track-summary-total-items"
                  className="mt-0.5 text-base font-semibold text-[#0B0B0B] tabular-nums sm:text-lg"
                >
                  {summary.total_items}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#696969]">
                  Awaiting Action
                </p>
                <p
                  data-testid="track-summary-remaining-count"
                  className="mt-0.5 text-base font-semibold text-[#0B0B0B] tabular-nums sm:text-lg"
                >
                  {remainingUnpaidCount}
                </p>
              </div>
              <div className="min-w-0 text-right">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#696969]">
                  Remaining Due
                </p>
                <p
                  data-testid="track-summary-remaining-amount"
                  className="mt-0.5 text-base font-semibold text-[#0B0B0B] tabular-nums sm:text-lg"
                >
                  {formatTrackUsd(summary.remaining_amount_cents, {
                    compactZero: true,
                  })}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {allCompleted ? (
                <div
                  data-testid="track-all-complete-badge"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-2 text-sm font-semibold text-[#15803D]"
                >
                  <Check size={16} strokeWidth={2.5} aria-hidden />
                  <span>
                    {summary.paid_count > 0
                      ? 'All Pieces Approved & Paid'
                      : 'All Designs Approved'}
                  </span>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  disabled={busyScope !== null}
                  onClick={() => void submitConfirmation('all')}
                  data-testid="track-approve-all-btn"
                  className="w-full sm:w-auto tabular-nums"
                >
                  {busyScope === 'all' ? 'Preparing...' : approveAllLabel}
                </Button>
              )}

              {summary.paid_count > 0 && !allCompleted ? (
                <p className="text-xs text-[#595959] tabular-nums">
                  {summary.paid_count} of {summary.total_items} already paid · only remaining
                  unpaid pieces are included
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* 409 PAYMENT_PENDING or transient error alert */}
        {banner ? (
          <div
            role="alert"
            data-testid={
              banner.kind === 'payment_pending'
                ? 'track-payment-pending-banner'
                : 'track-error-banner'
            }
            className={
              banner.kind === 'payment_pending'
                ? 'rounded-xl border border-[#B45309]/35 bg-[#FFFBEB] p-4 sm:p-5 text-[#111111]'
                : 'rounded-xl border border-[#B91C1C]/30 bg-[#FEF2F2] p-4 sm:p-5 text-[#111111]'
            }
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle
                  size={18}
                  aria-hidden
                  className={
                    banner.kind === 'payment_pending'
                      ? 'mt-0.5 shrink-0 text-[#B45309]'
                      : 'mt-0.5 shrink-0 text-[#B91C1C]'
                  }
                />
                <p className="text-sm leading-6 text-[#111111]">{banner.message}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={refreshing}
                onClick={handleRefreshStatus}
                data-testid="track-refresh-status-btn"
                className="shrink-0 self-start sm:self-center"
              >
                <RefreshCw
                  size={14}
                  aria-hidden
                  className={refreshing ? 'animate-spin' : ''}
                />
                {refreshing ? 'Refreshing...' : 'Refresh Status'}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Product cards */}
        {trackData.items.map((item, itemIndex) => {
          const currentIndex = item.current_stage
            ? studioStages.indexOf(item.current_stage)
            : -1
          const orderedGalleries = orderGalleriesWithFocus(
            item.media_groups,
            item.focus_stage
          )
          const stageBadgeLabel = item.current_stage
            ? ORDER_TRACK_STAGE_LABELS[item.current_stage]
            : 'In Progress'
          const timelineMap = new Map(
            item.timeline.map((step) => [step.stage, step.updated_at])
          )
          const milestoneText =
            item.milestone_label ??
            (item.next_amount_cents > 0 ? 'Milestone Payment' : 'Design Confirmation')
          const amountText = formatTrackUsd(item.next_amount_cents, {
            compactZero: true,
          })
          const continueInfo = getItemContinueTotal(item, trackData.items)
          const isItemBusy = busyScope === item.item_id
          const anyBusy = busyScope !== null
          const HeadingTag = isMulti ? 'h2' : 'h1'

          return (
            <article
              key={item.item_id}
              data-testid={`track-item-card-${item.item_id}`}
              className="space-y-4 rounded-xl border border-[#E5E2DC] bg-white p-5 sm:space-y-5 sm:p-6"
            >
              {/* 1. Product header */}
              <div data-testid="track-order-header">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
                    {isMulti
                      ? `PIECE ${itemIndex + 1} OF ${trackData.items.length}`
                      : 'CUSTOM ORDER PROGRESS'}
                  </p>
                  <span
                    data-testid="track-status-badge"
                    className="inline-flex items-center rounded-full bg-[#0B0B0B] px-3 py-1 text-xs font-medium text-white"
                  >
                    {stageBadgeLabel}
                  </span>
                </div>

                <div className="mt-4 flex items-center gap-4">
                  {item.thumbnail_url ? (
                    <StudioMediaPreview
                      item={{ type: 'image', url: item.thumbnail_url }}
                      label={`${item.product_title} preview`}
                      triggerClassName="relative h-16 w-16 shrink-0 cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] sm:h-20 sm:w-20"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <HeadingTag className="break-words text-xl font-semibold leading-tight tracking-[-0.02em] text-[#0B0B0B] sm:text-2xl">
                      {item.product_title || 'Custom jewelry'}
                    </HeadingTag>
                    {item.order_no ? (
                      <p className="text-sm text-[#595959]">
                        Order No.{' '}
                        <span
                          data-testid="track-order-number"
                          className="font-mono font-medium tracking-[0.02em] text-[#111111] tabular-nums"
                        >
                          {item.order_no}
                        </span>
                      </p>
                    ) : null}
                  </div>
                </div>

                {/* Milestone fee & confirmation summary pill */}
                <div
                  data-testid={`track-item-milestone-${item.item_id}`}
                  className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#696969]">
                      Current Step
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-[#0B0B0B] tabular-nums">
                      {milestoneText} · {amountText}
                    </p>
                  </div>
                  {item.status === 'paid' ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-3 py-1 text-xs font-semibold text-[#15803D]">
                      <Check size={13} strokeWidth={2.5} aria-hidden />
                      Paid
                    </span>
                  ) : item.status === 'confirmed_no_payment' ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-3 py-1 text-xs font-semibold text-[#15803D]">
                      <Check size={13} strokeWidth={2.5} aria-hidden />
                      Approved
                    </span>
                  ) : item.status === 'confirmed_unpaid' ? (
                    <span className="inline-flex items-center rounded-full border border-[#B45309]/30 bg-[#FFFBEB] px-3 py-1 text-xs font-semibold text-[#B45309]">
                      Awaiting Payment
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-xs font-medium text-[#111111]">
                      Awaiting Your Review
                    </span>
                  )}
                </div>
              </div>

              {/* 2. 6-step crafting progress stepper */}
              <section
                data-testid="track-progress-stepper"
                aria-label={`Crafting Milestones for ${item.order_no || item.product_title}`}
                className="border-t border-[#E5E2DC] pt-4 sm:pt-5"
              >
                <h3 className="text-base font-semibold tracking-[-0.01em] text-[#0B0B0B]">
                  Crafting Milestones
                </h3>

                <ol className="mt-4 sm:grid sm:grid-cols-6 sm:gap-2">
                  {studioStages.map((stage, index) => {
                    const isActive = currentIndex === index
                    const isCompleted = currentIndex > index
                    const updatedRaw = timelineMap.get(stage) ?? null
                    const formattedDate = updatedRaw
                      ? formatTrackMilestoneDate(updatedRaw)
                      : ''
                    const stepState = isActive
                      ? 'active'
                      : isCompleted
                        ? 'completed'
                        : 'upcoming'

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
                              <time dateTime={updatedRaw ?? undefined}>
                                {formattedDate}
                              </time>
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
                aria-label={`Studio Previews for ${item.order_no || item.product_title}`}
                className="border-t border-[#E5E2DC] pt-4 sm:pt-5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-base font-semibold tracking-[-0.01em] text-[#0B0B0B]">
                    Studio Previews
                  </h3>
                  {orderedGalleries.length > 0 ? (
                    <p className="text-xs text-[#696969]">
                      Tap any photo or video to view full screen
                    </p>
                  ) : null}
                </div>

                {orderedGalleries.length === 0 ? (
                  <div
                    data-testid="track-galleries-empty"
                    className="mt-4 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-5 py-7 text-center"
                  >
                    <p className="text-sm text-[#595959]">
                      Studio previews will appear here as each crafting stage completes.
                    </p>
                  </div>
                ) : (
                  <div className="mt-4 space-y-4">
                    {orderedGalleries.map((group) => (
                      <div
                        key={group.kind}
                        data-testid={
                          group.isLatestUpdate
                            ? 'track-gallery-focus'
                            : `track-gallery-${group.kind}`
                        }
                        data-gallery-kind={group.kind}
                        className={
                          group.isLatestUpdate
                            ? 'rounded-xl border border-[#D8C7A6] bg-[#FAF7F0] p-4'
                            : 'rounded-xl border border-[#E5E2DC] bg-white p-4'
                        }
                      >
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-sm font-semibold text-[#0B0B0B]">
                              {group.label}
                            </h4>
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
                            {group.media.length === 1
                              ? '1 item'
                              : `${group.media.length} items`}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                          {group.media.map((mediaItem, index) => (
                            <StudioMediaPreview
                              key={mediaItem.url}
                              item={mediaItem}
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

              {/* 4. Per-piece confirmation / payment + revision contact actions */}
              <div className="border-t border-[#E5E2DC] pt-4 sm:pt-5">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                    {item.status === 'pending' ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="lg"
                        disabled={anyBusy}
                        onClick={() =>
                          void submitConfirmation('single', item.item_id)
                        }
                        data-testid={`track-item-action-${item.item_id}`}
                        className="w-full sm:w-auto tabular-nums"
                      >
                        {isItemBusy
                          ? 'Confirming...'
                          : item.next_amount_cents > 0
                            ? `Approve & Pay ${formatTrackUsd(item.next_amount_cents)}`
                            : 'Approve Design'}
                      </Button>
                    ) : item.status === 'confirmed_unpaid' ? (
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2.5">
                        <Button
                          type="button"
                          variant="primary"
                          size="lg"
                          disabled={anyBusy}
                          onClick={() => {
                            if (item.payment_url) {
                              navigateToPayment(item.payment_url)
                            } else {
                              void submitConfirmation('single', item.item_id)
                            }
                          }}
                          data-testid={`track-item-action-${item.item_id}`}
                          className="w-full sm:w-auto tabular-nums"
                        >
                          {isItemBusy
                            ? 'Opening Payment...'
                            : `Continue to Payment (${formatTrackUsd(continueInfo.amountCents)})`}
                        </Button>
                        {continueInfo.combinedCount > 1 ? (
                          <span className="text-xs text-[#595959] tabular-nums">
                            Combined checkout ({continueInfo.combinedCount} pieces)
                          </span>
                        ) : null}
                      </div>
                    ) : item.status === 'confirmed_no_payment' ? (
                      <span
                        data-testid={`track-item-status-${item.item_id}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-2.5 text-sm font-semibold text-[#15803D]"
                      >
                        <Check size={16} strokeWidth={2.5} aria-hidden />
                        Approved ✓
                      </span>
                    ) : (
                      <span
                        data-testid={`track-item-status-${item.item_id}`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-2.5 text-sm font-semibold text-[#15803D]"
                      >
                        <Check size={16} strokeWidth={2.5} aria-hidden />
                        Approved &amp; Paid ✓
                      </span>
                    )}
                  </div>

                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={() => openContactDialog(item)}
                    data-testid={`track-item-contact-${item.item_id}`}
                    className="w-full sm:w-auto"
                  >
                    <MessageSquare size={15} aria-hidden />
                    Request Revisions / Contact Us
                  </Button>
                </div>
              </div>
            </article>
          )
        })}

        {/* Warm-stone sign-in & concierge guidance card */}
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

      {/* Mobile sticky bottom summary bar for multi-piece links */}
      {isMulti && !allCompleted ? (
        <div
          data-testid="track-mobile-summary-bar"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-[#E5E2DC] bg-white px-4 py-3 sm:hidden"
        >
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#696969] tabular-nums">
                {remainingUnpaidCount} of {summary.total_items} left
              </p>
              <p className="text-base font-semibold text-[#0B0B0B] tabular-nums">
                {formatTrackUsd(summary.remaining_amount_cents, {
                  compactZero: true,
                })}
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={busyScope !== null}
              onClick={() => void submitConfirmation('all')}
              data-testid="track-mobile-approve-all-btn"
              className="shrink-0 tabular-nums"
            >
              {busyScope === 'all' ? 'Preparing...' : approveAllLabel}
            </Button>
          </div>
        </div>
      ) : null}

      {/* In-page concierge contact dialog reusing ContactChannelMenuPanel */}
      <Dialog.Root
        open={contactTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setContactTarget(null)
            setCopiedOrderNo(false)
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[200] bg-black/60" />
          <Dialog.Content
            aria-describedby={undefined}
            data-testid="track-contact-dialog"
            className="fixed left-1/2 top-1/2 z-[201] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[20px] border border-[#E5E2DC] bg-white text-[#0B0B0B] shadow-[0_16px_48px_rgba(0,0,0,0.18)] outline-none"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#EFECE6] bg-white px-5 pt-4 pb-3">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-[#0B0B0B]">
                  Request Revisions or Ask Us
                </Dialog.Title>
                <p className="mt-0.5 text-xs text-[#595959]">
                  Share your order number so our concierge can locate your piece right away.
                </p>
              </div>
              <Dialog.Close
                aria-label="Close contact options"
                className="rounded-full p-1.5 text-[#595959] transition-colors hover:bg-[#F7F6F3] hover:text-[#0B0B0B] cursor-pointer"
              >
                <X size={18} aria-hidden />
              </Dialog.Close>
            </div>

            {contactTarget?.orderNo ? (
              <div className="border-b border-[#EFECE6] bg-[#F7F6F3] px-5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#696969]">
                      Reference Order No.
                    </p>
                    <p
                      data-testid="track-contact-order-no"
                      className="mt-0.5 font-mono text-sm font-semibold text-[#0B0B0B] tabular-nums"
                    >
                      {contactTarget.orderNo}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyOrderNo(contactTarget.orderNo)}
                    data-testid="track-contact-copy-order"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#0B0B0B] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0B0B0B] transition-colors hover:bg-[#0B0B0B] hover:text-white cursor-pointer"
                  >
                    {copiedOrderNo ? (
                      <>
                        <Check size={13} aria-hidden />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden />
                        Copy Order No.
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : null}

            <ContactChannelMenuPanel
              id="track-contact-channel-panel"
              heading="Choose how to reach our concierge"
              trackingPlacement="contact_page"
              pageType="track"
              testIdPrefix="track-contact"
              onChannelSelect={() => setContactTarget(null)}
              onNavigateLinkClick={() => setContactTarget(null)}
              className="rounded-none border-0 shadow-none max-h-[65dvh]"
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  )
}
