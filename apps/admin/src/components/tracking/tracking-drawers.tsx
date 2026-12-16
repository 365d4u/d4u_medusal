'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { formatDateTime, formatMoney } from '@/lib/format'
import {
  collectAttributionClickIds,
  formatLocaleNumber,
  formatPhase3Error,
  getAttributionLockState,
  isTrackingEventReplayable,
  phase3Api,
  translateTrackingAdapter,
  translateTrackingDeliveryStatus,
  translateTrackingEntity,
  translateTrackingEventName,
  translateTrackingMode,
  translateTrackingOrderType,
  translateTrackingPaymentStage,
  translateTrackingSource,
  translateTrackingStatus,
  type AdminTrackingEventDetailResponse,
  type AttributionTouch,
  type TrackingAttributionRecord,
  type TrackingDeliveryLog,
  type TrackingOutboxEvent,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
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

export type ReplayTarget = Pick<TrackingOutboxEvent, 'id' | 'event_id' | 'status'>

export function trackingStatusVariant(status: string): BadgeProps['variant'] {
  switch (status) {
    case 'sent':
      return 'success'
    case 'partial_failed':
      return 'warning'
    case 'failed':
      return 'destructive'
    case 'pending':
      return 'info'
    default:
      return 'muted'
  }
}

export function trackingModeVariant(mode: string): BadgeProps['variant'] {
  switch (mode) {
    case 'production':
      return 'success'
    case 'test':
      return 'info'
    default:
      return 'warning'
  }
}

function formatDurationMs(durationMs: number | null | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return '—'
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`
  return `${(durationMs / 1000).toFixed(2)} s`
}

function touchEntries(touch: AttributionTouch | null | undefined): Array<[string, string]> {
  if (!touch || typeof touch !== 'object' || Array.isArray(touch)) return []
  return Object.entries(touch).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0
  )
}

async function copyText(value: string): Promise<boolean> {
  if (!value || typeof navigator === 'undefined' || !navigator.clipboard) return false
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

function JsonCollapsible({
  title,
  value,
  defaultOpen = false,
  testId,
}: {
  title: string
  value: unknown
  defaultOpen?: boolean
  testId?: string
}) {
  const { t } = useAdminI18n()
  const [open, setOpen] = React.useState(defaultOpen)
  const [copied, setCopied] = React.useState(false)
  const pretty = React.useMemo(() => {
    try {
      return JSON.stringify(value ?? {}, null, 2)
    } catch {
      return '{}'
    }
  }, [value])

  const handleCopy = async () => {
    const ok = await copyText(pretty)
    if (ok) {
      setCopied(true)
      toast.success(t('已复制 JSON', 'Copied JSON'))
      setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div className="rounded-lg border border-border bg-zinc-50/70" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(prev => !prev)}
          className="flex flex-1 items-center gap-1.5 text-left text-xs font-medium text-foreground cursor-pointer"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
          )}
          <span>{title}</span>
        </button>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void handleCopy()}>
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
        </Button>
      </div>
      {open && (
        <pre className="max-h-64 overflow-auto border-t border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground">
          {pretty}
        </pre>
      )}
    </div>
  )
}

function DeliveryLogItem({ delivery }: { delivery: TrackingDeliveryLog }) {
  const { locale, t } = useAdminI18n()
  const httpVariant: BadgeProps['variant'] =
    delivery.http_status === null
      ? 'muted'
      : delivery.http_status >= 200 && delivery.http_status < 300
        ? 'success'
        : delivery.http_status === 429
          ? 'warning'
          : 'destructive'

  return (
    <div
      className="space-y-3 rounded-lg border border-border bg-background p-3.5"
      data-testid={`tracking-delivery-${delivery.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="font-medium">
            {translateTrackingAdapter(delivery.adapter, locale)}
          </Badge>
          <Badge variant={trackingModeVariant(delivery.mode)}>
            {translateTrackingMode(delivery.mode, locale)}
          </Badge>
          <Badge variant={trackingStatusVariant(delivery.status)}>
            {translateTrackingDeliveryStatus(delivery.status, locale)}
          </Badge>
          <Badge variant={httpVariant} className="tabular-nums font-mono">
            {delivery.http_status !== null ? `HTTP ${delivery.http_status}` : t('无网络调用', 'No HTTP')}
          </Badge>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{formatDurationMs(delivery.duration_ms)}</span>
          <span>·</span>
          <span>{formatDateTime(delivery.created_at, locale)}</span>
        </div>
      </div>

      {delivery.error_message && (
        <Alert variant={delivery.status === 'partial_failed' ? 'warning' : 'destructive'}>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle className="text-xs">{t('回传失败原因', 'Delivery Error')}</AlertTitle>
          <AlertDescription className="font-mono text-[11px] break-words">
            {delivery.error_message}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <JsonCollapsible
          title={t('请求摘要 JSON', 'Request Summary JSON')}
          value={delivery.request_summary_json}
          testId={`tracking-delivery-req-${delivery.id}`}
        />
        <JsonCollapsible
          title={t('响应摘要 JSON', 'Response Summary JSON')}
          value={delivery.response_summary_json}
          testId={`tracking-delivery-res-${delivery.id}`}
        />
      </div>
    </div>
  )
}

export function TrackingEventDetailSheet({
  eventId,
  isSuperAdmin,
  canWrite,
  writeBusy,
  replayingIds,
  refreshTick,
  onClose,
  onRequestReplay,
  onAuthError,
}: {
  eventId: string | null
  isSuperAdmin: boolean
  canWrite: boolean
  writeBusy: boolean
  replayingIds: ReadonlySet<string>
  refreshTick: number
  onClose: () => void
  onRequestReplay: (target: ReplayTarget) => void
  onAuthError: (err: unknown) => void
}) {
  const { locale, t } = useAdminI18n()
  const [detail, setDetail] = React.useState<AdminTrackingEventDetailResponse | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [copiedId, setCopiedId] = React.useState(false)
  const reqSeqRef = React.useRef(0)

  const loadDetail = React.useCallback(
    async (id: string) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      setErrorObj(null)
      try {
        const res = await phase3Api.getTrackingEventDetail(id)
        if (seq !== reqSeqRef.current) return
        setDetail(res)
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        onAuthError(err)
        setDetail(null)
        setErrorObj(err)
      } finally {
        if (seq === reqSeqRef.current) setLoading(false)
      }
    },
    [onAuthError]
  )

  React.useEffect(() => {
    if (!eventId) {
      ++reqSeqRef.current
      setDetail(null)
      setErrorObj(null)
      setLoading(false)
      return
    }
    setDetail(prev => (prev?.event.id === eventId ? prev : null))
    void loadDetail(eventId)
  }, [eventId, refreshTick, loadDetail])

  const event = detail && detail.event.id === eventId ? detail.event : null
  const deliveries = event ? detail!.deliveries : []
  const payload = event?.payload_json
  const replayable = event ? isTrackingEventReplayable(event.status) : false
  const isReplaying = Boolean(event && replayingIds.has(event.id))
  const error = errorObj ? formatPhase3Error(errorObj, locale) : null

  const handleCopyEventId = async (value: string) => {
    if (await copyText(value)) {
      setCopiedId(true)
      toast.success(t('已复制事件 ID', 'Copied Event ID'))
      setTimeout(() => setCopiedId(false), 1500)
    }
  }

  return (
    <Sheet open={Boolean(eventId)} onOpenChange={open => { if (!open) onClose() }}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-2xl p-0"
        data-testid="tracking-event-drawer"
      >
        <SheetHeader className="bg-background">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle>
                  {event
                    ? translateTrackingEventName(event.event_name, locale)
                    : t('追踪事件与回传明细', 'Tracking Event & Deliveries')}
                </SheetTitle>
                {event && (
                  <>
                    <Badge variant={trackingStatusVariant(event.status)}>
                      {translateTrackingStatus(event.status, locale)}
                    </Badge>
                    <Badge variant="outline">
                      {event.source === 'server' && <ShieldCheck className="h-3 w-3 text-emerald-600" />}
                      {translateTrackingSource(event.source, locale)}
                    </Badge>
                  </>
                )}
              </div>
              <SheetDescription className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                {event ? (
                  <>
                    <span className="break-all">{event.event_id}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyEventId(event.event_id)}
                      className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent cursor-pointer"
                    >
                      {copiedId ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedId ? t('已复制', 'Copied') : t('复制', 'Copy')}
                    </button>
                  </>
                ) : (
                  <span>{t('查看事件载荷与各广告通道回传日志', 'Inspect event payload and ad channel delivery logs')}</span>
                )}
              </SheetDescription>
            </div>

            {event && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading}
                  onClick={() => void loadDetail(event.id)}
                >
                  <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
                  {t('刷新', 'Refresh')}
                </Button>
                {isSuperAdmin && replayable && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canWrite || writeBusy || loading || isReplaying}
                    onClick={() =>
                      onRequestReplay({
                        id: event.id,
                        event_id: event.event_id,
                        status: event.status,
                      })
                    }
                    data-testid="tracking-drawer-replay-btn"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {isReplaying ? t('补发中...', 'Replaying...') : t('安全补发', 'Safe Replay')}
                  </Button>
                )}
              </div>
            )}
          </div>
        </SheetHeader>

        <ScrollArea className="flex-1 px-6 py-5">
          {loading && !event ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-36 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : error ? (
            <div className="space-y-3">
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{t('加载事件详情失败', 'Failed to load event detail')}</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
              {eventId && (
                <Button type="button" size="sm" variant="outline" onClick={() => void loadDetail(eventId)}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              )}
            </div>
          ) : event && payload ? (
            <div className="space-y-5 pb-4">
              {event.last_error && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle className="text-xs">{t('最近一次错误信息', 'Last Error')}</AlertTitle>
                  <AlertDescription className="font-mono text-[11px] break-words">
                    {event.last_error}
                  </AlertDescription>
                </Alert>
              )}

              {/* Summary Grid */}
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-zinc-50/70 p-4 sm:grid-cols-2">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('事件标识', 'Event Key')}</div>
                  <div className="mt-0.5 font-mono text-xs font-medium text-foreground">{event.event_name}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('转化金额', 'Value')}</div>
                  <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
                    {formatMoney(event.value_cents, event.currency || 'usd')}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('关联实体', 'Entity')}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <Badge variant="muted">{translateTrackingEntity(event.entity_type, locale)}</Badge>
                    <span className="font-mono text-xs text-foreground break-all">{event.entity_id}</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('订单与付款阶段', 'Order & Stage')}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{translateTrackingOrderType(event.order_type, locale)}</Badge>
                    {event.payment_stage && (
                      <Badge variant="secondary">
                        {translateTrackingPaymentStage(event.payment_stage, locale)}
                      </Badge>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('重试进度', 'Retries')}</div>
                  <div className="mt-0.5 text-xs font-medium text-foreground tabular-nums">
                    {formatLocaleNumber(event.retry_count, locale)} / {formatLocaleNumber(event.max_retries, locale)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('客户 ID', 'Customer ID')}</div>
                  <div className="mt-0.5 font-mono text-xs text-foreground break-all">
                    {event.customer_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('创建时间', 'Created At')}</div>
                  <div className="mt-0.5 text-xs text-foreground tabular-nums">
                    {formatDateTime(event.created_at, locale)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('派发时间', 'Dispatched At')}</div>
                  <div className="mt-0.5 text-xs text-foreground tabular-nums">
                    {formatDateTime(event.dispatched_at, locale)}
                  </div>
                </div>
              </div>

              {/* Items */}
              {Array.isArray(payload.items) && payload.items.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-foreground">
                    {t(
                      `商品明细（${formatLocaleNumber(payload.items.length, locale)}）`,
                      `Line Items (${formatLocaleNumber(payload.items.length, locale)})`
                    )}
                  </div>
                  <div className="rounded-lg border border-border overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('商品 ID', 'Item ID')}</TableHead>
                          <TableHead>SKU</TableHead>
                          <TableHead className="text-right">{t('数量', 'Qty')}</TableHead>
                          <TableHead className="text-right">{t('单价', 'Price')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {payload.items.map((item, idx) => (
                          <TableRow key={`${item.item_id}-${idx}`}>
                            <TableCell className="font-mono text-xs">{item.item_id}</TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {item.sku || '—'}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-xs">
                              {formatLocaleNumber(item.quantity, locale)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-xs">
                              {formatMoney(item.price_cents, event.currency || 'usd')}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}

              {/* Delivery Logs */}
              <div className="space-y-3" data-testid="tracking-deliveries-section">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-foreground">
                    {t(
                      `广告通道回传日志（${formatLocaleNumber(deliveries.length, locale)}）`,
                      `Channel Delivery Logs (${formatLocaleNumber(deliveries.length, locale)})`
                    )}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {t('敏感凭据已自动脱敏', 'Secrets scrubbed')}
                  </span>
                </div>
                {deliveries.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                    {t('暂无通道回传尝试记录', 'No channel delivery attempts recorded yet.')}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {deliveries.map(d => (
                      <DeliveryLogItem key={d.id} delivery={d} />
                    ))}
                  </div>
                )}
              </div>

              <Separator />

              <JsonCollapsible
                title={t('完整事件载荷 JSON', 'Full Event Payload JSON')}
                value={payload}
                testId="tracking-event-payload-json"
              />
            </div>
          ) : null}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}

export function TrackingAttributionDetailSheet({
  record,
  onClose,
}: {
  record: TrackingAttributionRecord | null
  onClose: () => void
}) {
  const { locale, t } = useAdminI18n()
  const clickIds = record ? collectAttributionClickIds(record) : []
  const lockState = record ? getAttributionLockState(record) : 'unlocked'
  const firstTouch = touchEntries(record?.first_touch_json)
  const lastTouch = touchEntries(record?.last_touch_json)

  return (
    <Sheet open={Boolean(record)} onOpenChange={open => { if (!open) onClose() }}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-xl p-0"
        data-testid="tracking-attribution-drawer"
      >
        <SheetHeader>
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle>{t('归因轨迹明细', 'Attribution Detail')}</SheetTitle>
            {record && (
              <Badge variant="outline">{translateTrackingEntity(record.entity_type, locale)}</Badge>
            )}
            {record && (
              <Badge variant={lockState === 'unlocked' ? 'muted' : 'info'}>
                {lockState !== 'unlocked' && <Lock className="h-3 w-3" />}
                {lockState === 'crm_locked'
                  ? t('CRM 已锁定', 'CRM Locked')
                  : lockState === 'session_first_touch_locked'
                    ? t('首次触点已锁定', 'First Touch Locked')
                    : lockState === 'source_locked'
                      ? t('归因来源已锁定', 'Source Locked')
                      : t('未锁定', 'Unlocked')}
              </Badge>
            )}
          </div>
          <SheetDescription className="font-mono text-[11px] break-all">
            {record?.entity_id || ''}
          </SheetDescription>
        </SheetHeader>

        {record && (
          <ScrollArea className="flex-1 px-6 py-5">
            <div className="space-y-5 pb-4">
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-zinc-50/70 p-4 sm:grid-cols-2">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('客户 ID', 'Customer ID')}</div>
                  <div className="mt-0.5 font-mono text-xs text-foreground break-all">
                    {record.customer_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('匿名访客 ID', 'Anonymous ID')}</div>
                  <div className="mt-0.5 font-mono text-xs text-foreground break-all">
                    {record.anonymous_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">CRM Contact ID</div>
                  <div className="mt-0.5 font-mono text-xs text-foreground break-all">
                    {record.crm_contact_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">Zernio Visitor ID</div>
                  <div className="mt-0.5 font-mono text-xs text-foreground break-all">
                    {record.zernio_visitor_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('创建时间', 'Created At')}</div>
                  <div className="mt-0.5 text-xs tabular-nums text-foreground">
                    {formatDateTime(record.created_at, locale)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('更新时间', 'Updated At')}</div>
                  <div className="mt-0.5 text-xs tabular-nums text-foreground">
                    {formatDateTime(record.updated_at, locale)}
                  </div>
                </div>
              </div>

              {/* Click IDs */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground">
                  {t('广告点击标识（Click IDs）', 'Ad Click Identifiers')}
                </div>
                {clickIds.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{t('无点击标识', 'No click IDs captured.')}</div>
                ) : (
                  <div className="space-y-1.5">
                    {clickIds.map(item => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                      >
                        <Badge variant="outline" className="font-mono uppercase">
                          {item.key}
                        </Badge>
                        <span className="truncate font-mono text-[11px] text-foreground" title={item.value}>
                          {item.value}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* First Touch */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground">
                  {t('首次触点（First Touch）', 'First Touch')}
                </div>
                {firstTouch.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{t('无首次触点明细', 'No first-touch fields.')}</div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {firstTouch.map(([k, v]) => (
                      <div key={`ft-${k}`} className="rounded-md border border-border bg-zinc-50/70 px-3 py-2">
                        <div className="text-[11px] text-muted-foreground">{k}</div>
                        <div className="mt-0.5 break-all font-mono text-xs text-foreground">{v}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Last Touch */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground">
                  {t('末次触点（Last Touch）', 'Last Touch')}
                </div>
                {lastTouch.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{t('无末次触点明细', 'No last-touch fields.')}</div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {lastTouch.map(([k, v]) => (
                      <div key={`lt-${k}`} className="rounded-md border border-border bg-zinc-50/70 px-3 py-2">
                        <div className="text-[11px] text-muted-foreground">{k}</div>
                        <div className="mt-0.5 break-all font-mono text-xs text-foreground">{v}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <JsonCollapsible
                title={t('原始归因 JSON', 'Raw Attribution JSON')}
                value={record}
                testId="tracking-attribution-raw-json"
              />
            </div>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  )
}
