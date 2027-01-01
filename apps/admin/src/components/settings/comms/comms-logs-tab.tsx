'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Ban,
  Lock,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  COMMS_STATUS_OPTIONS,
  commsApi,
  formatCommsError,
  isCarrierProtectedSuppression,
  normalizeSmsNumber,
  resolveLogRouteBadge,
  translateCommsChannel,
  translateCommsStatus,
  translateDeliveryErrorCode,
  translateSuppressionReason,
  translateTemplateName,
  type CommsChannel,
  type CommsDeliveryLogEntry,
  type CommsStatus,
  type SmsSuppression,
} from '@/lib/comms-api'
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
import { EmailLogPanel } from '@/components/settings/email-log-panel'

const PAGE_LIMIT = 25

function statusBadgeVariant(status: CommsStatus): BadgeProps['variant'] {
  switch (status) {
    case 'sent':
    case 'delivered':
      return 'success'
    case 'dry_run':
    case 'queued':
      return 'info'
    case 'skipped':
      return 'warning'
    case 'failed':
    case 'suppressed':
      return 'destructive'
    default:
      return 'muted'
  }
}

interface CommsLogsTabProps {
  canManage: boolean
  refreshTick: number
  onMutated?: () => void
}

export function CommsLogsTab({ canManage, refreshTick, onMutated }: CommsLogsTabProps) {
  const { locale, t } = useAdminI18n()
  const [logView, setLogView] = React.useState<'unified' | 'legacy'>('unified')

  // Delivery Logs State
  const [channelFilter, setChannelFilter] = React.useState<'all' | CommsChannel>('all')
  const [statusFilter, setStatusFilter] = React.useState<'all' | CommsStatus>('all')
  const [logQueryInput, setLogQueryInput] = React.useState('')
  const [appliedLogQuery, setAppliedLogQuery] = React.useState('')
  const [logOffset, setLogOffset] = React.useState(0)

  const [logs, setLogs] = React.useState<CommsDeliveryLogEntry[]>([])
  const [logCount, setLogCount] = React.useState<number | null>(null)
  const [logsStatus, setLogsStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [logsError, setLogsError] = React.useState<unknown>(null)
  const [retryingId, setRetryingId] = React.useState<string | null>(null)

  // SMS Suppressions State
  const [suppQueryInput, setSuppQueryInput] = React.useState('')
  const [appliedSuppQuery, setAppliedSuppQuery] = React.useState('')
  const [suppOffset, setSuppOffset] = React.useState(0)

  const [suppressions, setSuppressions] = React.useState<SmsSuppression[]>([])
  const [suppCount, setSuppCount] = React.useState<number | null>(null)
  const [suppStatus, setSuppStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [suppError, setSuppError] = React.useState<unknown>(null)
  const [removingPhone, setRemovingPhone] = React.useState<string | null>(null)

  // Add Block Dialog State
  const [addBlockOpen, setAddBlockOpen] = React.useState(false)
  const [blockPhoneInput, setBlockPhoneInput] = React.useState('')
  const [blockNoteInput, setBlockNoteInput] = React.useState('')
  const [blockError, setBlockError] = React.useState<string | null>(null)
  const [addingBlock, setAddingBlock] = React.useState(false)

  const logsSeqRef = React.useRef(0)
  const suppSeqRef = React.useRef(0)

  const loadLogs = React.useCallback(async () => {
    const seq = ++logsSeqRef.current
    setLogsStatus('loading')
    setLogsError(null)
    try {
      const res = await commsApi.listLogs({
        channel: channelFilter === 'all' ? undefined : channelFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        q: appliedLogQuery || undefined,
        limit: PAGE_LIMIT,
        offset: logOffset,
      })
      if (seq !== logsSeqRef.current) return
      setLogs(res.logs || [])
      setLogCount(typeof res.count === 'number' ? res.count : 0)
      setLogsStatus('loaded')
    } catch (err) {
      if (seq !== logsSeqRef.current) return
      setLogs([])
      setLogCount(null)
      setLogsError(err)
      setLogsStatus('error')
    }
  }, [channelFilter, statusFilter, appliedLogQuery, logOffset])

  const loadSuppressions = React.useCallback(async () => {
    const seq = ++suppSeqRef.current
    setSuppStatus('loading')
    setSuppError(null)
    try {
      const res = await commsApi.listSuppressions({
        q: appliedSuppQuery || undefined,
        limit: PAGE_LIMIT,
        offset: suppOffset,
      })
      if (seq !== suppSeqRef.current) return
      setSuppressions(res.suppressions || [])
      setSuppCount(typeof res.count === 'number' ? res.count : 0)
      setSuppStatus('loaded')
    } catch (err) {
      if (seq !== suppSeqRef.current) return
      setSuppressions([])
      setSuppCount(null)
      setSuppError(err)
      setSuppStatus('error')
    }
  }, [appliedSuppQuery, suppOffset])

  React.useEffect(() => {
    void loadLogs()
  }, [loadLogs, refreshTick])

  React.useEffect(() => {
    void loadSuppressions()
  }, [loadSuppressions, refreshTick])

  const handleRetryLog = async (log: CommsDeliveryLogEntry) => {
    if (!canManage || !log.can_retry || retryingId) return
    setRetryingId(log.id)
    try {
      const res = await commsApi.retryLog(log.id)
      toast.success(
        t(
          `已重新发送（状态：${translateCommsStatus(res.status, locale)}）`,
          `Resent (${translateCommsStatus(res.status, locale)})`
        )
      )
      await loadLogs()
      onMutated?.()
    } catch (err) {
      toast.error(formatCommsError(err, locale))
    } finally {
      setRetryingId(null)
    }
  }

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canManage || addingBlock) return
    setBlockError(null)
    const rawPhone = blockPhoneInput.trim()
    if (!rawPhone) {
      setBlockError(t('请输入要拦截的手机号码。', 'Please enter a phone number to block.'))
      return
    }
    const normalized = normalizeSmsNumber(rawPhone)
    setAddingBlock(true)
    try {
      await commsApi.addSuppression({
        phone_e164: normalized,
        note: blockNoteInput.trim() || null,
      })
      toast.success(t('已加入短信人工拦截名单', 'Phone added to SMS block list'))
      setAddBlockOpen(false)
      setBlockPhoneInput('')
      setBlockNoteInput('')
      await loadSuppressions()
      onMutated?.()
    } catch (err) {
      setBlockError(formatCommsError(err, locale))
    } finally {
      setAddingBlock(false)
    }
  }

  const handleRemoveBlock = async (item: SmsSuppression) => {
    if (!canManage || isCarrierProtectedSuppression(item.reason) || removingPhone) return
    const confirmed = window.confirm(
      t(
        `确认从人工拦截名单中移除 ${item.phone_e164}？移除后系统将恢复向该号码发送短信。`,
        `Remove ${item.phone_e164} from the manual block list? SMS delivery to this number will resume.`
      )
    )
    if (!confirmed) return
    setRemovingPhone(item.phone_e164)
    try {
      await commsApi.deleteSuppression(item.phone_e164)
      toast.success(t('已移除人工拦截', 'Manual block removed'))
      await loadSuppressions()
      onMutated?.()
    } catch (err) {
      toast.error(formatCommsError(err, locale))
    } finally {
      setRemovingPhone(null)
    }
  }

  return (
    <div className="space-y-6" data-testid="comms-logs-tab">
      {/* Section 1: Unified Delivery Logs */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-delivery-logs-card"
      >
        <CardHeader className="pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base font-semibold">
                {t('统一发送记录', 'Unified Delivery Logs')}
              </CardTitle>
              <CardDescription className="text-xs">
                {t(
                  '集中检索邮件与短信投递状态（含历史邮件归档记录）；收件人已自动脱敏展示，仅安全可重发的失败记录提供重发按钮。',
                  'Search email and SMS delivery records including historical email logs. Recipients are masked; only eligible failed deliveries can be resent.'
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-0.5 dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="comms-logs-view-switcher"
              >
                <button
                  type="button"
                  onClick={() => setLogView('unified')}
                  data-testid="comms-logs-view-unified"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    logView === 'unified'
                      ? 'bg-[#0B0B0B] text-white dark:bg-white dark:text-black'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('统一发送记录', 'Unified Logs')}
                </button>
                <button
                  type="button"
                  onClick={() => setLogView('legacy')}
                  data-testid="comms-logs-view-legacy"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    logView === 'legacy'
                      ? 'bg-[#0B0B0B] text-white dark:bg-white dark:text-black'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('历史邮件详情', 'Legacy Email Archive')}
                </button>
              </div>
              {logView === 'unified' && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={logsStatus === 'loading'}
                  onClick={() => void loadLogs()}
                  data-testid="comms-logs-refresh-btn"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${logsStatus === 'loading' ? 'animate-spin' : ''}`} />
                  {t('刷新', 'Refresh')}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {logView === 'legacy' ? (
            <EmailLogPanel />
          ) : (
            <>
          {/* Filter Toolbar */}
          <form
            onSubmit={e => {
              e.preventDefault()
              setLogOffset(0)
              setAppliedLogQuery(logQueryInput.trim())
            }}
            className="flex flex-wrap items-center gap-2.5"
          >
            <div className="relative min-w-[220px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={logQueryInput}
                onChange={e => setLogQueryInput(e.target.value)}
                placeholder={t('按订单号、收件人关键词或记录编号检索', 'Order #, recipient keyword, or delivery ID')}
                className="pl-8"
                data-testid="comms-logs-search-input"
              />
            </div>

            <div className="w-32">
              <Select
                value={channelFilter}
                onValueChange={val => {
                  setChannelFilter(val as 'all' | CommsChannel)
                  setLogOffset(0)
                }}
              >
                <SelectTrigger data-testid="comms-logs-channel-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部渠道', 'All Channels')}</SelectItem>
                  <SelectItem value="email">{t('邮件', 'Email')}</SelectItem>
                  <SelectItem value="sms">{t('短信', 'SMS')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="w-40">
              <Select
                value={statusFilter}
                onValueChange={val => {
                  setStatusFilter(val as 'all' | CommsStatus)
                  setLogOffset(0)
                }}
              >
                <SelectTrigger data-testid="comms-logs-status-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                  {COMMS_STATUS_OPTIONS.map(st => (
                    <SelectItem key={st} value={st}>
                      {translateCommsStatus(st, locale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button type="submit" size="sm" variant="outline" data-testid="comms-logs-search-btn">
              {t('筛选', 'Filter')}
            </Button>

            {(appliedLogQuery || channelFilter !== 'all' || statusFilter !== 'all') && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLogQueryInput('')
                  setAppliedLogQuery('')
                  setChannelFilter('all')
                  setStatusFilter('all')
                  setLogOffset(0)
                }}
              >
                <X className="h-3.5 w-3.5" />
                {t('重置', 'Reset')}
              </Button>
            )}
          </form>

          {/* Logs Error */}
          {logsStatus === 'error' && logsError !== null && (
            <Alert variant="destructive" data-testid="comms-logs-error">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AlertDescription className="text-xs">
                  {formatCommsError(logsError, locale)}
                </AlertDescription>
                <Button size="sm" variant="outline" onClick={() => void loadLogs()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </div>
            </Alert>
          )}

          {/* Logs Table */}
          <div className="overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-zinc-800">
            {logsStatus === 'loading' && logs.length === 0 ? (
              <div className="space-y-2.5 p-4">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : logsStatus === 'error' ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                {t('暂时无法加载发送记录，请点击重试。', 'Unable to load delivery logs.')}
              </div>
            ) : logs.length === 0 ? (
              <div
                className="py-10 text-center text-xs text-muted-foreground"
                data-testid="comms-logs-empty"
              >
                {t('当前筛选条件下暂无发送记录。', 'No delivery logs match your filters.')}
              </div>
            ) : (
              <Table data-testid="comms-logs-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('发送时间', 'Time')}</TableHead>
                    <TableHead>{t('渠道与模板', 'Channel & Template')}</TableHead>
                    <TableHead>{t('收件人（脱敏）', 'Recipient')}</TableHead>
                    <TableHead>{t('关联订单', 'Order')}</TableHead>
                    <TableHead>{t('发送状态', 'Status')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.map(entry => {
                    const friendlyError = translateDeliveryErrorCode(entry.error_code, locale)
                    const routeBadge = resolveLogRouteBadge(entry, locale)
                    return (
                      <TableRow key={entry.id} data-testid={`comms-log-row-${entry.id}`}>
                        <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(entry.created_at, locale)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant={entry.channel === 'email' ? 'outline' : 'secondary'}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {translateCommsChannel(entry.channel, locale)}
                            </Badge>
                            <span className="text-xs font-medium text-foreground">
                              {translateTemplateName(entry.template_key, entry.template_key, locale)}
                            </span>
                            {routeBadge && (
                              <Badge
                                variant="muted"
                                className="px-1.5 py-0 text-[10px]"
                                title={routeBadge.tooltip ?? undefined}
                                data-testid={`comms-log-route-${entry.id}`}
                              >
                                {routeBadge.label}
                              </Badge>
                            )}
                            {routeBadge?.isFallback && routeBadge.fallbackLabel && (
                              <Badge
                                variant="muted"
                                className="px-1.5 py-0 text-[10px]"
                                title={routeBadge.tooltip ?? undefined}
                                data-testid={`comms-log-fallback-${entry.id}`}
                              >
                                {routeBadge.fallbackLabel}
                              </Badge>
                            )}
                            {entry.is_test && (
                              <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                                {t('测试', 'Test')}
                              </Badge>
                            )}
                            {entry.provider === 'smtp_legacy' && (
                              <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                                {t('历史归档', 'Archive')}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-foreground">
                          {entry.recipient_masked}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">
                          {entry.order_no ? (
                            <Link
                              href={`/unified-orders?q=${encodeURIComponent(entry.order_no)}`}
                              className="font-mono font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
                            >
                              #{entry.order_no}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={statusBadgeVariant(entry.status)}>
                                {translateCommsStatus(entry.status, locale)}
                              </Badge>
                              {entry.channel === 'sms' &&
                                typeof entry.segment_count === 'number' &&
                                entry.segment_count > 0 && (
                                  <span className="text-[11px] text-muted-foreground tabular-nums">
                                    {t(`${entry.segment_count} 条分段`, `${entry.segment_count} seg`)}
                                  </span>
                                )}
                            </div>
                            {friendlyError && (
                              <div className="max-w-xs whitespace-normal text-[11px] text-red-700 dark:text-red-400">
                                {friendlyError}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {canManage && entry.can_retry ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={retryingId === entry.id}
                              onClick={() => void handleRetryLog(entry)}
                              data-testid={`comms-log-retry-${entry.id}`}
                            >
                              <RotateCw
                                className={`h-3.5 w-3.5 ${retryingId === entry.id ? 'animate-spin' : ''}`}
                              />
                              {t('重新发送', 'Resend')}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            {logsStatus === 'loaded' && logCount !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] px-4 py-3 text-xs text-muted-foreground dark:border-zinc-800">
                <span className="tabular-nums" data-testid="comms-logs-total">
                  {t(`共 ${logCount} 条发送记录`, `${logCount} delivery records`)}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={logOffset === 0}
                    onClick={() => setLogOffset(Math.max(0, logOffset - PAGE_LIMIT))}
                  >
                    {t('上一页', 'Previous')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={logOffset + PAGE_LIMIT >= logCount}
                    onClick={() => setLogOffset(logOffset + PAGE_LIMIT)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Section 2: SMS Opt-Out & Block List */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-suppressions-card"
      >
        <CardHeader className="pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Ban className="h-4 w-4 text-foreground" />
                <CardTitle className="text-base font-semibold">
                  {t('短信退订与拦截名单', 'SMS Opt-Out & Block List')}
                </CardTitle>
                {!canManage && (
                  <Badge variant="muted" className="text-[10px]">
                    <Lock className="mr-1 h-2.5 w-2.5" />
                    {t('只读模式', 'Read-only')}
                  </Badge>
                )}
              </div>
              <CardDescription className="text-xs">
                {t(
                  '名单内的手机号将被系统自动拦截，不会收到任何短信。客户主动回复 STOP 退订受法律合规保护，不可后台强行恢复。',
                  'Numbers listed here are automatically blocked from receiving SMS. Customer STOP opt-outs are compliance-protected and cannot be removed here.'
                )}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {canManage && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setBlockError(null)
                    setAddBlockOpen(true)
                  }}
                  className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                  data-testid="comms-add-suppression-btn"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('添加人工拦截号', 'Add Manual Block')}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <form
            onSubmit={e => {
              e.preventDefault()
              setSuppOffset(0)
              setAppliedSuppQuery(suppQueryInput.trim())
            }}
            className="flex flex-wrap items-center gap-2.5"
          >
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={suppQueryInput}
                onChange={e => setSuppQueryInput(e.target.value)}
                placeholder={t('按手机号码检索', 'Search by phone number')}
                className="pl-8"
                data-testid="comms-suppressions-search-input"
              />
            </div>
            <Button type="submit" size="sm" variant="outline">
              {t('检索', 'Search')}
            </Button>
            {appliedSuppQuery && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSuppQueryInput('')
                  setAppliedSuppQuery('')
                  setSuppOffset(0)
                }}
              >
                <X className="h-3.5 w-3.5" />
                {t('重置', 'Reset')}
              </Button>
            )}
          </form>

          {suppStatus === 'error' && suppError !== null && (
            <Alert variant="destructive" data-testid="comms-suppressions-error">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AlertDescription className="text-xs">
                  {formatCommsError(suppError, locale)}
                </AlertDescription>
                <Button size="sm" variant="outline" onClick={() => void loadSuppressions()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </div>
            </Alert>
          )}

          <div className="overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-zinc-800">
            {suppStatus === 'loading' && suppressions.length === 0 ? (
              <div className="space-y-2.5 p-4">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : suppStatus === 'error' ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                {t('暂时无法加载退订名单，请点击重试。', 'Unable to load opt-out list.')}
              </div>
            ) : suppressions.length === 0 ? (
              <div
                className="py-10 text-center text-xs text-muted-foreground"
                data-testid="comms-suppressions-empty"
              >
                {t('当前暂无退订或人工拦截号码。', 'No opted-out or blocked phone numbers.')}
              </div>
            ) : (
              <Table data-testid="comms-suppressions-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('手机号码', 'Phone Number')}</TableHead>
                    <TableHead>{t('拦截原因', 'Reason')}</TableHead>
                    <TableHead>{t('备注说明', 'Note')}</TableHead>
                    <TableHead>{t('更新时间', 'Updated At')}</TableHead>
                    <TableHead className="text-right">{t('操作 / 合规说明', 'Action / Compliance')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {suppressions.map(item => {
                    const carrierProtected = isCarrierProtectedSuppression(item.reason)
                    return (
                      <TableRow
                        key={item.phone_e164}
                        data-testid={`comms-suppression-row-${item.phone_e164}`}
                      >
                        <TableCell className="font-mono text-xs font-medium text-foreground tabular-nums">
                          {item.phone_e164}
                        </TableCell>
                        <TableCell>
                          <Badge variant={carrierProtected ? 'destructive' : 'warning'}>
                            {translateSuppressionReason(item.reason, locale)}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-xs text-xs text-muted-foreground">
                          {item.note || '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(item.updated_at, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          {carrierProtected ? (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 dark:text-amber-400"
                              data-testid={`comms-suppression-protected-${item.phone_e164}`}
                            >
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                              {t(
                                '需客户本人回复 START 解除，不可后台强行恢复',
                                'Customer must reply START to resume; cannot remove here'
                              )}
                            </span>
                          ) : canManage ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={removingPhone === item.phone_e164}
                              onClick={() => void handleRemoveBlock(item)}
                              data-testid={`comms-suppression-remove-${item.phone_e164}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t('移除拦截', 'Remove')}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('人工拦截（只读）', 'Manual block (read-only)')}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            {suppStatus === 'loaded' && suppCount !== null && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] px-4 py-3 text-xs text-muted-foreground dark:border-zinc-800">
                <span className="tabular-nums" data-testid="comms-suppressions-total">
                  {t(`共 ${suppCount} 个拦截号码`, `${suppCount} blocked numbers`)}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={suppOffset === 0}
                    onClick={() => setSuppOffset(Math.max(0, suppOffset - PAGE_LIMIT))}
                  >
                    {t('上一页', 'Previous')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={suppOffset + PAGE_LIMIT >= suppCount}
                    onClick={() => setSuppOffset(suppOffset + PAGE_LIMIT)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Add Manual Block Dialog */}
      {canManage && (
        <Dialog open={addBlockOpen} onOpenChange={setAddBlockOpen}>
          <DialogContent
            className="max-w-md border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
            data-testid="comms-add-suppression-dialog"
          >
            <DialogHeader>
              <DialogTitle>{t('添加短信人工拦截号码', 'Add Manual SMS Block')}</DialogTitle>
              <DialogDescription>
                {t(
                  '添加后系统将停止向该号码发送短信，运营人员可随时在此移除人工拦截。',
                  'SMS delivery to this number will be blocked until manually removed here.'
                )}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleAddBlock} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="comms-block-phone">{t('手机号码', 'Phone Number')}</Label>
                <Input
                  id="comms-block-phone"
                  value={blockPhoneInput}
                  onChange={e => setBlockPhoneInput(e.target.value)}
                  placeholder="+1 415 555 0199"
                  data-testid="comms-block-phone-input"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="comms-block-note">{t('拦截原因备注（可选）', 'Reason Note (Optional)')}</Label>
                <Input
                  id="comms-block-note"
                  value={blockNoteInput}
                  onChange={e => setBlockNoteInput(e.target.value)}
                  placeholder={t('例如：客户电话要求停止短信通知', 'e.g. Customer requested no SMS by phone')}
                  data-testid="comms-block-note-input"
                />
              </div>
              {blockError && (
                <Alert variant="destructive" data-testid="comms-block-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{blockError}</AlertDescription>
                </Alert>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAddBlockOpen(false)}
                  disabled={addingBlock}
                >
                  {t('取消', 'Cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={addingBlock}
                  className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                  data-testid="comms-block-submit-btn"
                >
                  {addingBlock ? t('保存中...', 'Saving...') : t('确认拦截', 'Block Number')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
