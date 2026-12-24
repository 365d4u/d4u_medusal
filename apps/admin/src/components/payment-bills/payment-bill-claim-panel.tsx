'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type { PaymentBillDetail } from '@d4u/contracts'
import {
  centsToUsdInputString,
  computeDefaultClaimAmountCents,
  computeOrderUnpaidBalanceCents,
  formatBigIntUsd,
  formatUnifiedOrderError,
  isUnifiedOrderVersionConflict,
  parseCentsBigInt,
  parseUsdInputToCentsString,
  resolveStableClaimIdempotencyKey,
  translateFulfillmentMode,
  translateManualRefundChannel,
  translatePaymentLinkEntryKind,
  unifiedOrdersApi,
  validateAndBuildClaimPayload,
  type ClaimDraftRow,
  type StableClaimIdempotencyState,
  type UnifiedOrderSummary,
} from '@/lib/unified-orders-api'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

interface PaymentBillClaimPanelProps {
  bill: PaymentBillDetail
  disabled?: boolean
  onClaimed: () => void
  onRefreshBill: () => void
}

interface SelectedClaimRow extends ClaimDraftRow {
  order: UnifiedOrderSummary
}

const SEARCH_DEBOUNCE_MS = 260

export function PaymentBillClaimPanel({
  bill,
  disabled = false,
  onClaimed,
  onRefreshBill,
}: PaymentBillClaimPanelProps) {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  const orderLinks = React.useMemo(
    () => (bill.payment_links || []).filter(l => l.target_kind === 'order' && Boolean(l.order_id)),
    [bill.payment_links]
  )
  const claimableCents = React.useMemo(
    () => parseCentsBigInt(bill.claimable_cents) ?? 0n,
    [bill.claimable_cents]
  )

  const canClaim =
    !disabled &&
    customOrderMutationsEnabled &&
    bill.source === 'medusa_invoice' &&
    claimableCents > 0n &&
    permissions.canClaimPaymentLinks &&
    bill.risk_status === 'clear' &&
    (bill.payment_status === 'paid' || bill.payment_status === 'partially_refunded')

  const [formOpen, setFormOpen] = React.useState(false)
  const [searchTerm, setSearchTerm] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [searchResults, setSearchResults] = React.useState<UnifiedOrderSummary[]>([])
  const [selectedRows, setSelectedRows] = React.useState<SelectedClaimRow[]>([])
  const [reason, setReason] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [needsRefresh, setNeedsRefresh] = React.useState(false)

  const idempRef = React.useRef<StableClaimIdempotencyState | null>(null)
  const searchAbortRef = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    setFormOpen(false)
    setSearchTerm('')
    setSearchResults([])
    setSearchError(null)
    setSelectedRows([])
    setReason('')
    setSubmitError(null)
    setNeedsRefresh(false)
    idempRef.current = null
  }, [bill.bill_key])

  React.useEffect(() => {
    if (!formOpen || !canClaim) {
      searchAbortRef.current?.abort()
      return
    }
    const controller = new AbortController()
    searchAbortRef.current?.abort()
    searchAbortRef.current = controller

    const timer = window.setTimeout(async () => {
      setSearching(true)
      setSearchError(null)
      try {
        const res = await unifiedOrdersApi.list(
          {
            q: searchTerm.trim() || undefined,
            limit: 8,
            offset: 0,
          },
          controller.signal
        )
        if (!controller.signal.aborted) {
          setSearchResults(
            (res.orders || []).filter(o => o.status !== 'cancelled' && !o.is_test)
          )
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setSearchResults([])
          setSearchError(formatUnifiedOrderError(err, locale))
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false)
      }
    }, searchTerm.trim() ? SEARCH_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [formOpen, canClaim, searchTerm, locale])

  const selectedIds = React.useMemo(
    () => new Set(selectedRows.map(r => r.order.id)),
    [selectedRows]
  )

  const selectedCustomerNos = React.useMemo(() => {
    const set = new Set<string>()
    for (const row of selectedRows) {
      const no = row.order.customer_no?.trim().toUpperCase()
      if (no) set.add(no)
    }
    return Array.from(set)
  }, [selectedRows])

  const hasMultiCustomerWarning =
    selectedCustomerNos.length > 1 ||
    (Boolean(bill.customer_no) &&
      selectedCustomerNos.some(
        no => no !== bill.customer_no!.trim().toUpperCase()
      ))

  const validation = React.useMemo(
    () =>
      validateAndBuildClaimPayload({
        source: 'medusa_invoice',
        ref: bill.ref,
        claimableCents,
        rows: selectedRows,
        reason,
        locale,
      }),
    [bill.ref, claimableCents, selectedRows, reason, locale]
  )

  const handleAddOrder = (order: UnifiedOrderSummary) => {
    if (selectedIds.has(order.id)) return
    setSubmitError(null)
    setNeedsRefresh(false)
    setSelectedRows(prev => {
      const nextRows = [...prev]
      if (nextRows.length === 0) {
        const defaultCents = computeDefaultClaimAmountCents(claimableCents, order)
        nextRows.push({
          order,
          amountUsd: defaultCents > 0n ? centsToUsdInputString(defaultCents) : '',
        })
      } else {
        const alreadyAllocated = nextRows.reduce((sum, r) => {
          const parsed = parseUsdInputToCentsString(r.amountUsd, { allowEmpty: true, allowZero: true })
          return sum + (parsed.ok && parsed.cents ? parseCentsBigInt(parsed.cents) ?? 0n : 0n)
        }, 0n)
        const remainingClaimable = claimableCents > alreadyAllocated ? claimableCents - alreadyAllocated : 0n
        const suggested = computeDefaultClaimAmountCents(remainingClaimable, order)
        nextRows.push({
          order,
          amountUsd: suggested > 0n ? centsToUsdInputString(suggested) : '',
        })
      }
      return nextRows
    })
  }

  const handleRemoveOrder = (orderId: string) => {
    setSubmitError(null)
    setNeedsRefresh(false)
    setSelectedRows(prev => {
      const remaining = prev.filter(r => r.order.id !== orderId)
      if (remaining.length === 1 && !remaining[0].amountUsd.trim()) {
        const def = computeDefaultClaimAmountCents(claimableCents, remaining[0].order)
        remaining[0] = {
          ...remaining[0],
          amountUsd: def > 0n ? centsToUsdInputString(def) : '',
        }
      }
      return remaining
    })
  }

  const handleAmountChange = (orderId: string, nextValue: string) => {
    setSubmitError(null)
    setNeedsRefresh(false)
    setSelectedRows(prev =>
      prev.map(r => (r.order.id === orderId ? { ...r, amountUsd: nextValue } : r))
    )
  }

  const handleSubmitClaim = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canClaim) return
    if (!validation.ok) {
      setSubmitError(validation.message)
      return
    }

    const stable = resolveStableClaimIdempotencyKey(idempRef.current, validation.payload)
    idempRef.current = stable

    setSubmitting(true)
    setSubmitError(null)
    setNeedsRefresh(false)
    try {
      const res = await unifiedOrdersApi.claimPaymentLinks(validation.payload, stable.key)
      idempRef.current = null
      toast.success(
        t(
          `已认领 ${formatBigIntUsd(res.claimed_cents)} 至 ${validation.payload.items.length} 笔订单`,
          `Allocated ${formatBigIntUsd(res.claimed_cents)} across ${validation.payload.items.length} order(s)`
        )
      )
      setFormOpen(false)
      setSelectedRows([])
      setReason('')
      onClaimed()
    } catch (err) {
      setSubmitError(formatUnifiedOrderError(err, locale))
      setNeedsRefresh(
        isUnifiedOrderVersionConflict(err) ||
          (err instanceof Error && 'code' in err && (err as { code?: string }).code === 'ALLOCATION_CONFLICT') ||
          (err instanceof Error && 'code' in err && (err as { code?: string }).code === 'IDEMPOTENCY_CONFLICT')
      )
    } finally {
      setSubmitting(false)
    }
  }

  // Hide panel completely for woo_legacy or when no payment_links info exists and not claimable
  if (bill.source === 'woo_legacy') return null
  if (orderLinks.length === 0 && claimableCents <= 0n && bill.payment_links === undefined) {
    return null
  }

  return (
    <section
      className="rounded-xl border border-[#E5E2DC] dark:border-border bg-card p-4 space-y-3"
      data-testid="bill-payment-links-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            {t('关联订单', 'Linked Orders')}
          </h3>
          {claimableCents > 0n ? (
            <Badge variant="warning" className="tabular-nums" data-testid="bill-claimable-badge">
              {t('待认领 ', 'Unallocated ')}
              {formatBigIntUsd(claimableCents, { currencyCode: bill.currency_code })}
            </Badge>
          ) : orderLinks.length > 0 ? (
            <Badge variant="success" className="text-[11px]">
              {t('已全额分摊', 'Fully Allocated')}
            </Badge>
          ) : null}
          {!bill.customer_no && claimableCents > 0n && canClaim ? (
            <Badge variant="muted" className="text-[11px]" data-testid="bill-ownerless-claim-badge">
              {t('待归属客户', 'Unassigned Customer')}
            </Badge>
          ) : null}
        </div>

        {canClaim ? (
          <Button
            type="button"
            size="sm"
            variant={formOpen ? 'secondary' : 'default'}
            className={
              formOpen
                ? ''
                : 'bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground'
            }
            onClick={() => {
              setFormOpen(prev => !prev)
              setSubmitError(null)
              setNeedsRefresh(false)
            }}
            data-testid="bill-claim-orders-btn"
          >
            <Link2 className="h-3.5 w-3.5" />
            {formOpen ? t('收起', 'Close') : t('关联订单', 'Link Orders')}
          </Button>
        ) : null}
      </div>

      {/* Existing Order Allocations Table */}
      {orderLinks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/20 py-4 text-center text-xs text-muted-foreground">
          {claimableCents > 0n
            ? t(
                `暂未关联订单 · 待认领 ${formatBigIntUsd(claimableCents, { currencyCode: bill.currency_code })}`,
                `No linked orders · ${formatBigIntUsd(claimableCents, { currencyCode: bill.currency_code })} unallocated`
              )
            : t('暂无关联订单', 'No linked orders')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-[#F7F6F3]/80 dark:bg-muted/30">
                <TableHead className="px-3 h-9">{t('订单编号', 'Order No')}</TableHead>
                <TableHead className="px-3 h-9">{t('类型', 'Type')}</TableHead>
                <TableHead className="px-3 h-9">{t('时间', 'Date')}</TableHead>
                <TableHead className="px-3 h-9 text-right">{t('分摊金额', 'Amount')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orderLinks.map(link => {
                const delta = parseCentsBigInt(link.delta_cents) ?? 0n
                const isNeg = delta < 0n
                const absText = formatBigIntUsd(isNeg ? -delta : delta, {
                  currencyCode: link.currency_code,
                  minorDigits: 2,
                })
                return (
                  <TableRow key={link.id} data-testid={`bill-payment-link-${link.id}`}>
                    <TableCell className="px-3 py-2 whitespace-nowrap">
                      <Link
                        href={`/unified-orders?openId=${encodeURIComponent(link.order_id!)}`}
                        data-testid={`bill-link-order-${link.order_no || link.order_id}`}
                        className="inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums text-foreground hover:underline underline-offset-2"
                      >
                        {link.order_no || link.order_id}
                        <ExternalLink className="h-3 w-3 text-muted-foreground" />
                      </Link>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge
                          variant={link.entry_kind === 'refund' ? 'destructive' : 'muted'}
                          className="text-[10px] px-1.5 py-0"
                        >
                          {link.manual_refund
                            ? t('人工退款', 'Manual Refund')
                            : translatePaymentLinkEntryKind(link.entry_kind, locale)}
                        </Badge>
                        {link.manual_refund?.refund_channel && (
                          <span className="text-[10px] text-muted-foreground">
                            {translateManualRefundChannel(link.manual_refund.refund_channel, locale)}
                          </span>
                        )}
                      </div>
                      {link.manual_refund?.reason && (
                        <div className="mt-0.5 text-[11px] text-muted-foreground truncate max-w-[180px]" title={link.manual_refund.reason}>
                          {link.manual_refund.reason}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                      {formatDateTime(link.occurred_at, locale)}
                    </TableCell>
                    <TableCell
                      className={`px-3 py-2 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                        isNeg
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {isNeg ? `-${absText}` : `+${absText}`}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Minimalist Inline Claim Form */}
      {formOpen && canClaim ? (
        <form
          onSubmit={handleSubmitClaim}
          className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted/40 p-3.5 space-y-3"
          data-testid="bill-claim-form"
        >
          {/* Same-Customer Allocation Hint */}
          <div className="rounded-md border border-[#E5E2DC] bg-background px-2.5 py-2 text-[11px] text-muted-foreground dark:border-border">
            {t(
              '支持按 CD 单号或客户号直接搜索并拆分分配到 1 笔或多笔订单；同一笔账单关联的目标订单需属于同一客户，且分配金额合计不可超过可认领余额。',
              'Search by CD order # or customer # to allocate across one or more orders. All target orders on this bill must belong to the same customer, and total allocation cannot exceed the unallocated balance.'
            )}
          </div>

          {hasMultiCustomerWarning ? (
            <Alert variant="warning" data-testid="bill-claim-customer-mismatch-warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                {t(
                  '提醒：所选订单包含不同客户编号，提交时系统将校验是否归属同一客户，不同客户将无法共用同一笔账单。',
                  'Notice: Selected orders show different customer numbers. Orders on the same bill must belong to the same customer.'
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Search & Pick Orders */}
          <div className="space-y-1.5">
            <Label htmlFor="bill-claim-order-search" className="text-xs">
              {t('选择订单（支持 1 笔或多笔拆分）', 'Select Order(s)')}
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="bill-claim-order-search"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder={t('搜索 CD 单号 / 客户号 / 邮箱', 'Search CD order no / customer no / email')}
                className="h-8 bg-background pl-8 text-xs"
                data-testid="bill-claim-search-input"
              />
            </div>

            {searchError ? (
              <div className="text-xs text-red-600">{searchError}</div>
            ) : (
              <div className="max-h-36 overflow-y-auto rounded-md border border-[#E5E2DC] dark:border-border bg-background divide-y divide-border">
                {searching ? (
                  <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('检索订单中...', 'Searching...')}
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    {t('未找到可选订单', 'No orders found')}
                  </div>
                ) : (
                  searchResults.map(order => {
                    const alreadySelected = selectedIds.has(order.id)
                    const unpaid = computeOrderUnpaidBalanceCents(order)
                    return (
                      <button
                        key={order.id}
                        type="button"
                        disabled={alreadySelected}
                        onClick={() => handleAddOrder(order)}
                        data-testid={`bill-claim-pick-${order.order_no}`}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[#F7F6F3] dark:hover:bg-muted/50 disabled:opacity-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold tabular-nums text-foreground">
                            {order.order_no}
                          </span>
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                            {translateFulfillmentMode(order.fulfillment_mode, locale)}
                          </Badge>
                          {order.customer_no && (
                            <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                              {order.customer_no}
                            </span>
                          )}
                          <span className="truncate text-muted-foreground">{order.title}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 tabular-nums">
                          <span className="text-[11px] text-muted-foreground">
                            {unpaid !== null
                              ? t(`未付 ${formatBigIntUsd(unpaid)}`, `Due ${formatBigIntUsd(unpaid)}`)
                              : t('未定价', 'Unpriced')}
                          </span>
                          {alreadySelected ? (
                            <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                              {t('已选', 'Added')}
                            </span>
                          ) : (
                            <Plus className="h-3.5 w-3.5 text-foreground" />
                          )}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            )}
          </div>

          {/* Selected Orders & Split Amounts */}
          {selectedRows.length > 0 ? (
            <div className="space-y-2" data-testid="bill-claim-selected-rows">
              {selectedRows.map(row => {
                const unpaid = computeOrderUnpaidBalanceCents(row.order)
                return (
                  <div
                    key={row.order.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E5E2DC] dark:border-border bg-background px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {row.order.order_no}
                        </span>
                        {row.order.customer_no && (
                          <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                            {row.order.customer_no}
                          </span>
                        )}
                        <span className="truncate text-muted-foreground">{row.order.title}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground tabular-nums">
                        {unpaid !== null
                          ? t(`未付余额 ${formatBigIntUsd(unpaid)}`, `Unpaid ${formatBigIntUsd(unpaid)}`)
                          : t('未定价', 'Unpriced')}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="relative w-28">
                        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                          $
                        </span>
                        <Input
                          inputMode="decimal"
                          value={row.amountUsd}
                          onChange={e => handleAmountChange(row.order.id, e.target.value)}
                          placeholder="0.00"
                          className="h-7 pl-5 text-xs tabular-nums"
                          data-testid={`bill-claim-amount-${row.order.order_no}`}
                        />
                      </div>
                      <button
                        type="button"
                        aria-label={t('移除', 'Remove')}
                        onClick={() => handleRemoveOrder(row.order.id)}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )
              })}

              <div className="flex items-center justify-between text-xs tabular-nums px-0.5">
                <span className="text-muted-foreground">{t('本次分摊合计', 'Total Allocation')}</span>
                <span
                  className={
                    validation.totalClaimCents > claimableCents
                      ? 'font-semibold text-red-600 dark:text-red-400'
                      : 'font-semibold text-foreground'
                  }
                  data-testid="bill-claim-total-summary"
                >
                  {formatBigIntUsd(validation.totalClaimCents)} / {formatBigIntUsd(claimableCents)}
                </span>
              </div>
            </div>
          ) : null}

          {/* Optional Note */}
          <div className="space-y-1">
            <Label htmlFor="bill-claim-reason" className="text-xs">
              {t('备注（选填）', 'Note (Optional)')}
            </Label>
            <Input
              id="bill-claim-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              maxLength={256}
              placeholder={t('例如：合并收款拆分入账', 'Optional note')}
              className="h-8 bg-background text-xs"
              data-testid="bill-claim-reason-input"
            />
          </div>

          {submitError ? (
            <Alert variant="destructive" data-testid="bill-claim-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs">{t('认领失败', 'Allocation Failed')}</AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{submitError}</span>
                {needsRefresh ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 bg-background text-xs"
                    onClick={() => {
                      onRefreshBill()
                      setSelectedRows([])
                      setSubmitError(null)
                      setNeedsRefresh(false)
                    }}
                    data-testid="bill-claim-refresh-btn"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('刷新账单', 'Refresh')}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => setFormOpen(false)}
              className="h-8 bg-background text-xs"
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || !validation.ok}
              className="h-8 bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 text-xs dark:bg-primary dark:text-primary-foreground"
              data-testid="bill-claim-submit-btn"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {t('确认认领', 'Confirm Allocation')}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
