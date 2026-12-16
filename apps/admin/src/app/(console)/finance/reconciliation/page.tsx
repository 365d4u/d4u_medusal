'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  CustomOutboxEventRecord,
  CustomRefundRecord,
  OutboxStatus,
  PaymentAnomalyRecord,
  RefundStatus,
} from '@/lib/admin-types'
import {
  formatDateTime,
  formatMoney,
  generateIdempotencyKey,
  parseMajorToCents,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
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
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'

export default function FinanceReconciliationPage() {
  const { locale, t } = useAdminI18n()
  const { permissions, setSidebarCounts } = useStaffSession()

  // Anomalies
  const [anomalies, setAnomalies] = React.useState<PaymentAnomalyRecord[]>([])
  const [anomLoading, setAnomLoading] = React.useState(true)

  // Refunds
  const [refunds, setRefunds] = React.useState<CustomRefundRecord[]>([])
  const [refundStatus, setRefundStatus] = React.useState<'all' | RefundStatus>('all')
  const [refundLoading, setRefundLoading] = React.useState(true)
  const [refundDialogOpen, setRefundDialogOpen] = React.useState(false)
  const [refundOrderId, setRefundOrderId] = React.useState('')
  const [refundTrancheId, setRefundTrancheId] = React.useState('')
  const [refundAmountMajor, setRefundAmountMajor] = React.useState('')
  const [refundReason, setRefundReason] = React.useState('')
  const [refundSubmitting, setRefundSubmitting] = React.useState(false)

  // Outbox
  const [outboxEvents, setOutboxEvents] = React.useState<CustomOutboxEventRecord[]>([])
  const [outboxStatus, setOutboxStatus] = React.useState<'all' | OutboxStatus>('all')
  const [outboxLoading, setOutboxLoading] = React.useState(true)
  const [replayingId, setReplayingId] = React.useState<string | null>(null)

  const loadAnomalies = React.useCallback(async () => {
    if (!permissions.canAccessFinance) return
    setAnomLoading(true)
    try {
      const res = await adminApi.listPaymentAnomalies({ limit: 50 })
      setAnomalies(res.anomalies || [])
    } catch {
      setAnomalies([])
    } finally {
      setAnomLoading(false)
    }
  }, [permissions.canAccessFinance])

  const loadRefunds = React.useCallback(async () => {
    if (!permissions.canAccessFinance) return
    setRefundLoading(true)
    try {
      const res = await adminApi.listRefunds({
        ...(refundStatus !== 'all' ? { status: refundStatus } : {}),
        limit: 50,
      })
      setRefunds(res.refunds || [])
    } catch {
      setRefunds([])
    } finally {
      setRefundLoading(false)
    }
  }, [permissions.canAccessFinance, refundStatus])

  const loadOutbox = React.useCallback(async () => {
    if (!permissions.canAccessFinance) return
    setOutboxLoading(true)
    try {
      const res = await adminApi.listOutboxEvents({
        ...(outboxStatus !== 'all' ? { status: outboxStatus } : {}),
        limit: 50,
      })
      setOutboxEvents(res.events || [])
    } catch {
      setOutboxEvents([])
    } finally {
      setOutboxLoading(false)
    }
  }, [permissions.canAccessFinance, outboxStatus])

  React.useEffect(() => {
    if (!permissions.canAccessFinance) return
    void loadAnomalies()
    void loadRefunds()
    void loadOutbox()
  }, [permissions.canAccessFinance, loadAnomalies, loadRefunds, loadOutbox])

  React.useEffect(() => {
    const deadLetters = outboxEvents.filter(e => e.status === 'dead_letter').length
    setSidebarCounts(prev => ({ ...prev, anomalies: anomalies.length + deadLetters }))
  }, [anomalies.length, outboxEvents, setSidebarCounts])

  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault()
    const cents = parseMajorToCents(refundAmountMajor)
    if (!refundOrderId.trim() || !refundTrancheId.trim() || !cents || !refundReason.trim()) {
      toast.error(t('请完整填写定制单 ID、支付流水 ID、退款金额与原因', 'Fill all refund fields'))
      return
    }
    setRefundSubmitting(true)
    try {
      await adminApi.refundCustomOrder(refundOrderId.trim(), {
        idempotency_key: generateIdempotencyKey('refund'),
        tranche_id: refundTrancheId.trim(),
        amount_cents: cents,
        reason: refundReason.trim(),
      })
      toast.success(t('已发起退款请求并登记幂等记录', 'Refund submitted'))
      setRefundDialogOpen(false)
      setRefundOrderId('')
      setRefundTrancheId('')
      setRefundAmountMajor('')
      setRefundReason('')
      void loadRefunds()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('发起退款失败', 'Refund failed'))
    } finally {
      setRefundSubmitting(false)
    }
  }

  const handleClosePendingRefund = async (refund: CustomRefundRecord) => {
    try {
      await adminApi.closePendingRefund(refund.id, {
        reason: '财务对账核实渠道已完成处理，手动关闭挂起退款单',
      })
      toast.success(t(`已核销挂起退款 ${refund.refund_no}`, `Closed ${refund.refund_no}`))
      void loadRefunds()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('操作失败', 'Failed to close refund'))
    }
  }

  const handleReplayOutbox = async (ev: CustomOutboxEventRecord) => {
    setReplayingId(ev.id)
    try {
      await adminApi.replayOutboxEvent(ev.id)
      toast.success(t(`已触发事件 ${ev.event_key} 重试投递`, `Replayed ${ev.event_key}`))
      void loadOutbox()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('重试失败', 'Replay failed'))
    } finally {
      setReplayingId(null)
    }
  }

  if (!permissions.canAccessFinance) {
    return (
      <Card className="max-w-xl" data-testid="finance-access-denied">
        <CardHeader>
          <div className="flex items-center gap-2 text-amber-700">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无财务对账权限 · Finance Role Required', 'Finance Role Required')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号角色无权访问收款对账、异常支付监控与退款操作。如需查看，请联系超级管理员授予「财务」或「管理员」角色。',
              'Your current role does not grant access to payment reconciliation, refunds, or outbox management.'
            )}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('收款对账与异常', 'Payment Reconciliation & Finance')}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t(
              '集中处理网关异常捕获、定制单原路退款审计，以及 Outbox 异步事件重试。',
              'Monitor gateway capture anomalies, audit custom order refunds, and replay outbox events.'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadAnomalies()
              void loadRefunds()
              void loadOutbox()
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('全部刷新', 'Refresh All')}</span>
          </Button>
          <Button
            size="sm"
            onClick={() => setRefundDialogOpen(true)}
            data-testid="open-refund-dialog-btn"
            className="bg-[#18181b] hover:bg-zinc-800 text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('发起定制单退款', 'Issue Custom Refund')}</span>
          </Button>
        </div>
      </div>

      <Tabs defaultValue="anomalies">
        <TabsList>
          <TabsTrigger value="anomalies" data-testid="tab-finance-anomalies">
            {t(`异常支付监控 (${anomalies.length})`, `Anomalies (${anomalies.length})`)}
          </TabsTrigger>
          <TabsTrigger value="refunds" data-testid="tab-finance-refunds">
            {t(`退款记录 (${refunds.length})`, `Refunds (${refunds.length})`)}
          </TabsTrigger>
          <TabsTrigger value="outbox" data-testid="tab-finance-outbox">
            {t(`Outbox 事件监控 (${outboxEvents.length})`, `Outbox Events (${outboxEvents.length})`)}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Anomalies */}
        <TabsContent value="anomalies">
          <div className="rounded-xl border border-border bg-white overflow-hidden">
            {anomLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : anomalies.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {t('当前无待处理的异常支付或对账缺口。', 'No payment anomalies detected.')}
              </div>
            ) : (
              <Table data-testid="finance-anomalies-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('异常类型', 'Kind')}</TableHead>
                    <TableHead>{t('支付通道 / PSP 流水号', 'Gateway / PSP Tx')}</TableHead>
                    <TableHead>{t('关联目标', 'Target Ref')}</TableHead>
                    <TableHead>{t('金额', 'Amount')}</TableHead>
                    <TableHead>{t('状态', 'Status')}</TableHead>
                    <TableHead>{t('异常说明', 'Note')}</TableHead>
                    <TableHead>{t('更新时间', 'Updated')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {anomalies.map((item, idx) => (
                    <TableRow key={`${item.kind}-${item.psp_transaction_id || idx}`}>
                      <TableCell>
                        <Badge variant="warning" className="gap-1">
                          <AlertTriangle className="h-3 w-3" />
                          <span>{item.kind}</span>
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs font-medium">{item.gateway_family || '—'}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {item.psp_transaction_id || '—'}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs">{item.target_type || '—'}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {item.target_ref || '—'}
                        </div>
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums">
                        {formatMoney(Number(item.amount_minor ?? 0), item.currency_code || 'usd')}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill tone="red" label={item.status || 'manual_review'} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[240px] truncate">
                        {item.note || '—'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(item.updated_at, locale)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>

        {/* Tab 2: Refunds */}
        <TabsContent value="refunds">
          <div className="rounded-xl border border-border bg-white overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
              <Select value={refundStatus} onValueChange={v => setRefundStatus(v as typeof refundStatus)}>
                <SelectTrigger className="w-[150px] h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部退款状态', 'All Statuses')}</SelectItem>
                  <SelectItem value="pending">{t('处理中 / 挂起', 'Pending')}</SelectItem>
                  <SelectItem value="succeeded">{t('已成功', 'Succeeded')}</SelectItem>
                  <SelectItem value="failed">{t('失败', 'Failed')}</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => void loadRefunds()}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            {refundLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
              </div>
            ) : refunds.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {t('暂无退款记录。', 'No refund records found.')}
              </div>
            ) : (
              <Table data-testid="finance-refunds-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('退款单号', 'Refund No')}</TableHead>
                    <TableHead>{t('通道 / 退款流水', 'Provider / Ref')}</TableHead>
                    <TableHead>{t('退款金额', 'Amount')}</TableHead>
                    <TableHead>{t('状态', 'Status')}</TableHead>
                    <TableHead>{t('原因', 'Reason')}</TableHead>
                    <TableHead>{t('时间', 'Created')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {refunds.map(r => (
                    <TableRow key={r.id}>
                      <TableCell className="font-semibold tabular-nums">{r.refund_no}</TableCell>
                      <TableCell>
                        <div className="text-xs font-medium">{r.provider}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {r.provider_refund_id || '—'}
                        </div>
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums">
                        {formatMoney(r.amount_cents, r.currency_code)}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone={
                            r.status === 'succeeded'
                              ? 'emerald'
                              : r.status === 'pending'
                                ? 'amber'
                                : 'red'
                          }
                          label={r.status}
                        />
                      </TableCell>
                      <TableCell className="text-xs max-w-[220px] truncate">{r.reason}</TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(r.created_at, locale)}
                      </TableCell>
                      <TableCell className="text-right">
                        {r.can_admin_close && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void handleClosePendingRefund(r)}
                          >
                            {t('人工核销', 'Close')}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>

        {/* Tab 3: Outbox */}
        <TabsContent value="outbox">
          <div className="rounded-xl border border-border bg-white overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
              <Select value={outboxStatus} onValueChange={v => setOutboxStatus(v as typeof outboxStatus)}>
                <SelectTrigger className="w-[160px] h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部投递状态', 'All Statuses')}</SelectItem>
                  <SelectItem value="dead_letter">{t('死信 (Dead Letter)', 'Dead Letter')}</SelectItem>
                  <SelectItem value="pending">{t('待投递 (Pending)', 'Pending')}</SelectItem>
                  <SelectItem value="delivered">{t('已送达 (Delivered)', 'Delivered')}</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => void loadOutbox()}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            {outboxLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
              </div>
            ) : outboxEvents.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {t('暂无 Outbox 事件记录。', 'No outbox events found.')}
              </div>
            ) : (
              <Table data-testid="finance-outbox-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('事件类型 / Key', 'Event / Key')}</TableHead>
                    <TableHead>{t('通道', 'Channel')}</TableHead>
                    <TableHead>{t('状态', 'Status')}</TableHead>
                    <TableHead>{t('重试次数', 'Attempts')}</TableHead>
                    <TableHead>{t('最近错误', 'Last Error')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {outboxEvents.map(ev => {
                    const retryable =
                      ev.status === 'dead_letter' || (ev.status === 'pending' && ev.attempts > 0)
                    return (
                      <TableRow key={ev.id}>
                        <TableCell>
                          <div className="text-xs font-medium">{ev.event_type}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {ev.event_key}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{ev.delivery_channel || 'webhook'}</Badge>
                        </TableCell>
                        <TableCell>
                          <StatusDotPill
                            tone={
                              ev.status === 'delivered'
                                ? 'emerald'
                                : ev.status === 'dead_letter'
                                  ? 'red'
                                  : 'blue'
                            }
                            label={ev.status}
                          />
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {ev.attempts} / {ev.max_attempts}
                        </TableCell>
                        <TableCell className="text-xs text-red-700 max-w-[240px] truncate">
                          {ev.last_error || '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          {retryable && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={replayingId === ev.id}
                              onClick={() => void handleReplayOutbox(ev)}
                              data-testid={`replay-outbox-${ev.id}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>{t('重试投递', 'Replay')}</span>
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {/* Refund Dialog */}
      <Dialog open={refundDialogOpen} onOpenChange={setRefundDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('发起定制单退款', 'Issue Custom Order Refund')}</DialogTitle>
            <DialogDescription>
              {t(
                '系统自动生成幂等键并记录财务审计留痕，仅支持对已入账支付流水发起原路/登记退款。',
                'Automatically generates an idempotency key and logs full finance audit trails.'
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmitRefund} className="space-y-3.5">
            <div className="space-y-1.5">
              <Label>{t('定制单 ID *', 'Custom Order ID *')}</Label>
              <Input
                value={refundOrderId}
                onChange={e => setRefundOrderId(e.target.value)}
                placeholder="co_01..."
                data-testid="refund-order-id-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t('支付流水 Tranche ID *', 'Tranche ID *')}</Label>
                <Input
                  value={refundTrancheId}
                  onChange={e => setRefundTrancheId(e.target.value)}
                  placeholder="tr_01..."
                  data-testid="refund-tranche-id-input"
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('退款金额 (USD) *', 'Refund Amount (USD) *')}</Label>
                <Input
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  placeholder="100.00"
                  className="tabular-nums"
                  data-testid="refund-amount-input"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t('退款原因（必填审计说明）*', 'Refund Reason *')}</Label>
              <Textarea
                value={refundReason}
                onChange={e => setRefundReason(e.target.value)}
                placeholder={t('例如：客户方案改轻克重退还差价', 'e.g. Partial refund after quote downgrade')}
                data-testid="refund-reason-input"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRefundDialogOpen(false)}>
                {t('取消', 'Cancel')}
              </Button>
              <Button type="submit" disabled={refundSubmitting} data-testid="refund-submit-btn">
                {refundSubmitting ? t('提交中...', 'Submitting...') : t('确认发起退款', 'Submit Refund')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
