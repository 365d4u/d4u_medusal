'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  CreditCard,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type {
  AdminPaymentCard,
  ShippingFeeBillDTO,
  ShippingFeeBillRefundDTO,
  ShippingFeeBillSourceOrderType,
  ShippingFeeBillStatus,
} from '@/lib/admin-types'
import {
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  translateRefundStatus,
} from '@/lib/format'
import {
  buildPaymentCardShareTarget,
  buildShippingBillPaymentCardItem,
  clearShippingBillRefundKey,
  getOrCreateShippingBillRefundKey,
  MAX_SHIPPING_BILL_REASON_LENGTH,
  parseShippingBillUsdToCents,
  ShippingBillRefundStorageError,
  translateShippingBillStatus,
  translateSourceOrderType,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'
import { CreateShippingBillDialog } from '@/components/orders/create-shipping-bill-dialog'

const PAGE_SIZE = 20

function billStatusTone(status: ShippingFeeBillStatus): 'emerald' | 'amber' | 'zinc' | 'blue' {
  switch (status) {
    case 'paid':
      return 'emerald'
    case 'unpaid':
      return 'amber'
    case 'refunded':
      return 'blue'
    default:
      return 'zinc'
  }
}

export function ShippingBillsTab({
  storefrontOrigin,
  onBundleInTab1,
}: {
  storefrontOrigin?: string | null
  onBundleInTab1?: (customerEmail: string, customerId?: string | null) => void
}) {
  const { locale, t } = useAdminI18n()
  const { permissions, publicStorefrontUrl } = useStaffSession()

  // Filters & list state
  const [queryInput, setQueryInput] = React.useState('')
  const [submittedQuery, setSubmittedQuery] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<'all' | ShippingFeeBillStatus>('all')
  const [sourceTypeFilter, setSourceTypeFilter] = React.useState<
    'all' | ShippingFeeBillSourceOrderType
  >('all')
  const [offset, setOffset] = React.useState(0)
  const [bills, setBills] = React.useState<ShippingFeeBillDTO[]>([])
  const [count, setCount] = React.useState(0)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const listSeqRef = React.useRef(0)

  // Create dialog
  const [createOpen, setCreateOpen] = React.useState(false)

  // Detail sheet
  const [selectedBillId, setSelectedBillId] = React.useState<string | null>(null)
  const [detailBill, setDetailBill] = React.useState<ShippingFeeBillDTO | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [detailError, setDetailError] = React.useState<string | null>(null)
  const detailSeqRef = React.useRef(0)

  // Standalone card result dialog
  const [issuingBillId, setIssuingBillId] = React.useState<string | null>(null)
  const [issuedCardResult, setIssuedCardResult] = React.useState<{
    bill: ShippingFeeBillDTO
    card: AdminPaymentCard
  } | null>(null)
  const [copiedCardUrl, setCopiedCardUrl] = React.useState(false)

  // Cancel dialog
  const [cancelTarget, setCancelTarget] = React.useState<ShippingFeeBillDTO | null>(null)
  const [cancelReason, setCancelReason] = React.useState('')
  const [cancelling, setCancelling] = React.useState(false)
  const [cancelError, setCancelError] = React.useState<string | null>(null)

  // Refund dialog
  const [refundTarget, setRefundTarget] = React.useState<ShippingFeeBillDTO | null>(null)
  const [refundAmountUsd, setRefundAmountUsd] = React.useState('')
  const [refundReason, setRefundReason] = React.useState('')
  const [refunding, setRefunding] = React.useState(false)
  const [refundError, setRefundError] = React.useState<string | null>(null)
  const [refundOutcome, setRefundOutcome] = React.useState<{
    bill: ShippingFeeBillDTO
    refund: ShippingFeeBillRefundDTO
  } | null>(null)

  const loadBills = React.useCallback(async () => {
    const seq = ++listSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await adminApi.listShippingFeeBills({
        ...(submittedQuery ? { q: submittedQuery } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(sourceTypeFilter !== 'all' ? { source_order_type: sourceTypeFilter } : {}),
        limit: PAGE_SIZE,
        offset,
      })
      if (seq !== listSeqRef.current) return
      setBills(res.bills || [])
      setCount(res.count ?? (res.bills || []).length)
    } catch (err) {
      if (seq !== listSeqRef.current) return
      setBills([])
      setCount(0)
      setError(err instanceof Error ? err.message : t('加载物流账单失败', 'Failed to load shipping bills'))
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [submittedQuery, statusFilter, sourceTypeFilter, offset, t])

  React.useEffect(() => {
    void loadBills()
  }, [loadBills])

  const loadBillDetail = React.useCallback(
    async (billId: string) => {
      const seq = ++detailSeqRef.current
      setDetailLoading(true)
      setDetailError(null)
      try {
        const { bill } = await adminApi.getShippingFeeBill(billId)
        if (seq !== detailSeqRef.current) return
        setDetailBill(bill)
      } catch (err) {
        if (seq !== detailSeqRef.current) return
        setDetailError(
          err instanceof Error ? err.message : t('加载物流账单详情失败', 'Failed to load bill details')
        )
      } finally {
        if (seq === detailSeqRef.current) setDetailLoading(false)
      }
    },
    [t]
  )

  const openBillDetail = (bill: ShippingFeeBillDTO) => {
    setSelectedBillId(bill.id)
    setDetailBill(bill)
    void loadBillDetail(bill.id)
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setSubmittedQuery(queryInput.trim())
  }

  const handleIssueStandaloneCard = async (bill: ShippingFeeBillDTO) => {
    if (!permissions.canAccessCustomOrders || issuingBillId) return
    setIssuingBillId(bill.id)
    try {
      const card = await adminApi.createPaymentCard({
        customer_email: bill.customer_email,
        ...(bill.customer_id ? { customer_id: bill.customer_id } : {}),
        currency_code: 'usd',
        items: [buildShippingBillPaymentCardItem(bill.id, false)],
      })
      setIssuedCardResult({ bill, card })
      setCopiedCardUrl(false)
      toast.success(t(`已生成支付卡片 ${card.card_no}`, `Issued payment card ${card.card_no}`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('生成支付卡片失败', 'Failed to issue card'))
    } finally {
      setIssuingBillId(null)
    }
  }

  const openCancelDialog = (bill: ShippingFeeBillDTO) => {
    setCancelTarget(bill)
    setCancelReason('')
    setCancelError(null)
  }

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cancelTarget) return
    const reason = cancelReason.trim()
    if (!reason || reason.length > MAX_SHIPPING_BILL_REASON_LENGTH) {
      setCancelError(t('请填写作废原因（1–1000 字）', 'Enter a cancel reason (1–1000 chars)'))
      return
    }
    setCancelling(true)
    setCancelError(null)
    try {
      const { bill } = await adminApi.cancelShippingFeeBill(cancelTarget.id, { reason })
      toast.success(t(`已作废物流账单 ${bill.bill_no}`, `Cancelled ${bill.bill_no}`))
      setCancelTarget(null)
      if (detailBill?.id === bill.id) setDetailBill(bill)
      await loadBills()
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : t('作废失败', 'Cancel failed'))
    } finally {
      setCancelling(false)
    }
  }

  const openRefundDialog = (bill: ShippingFeeBillDTO) => {
    const remainingCents = Math.max(0, bill.paid_total_cents - bill.refunded_total_cents)
    setRefundTarget(bill)
    setRefundAmountUsd(formatCentsToInput(remainingCents))
    setRefundReason('')
    setRefundError(null)
    setRefundOutcome(null)
  }

  const handleConfirmRefund = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!refundTarget) return
    const maxRefundableCents = Math.max(
      0,
      refundTarget.paid_total_cents - refundTarget.refunded_total_cents
    )
    const amountCents = parseShippingBillUsdToCents(refundAmountUsd)
    if (amountCents === null || amountCents > maxRefundableCents) {
      setRefundError(
        t(
          `退款金额必须大于 0 且不超过可退余额 ${formatMoney(maxRefundableCents, refundTarget.currency_code)}`,
          `Refund amount must be > 0 and <= ${formatMoney(maxRefundableCents, refundTarget.currency_code)}`
        )
      )
      return
    }
    const reason = refundReason.trim()
    if (!reason || reason.length > MAX_SHIPPING_BILL_REASON_LENGTH) {
      setRefundError(t('请填写退款原因（1–1000 字）', 'Enter a refund reason (1–1000 chars)'))
      return
    }

    // P0-2: Persist and read-back verify idempotency_key BEFORE firing POST; hard-block on storage failure!
    let idempotencyKey: string
    try {
      idempotencyKey = getOrCreateShippingBillRefundKey(refundTarget.id, amountCents, reason)
    } catch (storageErr) {
      const msg =
        storageErr instanceof ShippingBillRefundStorageError && storageErr.code === 'STORAGE_CORRUPTED'
          ? t(
              '浏览器防重复退款记录异常或已损坏，为防止重复退款已阻止提交，请先核对已有退款记录。',
              'Duplicate-refund protection storage is corrupted. Submission blocked to prevent duplicates — please verify existing refunds first.'
            )
          : storageErr instanceof ShippingBillRefundStorageError
            ? t(
                '浏览器会话存储不可用或空间已满，无法保存防重复退款记录，已阻止本次退款提交。',
                'Browser sessionStorage is unavailable or full. Refund submission blocked to prevent duplicates.'
              )
            : t('无法保存防重复退款记录，已阻止本次退款提交。', 'Failed to save duplicate-refund protection; submission blocked.')
      setRefundError(msg)
      toast.error(msg)
      return
    }

    const targetBillId = refundTarget.id
    setRefunding(true)
    setRefundError(null)
    try {
      const res = await adminApi.refundShippingFeeBill(targetBillId, {
        amount_cents: amountCents,
        reason,
        idempotency_key: idempotencyKey,
      })
      if (detailBill?.id === res.bill.id) setDetailBill(res.bill)

      if (res.refund.status === 'succeeded') {
        clearShippingBillRefundKey(targetBillId, amountCents, reason)
        // P0-2: Close refund dialog / terminate operation immediately on success so repeated clicks
        // cannot accidentally fire a second partial refund with a brand-new key!
        setRefundTarget(null)
        setRefundOutcome(null)
        setRefundAmountUsd('')
        setRefundReason('')
        toast.success(
          t(
            `退款成功 ${res.refund.refund_no} (${formatMoney(res.refund.amount_cents, res.refund.currency_code)})`,
            `Refund ${res.refund.refund_no} succeeded (${formatMoney(res.refund.amount_cents, res.refund.currency_code)})`
          )
        )
      } else if (res.refund.status === 'pending') {
        // Keep idempotency key in sessionStorage while pending so identical retries stay idempotent
        setRefundOutcome(res)
        setRefundTarget(res.bill)
        toast.info(
          t(
            `退款已提交，当前状态：处理中 (${res.refund.refund_no})`,
            `Refund ${res.refund.refund_no} is pending provider confirmation`
          )
        )
      } else {
        clearShippingBillRefundKey(targetBillId, amountCents, reason)
        setRefundOutcome(res)
        setRefundTarget(res.bill)
        toast.error(
          t(
            `退款失败 (${res.refund.refund_no})：${res.refund.failure_reason || '渠道拒绝'}`,
            `Refund ${res.refund.refund_no} failed: ${res.refund.failure_reason || 'Provider declined'}`
          )
        )
      }
      await loadBills()
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 400 || err.status === 422)) {
        clearShippingBillRefundKey(targetBillId, amountCents, reason)
      }
      setRefundError(err instanceof Error ? err.message : t('退款提交失败', 'Refund request failed'))
    } finally {
      setRefunding(false)
    }
  }

  const issuedShare = issuedCardResult
    ? buildPaymentCardShareTarget(issuedCardResult.card, storefrontOrigin, publicStorefrontUrl)
    : null

  const handleCopyShareUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedCardUrl(true)
      toast.success(t('收款链接已复制', 'Payment link copied'))
      setTimeout(() => setCopiedCardUrl(false), 2000)
    } catch {
      toast.info(url)
    }
  }

  const maxRefundableForDialog = refundTarget
    ? Math.max(0, refundTarget.paid_total_cents - refundTarget.refunded_total_cents)
    : 0

  return (
    <div className="space-y-4" data-testid="shipping-bills-tab-panel">
      {/* Filter & Action Toolbar */}
      <Card>
        <CardContent className="p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={queryInput}
                onChange={e => setQueryInput(e.target.value)}
                placeholder={t('账单号 / 来源单号 / 邮箱 / 物流...', 'Bill #, order #, email, shipping...')}
                className="pl-8 h-9 text-xs"
                data-testid="shipping-bills-search-input"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={v => {
                setStatusFilter(v as typeof statusFilter)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[130px] h-9 text-xs" data-testid="shipping-bills-status-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部状态', 'All Status')}</SelectItem>
                <SelectItem value="unpaid">{t('待支付', 'Unpaid')}</SelectItem>
                <SelectItem value="paid">{t('已支付', 'Paid')}</SelectItem>
                <SelectItem value="cancelled">{t('已作废', 'Cancelled')}</SelectItem>
                <SelectItem value="refunded">{t('已退款', 'Refunded')}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={sourceTypeFilter}
              onValueChange={v => {
                setSourceTypeFilter(v as typeof sourceTypeFilter)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[140px] h-9 text-xs" data-testid="shipping-bills-source-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部来源', 'All Sources')}</SelectItem>
                <SelectItem value="native_order">{t('现货标品单', 'Standard Order')}</SelectItem>
                <SelectItem value="custom_order">{t('定制单', 'Custom Order')}</SelectItem>
                <SelectItem value="legacy_order">{t('老系统历史单', 'Legacy Order')}</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" variant="outline" size="sm" className="h-9">
              {t('筛选', 'Filter')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              onClick={() => void loadBills()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </form>

          <Button
            type="button"
            size="sm"
            className="h-9 bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"
            onClick={() => setCreateOpen(true)}
            data-testid="shipping-bills-new-btn"
          >
            <Plus className="h-4 w-4" />
            <span>{t('新建物流账单', 'New Shipping Bill')}</span>
          </Button>
        </CardContent>
      </Card>

      {/* Bills Table */}
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {loading ? (
            <div className="p-5 space-y-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : error ? (
            <div className="p-6 text-center text-xs text-red-700 dark:text-red-300 space-y-2">
              <div className="flex items-center justify-center gap-1.5">
                <AlertTriangle className="h-4 w-4" />
                <span>{error}</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadBills()}>
                {t('重试', 'Retry')}
              </Button>
            </div>
          ) : bills.length === 0 ? (
            <div className="p-10 text-center text-xs text-muted-foreground">
              {t('暂无物流账单记录', 'No shipping fee bills found')}
            </div>
          ) : (
            <Table data-testid="shipping-bills-table">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('账单号', 'Bill No')}</TableHead>
                  <TableHead>{t('关联订单', 'Source Order')}</TableHead>
                  <TableHead>{t('客户邮箱', 'Customer')}</TableHead>
                  <TableHead>{t('物流方案', 'Shipping Method')}</TableHead>
                  <TableHead>{t('金额', 'Amount')}</TableHead>
                  <TableHead>{t('状态', 'Status')}</TableHead>
                  <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bills.map(bill => {
                  const refundableCents = Math.max(
                    0,
                    bill.paid_total_cents - bill.refunded_total_cents
                  )
                  const hasOverrideAudit =
                    Array.isArray(bill.override_ship_audit_json) &&
                    bill.override_ship_audit_json.length > 0
                  return (
                    <TableRow
                      key={bill.id}
                      onClick={() => openBillDetail(bill)}
                      className="cursor-pointer"
                      data-testid={`shipping-bill-row-${bill.bill_no}`}
                    >
                      <TableCell className="text-xs whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-semibold tabular-nums">
                          <span>{bill.bill_no}</span>
                          {hasOverrideAudit && (
                            <Badge variant="warning" className="text-[10px] px-1.5">
                              {t('强行放行', 'Override')}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground tabular-nums">
                          {formatDateTime(bill.created_at, locale)}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="font-medium tabular-nums whitespace-nowrap">
                          {bill.source_order_type === 'native_order'
                            ? `#${bill.source_order_no}`
                            : bill.source_order_no}
                        </div>
                        <div className="text-[11px] text-muted-foreground whitespace-nowrap">
                          {translateSourceOrderType(bill.source_order_type, locale)}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[170px] truncate">
                        {bill.customer_email}
                      </TableCell>
                      <TableCell className="text-xs max-w-[180px]">
                        <div className="font-medium text-foreground truncate">
                          {bill.requested_shipping_method}
                        </div>
                        {bill.original_shipping_method && (
                          <div className="text-[11px] text-muted-foreground truncate">
                            {t('原', 'From')}: {bill.original_shipping_method}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums text-xs">
                        <div className="font-semibold">
                          {formatMoney(bill.amount_cents, bill.currency_code)}
                        </div>
                        {bill.refunded_total_cents > 0 && (
                          <div className="text-[11px] text-muted-foreground">
                            {t('已退', 'Refunded')}:{' '}
                            {formatMoney(bill.refunded_total_cents, bill.currency_code)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone={billStatusTone(bill.status)}
                          label={translateShippingBillStatus(bill.status, locale)}
                        />
                      </TableCell>
                      <TableCell
                        className="text-right"
                        onClick={e => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-1.5">
                          {bill.status === 'unpaid' && permissions.canAccessCustomOrders && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs whitespace-nowrap"
                              disabled={issuingBillId === bill.id}
                              onClick={() => void handleIssueStandaloneCard(bill)}
                              data-testid={`bill-issue-card-${bill.bill_no}`}
                            >
                              <CreditCard className="h-3.5 w-3.5" />
                              <span>
                                {issuingBillId === bill.id
                                  ? t('生成中...', 'Issuing...')
                                  : t('发收款卡', 'Issue Card')}
                              </span>
                            </Button>
                          )}
                          {bill.status === 'unpaid' && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs whitespace-nowrap text-red-600 hover:text-red-700 dark:text-red-400"
                              onClick={() => openCancelDialog(bill)}
                              data-testid={`bill-cancel-${bill.bill_no}`}
                            >
                              <Ban className="h-3.5 w-3.5" />
                              <span>{t('作废', 'Cancel')}</span>
                            </Button>
                          )}
                          {bill.status === 'paid' &&
                            permissions.canRefundShippingBills &&
                            refundableCents > 0 && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs whitespace-nowrap"
                                onClick={() => openRefundDialog(bill)}
                                data-testid={`bill-refund-${bill.bill_no}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>{t('独立退款', 'Refund')}</span>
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

          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t(`共 ${count} 条物流账单`, `${count} shipping bills`)}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                {t('上一页', 'Prev')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + PAGE_SIZE >= count || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Create Shipping Bill Dialog */}
      <CreateShippingBillDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => {
          setOffset(0)
          void loadBills()
        }}
      />

      {/* Standalone Card Issued Result Dialog */}
      <Dialog
        open={Boolean(issuedCardResult)}
        onOpenChange={open => !open && setIssuedCardResult(null)}
      >
        <DialogContent className="sm:max-w-md" data-testid="bill-issued-card-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-emerald-600" />
              <span>
                {t('物流账单支付卡片已生成', 'Shipping Bill Payment Card Ready')}
              </span>
            </DialogTitle>
            <DialogDescription className="tabular-nums">
              {issuedCardResult
                ? `${issuedCardResult.card.card_no} · ${issuedCardResult.bill.bill_no} · ${formatMoney(issuedCardResult.card.total_amount_cents, issuedCardResult.card.currency_code)}`
                : ''}
            </DialogDescription>
          </DialogHeader>

          {issuedShare && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={issuedShare.url}
                  className="font-mono text-xs h-9"
                  data-testid="bill-issued-card-url"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 h-9"
                  onClick={() => void handleCopyShareUrl(issuedShare.url)}
                  data-testid="bill-issued-card-copy-btn"
                >
                  {copiedCardUrl ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{t('复制', 'Copy')}</span>
                </Button>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            {onBundleInTab1 && issuedCardResult && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const target = issuedCardResult.bill
                  setIssuedCardResult(null)
                  onBundleInTab1(target.customer_email, target.customer_id)
                }}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>{t('去合并组卡', 'Bundle in Tab 1')}</span>
              </Button>
            )}
            <Button type="button" onClick={() => setIssuedCardResult(null)}>
              {t('完成', 'Done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Dialog */}
      <Dialog
        open={Boolean(cancelTarget)}
        onOpenChange={open => !cancelling && !open && setCancelTarget(null)}
      >
        <DialogContent className="sm:max-w-md" data-testid="cancel-shipping-bill-dialog">
          <DialogHeader>
            <DialogTitle>{t('作废物流账单', 'Cancel Shipping Fee Bill')}</DialogTitle>
            <DialogDescription className="tabular-nums">
              {cancelTarget
                ? `${cancelTarget.bill_no} · ${formatMoney(cancelTarget.amount_cents, cancelTarget.currency_code)}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmCancel} className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t('作废原因 *', 'Cancel Reason *')}</Label>
              <Textarea
                value={cancelReason}
                onChange={e => setCancelReason(e.target.value)}
                maxLength={MAX_SHIPPING_BILL_REASON_LENGTH}
                placeholder={t('例如：客户取消加急升级', 'e.g. Customer cancelled express upgrade')}
                className="min-h-[76px]"
                data-testid="cancel-shipping-bill-reason-input"
              />
            </div>
            {cancelError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                {cancelError}
              </div>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
              >
                {t('返回', 'Back')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={cancelling || !cancelReason.trim()}
                data-testid="cancel-shipping-bill-confirm-btn"
              >
                {cancelling ? t('提交中...', 'Cancelling...') : t('确认作废', 'Confirm Cancel')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Finance Refund Dialog */}
      <Dialog
        open={Boolean(refundTarget)}
        onOpenChange={open => !refunding && !open && setRefundTarget(null)}
      >
        <DialogContent className="sm:max-w-md" data-testid="refund-shipping-bill-dialog">
          <DialogHeader>
            <DialogTitle>{t('物流账单独立退款', 'Refund Shipping Fee Bill')}</DialogTitle>
            <DialogDescription className="tabular-nums">
              {refundTarget
                ? `${refundTarget.bill_no} · ${t('可退余额', 'Refundable')}: ${formatMoney(maxRefundableForDialog, refundTarget.currency_code)}`
                : ''}
            </DialogDescription>
          </DialogHeader>

          {refundOutcome && (
            <Alert
              variant={
                refundOutcome.refund.status === 'succeeded'
                  ? 'default'
                  : refundOutcome.refund.status === 'pending'
                    ? 'warning'
                    : 'destructive'
              }
              data-testid="refund-shipping-bill-outcome"
            >
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="tabular-nums">
                {refundOutcome.refund.refund_no} ·{' '}
                {translateRefundStatus(refundOutcome.refund.status, locale)}
              </AlertTitle>
              <AlertDescription className="space-y-1 text-xs">
                <div className="tabular-nums">
                  {t('退款金额', 'Amount')}:{' '}
                  {formatMoney(refundOutcome.refund.amount_cents, refundOutcome.refund.currency_code)}
                  {' · '}
                  {refundOutcome.refund.provider}
                </div>
                {refundOutcome.refund.status === 'pending' && (
                  <div>
                    {t(
                      '渠道处理中（已启用防重保护，请勿重复发起新金额退款）。',
                      'Pending provider confirmation (duplicate protection active).'
                    )}
                  </div>
                )}
                {refundOutcome.refund.failure_reason && (
                  <div>{refundOutcome.refund.failure_reason}</div>
                )}
              </AlertDescription>
            </Alert>
          )}

          {maxRefundableForDialog > 0 && (
            <form onSubmit={handleConfirmRefund} className="space-y-3">
              <div className="space-y-1.5">
                <Label>{t('退款金额 (USD) *', 'Refund Amount (USD) *')}</Label>
                <Input
                  value={refundAmountUsd}
                  onChange={e => setRefundAmountUsd(e.target.value)}
                  className="tabular-nums"
                  disabled={refunding}
                  data-testid="refund-shipping-bill-amount-input"
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('退款原因 *', 'Refund Reason *')}</Label>
                <Textarea
                  value={refundReason}
                  onChange={e => setRefundReason(e.target.value)}
                  maxLength={MAX_SHIPPING_BILL_REASON_LENGTH}
                  placeholder={t('例如：未能发出加急件，全额退还物流升级费', 'e.g. Unable to ship express; refunding upgrade fee')}
                  className="min-h-[72px]"
                  disabled={refunding}
                  data-testid="refund-shipping-bill-reason-input"
                />
              </div>
              {refundError && (
                <div
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                  data-testid="refund-shipping-bill-error"
                >
                  {refundError}
                </div>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={refunding}
                  onClick={() => setRefundTarget(null)}
                >
                  {t('关闭', 'Close')}
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={refunding || !refundReason.trim()}
                  data-testid="refund-shipping-bill-submit-btn"
                >
                  {refunding ? t('提交中...', 'Submitting...') : t('提交独立退款', 'Submit Refund')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Bill Detail Sheet */}
      <Sheet
        open={Boolean(selectedBillId)}
        onOpenChange={open => {
          if (!open) {
            setSelectedBillId(null)
            setDetailBill(null)
            setDetailError(null)
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-lg p-0 flex flex-col"
          data-testid="shipping-bill-detail-sheet"
        >
          <SheetHeader>
            <div className="flex items-center gap-2">
              <Truck className="h-4 w-4 text-muted-foreground" />
              <SheetTitle className="tabular-nums">
                {detailBill?.bill_no || t('物流账单详情', 'Shipping Bill Detail')}
              </SheetTitle>
              {detailBill && (
                <StatusDotPill
                  tone={billStatusTone(detailBill.status)}
                  label={translateShippingBillStatus(detailBill.status, locale)}
                />
              )}
            </div>
            <SheetDescription>
              {detailBill ? detailBill.customer_email : ''}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1 px-6 py-4">
            {detailLoading && !detailBill ? (
              <div className="space-y-3">
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : detailError && !detailBill ? (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                {detailError}
              </div>
            ) : detailBill ? (
              <div className="space-y-4 text-xs">
                <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('账单金额', 'Amount')}</span>
                    <span className="text-base font-bold tabular-nums">
                      {formatMoney(detailBill.amount_cents, detailBill.currency_code)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('已实付', 'Paid')}</span>
                    <span className="font-medium tabular-nums">
                      {formatMoney(detailBill.paid_total_cents, detailBill.currency_code)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('已退款', 'Refunded')}</span>
                    <span className="font-medium tabular-nums">
                      {formatMoney(detailBill.refunded_total_cents, detailBill.currency_code)}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-border p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('来源订单', 'Source Order')}</span>
                    <span className="font-medium tabular-nums">
                      {translateSourceOrderType(detailBill.source_order_type, locale)} ·{' '}
                      {detailBill.source_order_type === 'native_order'
                        ? `#${detailBill.source_order_no}`
                        : detailBill.source_order_no}
                    </span>
                  </div>
                  {detailBill.source_order_id && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('来源主键', 'Source ID')}</span>
                      <span className="font-mono text-[11px]">{detailBill.source_order_id}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('原物流方式', 'Original Shipping')}</span>
                    <span>{detailBill.original_shipping_method || '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('目标物流方式', 'Requested Shipping')}</span>
                    <span className="font-medium">{detailBill.requested_shipping_method}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('创建时间', 'Created')}</span>
                    <span className="tabular-nums">{formatDateTime(detailBill.created_at, locale)}</span>
                  </div>
                  {detailBill.note && (
                    <div className="pt-1 border-t border-border/70">
                      <div className="text-muted-foreground mb-0.5">{t('备注', 'Note')}</div>
                      <div className="text-foreground whitespace-pre-wrap">{detailBill.note}</div>
                    </div>
                  )}
                </div>

                {(detailBill.paid_at || detailBill.provider || detailBill.paid_payment_card_id) && (
                  <div className="rounded-lg border border-border p-3.5 space-y-1.5">
                    <div className="font-semibold text-foreground">{t('支付信息', 'Payment Details')}</div>
                    {detailBill.paid_at && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t('支付时间', 'Paid At')}</span>
                        <span className="tabular-nums">{formatDateTime(detailBill.paid_at, locale)}</span>
                      </div>
                    )}
                    {detailBill.provider && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{t('支付渠道', 'Provider')}</span>
                        <span className="font-mono">{detailBill.provider}</span>
                      </div>
                    )}
                    {detailBill.provider_payment_id && (
                      <div className="flex justify-between gap-2">
                        <span className="text-muted-foreground">{t('渠道交易号', 'Provider Ref')}</span>
                        <span className="font-mono text-[11px] truncate">{detailBill.provider_payment_id}</span>
                      </div>
                    )}
                    {detailBill.paid_payment_card_id && (
                      <div className="flex justify-between gap-2">
                        <span className="text-muted-foreground">{t('支付卡片 ID', 'Payment Card')}</span>
                        <span className="font-mono text-[11px]">{detailBill.paid_payment_card_id}</span>
                      </div>
                    )}
                  </div>
                )}

                {detailBill.cancelled_at && (
                  <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-1">
                    <div className="font-semibold text-foreground">{t('作废记录', 'Cancellation')}</div>
                    <div className="text-muted-foreground tabular-nums">
                      {formatDateTime(detailBill.cancelled_at, locale)} · {detailBill.cancelled_by_staff_id || '—'}
                    </div>
                    {detailBill.cancel_reason && (
                      <div className="text-foreground">{detailBill.cancel_reason}</div>
                    )}
                  </div>
                )}

                {Array.isArray(detailBill.override_ship_audit_json) &&
                  detailBill.override_ship_audit_json.length > 0 && (
                    <div
                      className="rounded-lg border border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/40 p-3.5 space-y-2"
                      data-testid="detail-override-audit-list"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-300">
                        <ShieldAlert className="h-4 w-4" />
                        <span>{t('强行放行发货审计记录', 'Force-Ship Override Audit')}</span>
                      </div>
                      <div className="space-y-2">
                        {detailBill.override_ship_audit_json.map((entry, idx) => (
                          <div
                            key={`${entry.action_id}-${idx}`}
                            className="rounded border border-amber-200/80 dark:border-amber-900/60 bg-background p-2.5 space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <Badge variant="outline" className="text-[10px] uppercase">
                                {entry.action}
                              </Badge>
                              <span className="text-[11px] text-muted-foreground tabular-nums">
                                {formatDateTime(entry.at, locale)}
                              </span>
                            </div>
                            <div className="font-medium text-foreground">{entry.reason}</div>
                            <div className="text-[11px] text-muted-foreground font-mono">
                              {entry.staff_id} · {entry.action_id}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                <Separator />

                {/* Quick actions in Sheet */}
                <div className="flex flex-wrap items-center gap-2">
                  {detailBill.status === 'unpaid' && permissions.canAccessCustomOrders && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={issuingBillId === detailBill.id}
                        onClick={() => void handleIssueStandaloneCard(detailBill)}
                      >
                        <CreditCard className="h-3.5 w-3.5" />
                        <span>{t('生成支付卡片', 'Issue Card')}</span>
                      </Button>
                      {onBundleInTab1 && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSelectedBillId(null)
                            onBundleInTab1(detailBill.customer_email, detailBill.customer_id)
                          }}
                        >
                          <Layers className="h-3.5 w-3.5" />
                          <span>{t('去 Tab 1 合并组卡', 'Bundle in Tab 1')}</span>
                        </Button>
                      )}
                    </>
                  )}
                  {detailBill.status === 'unpaid' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-red-600 hover:text-red-700 dark:text-red-400"
                      onClick={() => openCancelDialog(detailBill)}
                    >
                      <Ban className="h-3.5 w-3.5" />
                      <span>{t('作废账单', 'Cancel Bill')}</span>
                    </Button>
                  )}
                  {detailBill.status === 'paid' &&
                    permissions.canRefundShippingBills &&
                    detailBill.paid_total_cents - detailBill.refunded_total_cents > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openRefundDialog(detailBill)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t('独立退款', 'Refund')}</span>
                      </Button>
                    )}
                </div>
              </div>
            ) : null}
          </ScrollArea>
        </SheetContent>
      </Sheet>
    </div>
  )
}
