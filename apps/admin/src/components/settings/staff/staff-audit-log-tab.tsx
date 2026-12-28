'use client'

import * as React from 'react'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  canViewStaffAuditTab,
  formatAuditActor,
  formatAuditDurationMs,
  formatAuditOutcomeLabel,
  formatAuditResource,
  formatAuditSourceLabel,
  formatContentAudit,
  formatAuditTimestamp,
  formatSafeSummary,
  formatStaffAuditError,
  getAuditOutcomeBadgeVariant,
  listStaffAuditLogs,
  STAFF_AUDIT_OUTCOME_FILTERS,
  STAFF_AUDIT_PAGE_LIMIT,
  STAFF_AUDIT_SOURCE_FILTERS,
  type StaffAuditLog,
  type StaffAuditOutcome,
  type StaffAuditSourceChannel,
} from '@/lib/staff-audit-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export interface StaffAuditLogTabProps {
  active: boolean
  isSuperAdmin: boolean
}

type FetchStatus = 'idle' | 'loading' | 'loaded' | 'error'

function sourcePillClass(channel: StaffAuditSourceChannel): string {
  switch (channel) {
    case 'cli':
      return 'border-zinc-300 bg-[#F7F6F3] text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
    case 'admin_web':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
    case 'crm':
      return 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200'
    default:
      return 'border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
  }
}

export function StaffAuditLogTab({ active, isSuperAdmin }: StaffAuditLogTabProps) {
  const { locale, t } = useAdminI18n()
  const allowed = canViewStaffAuditTab(isSuperAdmin)

  const [queryInput, setQueryInput] = React.useState('')
  const [appliedQuery, setAppliedQuery] = React.useState('')
  const [sourceFilter, setSourceFilter] = React.useState<'all' | StaffAuditSourceChannel>('all')
  const [outcomeFilter, setOutcomeFilter] = React.useState<'all' | StaffAuditOutcome>('all')
  const [offset, setOffset] = React.useState(0)

  const [logs, setLogs] = React.useState<StaffAuditLog[]>([])
  const [count, setCount] = React.useState<number | null>(null)
  const [status, setStatus] = React.useState<FetchStatus>('idle')
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [selectedLog, setSelectedLog] = React.useState<StaffAuditLog | null>(null)

  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)

  const fetchLogs = React.useCallback(async () => {
    if (!allowed || !active) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    setStatus('loading')
    setErrorObj(null)
    try {
      const page = await listStaffAuditLogs(
        {
          q: appliedQuery || undefined,
          source_channel: sourceFilter === 'all' ? undefined : sourceFilter,
          outcome: outcomeFilter === 'all' ? undefined : outcomeFilter,
          limit: STAFF_AUDIT_PAGE_LIMIT,
          offset,
        },
        controller.signal
      )
      if (seq !== reqSeqRef.current || controller.signal.aborted) return
      setLogs(page.logs)
      setCount(page.count)
      setStatus('loaded')
    } catch (err) {
      if (seq !== reqSeqRef.current || controller.signal.aborted) return
      setLogs([])
      setCount(null)
      setErrorObj(err)
      setStatus('error')
    }
  }, [allowed, active, appliedQuery, sourceFilter, outcomeFilter, offset])

  React.useEffect(() => {
    if (!allowed || !active) return
    void fetchLogs()
    return () => {
      abortRef.current?.abort()
    }
  }, [allowed, active, fetchLogs])

  if (!allowed) return null

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setAppliedQuery(queryInput.trim())
  }

  const handleClearSearch = () => {
    setQueryInput('')
    setAppliedQuery('')
    setOffset(0)
  }

  const isLoading = status === 'idle' || status === 'loading'
  const errorMessage = errorObj ? formatStaffAuditError(errorObj, locale) : null
  const totalCount = count ?? 0
  const hasPrev = offset > 0
  const hasNext = count !== null && offset + STAFF_AUDIT_PAGE_LIMIT < totalCount
  const rangeStart = totalCount > 0 ? offset + 1 : 0
  const rangeEnd = totalCount > 0 ? Math.min(offset + logs.length, totalCount) : 0

  const selectedActor = selectedLog ? formatAuditActor(selectedLog, locale) : null
  const story = selectedLog ? formatContentAudit(selectedLog, locale) : null
  const selectedResource = selectedLog
    ? story?.resource ?? formatAuditResource(selectedLog.resource_type, selectedLog.resource_id)
    : null
  const selectedSummary = selectedLog ? formatSafeSummary(selectedLog.safe_summary_json) : null

  return (
    <div className="space-y-4" data-testid="staff-audit-log-tab">
      {/* Compact single-row filter toolbar */}
      <form
        onSubmit={handleSearchSubmit}
        className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-3 dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="staff-audit-toolbar"
      >
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <Input
            value={queryInput}
            onChange={e => setQueryInput(e.target.value)}
            placeholder={t('操作人 / 动作 / 资源 ID', 'Actor / action / resource ID')}
            className="h-9 bg-[#FFFFFF] pl-8 pr-8 text-xs border-[#E5E2DC] dark:border-zinc-800 dark:bg-zinc-950"
            data-testid="staff-audit-search-input"
          />
          {(queryInput || appliedQuery) && (
            <button
              type="button"
              onClick={handleClearSearch}
              aria-label={t('清空搜索', 'Clear search')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              data-testid="staff-audit-search-clear"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="w-[144px] shrink-0">
          <Select
            value={sourceFilter}
            onValueChange={val => {
              setSourceFilter(val as 'all' | StaffAuditSourceChannel)
              setOffset(0)
            }}
          >
            <SelectTrigger
              className="h-9 border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
              data-testid="staff-audit-source-select"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <span className="text-zinc-400 dark:text-zinc-500">{t('来源', 'Source')}</span>
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent className="bg-[#FFFFFF] dark:bg-zinc-950">
              <SelectItem value="all">{t('全部', 'All')}</SelectItem>
              {STAFF_AUDIT_SOURCE_FILTERS.map(ch => (
                <SelectItem key={ch} value={ch}>
                  {formatAuditSourceLabel(ch, null, locale)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="w-[144px] shrink-0">
          <Select
            value={outcomeFilter}
            onValueChange={val => {
              setOutcomeFilter(val as 'all' | StaffAuditOutcome)
              setOffset(0)
            }}
          >
            <SelectTrigger
              className="h-9 border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
              data-testid="staff-audit-outcome-select"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <span className="text-zinc-400 dark:text-zinc-500">{t('结果', 'Result')}</span>
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent className="bg-[#FFFFFF] dark:bg-zinc-950">
              <SelectItem value="all">{t('全部', 'All')}</SelectItem>
              {STAFF_AUDIT_OUTCOME_FILTERS.map(out => (
                <SelectItem key={out} value={out}>
                  {formatAuditOutcomeLabel(out, locale)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isLoading}
          onClick={() => {
            const trimmed = queryInput.trim()
            if (trimmed !== appliedQuery) {
              setOffset(0)
              setAppliedQuery(trimmed)
            } else {
              void fetchLogs()
            }
          }}
          className="h-9 shrink-0 border-[#E5E2DC] bg-[#FFFFFF] px-3 text-xs text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900"
          data-testid="staff-audit-refresh-btn"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          {t('刷新', 'Refresh')}
        </Button>
      </form>

      {/* Main table container */}
      <div className="overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
        {isLoading && logs.length === 0 ? (
          <div className="space-y-2.5 p-4" data-testid="staff-audit-loading">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : status === 'error' ? (
          <div
            className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center"
            data-testid="staff-audit-error"
          >
            <div className="flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void fetchLogs()}
              className="border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
              data-testid="staff-audit-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        ) : logs.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-xs text-zinc-500 dark:text-zinc-400"
            data-testid="staff-audit-empty"
          >
            {t('暂无操作记录', 'No audit records')}
          </div>
        ) : (
          <Table data-testid="staff-audit-table">
            <TableHeader className="bg-[#F7F6F3] dark:bg-zinc-900">
              <TableRow className="border-b border-[#E5E2DC] hover:bg-transparent dark:border-zinc-800">
                <TableHead className="px-4 text-left text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('时间', 'Time')}
                </TableHead>
                <TableHead className="px-4 text-left text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('操作人', 'Actor')}
                </TableHead>
                <TableHead className="px-4 text-left text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('来源', 'Source')}
                </TableHead>
                <TableHead className="px-4 text-left text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('动作与对象', 'Action & Target')}
                </TableHead>
                <TableHead className="px-4 text-left text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('结果', 'Result')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.map(log => {
                const actor = formatAuditActor(log, locale)
                const storyRow = formatContentAudit(log, locale)
                const resource = storyRow?.resource ?? formatAuditResource(log.resource_type, log.resource_id)
                const sourceLabel = formatAuditSourceLabel(
                  log.source_channel,
                  log.cli_version,
                  locale
                )
                return (
                  <TableRow
                    key={log.id}
                    tabIndex={0}
                    role="button"
                    onClick={() => setSelectedLog(log)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelectedLog(log)
                      }
                    }}
                    className="cursor-pointer border-b border-[#E5E2DC] hover:bg-[#F7F6F3] focus:outline-none focus-visible:bg-[#F7F6F3] dark:border-zinc-800 dark:hover:bg-zinc-900 dark:focus-visible:bg-zinc-900"
                    data-testid="staff-audit-row"
                    data-log-id={log.id}
                  >
                    <TableCell className="px-4 py-3 text-left align-middle text-xs text-zinc-700 whitespace-nowrap tabular-nums dark:text-zinc-300">
                      {formatAuditTimestamp(log.occurred_at)}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-left align-middle">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                          {actor.primary}
                        </div>
                        {actor.secondary && (
                          <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                            {actor.secondary}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="px-4 py-3 text-left align-middle whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${sourcePillClass(log.source_channel)}`}
                      >
                        {sourceLabel}
                      </span>
                    </TableCell>
                    <TableCell className="px-4 py-3 text-left align-middle">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                            {storyRow?.action ?? log.action}
                          </span>
                          {!storyRow && log.cli_command && (
                            <span className="rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0 text-[11px] font-mono text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                              {log.cli_command}
                            </span>
                          )}
                        </div>
                        {resource && (
                          <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                            {resource}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="px-4 py-3 text-left align-middle whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <Badge variant={getAuditOutcomeBadgeVariant(log.outcome)}>
                          {formatAuditOutcomeLabel(log.outcome, locale)}
                        </Badge>
                        <span className="font-mono text-xs font-medium text-zinc-700 tabular-nums dark:text-zinc-300">
                          {log.status_code}
                        </span>
                        <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                          {formatAuditDurationMs(log.duration_ms)}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}

        {/* Pagination footer */}
        {status !== 'error' && count !== null && (
          <div
            className="flex items-center justify-between border-t border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
            data-testid="staff-audit-pagination"
          >
            <div className="tabular-nums">
              {totalCount > 0
                ? t(
                    `共 ${totalCount} 条 · 当前 ${rangeStart}–${rangeEnd}`,
                    `${totalCount} total · ${rangeStart}–${rangeEnd}`
                  )
                : t('共 0 条', '0 total')}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!hasPrev || isLoading}
                onClick={() => setOffset(prev => Math.max(0, prev - STAFF_AUDIT_PAGE_LIMIT))}
                className="h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="staff-audit-prev-btn"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                {t('上一页', 'Prev')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!hasNext || isLoading}
                onClick={() => setOffset(prev => prev + STAFF_AUDIT_PAGE_LIMIT)}
                className="h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="staff-audit-next-btn"
              >
                {t('下一页', 'Next')}
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Read-only Detail Drawer */}
      <Sheet open={selectedLog !== null} onOpenChange={open => !open && setSelectedLog(null)}>
        <SheetContent
          side="right"
          className="bg-[#FFFFFF] p-0 dark:bg-zinc-950 sm:max-w-lg"
          data-testid="staff-audit-detail-drawer"
        >
          {selectedLog && selectedActor && selectedSummary && (
            <>
              <SheetHeader className="border-b border-[#E5E2DC] px-6 py-4 pr-12 dark:border-zinc-800">
                <div className="flex items-center gap-2.5">
                  <SheetTitle className="text-sm font-semibold text-[#0B0B0B] dark:text-zinc-100">
                    {t('操作详情', 'Operation Detail')}
                  </SheetTitle>
                  <Badge variant={getAuditOutcomeBadgeVariant(selectedLog.outcome)}>
                    {formatAuditOutcomeLabel(selectedLog.outcome, locale)}
                  </Badge>
                  <span className="font-mono text-xs font-medium text-zinc-700 tabular-nums dark:text-zinc-300">
                    {selectedLog.status_code}
                  </span>
                  <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                    {formatAuditDurationMs(selectedLog.duration_ms)}
                  </span>
                </div>
              </SheetHeader>

              <ScrollArea className="flex-1">
                <div className="space-y-4 px-6 py-5 text-xs">
                  <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-y-3 gap-x-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">{t('时间', 'Time')}</dt>
                    <dd className="font-mono text-[#0B0B0B] tabular-nums dark:text-zinc-100">
                      {formatAuditTimestamp(selectedLog.occurred_at)}
                    </dd>

                    <dt className="text-zinc-500 dark:text-zinc-400">{t('操作人', 'Actor')}</dt>
                    <dd className="space-y-0.5 text-[#0B0B0B] dark:text-zinc-100">
                      <div className="font-medium">{selectedActor.primary}</div>
                      {selectedActor.secondary && (
                        <div className="font-mono text-[11px] text-zinc-500 break-all dark:text-zinc-400">
                          {selectedActor.secondary}
                        </div>
                      )}
                    </dd>

                    <dt className="text-zinc-500 dark:text-zinc-400">{t('来源', 'Source')}</dt>
                    <dd>
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${sourcePillClass(selectedLog.source_channel)}`}
                      >
                        {formatAuditSourceLabel(
                          selectedLog.source_channel,
                          selectedLog.cli_version,
                          locale
                        )}
                      </span>
                    </dd>

                    <dt className="text-zinc-500 dark:text-zinc-400">
                      {story ? t('操作', 'Action') : t('方法与路由', 'Method & Route')}
                    </dt>
                    <dd className="font-mono text-[#0B0B0B] break-all dark:text-zinc-100">
                      {story?.action ?? `${selectedLog.http_method} ${selectedLog.route_template}`}
                    </dd>

                    {selectedResource && (
                      <>
                        <dt className="text-zinc-500 dark:text-zinc-400">
                          {t('对象', 'Resource')}
                        </dt>
                        <dd className="font-mono text-[#0B0B0B] break-all dark:text-zinc-100">
                          {selectedResource}
                        </dd>
                      </>
                    )}

                    {!story && selectedLog.cli_command && (
                      <>
                        <dt className="text-zinc-500 dark:text-zinc-400">{t('操作指令', 'Command')}</dt>
                        <dd className="font-mono text-[#0B0B0B] break-all dark:text-zinc-100">
                          {selectedLog.cli_command}
                        </dd>
                      </>
                    )}

                    <dt className="text-zinc-500 dark:text-zinc-400">
                      {t('请求编号', 'Request ID')}
                    </dt>
                    <dd className="font-mono text-[11px] text-zinc-700 break-all dark:text-zinc-300">
                      {selectedLog.request_id}
                    </dd>
                  </dl>

                  <div className="space-y-2 border-t border-[#E5E2DC] pt-4 dark:border-zinc-800">
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('摘要信息', 'Summary')}
                    </div>

                    {story ? <p>{story.summary}</p> : selectedSummary.hasContent ? (
                      <div className="space-y-2.5">
                        {selectedSummary.errorCode && (
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {t('错误码', 'Error Code')}
                            </span>
                            <span className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 font-mono text-[11px] text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                              {selectedSummary.errorCode}
                            </span>
                          </div>
                        )}
                        {selectedSummary.bodyKeys.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {t('请求体字段', 'Body Keys')}
                            </span>
                            {selectedSummary.bodyKeys.map(k => (
                              <span
                                key={k}
                                className="rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              >
                                {k}
                              </span>
                            ))}
                          </div>
                        )}
                        {selectedSummary.queryKeys.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {t('查询字段', 'Query Keys')}
                            </span>
                            {selectedSummary.queryKeys.map(k => (
                              <span
                                key={k}
                                className="rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              >
                                {k}
                              </span>
                            ))}
                          </div>
                        )}
                        <pre
                          className="overflow-x-auto rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 font-mono text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                          data-testid="staff-audit-summary-json"
                        >
                          {selectedSummary.formattedJson}
                        </pre>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                        —
                      </div>
                    )}
                  </div>
                </div>
              </ScrollArea>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
