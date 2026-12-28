'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Mail,
  MessageSquare,
  RefreshCw,
  Sparkles,
} from 'lucide-react'
import { studioStages } from '@d4u/contracts/studio-order'
import { StudioMediaPreview } from '@/components/account/StudioOrderMedia'
import { Button, ButtonLink } from '@/components/ui/Button'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  ORDER_TRACK_GALLERY_LABELS,
  ORDER_TRACK_SIGN_IN_HREF,
  ORDER_TRACK_STAGE_LABELS,
  computeTrackSummary,
  formatTrackMilestoneDate,
  formatTrackUsd,
  getTrackItemAmountCents,
  isPureNotificationTrack,
  orderGalleriesWithFocus,
  sanitizeConfirmResponse,
  sanitizeTrackPaymentUrl,
  type ActiveOrderProgressTrackData,
  type OrderProgressTrackItem,
  type OrderTrackGalleryKind,
} from '@/lib/order-progress-track'

export interface OrderTrackViewProps {
  trackKey: string
  data: ActiveOrderProgressTrackData
}

type BannerState =
  | null
  | { kind: 'payment_pending'; message: string }
  | { kind: 'payment_disabled'; message: string }
  | { kind: 'error'; message: string }

function formatCompactTabUsd(cents: number): string {
  const safe = Number.isSafeInteger(cents) && cents >= 0 ? cents : 0
  if (safe === 0) return '$0'
  if (safe % 100 === 0) {
    const whole = Math.floor(safe / 100)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `$${whole}`
  }
  return formatTrackUsd(safe)
}

function getTabStatusMeta(
  item: OrderProgressTrackItem,
  pureNotificationOnly: boolean
): {
  label: string | null
  tone: 'done' | 'unpaid' | 'pending'
} {
  const amountCents = getTrackItemAmountCents(item)
  if (item.status === 'paid') {
    return { label: 'Paid ✓', tone: 'done' }
  }
  if (item.status === 'confirmed_no_payment') {
    return { label: 'Approved ✓', tone: 'done' }
  }
  if (pureNotificationOnly) {
    return { label: null, tone: 'pending' }
  }
  if (item.status === 'confirmed_unpaid') {
    if (amountCents === 0) {
      return {
        label: '$0',
        tone: 'pending',
      }
    }
    return {
      label: `${formatCompactTabUsd(amountCents)} due`,
      tone: 'unpaid',
    }
  }
  return {
    label: formatCompactTabUsd(amountCents),
    tone: 'pending',
  }
}

function getItemContinueTotal(
  item: OrderProgressTrackItem,
  allItems: readonly OrderProgressTrackItem[]
): { amountCents: number; combinedCount: number } {
  const itemAmountCents = getTrackItemAmountCents(item)
  if (!item.payment_url) {
    return { amountCents: itemAmountCents, combinedCount: 1 }
  }
  const shared = allItems.filter(
    (candidate) =>
      candidate.status === 'confirmed_unpaid' &&
      candidate.payment_url !== null &&
      candidate.payment_url === item.payment_url
  )
  if (shared.length <= 1) {
    return { amountCents: itemAmountCents, combinedCount: 1 }
  }
  return {
    amountCents: shared.reduce((sum, entry) => sum + getTrackItemAmountCents(entry), 0),
    combinedCount: shared.length,
  }
}

export function OrderTrackView({ trackKey, data }: OrderTrackViewProps) {
  const router = useRouter()
  const [trackData, setTrackData] = useState<ActiveOrderProgressTrackData>(data)
  const [selectedItemId, setSelectedItemId] = useState<string>(
    () => data.items[0]?.item_id ?? ''
  )
  const [expandedGalleriesByItem, setExpandedGalleriesByItem] = useState<
    Record<string, Partial<Record<OrderTrackGalleryKind, boolean>>>
  >({})
  const [busyScope, setBusyScope] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [banner, setBanner] = useState<BannerState>(null)
  const navigatedToPayRef = useRef(false)
  const tablistRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setTrackData(data)
    setSelectedItemId((prev) =>
      data.items.some((entry) => entry.item_id === prev)
        ? prev
        : (data.items[0]?.item_id ?? '')
    )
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
    }
  }, [router])

  const summary = useMemo(
    () => computeTrackSummary(trackData.items),
    [trackData.items]
  )
  const isPureNotice = useMemo(
    () => isPureNotificationTrack(trackData.items),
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
  const remainingActionCount = summary.pending_count + summary.confirmed_unpaid_count
  const showMobileStickyBar = !isPureNotice && isMulti && remainingActionCount > 1

  const activeIndex = useMemo(() => {
    const idx = trackData.items.findIndex((entry) => entry.item_id === selectedItemId)
    return idx >= 0 ? idx : 0
  }, [trackData.items, selectedItemId])

  const activeItem = trackData.items[activeIndex] ?? trackData.items[0]

  const selectPieceByIndex = useCallback(
    (nextIndex: number, scrollToTop = false) => {
      const target = trackData.items[nextIndex]
      if (!target) return
      setSelectedItemId(target.item_id)
      if (scrollToTop && tablistRef.current) {
        tablistRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    },
    [trackData.items]
  )

  const toggleGalleryGroup = useCallback(
    (itemId: string, kind: OrderTrackGalleryKind, currentlyExpanded: boolean) => {
      setExpandedGalleriesByItem((prev) => ({
        ...prev,
        [itemId]: {
          ...prev[itemId],
          [kind]: !currentlyExpanded,
        },
      }))
    },
    []
  )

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
    async (mode: 'single' | 'all', itemId?: string) => {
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

        if (response.status === 403) {
          const errBody = (await response.json().catch(() => null)) as {
            code?: string
          } | null
          if (errBody?.code === 'PROGRESS_PAYMENT_DISABLED') {
            setBanner({
              kind: 'payment_disabled',
              message:
                'Online payment through this progress link is currently unavailable. Please contact your jewelry consultant to send you an updated confirmation or payment link.',
            })
            setBusyScope(null)
            return
          }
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
              if (getTrackItemAmountCents(item) === 0) {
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

  const handleOpenContactWidget = useCallback(
    (
      event: MouseEvent<HTMLElement>,
      orderNo: string,
      source: string
    ) => {
      const opened = openFloatingContactWidget({
        source,
        orderNo: orderNo || undefined,
        clientX: event.clientX,
        clientY: event.clientY,
        returnFocusEl: event.currentTarget,
      })
      if (opened) {
        event.preventDefault()
      } else if (event.currentTarget.tagName === 'BUTTON') {
        router.push('/contact')
      }
    },
    [router]
  )

  const approveAllLabel = useMemo(() => {
    if (summary.remaining_amount_cents > 0) {
      if (summary.pending_count === 0 && summary.confirmed_unpaid_count > 0) {
        return `Continue to Payment (${formatTrackUsd(summary.remaining_amount_cents)})`
      }
      return `Approve All & Pay ${formatTrackUsd(summary.remaining_amount_cents)}`
    }
    return 'Approve All Designs'
  }, [summary])

  if (!activeItem) return null

  const isStandard = activeItem.fulfillment_mode === 'standard'
  const includesStandard = trackData.items.some(item => item.fulfillment_mode === 'standard')
  const carrier = formatStorefrontCarrier(activeItem.shipping_carrier)
  const currentIndex = activeItem.current_stage
    ? studioStages.indexOf(activeItem.current_stage)
    : -1
  const orderedGalleries = orderGalleriesWithFocus(
    activeItem.media_groups.filter(group => !isStandard || group.kind === 'finished'),
    activeItem.focus_stage
  )
  const stageBadgeLabel = isStandard
    ? { processing: 'Processing', ready: 'Ready to Ship', shipping: 'Shipped', delivered: 'Delivered' }[
        activeItem.order_status ?? 'processing'
      ]
    : activeItem.current_stage
    ? ORDER_TRACK_STAGE_LABELS[activeItem.current_stage]
    : 'In Progress'
  const timelineMap = new Map(
    activeItem.timeline.map((step) => [step.stage, step.updated_at])
  )
  const activeAmountCents = getTrackItemAmountCents(activeItem)
  const milestoneText = isPureNotice
    ? activeItem.focus_stage
      ? `${ORDER_TRACK_GALLERY_LABELS[activeItem.focus_stage]} Update`
      : 'Latest Update'
    : (activeItem.milestone_label ??
      (activeAmountCents > 0 ? 'Milestone Payment' : 'Design Confirmation'))
  const amountText = formatTrackUsd(activeAmountCents, {
    compactZero: true,
  })
  const continueInfo = getItemContinueTotal(activeItem, trackData.items)
  const isItemBusy = busyScope === activeItem.item_id
  const anyBusy = busyScope !== null
  const HeadingTag = isMulti ? 'h2' : 'h1'

  const summaryLine = allCompleted
    ? `${summary.total_items} pieces · ${
        summary.paid_count > 0 ? 'All approved & paid' : 'All designs approved'
      }`
    : isPureNotice
      ? summary.confirmed_no_payment_count > 0
        ? `${summary.total_items} pieces · Ready to review · ${summary.confirmed_no_payment_count} approved`
        : `${summary.total_items} pieces · Ready to review`
      : [
          `${summary.total_items} pieces`,
          `${remainingActionCount} awaiting action`,
          summary.remaining_amount_cents > 0
            ? `${formatTrackUsd(summary.remaining_amount_cents)} due`
            : 'No payment due · Confirmation only',
          summary.paid_count > 0 ? `${summary.paid_count} paid` : null,
        ]
          .filter(Boolean)
          .join(' · ')

  return (
    <main
      data-testid="track-order-view"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10"
    >
      <div className="space-y-4 sm:space-y-5">
        {/* Compact multi-piece overview card + tab bar (shown only when 2+ pieces) */}
        {isMulti ? (
          <>
            <section
              data-testid="track-multi-summary"
              className="rounded-xl border border-[#E5E2DC] bg-white px-4 py-4 sm:px-5 sm:py-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
                    {includesStandard ? 'ORDER PROGRESS' : 'CUSTOM ORDER PROGRESS'}
                  </p>
                  <h1 className="mt-1 text-xl font-semibold leading-snug tracking-[-0.02em] text-[#0B0B0B] sm:text-2xl">
                    {includesStandard ? 'Your Jewelry Updates' : 'Your Custom Jewelry Updates'}
                  </h1>
                  <p
                    data-testid="track-summary-meta"
                    className="mt-1 text-sm text-[#595959] tabular-nums"
                  >
                    {summaryLine}
                  </p>
                </div>

                {allCompleted ? (
                  <div className="shrink-0">
                    <span
                      data-testid="track-all-complete-badge"
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-3.5 py-2 text-xs font-semibold text-[#15803D]"
                    >
                      <Check size={14} strokeWidth={2.5} aria-hidden />
                      <span>
                        {summary.paid_count > 0
                          ? 'All Approved & Paid'
                          : 'All Designs Approved'}
                      </span>
                    </span>
                  </div>
                ) : !isPureNotice ? (
                  <div className="shrink-0">
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={anyBusy}
                      onClick={() => void submitConfirmation('all')}
                      data-testid="track-approve-all-btn"
                      className="w-full sm:w-auto tabular-nums"
                    >
                      {busyScope === 'all' ? 'Preparing...' : approveAllLabel}
                    </Button>
                  </div>
                ) : null}
              </div>
            </section>

            {/* Horizontal piece switcher tablist */}
            <div ref={tablistRef} className="min-w-0">
              <div
                role="tablist"
                aria-label="Jewelry pieces"
                data-testid="track-piece-tablist"
                onKeyDown={(event) => {
                  if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    selectPieceByIndex((activeIndex + 1) % trackData.items.length)
                  } else if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    selectPieceByIndex(
                      (activeIndex - 1 + trackData.items.length) %
                        trackData.items.length
                    )
                  }
                }}
                className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible"
              >
                {trackData.items.map((item, idx) => {
                  const isSelected = item.item_id === activeItem.item_id
                  const statusMeta = getTabStatusMeta(item, isPureNotice)
                  const primaryLabel =
                    item.order_no || item.product_title || `Piece ${idx + 1}`

                  return (
                    <button
                      key={item.item_id}
                      id={`track-tab-${item.item_id}`}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      aria-controls={`track-tabpanel-${item.item_id}`}
                      tabIndex={isSelected ? 0 : -1}
                      data-testid={`track-piece-tab-${item.item_id}`}
                      onClick={() => setSelectedItemId(item.item_id)}
                      className={`group flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] cursor-pointer ${
                        isSelected
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E5E2DC] bg-white text-[#111111] hover:border-[#0B0B0B]/40 hover:bg-[#F7F6F3]'
                      }`}
                    >
                      {item.thumbnail_url ? (
                        <img
                          src={item.thumbnail_url}
                          alt=""
                          width={36}
                          height={36}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className={`h-9 w-9 shrink-0 rounded-lg border object-cover ${
                            isSelected ? 'border-white/20' : 'border-[#E5E2DC]'
                          }`}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-semibold tabular-nums ${
                            isSelected
                              ? 'bg-white/15 text-white'
                              : 'bg-[#F7F6F3] text-[#0B0B0B]'
                          }`}
                        >
                          {idx + 1}
                        </span>
                      )}

                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          <span className="max-w-[132px] truncate text-xs font-semibold leading-tight tracking-[0.01em] tabular-nums">
                            {primaryLabel}
                          </span>
                        </span>
                        <span className="mt-1 flex items-center gap-1.5">
                          <span
                            className={`max-w-[100px] truncate text-[11px] leading-none ${
                              isSelected ? 'text-white/75' : 'text-[#595959]'
                            }`}
                          >
                            {item.product_title || `Piece ${idx + 1}`}
                          </span>
                          {statusMeta.label ? (
                            <span
                              data-testid={`track-tab-badge-${item.item_id}`}
                              className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums ${
                                isSelected
                                  ? statusMeta.tone === 'done'
                                    ? 'bg-[#15803D] text-white'
                                    : 'bg-white/15 text-white'
                                  : statusMeta.tone === 'done'
                                    ? 'bg-[#F0FDF4] text-[#15803D]'
                                    : statusMeta.tone === 'unpaid'
                                      ? 'bg-[#FFFBEB] text-[#B45309]'
                                      : 'bg-[#F7F6F3] text-[#111111]'
                              }`}
                            >
                              {statusMeta.label}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </>
        ) : null}

        {/* 409 PAYMENT_PENDING, 403 PROGRESS_PAYMENT_DISABLED, or transient error alert */}
        {banner ? (
          <div
            role="alert"
            data-testid={
              banner.kind === 'payment_pending'
                ? 'track-payment-pending-banner'
                : banner.kind === 'payment_disabled'
                  ? 'track-payment-disabled-banner'
                  : 'track-error-banner'
            }
            className={
              banner.kind === 'payment_pending' || banner.kind === 'payment_disabled'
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
                    banner.kind === 'payment_pending' || banner.kind === 'payment_disabled'
                      ? 'mt-0.5 shrink-0 text-[#B45309]'
                      : 'mt-0.5 shrink-0 text-[#B91C1C]'
                  }
                />
                <p className="text-sm leading-6 text-[#111111]">{banner.message}</p>
              </div>
              {banner.kind === 'payment_disabled' ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-floating-contact-external-trigger="true"
                  onClick={(event) =>
                    handleOpenContactWidget(
                      event,
                      activeItem.order_no,
                      'order_progress_track_payment_disabled'
                    )
                  }
                  data-testid="track-payment-disabled-contact-btn"
                  className="shrink-0 self-start sm:self-center"
                >
                  <MessageSquare size={14} aria-hidden />
                  Contact Consultant
                </Button>
              ) : (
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
              )}
            </div>
          </div>
        ) : null}

        {/* Active single product detail card */}
        <article
          key={activeItem.item_id}
          role={isMulti ? 'tabpanel' : undefined}
          id={isMulti ? `track-tabpanel-${activeItem.item_id}` : undefined}
          aria-labelledby={isMulti ? `track-tab-${activeItem.item_id}` : undefined}
          data-testid={`track-item-card-${activeItem.item_id}`}
          className="space-y-4 rounded-xl border border-[#E5E2DC] bg-white p-5 sm:space-y-5 sm:p-6"
        >
          {/* 1. Product header */}
          <div data-testid="track-order-header">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#826434]">
                {isMulti
                  ? `PIECE ${activeIndex + 1} OF ${trackData.items.length}`
                  : isStandard ? 'ORDER PROGRESS' : 'CUSTOM ORDER PROGRESS'}
              </p>
              <span
                data-testid="track-status-badge"
                className="inline-flex items-center rounded-full bg-[#0B0B0B] px-3 py-1 text-xs font-medium text-white"
              >
                {stageBadgeLabel}
              </span>
            </div>

            <div className="mt-4 flex items-center gap-4">
              {activeItem.thumbnail_url ? (
                <StudioMediaPreview
                  item={{ type: 'image', url: activeItem.thumbnail_url }}
                  label={`${activeItem.product_title} preview`}
                  triggerClassName="group relative block h-16 w-16 shrink-0 cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F5F4F1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] sm:h-20 sm:w-20"
                />
              ) : null}
              <div className="min-w-0 flex-1 space-y-1.5">
                <HeadingTag className="break-words text-xl font-semibold leading-tight tracking-[-0.02em] text-[#0B0B0B] sm:text-2xl">
                  {activeItem.product_title || 'Custom Jewelry'}
                </HeadingTag>
                {activeItem.order_no ? (
                  <p className="text-sm text-[#595959]">
                    Order No.{' '}
                    <span
                      data-testid="track-order-number"
                      className="font-mono font-medium tracking-[0.02em] text-[#111111] tabular-nums"
                    >
                      {activeItem.order_no}
                    </span>
                  </p>
                ) : null}
              </div>
            </div>

            {!isStandard ? (
              <div
                data-testid={`track-item-milestone-${activeItem.item_id}`}
                className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#696969]">
                    Current Step
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-[#0B0B0B] tabular-nums">
                    {isPureNotice ? milestoneText : `${milestoneText} · ${amountText}`}
                  </p>
                  {!isPureNotice && activeAmountCents === 0 ? (
                    <p
                      data-testid={`track-item-no-payment-hint-${activeItem.item_id}`}
                      className="mt-0.5 text-xs text-[#595959]"
                    >
                      No payment required · Progress confirmation only
                    </p>
                  ) : null}
                </div>
                {activeItem.status === 'paid' ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-3 py-1 text-xs font-semibold text-[#15803D]">
                    <Check size={13} strokeWidth={2.5} aria-hidden />
                    Paid
                  </span>
                ) : activeItem.status === 'confirmed_no_payment' ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-3 py-1 text-xs font-semibold text-[#15803D]">
                    <Check size={13} strokeWidth={2.5} aria-hidden />
                    Approved
                  </span>
                ) : isPureNotice ? (
                  <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-xs font-medium text-[#111111]">
                    Ready to Review
                  </span>
                ) : activeItem.status === 'confirmed_unpaid' ? (
                  activeAmountCents > 0 ? (
                    <span className="inline-flex items-center rounded-full border border-[#B45309]/30 bg-[#FFFBEB] px-3 py-1 text-xs font-semibold text-[#B45309]">
                      Awaiting Payment
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-xs font-medium text-[#111111]">
                      Ready to Confirm
                    </span>
                  )
                ) : (
                  <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-white px-3 py-1 text-xs font-medium text-[#111111]">
                    Awaiting Your Review
                  </span>
                )}
              </div>
            ) : carrier || activeItem.tracking_number ? (
              <div data-testid="track-standard-shipping" className="mt-4 flex flex-wrap gap-2 border-t border-[#E5E2DC] pt-4 text-sm">
                {carrier ? <span>{carrier}</span> : null}
                {activeItem.tracking_number ? (
                  <span className="break-all font-mono">Tracking No. {activeItem.tracking_number}</span>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 2. 6-step crafting progress stepper */}
          {!isStandard ? (
            <section
              data-testid="track-progress-stepper"
              aria-label={`Crafting Milestones for ${activeItem.order_no || activeItem.product_title}`}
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
          ) : null}

          {/* 3. Studio stage media galleries (default: only latest update expanded, earlier stages collapsed) */}
          {!isStandard || orderedGalleries.length > 0 ? (
            <section
              data-testid="track-studio-galleries"
              aria-label={`Studio Previews for ${activeItem.order_no || activeItem.product_title}`}
              className="border-t border-[#E5E2DC] pt-4 sm:pt-5"
            >
              {!isStandard ? (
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
              ) : null}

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
                <div className="mt-4 space-y-3">
                  {orderedGalleries.map((group, groupIndex) => {
                    const explicitState =
                      expandedGalleriesByItem[activeItem.item_id]?.[group.kind]
                    const isExpanded =
                      explicitState !== undefined ? explicitState : groupIndex === 0
                    const itemCountText =
                      group.media.length === 1
                        ? '1 item'
                        : `${group.media.length} items`
                    const contentId = `track-gallery-content-${activeItem.item_id}-${group.kind}`

                    return (
                      <div
                        key={group.kind}
                        data-testid={
                          group.isLatestUpdate
                            ? 'track-gallery-focus'
                            : `track-gallery-${group.kind}`
                        }
                        data-gallery-kind={group.kind}
                        data-expanded={isExpanded ? 'true' : 'false'}
                        className={
                          group.isLatestUpdate
                            ? 'overflow-hidden rounded-xl border border-[#D8C7A6] bg-[#FAF7F0]'
                            : 'overflow-hidden rounded-xl border border-[#E5E2DC] bg-white'
                        }
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-controls={contentId}
                          data-testid={`track-gallery-toggle-${group.kind}`}
                          onClick={() =>
                            toggleGalleryGroup(
                              activeItem.item_id,
                              group.kind,
                              isExpanded
                            )
                          }
                          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-black/[0.02] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0B0B0B] cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#0B0B0B]">
                              {group.label}
                            </span>
                            {group.isLatestUpdate ? (
                              <span
                                data-testid="track-latest-update-badge"
                                className="inline-flex items-center gap-1 rounded-full bg-[#0B0B0B] px-2.5 py-0.5 text-[11px] font-medium text-white"
                              >
                                <Sparkles size={11} aria-hidden />
                                Latest Update
                              </span>
                            ) : null}
                            <span className="text-xs text-[#696969] tabular-nums">
                              · {itemCountText}
                            </span>
                          </div>

                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[#595959]">
                            <span>{isExpanded ? 'Hide' : 'View'}</span>
                            {isExpanded ? (
                              <ChevronUp size={15} aria-hidden />
                            ) : (
                              <ChevronDown size={15} aria-hidden />
                            )}
                          </span>
                        </button>

                        {isExpanded ? (
                          <div
                            id={contentId}
                            data-testid={`track-gallery-body-${group.kind}`}
                            className="border-t border-[#E5E2DC]/80 px-4 pb-4 pt-3"
                          >
                            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                              {group.media.map((mediaItem, index) => (
                                <StudioMediaPreview
                                  key={mediaItem.url}
                                  item={mediaItem}
                                  label={`${group.label} · ${index + 1}`}
                                  videoLabel="Play video"
                                  triggerClassName="group relative block aspect-[4/3] w-full cursor-zoom-in overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F5F4F1] text-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B]"
                                />
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          ) : null}

          {/* 4. Per-piece stacked actions (unified vertical stack across mobile & desktop) */}
          <div
            data-testid={`track-item-actions-${activeItem.item_id}`}
            className="flex flex-col gap-2.5 border-t border-[#E5E2DC] pt-4 sm:pt-5"
          >
            {isPureNotice ? (
              <>
                {activeItem.status === 'confirmed_no_payment' ? (
                  <span
                    data-testid={`track-item-status-${activeItem.item_id}`}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-3 text-sm font-semibold text-[#15803D]"
                  >
                    <Check size={16} strokeWidth={2.5} aria-hidden />
                    Approved ✓
                  </span>
                ) : activeItem.status === 'paid' ? (
                  <span
                    data-testid={`track-item-status-${activeItem.item_id}`}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-3 text-sm font-semibold text-[#15803D]"
                  >
                    <Check size={16} strokeWidth={2.5} aria-hidden />
                    Approved &amp; Paid ✓
                  </span>
                ) : (
                  <p
                    data-testid={`track-item-contact-hint-${activeItem.item_id}`}
                    className="text-center text-sm text-[#595959]"
                  >
                    Ready to confirm or request changes? Contact our team anytime.
                  </p>
                )}

                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  fullWidth
                  data-floating-contact-external-trigger="true"
                  onClick={(event) =>
                    handleOpenContactWidget(
                      event,
                      activeItem.order_no,
                      'order_progress_track'
                    )
                  }
                  data-testid={`track-item-contact-${activeItem.item_id}`}
                >
                  <MessageSquare size={15} aria-hidden />
                  Contact Us
                </Button>
              </>
            ) : (
              <>
                {activeItem.status === 'pending' ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    fullWidth
                    disabled={anyBusy}
                    onClick={() =>
                      void submitConfirmation('single', activeItem.item_id)
                    }
                    data-testid={`track-item-action-${activeItem.item_id}`}
                    className="tabular-nums"
                  >
                    {isItemBusy
                      ? 'Confirming...'
                      : activeAmountCents > 0
                        ? `Approve & Pay ${formatTrackUsd(activeAmountCents)}`
                        : 'Approve Design'}
                  </Button>
                ) : activeItem.status === 'confirmed_unpaid' ? (
                  <div className="flex flex-col gap-1.5">
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      fullWidth
                      disabled={anyBusy}
                      onClick={() => {
                        if (activeItem.payment_url && activeAmountCents > 0) {
                          navigateToPayment(activeItem.payment_url)
                        } else {
                          void submitConfirmation('single', activeItem.item_id)
                        }
                      }}
                      data-testid={`track-item-action-${activeItem.item_id}`}
                      className="tabular-nums"
                    >
                      {isItemBusy
                        ? activeAmountCents > 0
                          ? 'Opening Payment...'
                          : 'Confirming...'
                        : activeAmountCents > 0
                          ? `Continue to Payment (${formatTrackUsd(continueInfo.amountCents)})`
                          : 'Approve Design'}
                    </Button>
                    {activeAmountCents > 0 && continueInfo.combinedCount > 1 ? (
                      <p className="text-center text-xs text-[#595959] tabular-nums">
                        Combined checkout ({continueInfo.combinedCount} pieces)
                      </p>
                    ) : null}
                  </div>
                ) : activeItem.status === 'confirmed_no_payment' ? (
                  <span
                    data-testid={`track-item-status-${activeItem.item_id}`}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-3 text-sm font-semibold text-[#15803D]"
                  >
                    <Check size={16} strokeWidth={2.5} aria-hidden />
                    Approved ✓
                  </span>
                ) : (
                  <span
                    data-testid={`track-item-status-${activeItem.item_id}`}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#15803D]/25 bg-[#F0FDF4] px-4 py-3 text-sm font-semibold text-[#15803D]"
                  >
                    <Check size={16} strokeWidth={2.5} aria-hidden />
                    Approved &amp; Paid ✓
                  </span>
                )}

                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  fullWidth
                  data-floating-contact-external-trigger="true"
                  onClick={(event) =>
                    handleOpenContactWidget(
                      event,
                      activeItem.order_no,
                      'order_progress_track'
                    )
                  }
                  data-testid={`track-item-contact-${activeItem.item_id}`}
                  className="border-[#E5E2DC] bg-white text-[#0B0B0B] hover:border-[#0B0B0B] hover:bg-[#F7F6F3]"
                >
                  <MessageSquare size={15} aria-hidden />
                  Contact Us
                </Button>
              </>
            )}
          </div>

          {/* 5. Lightweight Previous / Next Piece pagination footer (multi-piece only) */}
          {isMulti ? (
            <nav
              aria-label="Piece pagination"
              data-testid="track-piece-pager"
              className="flex items-center justify-between gap-2 border-t border-[#E5E2DC] pt-4"
            >
              <button
                type="button"
                disabled={activeIndex <= 0}
                onClick={() => selectPieceByIndex(activeIndex - 1, true)}
                data-testid="track-prev-piece-btn"
                className="inline-flex items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-3.5 py-2 text-xs font-medium text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft size={14} aria-hidden />
                <span>Previous Piece</span>
              </button>

              <span
                data-testid="track-piece-counter"
                className="text-xs font-medium text-[#595959] tabular-nums"
              >
                {activeIndex + 1} / {trackData.items.length}
              </span>

              <button
                type="button"
                disabled={activeIndex >= trackData.items.length - 1}
                onClick={() => selectPieceByIndex(activeIndex + 1, true)}
                data-testid="track-next-piece-btn"
                className="inline-flex items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-3.5 py-2 text-xs font-medium text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <span>Next Piece</span>
                <ChevronRight size={14} aria-hidden />
              </button>
            </nav>
          ) : null}
        </article>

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
              {isStandard
                ? 'Sign in with your order email to view your jewelry and shipping details.'
                : isPureNotice
                ? 'Sign in with the email address from your order to review crafting updates, shipping details, and your complete custom jewelry collection anytime.'
                : 'Sign in with the email address from your order to review payment milestones, shipping updates, and your complete custom jewelry collection anytime.'}
            </p>
          </div>

          <div className="mt-4">
            <ButtonLink
              href={isStandard ? '/account/login?next=/account/orders' : ORDER_TRACK_SIGN_IN_HREF}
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
              {isPureNotice
                ? 'Ready to proceed or have questions?'
                : 'Need adjustments or have questions?'}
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
                data-floating-contact-external-trigger="true"
                data-testid="track-contact-support-link"
                onClick={(event) =>
                  handleOpenContactWidget(
                    event,
                    activeItem.order_no,
                    'order_progress_track_support'
                  )
                }
                className="inline-flex items-center gap-1.5 font-medium text-[#0B0B0B] underline underline-offset-4 hover:text-[#404040]"
              >
                <MessageSquare size={15} aria-hidden />
                Contact Support
              </Link>
            </div>
          </div>
        </section>
      </div>

      {/* Compact mobile sticky bar (shown only when 2+ pieces still need action) */}
      {showMobileStickyBar ? (
        <div
          data-testid="track-mobile-summary-bar"
          className="sticky bottom-0 z-40 -mx-4 mt-4 border-t border-[#E5E2DC] bg-white px-4 py-2.5 sm:hidden"
        >
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
            <p className="min-w-0 truncate text-xs font-medium text-[#595959] tabular-nums">
              {isPureNotice || summary.remaining_amount_cents === 0 ? (
                `${remainingActionCount} awaiting approval`
              ) : (
                <>
                  {remainingActionCount} left ·{' '}
                  <span className="font-semibold text-[#0B0B0B]">
                    {formatTrackUsd(summary.remaining_amount_cents, {
                      compactZero: true,
                    })}
                  </span>
                </>
              )}
            </p>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={anyBusy}
              onClick={() => void submitConfirmation('all')}
              data-testid="track-mobile-approve-all-btn"
              className="shrink-0 tabular-nums"
            >
              {busyScope === 'all' ? 'Preparing...' : approveAllLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </main>
  )
}
