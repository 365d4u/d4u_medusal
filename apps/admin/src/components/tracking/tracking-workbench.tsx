'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Eye,
  Info,
  Lock,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { formatDateTime, formatMoney } from '@/lib/format'
import {
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_ORDER_TYPES,
  TRACKING_STATUSES,
  TRACKING_TIME_WINDOWS,
  collectAttributionClickIds,
  evaluateTrackingReadiness,
  filterByTimeWindow,
  formatLocaleNumber,
  formatPhase3Error,
  formatSuccessRatePercent,
  getAttributionLockState,
  isTrackingEventReplayable,
  phase3Api,
  translateTrackingAdapter,
  translateTrackingAdapterCardStatus,
  translateTrackingAdapterNote,
  translateTrackingBrowserNote,
  translateTrackingEntity,
  translateTrackingEventName,
  translateTrackingMode,
  translateTrackingOrderType,
  translateTrackingPaymentStage,
  translateTrackingSource,
  translateTrackingStatus,
  translateTrackingWarning,
  validateTrackingFilterInput,
  type AdminTrackingOverviewResponse,
  type StandardTrackingEventName,
  type TrackingAdapterCard,
  type TrackingAttributionRecord,
  type TrackingEntityType,
  type TrackingOrderType,
  type TrackingOutboxEvent,
  type TrackingOutboxStatus,
  type TrackingTimeWindow,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  TrackingAttributionDetailSheet,
  TrackingEventDetailSheet,
  trackingModeVariant,
  trackingStatusVariant,
  type ReplayTarget,
} from './tracking-drawers'
import { TrackingChannelsPanel } from './tracking-channels-panel'
import { TrackingCatalogFeedsPanel } from './tracking-catalog-feeds-panel'

type TrackingTabKey = 'overview' | 'channels' | 'feeds' | 'events' | 'attributions' | 'dispatch'
type DispatchQueueFilter = 'issues' | 'all' | TrackingOutboxStatus
type FetchStatus = 'loading' | 'loaded' | 'error'

const PAGE_LIMIT = 25

// P1-C: Module-level guard survives AdminShell unmounting children while `refreshSession()` toggles `loading`.
// Guarantees persistent 403 responses trigger at most ONE session refresh per staff user (zero request loops).
const trackingForbiddenRefreshedUsers = new Set<string>()

type PendingWriteConfirm =
  | { seq: number; kind: 'dispatch'; latestOverview: AdminTrackingOverviewResponse }
  | { seq: number; kind: 'replay'; target: ReplayTarget; latestOverview: AdminTrackingOverviewResponse }

function trackingAdapterCardStatusVariant(card: TrackingAdapterCard): BadgeProps['variant'] {
  switch (card.status) {
    case 'active':
      return 'success'
    case 'test':
      return 'info'
    case 'dry_run':
      return 'warning'
    case 'unconfigured':
      return 'warning'
    case 'delegated':
      return 'info'
    case 'disabled':
      return card.enabled ? 'destructive' : 'muted'
  }
}

function trackingAdapterCardIconTone(card: TrackingAdapterCard): string {
  switch (card.status) {
    case 'active':
      return 'text-emerald-600'
    case 'test':
    case 'delegated':
      return 'text-blue-600'
    case 'dry_run':
    case 'unconfigured':
      return 'text-amber-600'
    case 'disabled':
      return card.enabled ? 'text-red-600' : 'text-zinc-400'
  }
}

export function TrackingWorkbench() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const { session, permissions, refreshSession } = useStaffSession()
  const canManageTracking = permissions.canManageTracking
  const sessionUserKey = session?.user?.id || '__anonymous__'
  const sessionUserKeyRef = React.useRef(sessionUserKey)
  sessionUserKeyRef.current = sessionUserKey

  const [activeTab, setActiveTab] = React.useState<TrackingTabKey>('overview')
  const [timeWindow, setTimeWindow] = React.useState<TrackingTimeWindow>('all')
  const [refreshTick, setRefreshTick] = React.useState(0)

  // Overview state machine (strictly distinguishes error from 0)
  const [overview, setOverview] = React.useState<AdminTrackingOverviewResponse | null>(null)
  const [overviewStatus, setOverviewStatus] = React.useState<FetchStatus>('loading')
  const [overviewErrorObj, setOverviewErrorObj] = React.useState<unknown>(null)

  // Event Stream state machine
  const [eventStatusFilter, setEventStatusFilter] = React.useState<'' | TrackingOutboxStatus>('')
  const [eventNameFilter, setEventNameFilter] = React.useState<'' | StandardTrackingEventName>('')
  const [orderTypeFilter, setOrderTypeFilter] = React.useState<'' | TrackingOrderType>('')
  const [eventQueryInput, setEventQueryInput] = React.useState('')
  const [appliedEventQuery, setAppliedEventQuery] = React.useState('')
  const [eventFilterError, setEventFilterError] = React.useState<string | null>(null)
  const [eventsOffset, setEventsOffset] = React.useState(0)
  const [events, setEvents] = React.useState<TrackingOutboxEvent[]>([])
  const [eventsCount, setEventsCount] = React.useState<number | null>(null)
  const [eventsStatus, setEventsStatus] = React.useState<FetchStatus>('loading')
  const [eventsErrorObj, setEventsErrorObj] = React.useState<unknown>(null)

  // P1-7: Dedicated server-backed Dispatch Queue state machine with independent pagination
  const [dispatchFilter, setDispatchFilter] = React.useState<DispatchQueueFilter>('issues')
  const [dispatchOffset, setDispatchOffset] = React.useState(0)
  const [dispatchEvents, setDispatchEvents] = React.useState<TrackingOutboxEvent[]>([])
  const [dispatchCount, setDispatchCount] = React.useState<number | null>(null)
  const [dispatchHasNext, setDispatchHasNext] = React.useState(false)
  const [dispatchStatus, setDispatchStatus] = React.useState<FetchStatus>('loading')
  const [dispatchErrorObj, setDispatchErrorObj] = React.useState<unknown>(null)

  // Attributions state machine
  const [attrEntityType, setAttrEntityType] = React.useState<'' | TrackingEntityType>('')
  const [attrEntityIdInput, setAttrEntityIdInput] = React.useState('')
  const [attrAdIdInput, setAttrAdIdInput] = React.useState('')
  const [attrUtmInput, setAttrUtmInput] = React.useState('')
  const [appliedAttrEntityId, setAppliedAttrEntityId] = React.useState('')
  const [appliedAttrAdId, setAppliedAttrAdId] = React.useState('')
  const [appliedAttrUtm, setAppliedAttrUtm] = React.useState('')
  const [attrFilterError, setAttrFilterError] = React.useState<string | null>(null)
  const [attrOffset, setAttrOffset] = React.useState(0)
  const [attributions, setAttributions] = React.useState<TrackingAttributionRecord[]>([])
  const [attributionsCount, setAttributionsCount] = React.useState<number | null>(null)
  const [attributionsStatus, setAttributionsStatus] = React.useState<FetchStatus>('loading')
  const [attributionsErrorObj, setAttributionsErrorObj] = React.useState<unknown>(null)

  // Drawers & Write actions with synchronous mutex (P1-2)
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(null)
  const [selectedAttribution, setSelectedAttribution] = React.useState<TrackingAttributionRecord | null>(null)
  const [writeBusy, setWriteBusy] = React.useState(false)
  const [dispatching, setDispatching] = React.useState(false)
  const [replayingIds, setReplayingIds] = React.useState<Set<string>>(() => new Set())
  const [pendingConfirm, setPendingConfirm] = React.useState<PendingWriteConfirm | null>(null)

  const mountedRef = React.useRef(true)
  const overviewSeqRef = React.useRef(0)
  const eventsSeqRef = React.useRef(0)
  const dispatchSeqRef = React.useRef(0)
  const attrSeqRef = React.useRef(0)
  // P1-2: Synchronous write mutex + monotonic preflight sequence number
  const writeMutexRef = React.useRef(false)
  const confirmExecutingRef = React.useRef(false)
  const preflightSeqRef = React.useRef(0)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      ++preflightSeqRef.current
      writeMutexRef.current = false
      confirmExecutingRef.current = false
    }
  }, [])

  const handleAuthError = React.useCallback(
    (err: unknown) => {
      if (!(err instanceof AdminApiError)) return
      // Note: 401 is handled once by the registered phase3 unauthorized handler -> refreshSession -> /login.
      // For 403, refresh the staff session AT MOST ONCE per user so a persistent backend 403 while
      // /staff-access/me still grants access never causes an infinite unmount/remount request loop (P1-C).
      if (err.status === 403) {
        const key = sessionUserKeyRef.current
        if (trackingForbiddenRefreshedUsers.has(key)) return
        trackingForbiddenRefreshedUsers.add(key)
        void refreshSession()
      }
    },
    [refreshSession]
  )

  const releaseWriteLock = React.useCallback((replayId?: string) => {
    writeMutexRef.current = false
    confirmExecutingRef.current = false
    if (!mountedRef.current) return
    setWriteBusy(false)
    setDispatching(false)
    if (replayId) {
      setReplayingIds(prev => {
        const next = new Set(prev)
        next.delete(replayId)
        return next
      })
    } else {
      setReplayingIds(new Set())
    }
  }, [])

  // P1-9: None of the load callbacks depend on `locale`, so toggling language NEVER refetches!
  const loadOverview = React.useCallback(async () => {
    const seq = ++overviewSeqRef.current
    setOverviewStatus('loading')
    setOverviewErrorObj(null)
    try {
      const data = await phase3Api.getTrackingOverview()
      if (seq !== overviewSeqRef.current) return
      setOverview(data)
      setOverviewStatus('loaded')
    } catch (err) {
      if (seq !== overviewSeqRef.current) return
      handleAuthError(err)
      setOverview(null)
      setOverviewErrorObj(err)
      setOverviewStatus('error')
    }
  }, [handleAuthError])

  const loadEvents = React.useCallback(async () => {
    const seq = ++eventsSeqRef.current
    setEventsStatus('loading')
    setEventsErrorObj(null)
    try {
      const data = await phase3Api.listTrackingEvents({
        status: eventStatusFilter || undefined,
        event_name: eventNameFilter || undefined,
        order_type: orderTypeFilter || undefined,
        q: appliedEventQuery || undefined,
        limit: PAGE_LIMIT,
        offset: eventsOffset,
      })
      if (seq !== eventsSeqRef.current) return
      setEvents(data.events || [])
      setEventsCount(typeof data.count === 'number' ? data.count : 0)
      setEventsStatus('loaded')
    } catch (err) {
      if (seq !== eventsSeqRef.current) return
      handleAuthError(err)
      setEvents([])
      setEventsCount(null)
      setEventsErrorObj(err)
      setEventsStatus('error')
    }
  }, [eventStatusFilter, eventNameFilter, orderTypeFilter, appliedEventQuery, eventsOffset, handleAuthError])

  // P1-7: Dedicated server-backed query for Ad Dispatch Queue (independent of Event Stream pagination)
  const loadDispatchQueue = React.useCallback(async () => {
    const seq = ++dispatchSeqRef.current
    setDispatchStatus('loading')
    setDispatchErrorObj(null)
    try {
      if (dispatchFilter === 'issues') {
        const [failedRes, partialRes] = await Promise.all([
          phase3Api.listTrackingEvents({ status: 'failed', limit: PAGE_LIMIT, offset: dispatchOffset }),
          phase3Api.listTrackingEvents({ status: 'partial_failed', limit: PAGE_LIMIT, offset: dispatchOffset }),
        ])
        if (seq !== dispatchSeqRef.current) return
        const merged = [...(failedRes.events || []), ...(partialRes.events || [])].sort(
          (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
        )
        const fCount = typeof failedRes.count === 'number' ? failedRes.count : 0
        const pCount = typeof partialRes.count === 'number' ? partialRes.count : 0
        setDispatchEvents(merged)
        setDispatchCount(fCount + pCount)
        setDispatchHasNext(dispatchOffset + PAGE_LIMIT < fCount || dispatchOffset + PAGE_LIMIT < pCount)
        setDispatchStatus('loaded')
      } else {
        const res = await phase3Api.listTrackingEvents({
          status: dispatchFilter === 'all' ? undefined : dispatchFilter,
          limit: PAGE_LIMIT,
          offset: dispatchOffset,
        })
        if (seq !== dispatchSeqRef.current) return
        const total = typeof res.count === 'number' ? res.count : 0
        setDispatchEvents(res.events || [])
        setDispatchCount(total)
        setDispatchHasNext(dispatchOffset + PAGE_LIMIT < total)
        setDispatchStatus('loaded')
      }
    } catch (err) {
      if (seq !== dispatchSeqRef.current) return
      handleAuthError(err)
      setDispatchEvents([])
      setDispatchCount(null)
      setDispatchHasNext(false)
      setDispatchErrorObj(err)
      setDispatchStatus('error')
    }
  }, [dispatchFilter, dispatchOffset, handleAuthError])

  const loadAttributions = React.useCallback(async () => {
    const seq = ++attrSeqRef.current
    setAttributionsStatus('loading')
    setAttributionsErrorObj(null)
    try {
      const data = await phase3Api.listTrackingAttributions({
        entity_type: attrEntityType || undefined,
        entity_id: appliedAttrEntityId || undefined,
        ad_id: appliedAttrAdId || undefined,
        utm_source: appliedAttrUtm || undefined,
        limit: PAGE_LIMIT,
        offset: attrOffset,
      })
      if (seq !== attrSeqRef.current) return
      setAttributions(data.attributions || [])
      setAttributionsCount(typeof data.count === 'number' ? data.count : 0)
      setAttributionsStatus('loaded')
    } catch (err) {
      if (seq !== attrSeqRef.current) return
      handleAuthError(err)
      setAttributions([])
      setAttributionsCount(null)
      setAttributionsErrorObj(err)
      setAttributionsStatus('error')
    }
  }, [attrEntityType, appliedAttrEntityId, appliedAttrAdId, appliedAttrUtm, attrOffset, handleAuthError])

  React.useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  React.useEffect(() => {
    void loadEvents()
  }, [loadEvents, refreshTick])

  React.useEffect(() => {
    void loadDispatchQueue()
  }, [loadDispatchQueue, refreshTick])

  React.useEffect(() => {
    void loadAttributions()
  }, [loadAttributions, refreshTick])

  React.useEffect(() => {
    if (
      overviewStatus === 'loaded' &&
      eventsStatus === 'loaded' &&
      dispatchStatus === 'loaded' &&
      attributionsStatus === 'loaded'
    ) {
      trackingForbiddenRefreshedUsers.delete(sessionUserKey)
    }
  }, [overviewStatus, eventsStatus, dispatchStatus, attributionsStatus, sessionUserKey])

  const handleRefreshAll = () => {
    setRefreshTick(prev => prev + 1)
  }

  const canWrite = canManageTracking && overviewStatus === 'loaded' && overview !== null

  const executeDispatchLocked = async () => {
    try {
      const res = await phase3Api.dispatchTrackingEvents(25)
      if (!mountedRef.current) return
      if (res.processed > 0) {
        toast.success(
          t(
            `本次派发处理 ${formatLocaleNumber(res.processed, localeRef.current)} 条事件`,
            `Processed ${formatLocaleNumber(res.processed, localeRef.current)} tracking events`
          )
        )
      } else {
        // P2-4: Honest message (0 processed does not guarantee empty queue when adapters are disabled)
        toast.info(t('本次派发处理 0 条事件', 'Processed 0 tracking events'))
      }
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      if (!mountedRef.current) return
      handleAuthError(err)
      toast.error(formatPhase3Error(err, localeRef.current))
    } finally {
      releaseWriteLock()
    }
  }

  const executeReplayLocked = async (target: ReplayTarget) => {
    try {
      const res = await phase3Api.replayTrackingEvent(target.id)
      if (!mountedRef.current) return
      toast.success(
        t(
          `事件 ${res.event_id} 已触发安全补发（处理 ${formatLocaleNumber(res.processed, localeRef.current)} 条）`,
          `Safe replay triggered for ${res.event_id} (processed ${formatLocaleNumber(res.processed, localeRef.current)})`
        )
      )
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      if (!mountedRef.current) return
      handleAuthError(err)
      toast.error(formatPhase3Error(err, localeRef.current))
    } finally {
      releaseWriteLock(target.id)
    }
  }

  // P1-2 & P1-3: Acquire synchronous mutex IMMEDIATELY on click, before preflight GET; strict fail-closed mode check
  const handleRequestDispatch = async () => {
    if (!canWrite || writeMutexRef.current) return
    writeMutexRef.current = true
    setWriteBusy(true)
    setDispatching(true)
    const seq = ++preflightSeqRef.current
    try {
      const fresh = await phase3Api.getTrackingOverview()
      if (!mountedRef.current || seq !== preflightSeqRef.current) {
        releaseWriteLock()
        return
      }
      setOverview(fresh)
      setOverviewStatus('loaded')
      setOverviewErrorObj(null)
      if (fresh.mode === 'production') {
        setPendingConfirm({ seq, kind: 'dispatch', latestOverview: fresh })
        return
      }
      if (fresh.mode === 'dry_run' || fresh.mode === 'test') {
        await executeDispatchLocked()
        return
      }
      toast.error(
        t('未知追踪运行模式，已中止写入操作。', 'Unknown tracking mode; write operation aborted.')
      )
      releaseWriteLock()
    } catch (err) {
      if (!mountedRef.current) return
      handleAuthError(err)
      toast.error(formatPhase3Error(err, localeRef.current))
      releaseWriteLock()
    }
  }

  const handleRequestReplay = async (target: ReplayTarget) => {
    if (!canWrite || !isTrackingEventReplayable(target.status) || writeMutexRef.current) return
    writeMutexRef.current = true
    setWriteBusy(true)
    setReplayingIds(new Set([target.id]))
    const seq = ++preflightSeqRef.current
    try {
      const fresh = await phase3Api.getTrackingOverview()
      if (!mountedRef.current || seq !== preflightSeqRef.current) {
        releaseWriteLock(target.id)
        return
      }
      setOverview(fresh)
      setOverviewStatus('loaded')
      setOverviewErrorObj(null)
      if (fresh.mode === 'production') {
        setPendingConfirm({ seq, kind: 'replay', target, latestOverview: fresh })
        return
      }
      if (fresh.mode === 'dry_run' || fresh.mode === 'test') {
        await executeReplayLocked(target)
        return
      }
      toast.error(
        t('未知追踪运行模式，已中止补发操作。', 'Unknown tracking mode; replay aborted.')
      )
      releaseWriteLock(target.id)
    } catch (err) {
      if (!mountedRef.current) return
      handleAuthError(err)
      toast.error(formatPhase3Error(err, localeRef.current))
      releaseWriteLock(target.id)
    }
  }

  const handleCancelConfirm = () => {
    if (confirmExecutingRef.current) return
    const action = pendingConfirm
    ++preflightSeqRef.current
    setPendingConfirm(null)
    releaseWriteLock(action?.kind === 'replay' ? action.target.id : undefined)
  }

  const handleConfirmWrite = async () => {
    const action = pendingConfirm
    if (!action || confirmExecutingRef.current || action.seq !== preflightSeqRef.current) return
    confirmExecutingRef.current = true
    setPendingConfirm(null)
    if (action.kind === 'dispatch') {
      await executeDispatchLocked()
    } else {
      await executeReplayLocked(action.target)
    }
  }

  // Client-side time-window filtering over fetched page (clearly labeled as page-scoped)
  const visibleEvents = React.useMemo(
    () => filterByTimeWindow(events, timeWindow),
    [events, timeWindow]
  )
  const visibleAttributions = React.useMemo(
    () => filterByTimeWindow(attributions, timeWindow),
    [attributions, timeWindow]
  )
  const visibleDispatchEvents = React.useMemo(
    () => filterByTimeWindow(dispatchEvents, timeWindow),
    [dispatchEvents, timeWindow]
  )

  const totalOutboxEvents = React.useMemo(() => {
    if (overviewStatus !== 'loaded' || !overview) return null
    return TRACKING_STATUSES.reduce((sum, s) => sum + (overview.counts[s] ?? 0), 0)
  }, [overviewStatus, overview])

  const failedAndPartialCount = React.useMemo(() => {
    if (overviewStatus !== 'loaded' || !overview) return null
    return (overview.counts.failed ?? 0) + (overview.counts.partial_failed ?? 0)
  }, [overviewStatus, overview])

  const readiness = overviewStatus === 'loaded' && overview ? evaluateTrackingReadiness(overview) : null

  const overviewError = overviewErrorObj ? formatPhase3Error(overviewErrorObj, locale) : null
  const eventsError = eventsErrorObj ? formatPhase3Error(eventsErrorObj, locale) : null
  const dispatchError = dispatchErrorObj ? formatPhase3Error(dispatchErrorObj, locale) : null
  const attributionsError = attributionsErrorObj ? formatPhase3Error(attributionsErrorObj, locale) : null

  const jumpToEventsByStatus = (status: '' | TrackingOutboxStatus) => {
    setEventStatusFilter(status)
    setEventsOffset(0)
    setActiveTab('events')
  }

  const handleEventSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const err = validateTrackingFilterInput(eventQueryInput, 'text', locale)
    if (err) {
      setEventFilterError(err)
      return
    }
    setEventFilterError(null)
    setEventsOffset(0)
    setAppliedEventQuery(eventQueryInput.trim())
  }

  const handleAttrSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const idErr = validateTrackingFilterInput(attrEntityIdInput, 'id', locale)
    if (idErr) {
      setAttrFilterError(idErr)
      return
    }
    // P2-1: Enforce strict ad_id validation (max 128 chars, valid charset, no spaces)
    const adErr = validateTrackingFilterInput(attrAdIdInput, 'ad_id', locale)
    if (adErr) {
      setAttrFilterError(adErr)
      return
    }
    const utmErr = validateTrackingFilterInput(attrUtmInput, 'text', locale)
    if (utmErr) {
      setAttrFilterError(utmErr)
      return
    }
    setAttrFilterError(null)
    setAttrOffset(0)
    setAppliedAttrEntityId(attrEntityIdInput.trim())
    setAppliedAttrAdId(attrAdIdInput.trim())
    setAppliedAttrUtm(attrUtmInput.trim())
  }

  const timeWindowLabel = (w: TrackingTimeWindow) => {
    switch (w) {
      case '24h':
        return t('本页 24h', 'Page 24h')
      case '7d':
        return t('本页 7 天', 'Page 7d')
      case '30d':
        return t('本页 30 天', 'Page 30d')
      default:
        return t('全部时间', 'All Time')
    }
  }

  return (
    <div className="space-y-6" data-testid="tracking-workbench">
      {/* Page Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t('流量与归因监控', 'Traffic & Attribution')}
          </h1>
          {canManageTracking ? (
            <Badge variant="default" data-testid="tracking-role-superadmin">
              <ShieldCheck className="h-3 w-3" />
              {t('可派发与重放', 'Dispatch and replay')}
            </Badge>
          ) : (
            <Badge variant="muted" data-testid="tracking-role-readonly">
              <Lock className="h-3 w-3" />
              {t('只读观察', 'Read-only')}
            </Badge>
          )}
          {overviewStatus === 'loaded' && overview && (
            <Badge variant={trackingModeVariant(overview.mode)} data-testid="tracking-mode-badge">
              {translateTrackingMode(overview.mode, locale)}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
          {/* Page-Scoped Time Window Switcher (P1-7 clearly labeled) */}
          <div
            role="group"
            aria-label={t('本页时间窗口筛选', 'Current page time window filter')}
            title={t(
              '仅筛选当前列表页内时间范围，不改变全量概览统计',
              'Filters rows within the loaded page only; does not alter global totals'
            )}
            className="inline-flex items-center rounded-lg border border-border bg-muted/50 p-0.5"
            data-testid="tracking-time-window"
          >
            {TRACKING_TIME_WINDOWS.map(win => {
              const active = timeWindow === win
              return (
                <button
                  key={win}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTimeWindow(win)}
                  data-testid={`tracking-window-${win}`}
                  className={
                    active
                      ? 'rounded-md bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-xs cursor-pointer'
                      : 'rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer'
                  }
                >
                  {timeWindowLabel(win)}
                </button>
              )
            })}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={overviewStatus === 'loading'}
            onClick={handleRefreshAll}
            data-testid="tracking-refresh-btn"
          >
            <RefreshCw className={overviewStatus === 'loading' ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            {t('刷新', 'Refresh')}
          </Button>

          {canManageTracking && (
            <Button
              type="button"
              size="sm"
              disabled={!canWrite || writeBusy}
              onClick={() => void handleRequestDispatch()}
              data-testid="tracking-dispatch-btn"
            >
              <Send className="h-3.5 w-3.5" />
              {dispatching ? t('派发中...', 'Dispatching...') : t('立即派发回传', 'Dispatch Queue')}
            </Button>
          )}
        </div>
      </div>

      {/* Honest 503 / 403 / Load Error Alert for Overview */}
      {overviewStatus === 'error' && overviewError && (
        <Alert variant="destructive" data-testid="tracking-overview-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>
                {overviewErrorObj instanceof AdminApiError && overviewErrorObj.status === 403
                  ? t('追踪概览访问被拒绝（403）', 'Tracking overview access denied (403)')
                  : t('追踪概览数据加载失败', 'Unable to load tracking overview')}
              </AlertTitle>
              <AlertDescription>{overviewError}</AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadOverview()}
              data-testid="tracking-overview-retry-btn"
              className="shrink-0 bg-background"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {/* KPI Cards Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card data-testid="tracking-kpi-total-events">
          <CardHeader className="pb-2">
            <CardDescription>{t('独立追踪事件', 'Tracked Events')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {overviewStatus === 'loading' && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : totalOutboxEvents !== null ? (
                formatLocaleNumber(totalOutboxEvents, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {overviewStatus === 'loaded' && overview
              ? t(
                  `已送达 ${formatLocaleNumber(overview.counts.sent ?? 0, locale)} · 待派发 ${formatLocaleNumber(overview.counts.pending ?? 0, locale)}`,
                  `Sent ${formatLocaleNumber(overview.counts.sent ?? 0, locale)} · Pending ${formatLocaleNumber(overview.counts.pending ?? 0, locale)}`
                )
              : t('暂未获取概览统计', 'Overview unavailable')}
          </CardContent>
        </Card>

        <Card data-testid="tracking-kpi-attributions">
          <CardHeader className="pb-2">
            <CardDescription>{t('转化归因记录', 'Attribution Records')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {attributionsStatus === 'loading' && attributionsCount === null ? (
                <Skeleton className="h-8 w-20" />
              ) : attributionsStatus === 'loaded' && attributionsCount !== null ? (
                formatLocaleNumber(attributionsCount, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          {attributionsStatus === 'error' && (
            <CardContent className="text-xs text-muted-foreground">
              {t('归因接口暂不可用', 'Attribution endpoint unavailable')}
            </CardContent>
          )}
        </Card>

        <Card data-testid="tracking-kpi-success-rate">
          <CardHeader className="pb-2">
            <CardDescription>{t('24h 回传成功率', '24h Delivery Success Rate')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {overviewStatus === 'loading' && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : overviewStatus === 'loaded' && overview ? (
                formatSuccessRatePercent(overview.success_rate_24h)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          {overviewStatus === 'loaded' && overview && overview.success_rate_24h === null && (
            <CardContent className="text-xs text-muted-foreground">
              {t('近 24h 无回传尝试', 'No attempts in 24h')}
            </CardContent>
          )}
        </Card>

        <Card
          className="cursor-pointer transition-colors hover:bg-muted/50"
          onClick={() => {
            setDispatchFilter('issues')
            setDispatchOffset(0)
            setActiveTab('dispatch')
          }}
          data-testid="tracking-kpi-failed"
        >
          <CardHeader className="pb-2">
            <CardDescription>{t('失败 / 部分失败', 'Failed & Partial Failed')}</CardDescription>
            <CardTitle
              className={
                failedAndPartialCount && failedAndPartialCount > 0
                  ? 'text-2xl font-semibold tabular-nums text-red-600'
                  : 'text-2xl font-semibold tabular-nums'
              }
            >
              {overviewStatus === 'loading' && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : failedAndPartialCount !== null ? (
                formatLocaleNumber(failedAndPartialCount, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {overviewStatus === 'loaded' && overview
              ? t(
                  `失败 ${formatLocaleNumber(overview.counts.failed ?? 0, locale)} · 部分失败 ${formatLocaleNumber(overview.counts.partial_failed ?? 0, locale)}`,
                  `Failed ${formatLocaleNumber(overview.counts.failed ?? 0, locale)} · Partial ${formatLocaleNumber(overview.counts.partial_failed ?? 0, locale)}`
                )
              : t('暂未获取失败统计', 'Failure count unavailable')}
          </CardContent>
        </Card>
      </div>

      {/* 4 Tabs */}
      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as TrackingTabKey)}>
        <TabsList className="flex flex-wrap h-auto gap-1" data-testid="tracking-tabs-list">
          <TabsTrigger value="overview" data-testid="tracking-tab-overview">
            {t('概览', 'Overview')}
          </TabsTrigger>
          <TabsTrigger value="channels" data-testid="tracking-tab-channels">
            {t('渠道与像素', 'Channels & Pixels')}
          </TabsTrigger>
          <TabsTrigger value="feeds" data-testid="tracking-tab-feeds">
            {t('商品目录 Feed', 'Catalog Feeds')}
          </TabsTrigger>
          <TabsTrigger value="events" data-testid="tracking-tab-events">
            {t('事件流', 'Event Stream')}
            <span className="ml-1.5 text-[11px] text-muted-foreground tabular-nums">
              ({eventsStatus === 'loaded' && eventsCount !== null ? formatLocaleNumber(eventsCount, locale) : '—'})
            </span>
          </TabsTrigger>
          <TabsTrigger value="attributions" data-testid="tracking-tab-attributions">
            {t('归因明细', 'Attributions')}
            <span className="ml-1.5 text-[11px] text-muted-foreground tabular-nums">
              ({attributionsStatus === 'loaded' && attributionsCount !== null ? formatLocaleNumber(attributionsCount, locale) : '—'})
            </span>
          </TabsTrigger>
          <TabsTrigger value="dispatch" data-testid="tracking-tab-dispatch">
            {t('广告回传队列', 'Ad Dispatch Queue')}
            {failedAndPartialCount !== null && failedAndPartialCount > 0 && (
              <Badge variant="destructive" className="ml-1.5 px-1.5 py-0 text-[10px] tabular-nums">
                {formatLocaleNumber(failedAndPartialCount, locale)}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Overview */}
        <TabsContent value="overview" className="space-y-5" data-testid="tracking-panel-overview">
          {overviewStatus === 'loading' && !overview ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-28 w-full" />
              </CardContent>
            </Card>
          ) : overviewStatus === 'loaded' && overview && readiness ? (
            <>
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {readiness.ready ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                      )}
                      <CardTitle className="text-base">
                        {t('回传通道运行态势', 'Delivery Channel Posture')}
                      </CardTitle>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={trackingModeVariant(overview.mode)}>
                        {translateTrackingMode(overview.mode, locale)}
                      </Badge>
                      <Badge variant={readiness.ready ? 'success' : 'destructive'}>
                        {readiness.ready
                          ? overview.mode === 'dry_run'
                            ? t('仅本地演练', 'Local Dry Run')
                            : t('通道就绪', 'Channel Ready')
                          : t('配置受阻', 'Blocked')}
                      </Badge>
                      <Badge variant={overview.test_code_configured ? 'info' : 'muted'}>
                        {overview.test_code_configured
                          ? t('Zernio 测试码已配置', 'Zernio Test Code Set')
                          : t('未设 Zernio 测试码', 'No Zernio Test Code')}
                      </Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {overview.warnings.length > 0 && (
                    <Alert variant="warning" data-testid="tracking-warnings-alert">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle className="text-xs">
                        {t('运行提示与配置告警', 'Runtime Notices & Warnings')}
                      </AlertTitle>
                      <AlertDescription>
                        <ul className="mt-1 list-disc space-y-1 pl-4">
                          {overview.warnings.map((w, i) => (
                            <li key={`${i}-${w}`}>{translateTrackingWarning(w, locale)}</li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </Alert>
                  )}

                  <div className="space-y-3">
                    <div className="text-xs font-medium text-muted-foreground">
                      {t('服务端回传通道状态', 'Server-Side Delivery Channels')}
                    </div>

                    {overview.adapter_cards && overview.adapter_cards.length > 0 ? (
                      <div
                        className="grid grid-cols-1 gap-3.5 lg:grid-cols-3"
                        data-testid="tracking-adapter-cards-grid"
                      >
                        {overview.adapter_cards.map(card => {
                          const statusBadgeVariant = trackingAdapterCardStatusVariant(card)
                          const iconTone = trackingAdapterCardIconTone(card)

                          if (card.key === 'zernio') {
                            return (
                              <div
                                key={card.key}
                                className="flex flex-col justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 dark:border-border dark:bg-card"
                                data-testid={`tracking-adapter-card-${card.key}`}
                              >
                                <div className="space-y-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2 min-w-0">
                                      <Radio className={`mt-0.5 h-4 w-4 shrink-0 ${iconTone}`} />
                                      <div className="min-w-0">
                                        <div className="text-sm font-semibold text-foreground leading-snug">
                                          {t('Zernio 服务端回传', 'Zernio Server Relay')}
                                        </div>
                                        <div className="font-mono text-[11px] text-muted-foreground">
                                          {card.key}
                                        </div>
                                      </div>
                                    </div>
                                    <Badge
                                      variant={statusBadgeVariant}
                                      data-testid={`tracking-adapter-status-${card.key}`}
                                    >
                                      {translateTrackingAdapterCardStatus(card.status, locale)}
                                    </Badge>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant={trackingModeVariant(card.mode)} className="text-[11px]">
                                      {t('模式：', 'Mode: ')}
                                      {translateTrackingMode(card.mode, locale)}
                                    </Badge>
                                    <Badge variant={card.enabled ? 'outline' : 'muted'} className="text-[11px]">
                                      {t('开关：', 'Flag: ')}
                                      {card.enabled ? t('已开启', 'Enabled') : t('未开启', 'Off')}
                                    </Badge>
                                  </div>

                                  <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-foreground dark:border-border dark:bg-muted">
                                    <div className="text-[11px] font-medium text-muted-foreground">
                                      {t('覆盖转发范围', 'Relay Coverage')}
                                    </div>
                                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                      <span className="font-medium">
                                        {t('Meta CAPI 服务端转发', 'Meta CAPI Server Relay')}
                                      </span>
                                      {card.covers.map(coverKey => (
                                        <code
                                          key={coverKey}
                                          className="rounded border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 font-mono text-[10px] text-foreground dark:border-border dark:bg-card"
                                        >
                                          {coverKey}
                                        </code>
                                      ))}
                                    </div>
                                  </div>

                                  {card.missing_env.length > 0 && (
                                    <div
                                      className="space-y-1.5"
                                      data-testid={`tracking-adapter-missing-env-${card.key}`}
                                    >
                                      <div className="text-[11px] font-medium text-muted-foreground">
                                        {t('待配置环境变量', 'Missing Env Vars')}
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {card.missing_env.map(envVar => (
                                          <code
                                            key={envVar}
                                            className="inline-flex items-center rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2 py-0.5 font-mono text-[11px] text-foreground break-all dark:border-border dark:bg-muted"
                                          >
                                            {envVar}
                                          </code>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>

                                {card.note && (
                                  <p className="m-0 border-t border-[#E5E2DC] pt-2.5 text-xs leading-relaxed text-muted-foreground dark:border-border">
                                    {translateTrackingAdapterNote(card.note, locale)}
                                  </p>
                                )}
                              </div>
                            )
                          }

                          if (card.key === 'ga4_mp') {
                            const ga4Hint =
                              card.status === 'active'
                                ? t(
                                    '生产模式向 Google Analytics Measurement Protocol 发送权威支付转化。',
                                    'Production mode sends authoritative purchase conversions to Google Analytics Measurement Protocol.'
                                  )
                                : card.status === 'test'
                                  ? t(
                                      '测试模式发送至 Google Debug 校验接口，仅校验载荷、不计入正式转化。',
                                      'Test mode posts to Google debug collector to validate payloads without recording purchases.'
                                    )
                                  : card.status === 'dry_run'
                                    ? t(
                                        '演练模式仅记录脱敏预览，不向 Google 发起外网请求。',
                                        'Dry run writes masked previews locally with zero outbound HTTP requests.'
                                      )
                                    : card.status === 'disabled'
                                      ? t(
                                          '凭证已就绪，开启 ANALYTICS_GA4_MP_ENABLED=true 后即可启用回传。',
                                          'Credentials are present; set ANALYTICS_GA4_MP_ENABLED=true to enable delivery.'
                                        )
                                      : t(
                                          '尚未完成环境变量配置，请配置下方服务端参数后启用支付回传。',
                                          'Required server environment variables are not yet configured for purchase delivery.'
                                        )

                            return (
                              <div
                                key={card.key}
                                className="flex flex-col justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 dark:border-border dark:bg-card"
                                data-testid={`tracking-adapter-card-${card.key}`}
                              >
                                <div className="space-y-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2 min-w-0">
                                      <Radio className={`mt-0.5 h-4 w-4 shrink-0 ${iconTone}`} />
                                      <div className="min-w-0">
                                        <div className="text-sm font-semibold text-foreground leading-snug">
                                          {t(
                                            'GA4 服务端 · Measurement Protocol (Purchase)',
                                            'GA4 Server · Measurement Protocol (Purchase)'
                                          )}
                                        </div>
                                        <div className="font-mono text-[11px] text-muted-foreground">
                                          {card.key}
                                        </div>
                                      </div>
                                    </div>
                                    <Badge
                                      variant={statusBadgeVariant}
                                      data-testid={`tracking-adapter-status-${card.key}`}
                                    >
                                      {translateTrackingAdapterCardStatus(card.status, locale)}
                                    </Badge>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant={trackingModeVariant(card.mode)} className="text-[11px]">
                                      {t('模式：', 'Mode: ')}
                                      {translateTrackingMode(card.mode, locale)}
                                    </Badge>
                                    <Badge variant={card.enabled ? 'outline' : 'muted'} className="text-[11px]">
                                      {t('开关：', 'Flag: ')}
                                      {card.enabled ? t('已开启', 'Enabled') : t('未开启', 'Off')}
                                    </Badge>
                                  </div>

                                  <div className="space-y-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-foreground dark:border-border dark:bg-muted">
                                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                                      <span className="text-[11px] font-medium text-muted-foreground">
                                        {t('支持事件', 'Supported Event')}
                                      </span>
                                      <div className="flex flex-wrap items-center gap-1">
                                        {card.supported_events.map(ev => (
                                          <code
                                            key={ev}
                                            className="rounded border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 font-mono text-[11px] text-foreground dark:border-border dark:bg-card"
                                          >
                                            {ev}
                                          </code>
                                        ))}
                                      </div>
                                    </div>
                                    {card.measurement_id && (
                                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[#E5E2DC] pt-1.5 dark:border-border">
                                        <span className="text-[11px] font-medium text-muted-foreground">
                                          {t('公开 Measurement ID', 'Measurement ID')}
                                        </span>
                                        <code
                                          className="rounded border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground dark:border-border dark:bg-card"
                                          data-testid="tracking-adapter-ga4-measurement-id"
                                        >
                                          {card.measurement_id}
                                        </code>
                                      </div>
                                    )}
                                  </div>

                                  {card.missing_env.length > 0 && (
                                    <div
                                      className="space-y-1.5"
                                      data-testid={`tracking-adapter-missing-env-${card.key}`}
                                    >
                                      <div className="text-[11px] font-medium text-muted-foreground">
                                        {t('待配置环境变量', 'Missing Env Vars')}
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {card.missing_env.map(envVar => (
                                          <code
                                            key={envVar}
                                            className="inline-flex items-center rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2 py-0.5 font-mono text-[11px] text-foreground break-all dark:border-border dark:bg-muted"
                                          >
                                            {envVar}
                                          </code>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>

                                <p className="m-0 border-t border-[#E5E2DC] pt-2.5 text-xs leading-relaxed text-muted-foreground dark:border-border">
                                  {ga4Hint}
                                </p>
                              </div>
                            )
                          }

                          if (card.status === 'delegated') {
                            return (
                              <div
                                key={card.key}
                                className="flex flex-col justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 dark:border-border dark:bg-card"
                                data-testid={`tracking-adapter-card-${card.key}`}
                              >
                                <div className="space-y-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2 min-w-0">
                                      <ArrowRightLeft className={`mt-0.5 h-4 w-4 shrink-0 ${iconTone}`} />
                                      <div className="min-w-0">
                                        <div className="text-sm font-semibold text-foreground leading-snug">
                                          {t('Meta CAPI（直连通道）', 'Meta CAPI (Direct)')}
                                        </div>
                                        <div className="font-mono text-[11px] text-muted-foreground">
                                          {card.key}
                                        </div>
                                      </div>
                                    </div>
                                    <Badge
                                      variant={statusBadgeVariant}
                                      data-testid={`tracking-adapter-status-${card.key}`}
                                    >
                                      {translateTrackingAdapterCardStatus(card.status, locale)}
                                    </Badge>
                                  </div>

                                  <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-foreground dark:border-border dark:bg-muted">
                                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                                      <span className="text-[11px] font-medium text-muted-foreground">
                                        {t('承接转发通道', 'Delegated To')}
                                      </span>
                                      <code className="rounded border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 font-mono text-[11px] text-foreground dark:border-border dark:bg-card">
                                        {card.delegated_to}
                                      </code>
                                    </div>
                                  </div>
                                </div>

                                <p className="m-0 border-t border-[#E5E2DC] pt-2.5 text-xs leading-relaxed text-muted-foreground dark:border-border">
                                  {translateTrackingAdapterNote(card.note, locale)}
                                </p>
                              </div>
                            )
                          }

                          return (
                            <div
                              key={card.key}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 dark:border-border dark:bg-card"
                              data-testid={`tracking-adapter-card-${card.key}`}
                            >
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-start gap-2 min-w-0">
                                    <Radio className={`mt-0.5 h-4 w-4 shrink-0 ${iconTone}`} />
                                    <div className="min-w-0">
                                      <div className="text-sm font-semibold text-foreground leading-snug">
                                        {card.key === 'pinterest_capi'
                                          ? t('Pinterest 转化 API（直连）', 'Pinterest Conversions API (Direct)')
                                          : t('Meta 转化 API（直连）', 'Meta Conversions API (Direct)')}
                                      </div>
                                      <div className="font-mono text-[11px] text-muted-foreground">
                                        {card.key}
                                      </div>
                                    </div>
                                  </div>
                                  <Badge
                                    variant={statusBadgeVariant}
                                    data-testid={`tracking-adapter-status-${card.key}`}
                                  >
                                    {translateTrackingAdapterCardStatus(card.status, locale)}
                                  </Badge>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant={trackingModeVariant(card.mode)} className="text-[11px]">
                                    {t('模式：', 'Mode: ')}
                                    {translateTrackingMode(card.mode, locale)}
                                  </Badge>
                                  <Badge variant={card.enabled ? 'outline' : 'muted'} className="text-[11px]">
                                    {t('开关：', 'Flag: ')}
                                    {card.enabled ? t('已开启', 'Enabled') : t('未开启', 'Off')}
                                  </Badge>
                                </div>
                              </div>

                              <p className="m-0 border-t border-[#E5E2DC] pt-2.5 text-xs leading-relaxed text-muted-foreground dark:border-border">
                                {translateTrackingAdapterNote(card.note, locale)}
                              </p>
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      <div
                        className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 text-xs text-foreground space-y-2 dark:border-border dark:bg-muted"
                        data-testid="tracking-adapter-cards-unavailable"
                      >
                        <div className="flex items-center gap-2 font-medium">
                          <Info className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                          <span>
                            {t('通道配置详情暂不可用', 'Channel details unavailable')}
                          </span>
                        </div>
                        <p className="m-0 leading-relaxed text-muted-foreground">
                          {t(
                            '当前后端响应未包含分通道状态卡片（可能正处于前后端滚动升级期间）。请勿据此推定各通道已关闭；顶层运行模式与安全派发保护仍正常生效。',
                            'The backend response did not include per-channel adapter details (for example during a staggered rollout). Do not assume channels are off; top-level mode safety checks remain active.'
                          )}
                        </p>
                        {overview.enabled_adapters.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            <span className="text-[11px] text-muted-foreground">
                              {t('已上报开启标识：', 'Reported enabled flags:')}
                            </span>
                            {overview.enabled_adapters.map(adapter => (
                              <Badge key={adapter} variant="outline" className="text-[11px]">
                                {translateTrackingAdapter(adapter, locale)}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {overview.browser_tracking_note && (
                      <div
                        className="flex items-start gap-2.5 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 text-xs leading-relaxed text-foreground dark:border-border dark:bg-muted"
                        data-testid="tracking-browser-note"
                      >
                        <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                        <div className="space-y-0.5">
                          <div className="font-medium text-foreground">
                            {t('浏览器端追踪与服务端范围说明', 'Storefront Browser Tags & Server Scope')}
                          </div>
                          <div className="text-muted-foreground">
                            {translateTrackingBrowserNote(overview.browser_tracking_note, locale)}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    {t('推送状态分布', 'Delivery Status')}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                    {TRACKING_STATUSES.map(status => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => jumpToEventsByStatus(status)}
                        data-testid={`tracking-status-card-${status}`}
                        className="flex flex-col justify-between rounded-lg border border-border bg-background p-3.5 text-left transition-colors hover:bg-muted/50 cursor-pointer"
                      >
                        <Badge variant={trackingStatusVariant(status)} className="w-fit">
                          {translateTrackingStatus(status, locale)}
                        </Badge>
                        <div className="mt-3 text-2xl font-semibold text-foreground tabular-nums">
                          {formatLocaleNumber(overview.counts[status] ?? 0, locale)}
                        </div>
                      </button>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {t('概览数据暂不可用，请点击上方重试按钮重新获取。', 'Overview unavailable. Click Retry above.')}
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Tab 1.5: Channels & Pixels */}
        <TabsContent value="channels" className="space-y-5" data-testid="tracking-panel-channels">
          <TrackingChannelsPanel
            canManageTracking={canManageTracking}
            refreshTick={refreshTick}
            onAuthError={handleAuthError}
          />
        </TabsContent>

        {/* Tab 1.75: Catalog Feeds */}
        <TabsContent value="feeds" className="space-y-5" data-testid="tracking-panel-feeds">
          <TrackingCatalogFeedsPanel
            canManageTracking={canManageTracking}
            refreshTick={refreshTick}
            onAuthError={handleAuthError}
          />
        </TabsContent>

        {/* Tab 2: Event Stream */}
        <TabsContent value="events" className="space-y-4" data-testid="tracking-panel-events">
          <Card>
            <CardContent className="pt-5">
              <form onSubmit={handleEventSearchSubmit} className="space-y-3">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
                  <div className="space-y-1.5 lg:col-span-2">
                    <Label htmlFor="tracking-ev-status" className="text-xs text-muted-foreground">
                      {t('回传状态', 'Status')}
                    </Label>
                    <Select
                      value={eventStatusFilter || 'all'}
                      onValueChange={val => {
                        setEventStatusFilter(val === 'all' ? '' : (val as TrackingOutboxStatus))
                        setEventsOffset(0)
                      }}
                    >
                      <SelectTrigger id="tracking-ev-status" data-testid="tracking-filter-status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                        {TRACKING_STATUSES.map(st => (
                          <SelectItem key={st} value={st}>
                            {translateTrackingStatus(st, locale)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5 lg:col-span-3">
                    <Label htmlFor="tracking-ev-name" className="text-xs text-muted-foreground">
                      {t('事件类型', 'Event Name')}
                    </Label>
                    <Select
                      value={eventNameFilter || 'all'}
                      onValueChange={val => {
                        setEventNameFilter(val === 'all' ? '' : (val as StandardTrackingEventName))
                        setEventsOffset(0)
                      }}
                    >
                      <SelectTrigger id="tracking-ev-name" data-testid="tracking-filter-event-name">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('全部事件', 'All Events')}</SelectItem>
                        {TRACKING_EVENTS.map(ev => (
                          <SelectItem key={ev} value={ev}>
                            {translateTrackingEventName(ev, locale)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5 lg:col-span-2">
                    <Label htmlFor="tracking-ev-order-type" className="text-xs text-muted-foreground">
                      {t('业务类型', 'Order Type')}
                    </Label>
                    <Select
                      value={orderTypeFilter || 'all'}
                      onValueChange={val => {
                        setOrderTypeFilter(val === 'all' ? '' : (val as TrackingOrderType))
                        setEventsOffset(0)
                      }}
                    >
                      <SelectTrigger id="tracking-ev-order-type" data-testid="tracking-filter-order-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('全部类型', 'All Types')}</SelectItem>
                        {TRACKING_ORDER_TYPES.map(ot => (
                          <SelectItem key={ot} value={ot}>
                            {translateTrackingOrderType(ot, locale)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5 lg:col-span-5">
                    <Label htmlFor="tracking-ev-q" className="text-xs text-muted-foreground">
                      {t('搜索事件 ID / 实体 ID', 'Search Event ID / Entity ID')}
                    </Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="tracking-ev-q"
                        data-testid="tracking-filter-q"
                        placeholder={t('例如 std_pay_... 或 co_01', 'e.g. std_pay_... or co_01')}
                        value={eventQueryInput}
                        onChange={e => {
                          setEventQueryInput(e.target.value)
                          if (eventFilterError) setEventFilterError(null)
                        }}
                      />
                      <Button type="submit" variant="outline" size="sm" data-testid="tracking-events-search-btn">
                        <Search className="h-3.5 w-3.5" />
                        {t('查询', 'Search')}
                      </Button>
                      {(eventStatusFilter || eventNameFilter || orderTypeFilter || appliedEventQuery) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEventStatusFilter('')
                            setEventNameFilter('')
                            setOrderTypeFilter('')
                            setEventQueryInput('')
                            setAppliedEventQuery('')
                            setEventFilterError(null)
                            setEventsOffset(0)
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                          {t('重置', 'Reset')}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
                {eventFilterError && (
                  <Alert variant="destructive">
                    <AlertDescription>{eventFilterError}</AlertDescription>
                  </Alert>
                )}
              </form>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            {eventsStatus === 'loading' && events.length === 0 ? (
              <CardContent className="space-y-2.5 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            ) : eventsStatus === 'error' ? (
              <CardContent className="space-y-3 pt-6 pb-6" data-testid="tracking-events-error">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{eventsError}</AlertDescription>
                </Alert>
                <Button type="button" variant="outline" size="sm" onClick={() => void loadEvents()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </CardContent>
            ) : visibleEvents.length === 0 ? (
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {t('当前筛选条件下暂无追踪事件。', 'No tracking events match the current filters.')}
              </CardContent>
            ) : (
              <Table data-testid="tracking-events-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('事件与来源', 'Event & Source')}</TableHead>
                    <TableHead>{t('事件 ID', 'Event ID')}</TableHead>
                    <TableHead>{t('实体与阶段', 'Entity & Stage')}</TableHead>
                    <TableHead className="text-right">{t('金额', 'Amount')}</TableHead>
                    <TableHead>{t('回传状态', 'Status')}</TableHead>
                    <TableHead className="text-right">{t('重试', 'Retries')}</TableHead>
                    <TableHead>{t('发生时间', 'Created At')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleEvents.map(row => {
                    const replayable = isTrackingEventReplayable(row.status)
                    const isRowReplaying = replayingIds.has(row.id)
                    return (
                      <TableRow
                        key={row.id}
                        className="cursor-pointer"
                        onClick={() => setSelectedEventId(row.id)}
                        data-testid={`tracking-event-row-${row.id}`}
                      >
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-foreground">
                                {translateTrackingEventName(row.event_name, locale)}
                              </span>
                              <Badge variant="outline" className="text-[10px]">
                                {translateTrackingSource(row.source, locale)}
                              </Badge>
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {row.event_name}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span
                            className="block max-w-[170px] truncate font-mono text-xs text-foreground"
                            title={row.event_id}
                          >
                            {row.event_id}
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-1">
                              {row.order_type ? (
                                <Badge variant="secondary" className="text-[10px]">
                                  {translateTrackingOrderType(row.order_type, locale)}
                                </Badge>
                              ) : null}
                              {row.payment_stage ? (
                                <Badge variant="muted" className="text-[10px]">
                                  {translateTrackingPaymentStage(row.payment_stage, locale)}
                                </Badge>
                              ) : null}
                            </div>
                            <span className="max-w-[180px] truncate font-mono text-[11px] text-muted-foreground">
                              {translateTrackingEntity(row.entity_type, locale)} · {row.entity_id}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatMoney(row.value_cents, row.currency || 'usd')}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <Badge variant={trackingStatusVariant(row.status)} className="w-fit">
                              {translateTrackingStatus(row.status, locale)}
                            </Badge>
                            {row.last_error && (
                              <span
                                className="max-w-[170px] truncate text-[11px] text-red-600"
                                title={row.last_error}
                              >
                                {row.last_error}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {formatLocaleNumber(row.retry_count, locale)}/{formatLocaleNumber(row.max_retries, locale)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(row.created_at, locale)}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={e => {
                                e.stopPropagation()
                                setSelectedEventId(row.id)
                              }}
                              data-testid={`tracking-event-inspect-${row.id}`}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              {t('详情', 'Inspect')}
                            </Button>
                            {canManageTracking && replayable && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={!canWrite || writeBusy || isRowReplaying}
                                onClick={e => {
                                  e.stopPropagation()
                                  void handleRequestReplay({
                                    id: row.id,
                                    event_id: row.event_id,
                                    status: row.status,
                                  })
                                }}
                                data-testid={`tracking-event-replay-${row.id}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                {t('补发', 'Replay')}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            {/* P1-6: Hide fake 0 total & pagination when in error state */}
            {eventsStatus === 'loaded' && eventsCount !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="tabular-nums" data-testid="tracking-events-footer-count">
                  {t(
                    `共 ${formatLocaleNumber(eventsCount, locale)} 条 · 本页显示 ${formatLocaleNumber(visibleEvents.length, locale)} 条`,
                    `Total ${formatLocaleNumber(eventsCount, locale)} · Showing ${formatLocaleNumber(visibleEvents.length, locale)} on page`
                  )}
                  {timeWindow !== 'all'
                    ? t('（已应用本页时间筛选）', ' (page time filter active)')
                    : ''}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={eventsOffset === 0}
                    onClick={() => setEventsOffset(Math.max(0, eventsOffset - PAGE_LIMIT))}
                  >
                    {t('上一页', 'Previous')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={eventsOffset + PAGE_LIMIT >= eventsCount}
                    onClick={() => setEventsOffset(eventsOffset + PAGE_LIMIT)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 3: Attributions */}
        <TabsContent value="attributions" className="space-y-4" data-testid="tracking-panel-attributions">
          <Card>
            <CardContent className="pt-5">
              <form onSubmit={handleAttrSearchSubmit} className="space-y-3">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
                  <div className="space-y-1.5 lg:col-span-2">
                    <Label htmlFor="tracking-attr-entity-type" className="text-xs text-muted-foreground">
                      {t('实体类型', 'Entity Type')}
                    </Label>
                    <Select
                      value={attrEntityType || 'all'}
                      onValueChange={val => {
                        setAttrEntityType(val === 'all' ? '' : (val as TrackingEntityType))
                        setAttrOffset(0)
                      }}
                    >
                      <SelectTrigger id="tracking-attr-entity-type" data-testid="tracking-attr-entity-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{t('全部实体', 'All Entities')}</SelectItem>
                        {TRACKING_ENTITIES.map(ent => (
                          <SelectItem key={ent} value={ent}>
                            {translateTrackingEntity(ent, locale)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5 lg:col-span-3">
                    <Label htmlFor="tracking-attr-entity-id" className="text-xs text-muted-foreground">
                      {t('实体 ID', 'Entity ID')}
                    </Label>
                    <Input
                      id="tracking-attr-entity-id"
                      data-testid="tracking-attr-entity-id"
                      placeholder={t('例如 order_9188 或 co_01', 'e.g. order_9188')}
                      value={attrEntityIdInput}
                      onChange={e => {
                        setAttrEntityIdInput(e.target.value)
                        if (attrFilterError) setAttrFilterError(null)
                      }}
                    />
                  </div>

                  <div className="space-y-1.5 lg:col-span-2">
                    <Label htmlFor="tracking-attr-ad-id" className="text-xs text-muted-foreground">
                      {t('广告 ID (ad_id)', 'Ad ID')}
                    </Label>
                    <Input
                      id="tracking-attr-ad-id"
                      data-testid="tracking-attr-ad-id"
                      placeholder="ad_1203..."
                      value={attrAdIdInput}
                      onChange={e => {
                        setAttrAdIdInput(e.target.value)
                        if (attrFilterError) setAttrFilterError(null)
                      }}
                    />
                  </div>

                  <div className="space-y-1.5 lg:col-span-5">
                    <Label htmlFor="tracking-attr-utm" className="text-xs text-muted-foreground">
                      {t('UTM 来源 (utm_source)', 'UTM Source')}
                    </Label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="tracking-attr-utm"
                        data-testid="tracking-attr-utm"
                        placeholder={t('例如 facebook / google / tiktok', 'e.g. facebook / google')}
                        value={attrUtmInput}
                        onChange={e => {
                          setAttrUtmInput(e.target.value)
                          if (attrFilterError) setAttrFilterError(null)
                        }}
                      />
                      <Button type="submit" variant="outline" size="sm" data-testid="tracking-attr-search-btn">
                        <Search className="h-3.5 w-3.5" />
                        {t('查询', 'Search')}
                      </Button>
                      {(attrEntityType || appliedAttrEntityId || appliedAttrAdId || appliedAttrUtm) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setAttrEntityType('')
                            setAttrEntityIdInput('')
                            setAttrAdIdInput('')
                            setAttrUtmInput('')
                            setAppliedAttrEntityId('')
                            setAppliedAttrAdId('')
                            setAppliedAttrUtm('')
                            setAttrFilterError(null)
                            setAttrOffset(0)
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                          {t('重置', 'Reset')}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
                {attrFilterError && (
                  <Alert variant="destructive" data-testid="tracking-attr-filter-error">
                    <AlertDescription>{attrFilterError}</AlertDescription>
                  </Alert>
                )}
              </form>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            {attributionsStatus === 'loading' && attributions.length === 0 ? (
              <CardContent className="space-y-2.5 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            ) : attributionsStatus === 'error' ? (
              <CardContent className="space-y-3 pt-6 pb-6" data-testid="tracking-attributions-error">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{attributionsError}</AlertDescription>
                </Alert>
                <Button type="button" variant="outline" size="sm" onClick={() => void loadAttributions()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </CardContent>
            ) : visibleAttributions.length === 0 ? (
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {t('暂无符合条件的归因记录。', 'No attribution records found.')}
              </CardContent>
            ) : (
              <Table data-testid="tracking-attributions-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('业务实体', 'Entity')}</TableHead>
                    <TableHead>{t('首次 / 末次 UTM', 'First / Last UTM')}</TableHead>
                    <TableHead>{t('广告层级', 'Ad Hierarchy')}</TableHead>
                    <TableHead>{t('点击标识', 'Click IDs')}</TableHead>
                    <TableHead>{t('归因锁定', 'Lock State')}</TableHead>
                    <TableHead>{t('更新时间', 'Updated At')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleAttributions.map(row => {
                    const clickIds = collectAttributionClickIds(row)
                    const lockState = getAttributionLockState(row)
                    const firstUtm = [row.first_utm_source, row.first_utm_campaign]
                      .filter(Boolean)
                      .join(' / ')
                    const lastUtm = [row.last_utm_source, row.last_utm_medium, row.last_utm_campaign]
                      .filter(Boolean)
                      .join(' / ')
                    return (
                      <TableRow
                        key={row.id}
                        className="cursor-pointer"
                        onClick={() => setSelectedAttribution(row)}
                        data-testid={`tracking-attr-row-${row.id}`}
                      >
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <Badge variant="outline" className="w-fit text-[10px]">
                              {translateTrackingEntity(row.entity_type, locale)}
                            </Badge>
                            <span className="max-w-[160px] truncate font-mono text-xs text-foreground">
                              {row.entity_id}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="space-y-0.5 text-xs">
                            <div className="max-w-[190px] truncate text-foreground" title={firstUtm}>
                              <span className="text-muted-foreground">{t('首：', '1st: ')}</span>
                              {firstUtm || '—'}
                            </div>
                            <div className="max-w-[190px] truncate text-muted-foreground" title={lastUtm}>
                              <span>{t('末：', 'Last: ')}</span>
                              {lastUtm || '—'}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="max-w-[190px] truncate font-mono text-[11px] text-foreground">
                            {row.last_ad_id || row.first_ad_id || '—'}
                          </div>
                          {row.last_campaign_id && (
                            <div className="max-w-[190px] truncate font-mono text-[10px] text-muted-foreground">
                              {t('系列：', 'Camp: ')}
                              {row.last_campaign_id}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {clickIds.length === 0 ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {clickIds.map(c => (
                                <Badge key={c.key} variant="secondary" className="font-mono text-[10px]">
                                  {c.key}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={lockState === 'unlocked' ? 'muted' : 'info'}>
                            {lockState !== 'unlocked' && <Lock className="h-3 w-3" />}
                            {lockState === 'crm_locked'
                              ? t('CRM 锁定', 'CRM Locked')
                              : lockState === 'session_first_touch_locked'
                                ? t('首触锁定', 'First Touch')
                                : lockState === 'source_locked'
                                  ? t('来源锁定', 'Source Locked')
                                  : t('未锁定', 'Unlocked')}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(row.updated_at || row.created_at, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={e => {
                              e.stopPropagation()
                              setSelectedAttribution(row)
                            }}
                            data-testid={`tracking-attr-inspect-${row.id}`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            {t('详情', 'Inspect')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            {attributionsStatus === 'loaded' && attributionsCount !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {t(
                    `共 ${formatLocaleNumber(attributionsCount, locale)} 条 · 本页显示 ${formatLocaleNumber(visibleAttributions.length, locale)} 条`,
                    `Total ${formatLocaleNumber(attributionsCount, locale)} · Showing ${formatLocaleNumber(visibleAttributions.length, locale)} on page`
                  )}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={attrOffset === 0}
                    onClick={() => setAttrOffset(Math.max(0, attrOffset - PAGE_LIMIT))}
                  >
                    {t('上一页', 'Previous')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={attrOffset + PAGE_LIMIT >= attributionsCount}
                    onClick={() => setAttrOffset(attrOffset + PAGE_LIMIT)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </TabsContent>

        {/* Tab 4: Ad Dispatch Queue (P1-7: independent server-backed query & pagination) */}
        <TabsContent value="dispatch" className="space-y-4" data-testid="tracking-panel-dispatch">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Activity className="h-4 w-4" />
                  {t('广告平台回传队列', 'Ad Platform Dispatch Queue')}
                </CardTitle>

                <div className="flex flex-wrap items-center gap-1.5">
                  {overviewStatus === 'loaded' &&
                    overview?.enabled_adapters.map(ad => {
                      const matchedCard = overview.adapter_cards?.find(c => c.key === ad)
                      const badgeVariant = matchedCard
                        ? trackingAdapterCardStatusVariant(matchedCard)
                        : 'success'
                      return (
                        <Badge key={ad} variant={badgeVariant} className="text-[11px]">
                          {translateTrackingAdapter(ad, locale)}
                          {matchedCard ? ` · ${translateTrackingAdapterCardStatus(matchedCard.status, locale)}` : ''}
                        </Badge>
                      )
                    })}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Server-Backed Status Filter Chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'issues', zh: '全部异常（失败+部分失败）', en: 'All Issues (Failed + Partial)' },
                    { id: 'failed', zh: '派发失败', en: 'Failed' },
                    { id: 'partial_failed', zh: '部分失败', en: 'Partial Failed' },
                    { id: 'pending', zh: '待派发', en: 'Pending' },
                    { id: 'skipped_dry_run', zh: '演练跳过', en: 'Skipped (Dry Run)' },
                    { id: 'sent', zh: '已送达', en: 'Sent' },
                    { id: 'all', zh: '全部队列', en: 'All Queued' },
                  ] as const
                ).map(pill => {
                  const active = dispatchFilter === pill.id
                  return (
                    <Button
                      key={pill.id}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      onClick={() => {
                        setDispatchFilter(pill.id)
                        setDispatchOffset(0)
                      }}
                      data-testid={`dispatch-filter-${pill.id}`}
                    >
                      {t(pill.zh, pill.en)}
                    </Button>
                  )
                })}
              </div>

              {dispatchStatus === 'loading' && dispatchEvents.length === 0 ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : dispatchStatus === 'error' ? (
                <div className="space-y-3" data-testid="tracking-dispatch-error">
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>{dispatchError}</AlertDescription>
                  </Alert>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void loadDispatchQueue()}
                    data-testid="tracking-dispatch-retry-btn"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('重试', 'Retry')}
                  </Button>
                </div>
              ) : visibleDispatchEvents.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-10 text-center text-sm text-muted-foreground">
                  {t('当前队列视图下暂无回传任务。', 'No dispatch queue entries match this view.')}
                </div>
              ) : (
                <div className="rounded-lg border border-border overflow-hidden">
                  <Table data-testid="tracking-dispatch-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('事件', 'Event')}</TableHead>
                        <TableHead>{t('状态', 'Status')}</TableHead>
                        <TableHead>{t('失败原因 / 最近诊断', 'Last Error / Diagnostic')}</TableHead>
                        <TableHead className="text-right">{t('重试进度', 'Retries')}</TableHead>
                        <TableHead>{t('下次重试 / 派发时间', 'Next Retry / Dispatched')}</TableHead>
                        <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleDispatchEvents.map(row => {
                        const replayable = isTrackingEventReplayable(row.status)
                        const isRowReplaying = replayingIds.has(row.id)
                        return (
                          <TableRow
                            key={row.id}
                            className="cursor-pointer"
                            onClick={() => setSelectedEventId(row.id)}
                            data-testid={`tracking-dispatch-row-${row.id}`}
                          >
                            <TableCell>
                              <div className="font-medium text-foreground">
                                {translateTrackingEventName(row.event_name, locale)}
                              </div>
                              <div className="max-w-[180px] truncate font-mono text-[11px] text-muted-foreground">
                                {row.event_id}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant={trackingStatusVariant(row.status)}>
                                {translateTrackingStatus(row.status, locale)}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {row.last_error ? (
                                <span
                                  className="block max-w-[260px] truncate font-mono text-xs text-red-600"
                                  title={row.last_error}
                                >
                                  {row.last_error}
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {row.status === 'sent'
                                    ? t('事件已标记送达（详见投递日志）', 'Event marked sent (see delivery logs)')
                                    : row.status === 'skipped_dry_run'
                                      ? t('演练模式未发起外网回传', 'Skipped in dry-run mode')
                                      : t('等待派发调度', 'Awaiting dispatch')}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                              {formatLocaleNumber(row.retry_count, locale)} / {formatLocaleNumber(row.max_retries, locale)}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                              {row.next_retry_at
                                ? formatDateTime(row.next_retry_at, locale)
                                : formatDateTime(row.dispatched_at || row.updated_at, locale)}
                            </TableCell>
                            <TableCell className="text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={e => {
                                    e.stopPropagation()
                                    setSelectedEventId(row.id)
                                  }}
                                  data-testid={`tracking-dispatch-inspect-${row.id}`}
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  {t('回传详情', 'Logs')}
                                </Button>
                                {canManageTracking && replayable && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={!canWrite || writeBusy || isRowReplaying}
                                    onClick={e => {
                                      e.stopPropagation()
                                      void handleRequestReplay({
                                        id: row.id,
                                        event_id: row.event_id,
                                        status: row.status,
                                      })
                                    }}
                                    data-testid={`tracking-dispatch-replay-${row.id}`}
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    {t('补发', 'Replay')}
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}

              {/* Independent Dispatch Queue Pagination Footer */}
              {dispatchStatus === 'loaded' && dispatchCount !== null && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                  <span className="tabular-nums" data-testid="tracking-dispatch-footer-count">
                    {t(
                      `队列共 ${formatLocaleNumber(dispatchCount, locale)} 条 · 本页显示 ${formatLocaleNumber(visibleDispatchEvents.length, locale)} 条`,
                      `Queue total ${formatLocaleNumber(dispatchCount, locale)} · Showing ${formatLocaleNumber(visibleDispatchEvents.length, locale)} on page`
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={dispatchOffset === 0}
                      onClick={() => setDispatchOffset(Math.max(0, dispatchOffset - PAGE_LIMIT))}
                      data-testid="tracking-dispatch-prev-btn"
                    >
                      {t('上一页', 'Previous')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!dispatchHasNext}
                      onClick={() => setDispatchOffset(dispatchOffset + PAGE_LIMIT)}
                      data-testid="tracking-dispatch-next-btn"
                    >
                      {t('下一页', 'Next')}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Drawers */}
      <TrackingEventDetailSheet
        eventId={selectedEventId}
        canManageTracking={canManageTracking}
        canWrite={canWrite}
        writeBusy={writeBusy}
        replayingIds={replayingIds}
        refreshTick={refreshTick}
        onClose={() => setSelectedEventId(null)}
        onRequestReplay={target => void handleRequestReplay(target)}
        onAuthError={handleAuthError}
      />

      <TrackingAttributionDetailSheet
        record={selectedAttribution}
        onClose={() => setSelectedAttribution(null)}
      />

      {/* Production Write Confirmation Dialog (Pinned Target + Mutex Protected) */}
      <Dialog
        open={Boolean(pendingConfirm)}
        onOpenChange={open => {
          if (!open) handleCancelConfirm()
        }}
      >
        <DialogContent data-testid="tracking-prod-confirm-dialog">
          <DialogHeader>
            <DialogTitle>
              {pendingConfirm?.kind === 'dispatch'
                ? t('确认在生产模式执行批量派发', 'Confirm Production Dispatch')
                : t('确认在生产模式执行单条补发', 'Confirm Production Replay')}
            </DialogTitle>
            <DialogDescription data-testid="tracking-prod-confirm-desc">
              {pendingConfirm?.kind === 'dispatch'
                ? t(
                    '当前后端处于生产模式，确认后将向已启用的广告平台发送真实转化回传。',
                    'Backend is in production mode. Confirming will send real conversion events to enabled ad platforms.'
                  )
                : t(
                    `当前处于生产模式，确认后将补发事件 ${pendingConfirm?.target.event_id ?? ''} 至广告平台。`,
                    `Production mode active. Confirming will replay event ${pendingConfirm?.target.event_id ?? ''} to ad platforms.`
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={handleCancelConfirm}
              data-testid="tracking-prod-cancel-btn"
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => void handleConfirmWrite()}
              data-testid="tracking-prod-confirm-btn"
            >
              {t('确认执行', 'Confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
