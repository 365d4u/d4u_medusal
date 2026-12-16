'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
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
  TRACKING_ADAPTERS,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_ORDER_TYPES,
  TRACKING_STATUSES,
  TRACKING_TIME_WINDOWS,
  collectAttributionClickIds,
  evaluateTrackingReadiness,
  filterByTimeWindow,
  formatPhase3Error,
  formatSuccessRatePercent,
  getAttributionLockState,
  isTrackingEventReplayable,
  phase3Api,
  translateTrackingAdapter,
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
  type TrackingAttributionRecord,
  type TrackingEntityType,
  type TrackingMode,
  type TrackingOrderType,
  type TrackingOutboxEvent,
  type TrackingOutboxStatus,
  type TrackingTimeWindow,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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

type TrackingTabKey = 'overview' | 'events' | 'attributions' | 'dispatch'

const PAGE_LIMIT = 25

type PendingWriteConfirm =
  | { kind: 'dispatch'; latestOverview: AdminTrackingOverviewResponse }
  | { kind: 'replay'; target: ReplayTarget; latestOverview: AdminTrackingOverviewResponse }

export function TrackingWorkbench() {
  const { locale, t } = useAdminI18n()
  const { permissions, refreshSession } = useStaffSession()
  const isSuperAdmin = permissions.isSuperAdmin

  const [activeTab, setActiveTab] = React.useState<TrackingTabKey>('overview')
  const [timeWindow, setTimeWindow] = React.useState<TrackingTimeWindow>('all')
  const [refreshTick, setRefreshTick] = React.useState(0)

  // Overview state (strictly distinguishes error from 0!)
  const [overview, setOverview] = React.useState<AdminTrackingOverviewResponse | null>(null)
  const [overviewLoading, setOverviewLoading] = React.useState(true)
  const [overviewError, setOverviewError] = React.useState<string | null>(null)

  // Events state (shared by Events tab and Dispatch Queue tab)
  const [eventStatusFilter, setEventStatusFilter] = React.useState<'' | TrackingOutboxStatus>('')
  const [eventNameFilter, setEventNameFilter] = React.useState<'' | StandardTrackingEventName>('')
  const [orderTypeFilter, setOrderTypeFilter] = React.useState<'' | TrackingOrderType>('')
  const [eventQueryInput, setEventQueryInput] = React.useState('')
  const [appliedEventQuery, setAppliedEventQuery] = React.useState('')
  const [eventFilterError, setEventFilterError] = React.useState<string | null>(null)
  const [eventsOffset, setEventsOffset] = React.useState(0)
  const [events, setEvents] = React.useState<TrackingOutboxEvent[]>([])
  const [eventsCount, setEventsCount] = React.useState<number | null>(null)
  const [eventsLoading, setEventsLoading] = React.useState(true)
  const [eventsError, setEventsError] = React.useState<string | null>(null)

  // Dispatch queue filter
  const [dispatchQuickFilter, setDispatchQuickFilter] = React.useState<'all' | 'issues' | TrackingOutboxStatus>('all')

  // Attributions state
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
  const [attributionsLoading, setAttributionsLoading] = React.useState(true)
  const [attributionsError, setAttributionsError] = React.useState<string | null>(null)

  // Drawers & Write actions
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(null)
  const [selectedAttribution, setSelectedAttribution] = React.useState<TrackingAttributionRecord | null>(null)
  const [dispatching, setDispatching] = React.useState(false)
  const [replayingIds, setReplayingIds] = React.useState<Set<string>>(() => new Set())
  const [pendingConfirm, setPendingConfirm] = React.useState<PendingWriteConfirm | null>(null)

  const overviewSeqRef = React.useRef(0)
  const eventsSeqRef = React.useRef(0)
  const attrSeqRef = React.useRef(0)

  const handleAuthError = React.useCallback(
    (err: unknown) => {
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
        void refreshSession()
      }
    },
    [refreshSession]
  )

  const loadOverview = React.useCallback(async () => {
    const seq = ++overviewSeqRef.current
    setOverviewLoading(true)
    setOverviewError(null)
    try {
      const data = await phase3Api.getTrackingOverview()
      if (seq !== overviewSeqRef.current) return
      setOverview(data)
    } catch (err) {
      if (seq !== overviewSeqRef.current) return
      handleAuthError(err)
      setOverview(null)
      setOverviewError(formatPhase3Error(err, locale))
    } finally {
      if (seq === overviewSeqRef.current) setOverviewLoading(false)
    }
  }, [locale, handleAuthError])

  const loadEvents = React.useCallback(async () => {
    const seq = ++eventsSeqRef.current
    setEventsLoading(true)
    setEventsError(null)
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
    } catch (err) {
      if (seq !== eventsSeqRef.current) return
      handleAuthError(err)
      setEvents([])
      setEventsCount(null)
      setEventsError(formatPhase3Error(err, locale))
    } finally {
      if (seq === eventsSeqRef.current) setEventsLoading(false)
    }
  }, [eventStatusFilter, eventNameFilter, orderTypeFilter, appliedEventQuery, eventsOffset, locale, handleAuthError])

  const loadAttributions = React.useCallback(async () => {
    const seq = ++attrSeqRef.current
    setAttributionsLoading(true)
    setAttributionsError(null)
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
    } catch (err) {
      if (seq !== attrSeqRef.current) return
      handleAuthError(err)
      setAttributions([])
      setAttributionsCount(null)
      setAttributionsError(formatPhase3Error(err, locale))
    } finally {
      if (seq === attrSeqRef.current) setAttributionsLoading(false)
    }
  }, [attrEntityType, appliedAttrEntityId, appliedAttrAdId, appliedAttrUtm, attrOffset, locale, handleAuthError])

  React.useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  React.useEffect(() => {
    void loadEvents()
  }, [loadEvents, refreshTick])

  React.useEffect(() => {
    void loadAttributions()
  }, [loadAttributions, refreshTick])

  const handleRefreshAll = () => {
    setRefreshTick(prev => prev + 1)
  }

  const canWrite = isSuperAdmin && overview !== null && !overviewError

  const executeDispatch = async () => {
    setDispatching(true)
    try {
      const res = await phase3Api.dispatchTrackingEvents(25)
      if (res.processed > 0) {
        toast.success(
          t(`已派发处理 ${res.processed} 条回传事件`, `Dispatched ${res.processed} tracking events`)
        )
      } else {
        toast.info(t('当前没有待派发的事件', 'No pending tracking events to dispatch'))
      }
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      handleAuthError(err)
      toast.error(formatPhase3Error(err, locale))
    } finally {
      setDispatching(false)
    }
  }

  const executeReplay = async (target: ReplayTarget) => {
    setReplayingIds(prev => new Set(prev).add(target.id))
    try {
      const res = await phase3Api.replayTrackingEvent(target.id)
      toast.success(
        t(`事件 ${res.event_id} 已触发安全补发`, `Safe replay triggered for ${res.event_id}`)
      )
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      handleAuthError(err)
      toast.error(formatPhase3Error(err, locale))
    } finally {
      setReplayingIds(prev => {
        const next = new Set(prev)
        next.delete(target.id)
        return next
      })
    }
  }

  const handleRequestDispatch = async () => {
    if (!canWrite || dispatching) return
    try {
      const fresh = await phase3Api.getTrackingOverview()
      setOverview(fresh)
      if (fresh.mode === 'production') {
        setPendingConfirm({ kind: 'dispatch', latestOverview: fresh })
        return
      }
      await executeDispatch()
    } catch (err) {
      handleAuthError(err)
      toast.error(formatPhase3Error(err, locale))
    }
  }

  const handleRequestReplay = async (target: ReplayTarget) => {
    if (!canWrite || !isTrackingEventReplayable(target.status) || replayingIds.has(target.id)) return
    try {
      const fresh = await phase3Api.getTrackingOverview()
      setOverview(fresh)
      if (fresh.mode === 'production') {
        setPendingConfirm({ kind: 'replay', target, latestOverview: fresh })
        return
      }
      await executeReplay(target)
    } catch (err) {
      handleAuthError(err)
      toast.error(formatPhase3Error(err, locale))
    }
  }

  const handleConfirmWrite = async () => {
    const action = pendingConfirm
    setPendingConfirm(null)
    if (!action) return
    if (action.kind === 'dispatch') {
      await executeDispatch()
    } else {
      await executeReplay(action.target)
    }
  }

  // Client-side time-window filtering over fetched page (never pollutes strict backend query params)
  const visibleEvents = React.useMemo(
    () => filterByTimeWindow(events, timeWindow),
    [events, timeWindow]
  )

  const visibleAttributions = React.useMemo(
    () => filterByTimeWindow(attributions, timeWindow),
    [attributions, timeWindow]
  )

  const dispatchQueueEvents = React.useMemo(() => {
    if (dispatchQuickFilter === 'all') return visibleEvents
    if (dispatchQuickFilter === 'issues') {
      return visibleEvents.filter(e => e.status === 'failed' || e.status === 'partial_failed')
    }
    return visibleEvents.filter(e => e.status === dispatchQuickFilter)
  }, [visibleEvents, dispatchQuickFilter])

  const totalOutboxEvents = React.useMemo(() => {
    if (!overview) return null
    return TRACKING_STATUSES.reduce((sum, s) => sum + (overview.counts[s] ?? 0), 0)
  }, [overview])

  const failedAndPartialCount = React.useMemo(() => {
    if (!overview) return null
    return (overview.counts.failed ?? 0) + (overview.counts.partial_failed ?? 0)
  }, [overview])

  const readiness = overview ? evaluateTrackingReadiness(overview) : null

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
    const adErr = validateTrackingFilterInput(attrAdIdInput, 'text', locale)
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
        return t('近 24 小时', 'Last 24h')
      case '7d':
        return t('近 7 天', 'Last 7d')
      case '30d':
        return t('近 30 天', 'Last 30d')
      default:
        return t('全部时间', 'All Time')
    }
  }

  return (
    <div className="space-y-6" data-testid="tracking-workbench">
      {/* Page Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('流量与归因监控', 'Traffic & Attribution')}
            </h1>
            {isSuperAdmin ? (
              <Badge variant="default" data-testid="tracking-role-superadmin">
                <ShieldCheck className="h-3 w-3" />
                {t('超管可操作', 'Superadmin')}
              </Badge>
            ) : (
              <Badge variant="muted" data-testid="tracking-role-readonly">
                <Lock className="h-3 w-3" />
                {t('只读观察', 'Read-only')}
              </Badge>
            )}
            {overview && (
              <Badge variant={trackingModeVariant(overview.mode)} data-testid="tracking-mode-badge">
                {translateTrackingMode(overview.mode, locale)}
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              '实时监控站内转化事件、UTM/广告点击归因轨迹，以及 Meta CAPI / Google Ads / GA4 / Zernio 服务端回传队列。',
              'Monitor storefront & server conversion events, UTM/click-ID attribution trails, and Meta CAPI / Google Ads / GA4 / Zernio dispatch queues.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
          {/* Time Window Switcher */}
          <div
            role="group"
            aria-label={t('时间窗口筛选', 'Time window filter')}
            className="inline-flex items-center rounded-lg border border-border bg-zinc-50 p-0.5"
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
            disabled={overviewLoading}
            onClick={handleRefreshAll}
            data-testid="tracking-refresh-btn"
          >
            <RefreshCw className={overviewLoading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            {t('刷新', 'Refresh')}
          </Button>

          {isSuperAdmin && (
            <Button
              type="button"
              size="sm"
              disabled={!canWrite || dispatching}
              onClick={() => void handleRequestDispatch()}
              data-testid="tracking-dispatch-btn"
            >
              <Send className="h-3.5 w-3.5" />
              {dispatching ? t('派发中...', 'Dispatching...') : t('立即派发回传', 'Dispatch Queue')}
            </Button>
          )}
        </div>
      </div>

      {/* Honest 503 / Load Error Alert for Overview */}
      {overviewError && (
        <Alert variant="destructive" data-testid="tracking-overview-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('追踪概览数据加载失败', 'Unable to load tracking overview')}</AlertTitle>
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
              {overviewLoading && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : totalOutboxEvents !== null ? (
                totalOutboxEvents.toLocaleString()
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {overview
              ? t(
                  `已送达 ${overview.counts.sent ?? 0} · 待派发 ${overview.counts.pending ?? 0}`,
                  `Sent ${overview.counts.sent ?? 0} · Pending ${overview.counts.pending ?? 0}`
                )
              : t('暂未获取概览统计', 'Overview unavailable')}
          </CardContent>
        </Card>

        <Card data-testid="tracking-kpi-attributions">
          <CardHeader className="pb-2">
            <CardDescription>{t('转化归因记录', 'Attribution Records')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {attributionsLoading && attributionsCount === null ? (
                <Skeleton className="h-8 w-20" />
              ) : attributionsCount !== null ? (
                attributionsCount.toLocaleString()
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {attributionsError
              ? t('归因接口暂不可用', 'Attribution endpoint unavailable')
              : t('涵盖订单、定制单、购物车与会话归因', 'Orders, custom orders, carts & sessions')}
          </CardContent>
        </Card>

        <Card data-testid="tracking-kpi-success-rate">
          <CardHeader className="pb-2">
            <CardDescription>{t('24h 回传成功率', '24h Delivery Success Rate')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {overviewLoading && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : overview ? (
                formatSuccessRatePercent(overview.success_rate_24h)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {overview
              ? overview.success_rate_24h === null
                ? t('近 24h 无真实网络回传尝试', 'No live network delivery attempts in 24h')
                : t('按真实送达 / 总尝试数计算', 'Measured across live delivery attempts')
              : t('等待服务恢复后刷新', 'Retry once backend recovers')}
          </CardContent>
        </Card>

        <Card
          className="cursor-pointer transition-colors hover:bg-zinc-50/80"
          onClick={() => {
            setDispatchQuickFilter('issues')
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
              {overviewLoading && !overview ? (
                <Skeleton className="h-8 w-20" />
              ) : failedAndPartialCount !== null ? (
                failedAndPartialCount.toLocaleString()
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {overview
              ? t(
                  `失败 ${overview.counts.failed ?? 0} · 部分失败 ${overview.counts.partial_failed ?? 0}（点击排查）`,
                  `Failed ${overview.counts.failed ?? 0} · Partial ${overview.counts.partial_failed ?? 0} (Inspect)`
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
          <TabsTrigger value="events" data-testid="tracking-tab-events">
            {t('事件流', 'Event Stream')}
            {eventsCount !== null && (
              <span className="ml-1.5 text-[11px] text-muted-foreground tabular-nums">
                ({eventsCount})
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="attributions" data-testid="tracking-tab-attributions">
            {t('归因明细', 'Attributions')}
            {attributionsCount !== null && (
              <span className="ml-1.5 text-[11px] text-muted-foreground tabular-nums">
                ({attributionsCount})
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="dispatch" data-testid="tracking-tab-dispatch">
            {t('广告回传队列', 'Ad Dispatch Queue')}
            {failedAndPartialCount !== null && failedAndPartialCount > 0 && (
              <Badge variant="destructive" className="ml-1.5 px-1.5 py-0 text-[10px] tabular-nums">
                {failedAndPartialCount}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Overview */}
        <TabsContent value="overview" className="space-y-5" data-testid="tracking-panel-overview">
          {overviewLoading && !overview ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-28 w-full" />
              </CardContent>
            </Card>
          ) : overview && readiness ? (
            <>
              {/* Runtime Posture Banner */}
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
                    <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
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
                          ? t('测试码已配置', 'Test Code Set')
                          : t('未设测试码', 'No Test Code')}
                      </Badge>
                    </div>
                  </div>
                  <CardDescription>
                    {overview.mode === 'production'
                      ? t(
                          '当前处于生产回传模式，派发与补发将发送真实广告转化，写操作均需二次确认。',
                          'Production mode delivers real conversion events; write operations require explicit confirmation.'
                        )
                      : overview.mode === 'test'
                        ? t(
                            '当前处于测试模式，事件将携带 Test Event Code 发往平台测试通道。',
                            'Test mode routes conversion events using the configured Test Event Code.'
                          )
                        : t(
                            '当前处于演练模式，仅记录本地队列与模拟日志，不触发外部网络请求。',
                            'Dry-run mode records events locally without external network calls.'
                          )}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {/* Warnings */}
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

                  {/* Adapter Cards */}
                  <div>
                    <div className="mb-2.5 text-xs font-medium text-muted-foreground">
                      {t('已对接广告与分析通道', 'Configured Ad & Analytics Channels')}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {TRACKING_ADAPTERS.map(adapter => {
                        const enabled = overview.enabled_adapters.includes(adapter)
                        return (
                          <div
                            key={adapter}
                            className="flex items-center justify-between rounded-lg border border-border bg-zinc-50/70 px-3.5 py-3"
                            data-testid={`tracking-adapter-card-${adapter}`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Radio
                                className={
                                  enabled ? 'h-4 w-4 shrink-0 text-emerald-600' : 'h-4 w-4 shrink-0 text-zinc-400'
                                }
                              />
                              <span className="truncate text-sm font-medium text-foreground">
                                {translateTrackingAdapter(adapter, locale)}
                              </span>
                            </div>
                            <Badge variant={enabled ? 'success' : 'muted'}>
                              {enabled ? t('已启用', 'Enabled') : t('未启用', 'Off')}
                            </Badge>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Status Distribution Cards */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    {t('Outbox 状态分布（点击直达筛选）', 'Outbox Status Breakdown')}
                  </CardTitle>
                  <CardDescription>
                    {t(
                      '点击任一状态卡片将自动跳转至事件流并按该状态筛选。',
                      'Click any status card to jump directly into the filtered event stream.'
                    )}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                    {TRACKING_STATUSES.map(status => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => jumpToEventsByStatus(status)}
                        data-testid={`tracking-status-card-${status}`}
                        className="flex flex-col justify-between rounded-lg border border-border bg-background p-3.5 text-left transition-colors hover:bg-zinc-50 cursor-pointer"
                      >
                        <Badge variant={trackingStatusVariant(status)} className="w-fit">
                          {translateTrackingStatus(status, locale)}
                        </Badge>
                        <div className="mt-3 text-2xl font-semibold text-foreground tabular-nums">
                          {(overview.counts[status] ?? 0).toLocaleString()}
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
            {eventsLoading && events.length === 0 ? (
              <CardContent className="space-y-2.5 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            ) : eventsError ? (
              <CardContent className="space-y-3 pt-6" data-testid="tracking-events-error">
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
                          {row.retry_count}/{row.max_retries}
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
                            {isSuperAdmin && replayable && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={!canWrite || isRowReplaying}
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

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
                  `共 ${eventsCount ?? 0} 条 · 当前显示 ${visibleEvents.length} 条`,
                  `Total ${eventsCount ?? 0} · Showing ${visibleEvents.length}`
                )}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={eventsOffset === 0 || eventsLoading}
                  onClick={() => setEventsOffset(Math.max(0, eventsOffset - PAGE_LIMIT))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={eventsOffset + PAGE_LIMIT >= (eventsCount ?? 0) || eventsLoading}
                  onClick={() => setEventsOffset(eventsOffset + PAGE_LIMIT)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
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
                      onChange={e => setAttrEntityIdInput(e.target.value)}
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
                      onChange={e => setAttrAdIdInput(e.target.value)}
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
                        onChange={e => setAttrUtmInput(e.target.value)}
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
                  <Alert variant="destructive">
                    <AlertDescription>{attrFilterError}</AlertDescription>
                  </Alert>
                )}
              </form>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            {attributionsLoading && attributions.length === 0 ? (
              <CardContent className="space-y-2.5 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            ) : attributionsError ? (
              <CardContent className="space-y-3 pt-6">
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

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
                  `共 ${attributionsCount ?? 0} 条 · 当前显示 ${visibleAttributions.length} 条`,
                  `Total ${attributionsCount ?? 0} · Showing ${visibleAttributions.length}`
                )}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={attrOffset === 0 || attributionsLoading}
                  onClick={() => setAttrOffset(Math.max(0, attrOffset - PAGE_LIMIT))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={attrOffset + PAGE_LIMIT >= (attributionsCount ?? 0) || attributionsLoading}
                  onClick={() => setAttrOffset(attrOffset + PAGE_LIMIT)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </Card>
        </TabsContent>

        {/* Tab 4: Ad Dispatch Queue */}
        <TabsContent value="dispatch" className="space-y-4" data-testid="tracking-panel-dispatch">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Activity className="h-4 w-4" />
                    {t('广告平台回传队列', 'Ad Platform Dispatch Queue')}
                  </CardTitle>
                  <CardDescription>
                    {t(
                      '集中排查 Meta CAPI / Google Ads / GA4 / Zernio 回传失败原因、重试计划并执行安全补发。',
                      'Inspect Meta CAPI / Google Ads / GA4 / Zernio failures, retry schedules, and trigger safe replays.'
                    )}
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {overview?.enabled_adapters.map(ad => (
                    <Badge key={ad} variant="success" className="text-[11px]">
                      {translateTrackingAdapter(ad, locale)}
                    </Badge>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Quick Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', zh: '全部队列', en: 'All Queued' },
                    { id: 'issues', zh: '失败与部分失败', en: 'Failed & Partial' },
                    { id: 'pending', zh: '待派发', en: 'Pending' },
                    { id: 'skipped_dry_run', zh: '演练跳过', en: 'Skipped (Dry Run)' },
                    { id: 'sent', zh: '已送达', en: 'Sent' },
                  ] as const
                ).map(pill => {
                  const active = dispatchQuickFilter === pill.id
                  return (
                    <Button
                      key={pill.id}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      onClick={() => setDispatchQuickFilter(pill.id)}
                      data-testid={`dispatch-filter-${pill.id}`}
                    >
                      {t(pill.zh, pill.en)}
                    </Button>
                  )
                })}
              </div>

              {dispatchQueueEvents.length === 0 ? (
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
                      {dispatchQueueEvents.map(row => {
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
                                    ? t('各目标通道均已送达', 'All destinations succeeded')
                                    : row.status === 'skipped_dry_run'
                                      ? t('演练模式未发起外网回传', 'Skipped in dry-run mode')
                                      : t('等待派发调度', 'Awaiting dispatch')}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                              {row.retry_count} / {row.max_retries}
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
                                {isSuperAdmin && replayable && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={!canWrite || isRowReplaying}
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
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Drawers */}
      <TrackingEventDetailSheet
        eventId={selectedEventId}
        isSuperAdmin={isSuperAdmin}
        canWrite={canWrite}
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

      {/* Production Write Confirmation Dialog */}
      <Dialog
        open={Boolean(pendingConfirm)}
        onOpenChange={open => {
          if (!open) setPendingConfirm(null)
        }}
      >
        <DialogContent data-testid="tracking-prod-confirm-dialog">
          <DialogHeader>
            <DialogTitle>
              {pendingConfirm?.kind === 'dispatch'
                ? t('确认在生产模式执行批量派发', 'Confirm Production Dispatch')
                : t('确认在生产模式执行单条补发', 'Confirm Production Replay')}
            </DialogTitle>
            <DialogDescription>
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
            <Button type="button" variant="outline" onClick={() => setPendingConfirm(null)}>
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
