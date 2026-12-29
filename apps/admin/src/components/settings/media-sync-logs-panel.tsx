'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  FolderSync,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  Search,
  SkipForward,
  X,
  XCircle,
} from 'lucide-react'
import {
  MEDIA_SYNC_PAGE_LIMIT,
  MEDIA_SYNC_STAGES,
  buildMediaSyncOrderHref,
  fetchMediaSyncLogs,
  formatBeijingDateTime,
  formatMediaMetaLine,
  formatMediaSyncDriveLabel,
  formatMediaSyncLogsError,
  formatMediaSyncReason,
  formatMediaSyncStageLabel,
  getMediaSyncDriveStatusMeta,
  getMediaSyncRowStatusMeta,
  type MediaSyncDriveFilter,
  type MediaSyncDriveHeartbeat,
  type MediaSyncDriveId,
  type MediaSyncLogItem,
  type MediaSyncRangeFilter,
  type MediaSyncStageFilter,
  type MediaSyncStatusFilter,
  type MediaSyncSummary,
} from '@/lib/media-sync-logs-api'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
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

const SEARCH_DEBOUNCE_MS = 300
const HEARTBEAT_DRIVE_ORDER: readonly MediaSyncDriveId[] = ['1070', '1040']

const STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: MediaSyncStatusFilter; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'needs_review', label: '待复核' },
  { value: 'failed', label: '同步失败' },
  { value: 'skipped', label: '已跳过' },
  { value: 'committed', label: '已入库' },
]

const RANGE_FILTER_OPTIONS: ReadonlyArray<{ value: MediaSyncRangeFilter; label: string }> = [
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部时间' },
]

const DRIVE_FILTER_OPTIONS: ReadonlyArray<{ value: MediaSyncDriveFilter; label: string }> = [
  { value: 'all', label: '全部网盘' },
  { value: '1070', label: '设计稿盘（1070）' },
  { value: '1040', label: '成品盘（1040）' },
]

const EMPTY_SUMMARY: MediaSyncSummary = {
  needsReview: 0,
  failed: 0,
  skipped: 0,
  committedToday: 0,
  committedInRange: 0,
  total: 0,
}

export function MediaSyncLogsPanel() {
  const [statusFilter, setStatusFilter] = React.useState<MediaSyncStatusFilter>('all')
  const [rangeFilter, setRangeFilter] = React.useState<MediaSyncRangeFilter>('7d')
  const [driveFilter, setDriveFilter] = React.useState<MediaSyncDriveFilter>('all')
  const [stageFilter, setStageFilter] = React.useState<MediaSyncStageFilter>('all')
  const [searchInput, setSearchInput] = React.useState('')
  const [appliedQuery, setAppliedQuery] = React.useState('')
  const [offset, setOffset] = React.useState(0)

  const [initialLoaded, setInitialLoaded] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<unknown>(null)

  const [drives, setDrives] = React.useState<MediaSyncDriveHeartbeat[]>([])
  const [summary, setSummary] = React.useState<MediaSyncSummary>(EMPTY_SUMMARY)
  const [rows, setRows] = React.useState<MediaSyncLogItem[]>([])
  const [total, setTotal] = React.useState(0)

  const seqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const debounceRef = React.useRef<number | null>(null)
  const isComposingRef = React.useRef(false)

  const cancelDebounce = React.useCallback(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
  }, [])

  const loadLogs = React.useCallback(async () => {
    const seq = ++seqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setLoadError(null)
    try {
      const data = await fetchMediaSyncLogs(
        {
          status: statusFilter,
          range: rangeFilter,
          driveId: driveFilter,
          stage: stageFilter,
          q: appliedQuery || undefined,
          limit: MEDIA_SYNC_PAGE_LIMIT,
          offset,
        },
        { signal: controller.signal }
      )
      if (seq !== seqRef.current) return
      setDrives(data.drives)
      setSummary(data.summary)
      setRows(data.rows)
      setTotal(data.total)
      setInitialLoaded(true)
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return
      setLoadError(err)
    } finally {
      if (seq === seqRef.current) {
        setLoading(false)
      }
    }
  }, [statusFilter, rangeFilter, driveFilter, stageFilter, appliedQuery, offset])

  React.useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  React.useEffect(() => {
    return () => {
      cancelDebounce()
      abortRef.current?.abort()
    }
  }, [cancelDebounce])

  const scheduleSearch = React.useCallback(
    (nextValue: string) => {
      cancelDebounce()
      debounceRef.current = window.setTimeout(() => {
        debounceRef.current = null
        setOffset(0)
        setAppliedQuery(nextValue.trim())
      }, SEARCH_DEBOUNCE_MS)
    },
    [cancelDebounce]
  )

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value
    setSearchInput(val)
    if (!isComposingRef.current) {
      scheduleSearch(val)
    }
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    cancelDebounce()
    setOffset(0)
    setAppliedQuery(searchInput.trim())
  }

  const handleResetFilters = () => {
    cancelDebounce()
    setStatusFilter('all')
    setRangeFilter('7d')
    setDriveFilter('all')
    setStageFilter('all')
    setSearchInput('')
    setAppliedQuery('')
    setOffset(0)
  }

  const hasCustomFilter =
    statusFilter !== 'all' ||
    rangeFilter !== '7d' ||
    driveFilter !== 'all' ||
    stageFilter !== 'all' ||
    appliedQuery.length > 0

  const driveMap = React.useMemo(() => {
    const map = new Map<string, MediaSyncDriveHeartbeat>()
    for (const d of drives) {
      if (d.driveId) map.set(d.driveId, d)
    }
    return map
  }, [drives])

  const currentPage = Math.floor(offset / MEDIA_SYNC_PAGE_LIMIT) + 1
  const totalPages = Math.max(1, Math.ceil(total / MEDIA_SYNC_PAGE_LIMIT))
  const canPrev = offset > 0
  const canNext = offset + MEDIA_SYNC_PAGE_LIMIT < total

  const summaryCards: ReadonlyArray<{
    key: string
    label: string
    value: number
    active: boolean
    accentClass: string
    icon: React.ReactNode
    onClick: () => void
    testId: string
  }> = [
    {
      key: 'needs_review',
      label: '待复核',
      value: summary.needsReview,
      active: statusFilter === 'needs_review',
      accentClass: 'text-amber-700 dark:text-amber-400',
      icon: <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />,
      onClick: () => {
        setOffset(0)
        setStatusFilter(prev => (prev === 'needs_review' ? 'all' : 'needs_review'))
      },
      testId: 'media-sync-card-needs-review',
    },
    {
      key: 'failed',
      label: '同步失败',
      value: summary.failed,
      active: statusFilter === 'failed',
      accentClass: 'text-red-700 dark:text-red-400',
      icon: <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />,
      onClick: () => {
        setOffset(0)
        setStatusFilter(prev => (prev === 'failed' ? 'all' : 'failed'))
      },
      testId: 'media-sync-card-failed',
    },
    {
      key: 'skipped',
      label: '已跳过',
      value: summary.skipped,
      active: statusFilter === 'skipped',
      accentClass: 'text-zinc-700 dark:text-zinc-300',
      icon: <SkipForward className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />,
      onClick: () => {
        setOffset(0)
        setStatusFilter(prev => (prev === 'skipped' ? 'all' : 'skipped'))
      },
      testId: 'media-sync-card-skipped',
    },
    {
      key: 'committed_today',
      label: '今日已入库',
      value: summary.committedToday,
      active: statusFilter === 'committed' && rangeFilter === 'today',
      accentClass: 'text-emerald-700 dark:text-emerald-400',
      icon: <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />,
      onClick: () => {
        setOffset(0)
        if (statusFilter === 'committed' && rangeFilter === 'today') {
          setStatusFilter('all')
        } else {
          setStatusFilter('committed')
          setRangeFilter('today')
        }
      },
      testId: 'media-sync-card-committed-today',
    },
  ]

  return (
    <div className="space-y-5" data-testid="media-sync-logs-panel">
      {/* 1. Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-[#0B0B0B] dark:text-white">
              素材同步日志
            </h1>
          </div>
          <p className="text-xs text-muted-foreground">
            查看企业网盘设计稿与成品素材的自动同步状态与待处理记录
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => void loadLogs()}
            className="border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white dark:hover:bg-zinc-900"
            data-testid="media-sync-refresh-btn"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            刷新
          </Button>
        </div>
      </div>

      {/* 2. Drive Heartbeat Bar */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="media-sync-heartbeat-bar">
        {!initialLoaded && loading
          ? HEARTBEAT_DRIVE_ORDER.map(driveId => (
              <Card
                key={driveId}
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              >
                <CardContent className="p-4 space-y-2.5">
                  <Skeleton className="h-5 w-44" />
                  <Skeleton className="h-4 w-64" />
                </CardContent>
              </Card>
            ))
          : HEARTBEAT_DRIVE_ORDER.map(driveId => {
              const drive = driveMap.get(driveId) ?? null
              const statusMeta = getMediaSyncDriveStatusMeta(drive)
              return (
                <Card
                  key={driveId}
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid={`media-sync-drive-${driveId}`}
                >
                  <CardContent className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <HardDrive className="h-4 w-4 shrink-0 text-[#0B0B0B] dark:text-zinc-200" />
                        <span className="text-sm font-semibold text-[#0B0B0B] dark:text-white truncate">
                          {formatMediaSyncDriveLabel(driveId)}
                        </span>
                      </div>
                      <Badge variant={statusMeta.variant} data-testid={`media-sync-drive-status-${driveId}`}>
                        {statusMeta.label}
                      </Badge>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        最近扫描：{drive ? formatBeijingDateTime(drive.lastScannedAt) : '—'}
                      </span>
                      <span className="tabular-nums">
                        最近扫描数：
                        <strong className="font-medium text-[#0B0B0B] dark:text-white">
                          {drive ? drive.scannedCount : 0}
                        </strong>
                      </span>
                      <span className="tabular-nums">
                        累计入库：
                        <strong className="font-medium text-[#0B0B0B] dark:text-white">
                          {drive ? drive.committedCount : 0}
                        </strong>
                      </span>
                    </div>
                  </CardContent>
                </Card>
              )
            })}
      </div>

      {/* 3. Four Clickable Summary Filter Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="media-sync-summary-cards">
        {!initialLoaded && loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <Card
                key={i}
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              >
                <CardContent className="p-4 space-y-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-7 w-14" />
                </CardContent>
              </Card>
            ))
          : summaryCards.map(card => (
              <button
                key={card.key}
                type="button"
                onClick={card.onClick}
                aria-pressed={card.active}
                data-testid={card.testId}
                className={cn(
                  'group rounded-xl border bg-[#FFFFFF] p-4 text-left transition-colors cursor-pointer dark:bg-zinc-950',
                  card.active
                    ? 'border-[#0B0B0B] ring-1 ring-[#0B0B0B] dark:border-white dark:ring-white'
                    : 'border-[#E5E2DC] hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">{card.label}</span>
                  {card.icon}
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <span className={cn('text-2xl font-semibold tabular-nums', card.accentClass)}>
                    {card.value}
                  </span>
                  {card.active && (
                    <span className="rounded bg-[#0B0B0B] px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-white dark:text-[#0B0B0B]">
                      筛选中
                    </span>
                  )}
                </div>
              </button>
            ))}
      </div>

      {/* 4. Compact Filter Bar & 5. Details Table */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="media-sync-table-card"
      >
        <CardContent className="p-4 space-y-4">
          {/* Compact Filter Bar */}
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-wrap items-center gap-2.5"
            data-testid="media-sync-filter-bar"
          >
            <div className="w-[132px]">
              <Select
                value={statusFilter}
                onValueChange={val => {
                  setStatusFilter(val as MediaSyncStatusFilter)
                  setOffset(0)
                }}
              >
                <SelectTrigger data-testid="media-sync-filter-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_FILTER_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-[120px]">
              <Select
                value={rangeFilter}
                onValueChange={val => {
                  setRangeFilter(val as MediaSyncRangeFilter)
                  setOffset(0)
                }}
              >
                <SelectTrigger data-testid="media-sync-filter-range">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RANGE_FILTER_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-[168px]">
              <Select
                value={driveFilter}
                onValueChange={val => {
                  setDriveFilter(val as MediaSyncDriveFilter)
                  setOffset(0)
                }}
              >
                <SelectTrigger data-testid="media-sync-filter-drive">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DRIVE_FILTER_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-[128px]">
              <Select
                value={stageFilter}
                onValueChange={val => {
                  setStageFilter(val as MediaSyncStageFilter)
                  setOffset(0)
                }}
              >
                <SelectTrigger data-testid="media-sync-filter-stage">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部阶段</SelectItem>
                  {MEDIA_SYNC_STAGES.map(stage => (
                    <SelectItem key={stage} value={stage}>
                      {formatMediaSyncStageLabel(stage)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={handleSearchChange}
                onCompositionStart={() => {
                  isComposingRef.current = true
                }}
                onCompositionEnd={e => {
                  isComposingRef.current = false
                  scheduleSearch(e.currentTarget.value)
                }}
                placeholder="按订单号或文件名搜索"
                className="pl-8 pr-8 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="media-sync-search-input"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => {
                    cancelDebounce()
                    setSearchInput('')
                    setAppliedQuery('')
                    setOffset(0)
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Button
              type="submit"
              size="sm"
              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-white dark:text-[#0B0B0B] dark:hover:bg-zinc-200"
              data-testid="media-sync-search-btn"
            >
              查询
            </Button>

            {hasCustomFilter && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={handleResetFilters}
                data-testid="media-sync-reset-btn"
              >
                <X className="h-3.5 w-3.5" />
                重置
              </Button>
            )}
          </form>

          {/* Error Alert */}
          {loadError !== null && (
            <Alert variant="destructive" data-testid="media-sync-error-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs font-semibold">加载失败</AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{formatMediaSyncLogsError(loadError)}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadLogs()}
                  data-testid="media-sync-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {/* Details Table */}
          <div className="overflow-x-auto rounded-lg border border-[#E5E2DC] dark:border-zinc-800">
            {loading && rows.length === 0 ? (
              <div className="space-y-2.5 p-4" data-testid="media-sync-table-skeleton">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-11 w-full" />
                <Skeleton className="h-11 w-full" />
                <Skeleton className="h-11 w-full" />
                <Skeleton className="h-11 w-full" />
              </div>
            ) : loadError !== null && rows.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                暂时无法获取素材同步记录，请点击上方「重试」。
              </div>
            ) : rows.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2 py-14 text-center"
                data-testid="media-sync-empty-state"
              >
                <FolderSync className="h-8 w-8 text-zinc-300 dark:text-zinc-700" />
                <div className="text-sm font-medium text-[#0B0B0B] dark:text-white">
                  暂无匹配的素材同步记录
                </div>
                <p className="text-xs text-muted-foreground">
                  {hasCustomFilter
                    ? '当前筛选条件下没有记录，可尝试放宽时间范围或重置筛选条件。'
                    : '网盘完成自动扫描后，同步明细将展示在此处。'}
                </p>
                {hasCustomFilter && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleResetFilters}
                    className="mt-1"
                  >
                    重置筛选
                  </Button>
                )}
              </div>
            ) : (
              <Table data-testid="media-sync-table">
                <TableHeader>
                  <TableRow className="bg-zinc-50 hover:bg-zinc-50 dark:bg-zinc-900 dark:hover:bg-zinc-900">
                    <TableHead className="w-[156px] text-xs font-medium text-muted-foreground">
                      订单号
                    </TableHead>
                    <TableHead className="w-[110px] text-xs font-medium text-muted-foreground">
                      阶段
                    </TableHead>
                    <TableHead className="min-w-[240px] text-xs font-medium text-muted-foreground">
                      文件
                    </TableHead>
                    <TableHead className="w-[104px] text-xs font-medium text-muted-foreground">
                      同步状态
                    </TableHead>
                    <TableHead className="min-w-[220px] text-xs font-medium text-muted-foreground">
                      原因说明
                    </TableHead>
                    <TableHead className="w-[144px] text-right text-xs font-medium text-muted-foreground">
                      更新时间
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(row => {
                    const orderHref = buildMediaSyncOrderHref(row)
                    const orderDisplay = row.orderNo || row.orderId || null
                    const statusMeta = getMediaSyncRowStatusMeta(row.status)
                    const reasonText = formatMediaSyncReason(row.status, row.reasonCode)
                    const metaLine = formatMediaMetaLine(row)
                    const driveShort =
                      row.driveId === '1070'
                        ? '设计稿盘'
                        : row.driveId === '1040'
                          ? '成品盘'
                          : null

                    return (
                      <TableRow
                        key={row.id}
                        className="border-[#E5E2DC] dark:border-zinc-800"
                        data-testid="media-sync-row"
                      >
                        <TableCell className="align-top py-3 font-medium tabular-nums">
                          {orderHref && orderDisplay ? (
                            <Link
                              href={orderHref}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[#0B0B0B] underline-offset-4 hover:underline dark:text-white"
                              data-testid="media-sync-order-link"
                            >
                              <span>{orderDisplay}</span>
                              <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                            </Link>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>

                        <TableCell className="align-top py-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-[#0B0B0B] dark:text-white">
                              {formatMediaSyncStageLabel(row.stage)}
                            </div>
                            {driveShort && (
                              <div className="text-[11px] text-muted-foreground">{driveShort}</div>
                            )}
                          </div>
                        </TableCell>

                        <TableCell className="align-top py-3">
                          <div className="min-w-0 max-w-[340px] space-y-0.5">
                            <div
                              className="truncate text-xs font-medium text-[#0B0B0B] dark:text-white"
                              title={row.fileName}
                            >
                              {row.fileName}
                            </div>
                            <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                              {row.mediaKind === 'video' ? (
                                <Film className="h-3 w-3 shrink-0" />
                              ) : (
                                <ImageIcon className="h-3 w-3 shrink-0" />
                              )}
                              <span>{metaLine}</span>
                            </div>
                          </div>
                        </TableCell>

                        <TableCell className="align-top py-3">
                          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                        </TableCell>

                        <TableCell className="align-top py-3 text-xs text-muted-foreground leading-relaxed">
                          {reasonText}
                        </TableCell>

                        <TableCell className="align-top py-3 text-right text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                          {formatBeijingDateTime(row.updatedAt)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>

          {/* Pagination Bar */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground"
            data-testid="media-sync-pagination"
          >
            <div className="tabular-nums">
              共 <strong className="font-medium text-[#0B0B0B] dark:text-white">{total}</strong> 条
              {total > 0 && (
                <span className="ml-2">
                  第 {currentPage} / {totalPages} 页
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading || !canPrev}
                onClick={() => setOffset(prev => Math.max(0, prev - MEDIA_SYNC_PAGE_LIMIT))}
                data-testid="media-sync-prev-page"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一页
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading || !canNext}
                onClick={() => setOffset(prev => prev + MEDIA_SYNC_PAGE_LIMIT)}
                data-testid="media-sync-next-page"
              >
                下一页
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
