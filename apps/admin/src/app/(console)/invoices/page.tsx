'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Calendar,
  Check,
  Copy,
  FileDown,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  PAYMENT_BILL_PDF_LIMIT,
  PAYMENT_BILL_STATUSES,
  type PaymentBillListItem,
  type PaymentBillRef,
  type PaymentBillRiskStatus,
  type PaymentBillSource,
  type PaymentBillStatus,
  type PaymentBillsListResponse,
  type PaymentBillsQuery,
} from '@d4u/contracts'
import { adminApi } from '@/lib/api-client'
import { formatMoney } from '@/lib/format'
import {
  billStatusTone,
  encodeBillQueryParam,
  formatShanghaiDateTime,
  parseBillQueryParam,
  toggleBillSelection,
  translateBillGateway,
  translateBillOrigin,
  translateBillSource,
  translateBillStatus,
  translateBillTimeBasis,
  triggerPdfDownload,
  truncateId,
} from '@/lib/payment-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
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
import { StatusDotPill } from '@/components/orders/order-visuals'
import { CreatePaymentBillSheet } from '@/components/payment-bills/create-payment-bill-sheet'
import { PaymentBillDetailSheet } from '@/components/payment-bills/payment-bill-detail-sheet'

const PAGE_SIZE = 50

type DatePreset = NonNullable<PaymentBillsQuery['date_preset']>
type SortOption = NonNullable<PaymentBillsQuery['sort']>

function PaymentBillsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Filter & query state
  const [searchInput, setSearchInput] = React.useState(() => searchParams.get('q') || '')
  const [submittedQ, setSubmittedQ] = React.useState(() => searchParams.get('q') || '')
  const [datePreset, setDatePreset] = React.useState<DatePreset>('all')
  const [paidFrom, setPaidFrom] = React.useState('')
  const [paidTo, setPaidTo] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<'all' | PaymentBillStatus>('all')
  const [sourceFilter, setSourceFilter] = React.useState<'all' | PaymentBillSource>('all')
  const [riskFilter, setRiskFilter] = React.useState<'all' | PaymentBillRiskStatus>('all')
  const [sortBy, setSortBy] = React.useState<SortOption>('paid_desc')
  const [offset, setOffset] = React.useState(0)

  // Data state
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [data, setData] = React.useState<PaymentBillsListResponse | null>(null)

  // Cross-page selection (keyed by bill_key, capped at PAYMENT_BILL_PDF_LIMIT = 20)
  const [selectedMap, setSelectedMap] = React.useState<Map<string, PaymentBillRef>>(() => new Map())
  const [exportingBatch, setExportingBatch] = React.useState(false)

  // Copy feedback
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const [copyingUrlKey, setCopyingUrlKey] = React.useState<string | null>(null)

  // Drawers
  const [createOpen, setCreateOpen] = React.useState(false)
  const [activeBill, setActiveBill] = React.useState<PaymentBillRef | null>(null)
  const [detailOpen, setDetailOpen] = React.useState(false)

  const reqSeqRef = React.useRef(0)
  const listAbortRef = React.useRef<AbortController | null>(null)

  // Sync URL query params (?bill=..., ?action=new, ?q=...)
  const billParam = searchParams.get('bill')
  const actionParam = searchParams.get('action')
  const qParam = searchParams.get('q')

  React.useEffect(() => {
    if (qParam !== null) {
      setSearchInput(qParam)
      setSubmittedQ(qParam)
      setOffset(0)
    }
  }, [qParam])

  React.useEffect(() => {
    const parsed = parseBillQueryParam(billParam)
    if (parsed) {
      setActiveBill(parsed)
      setDetailOpen(true)
    }
  }, [billParam])

  React.useEffect(() => {
    if (actionParam === 'new' && permissions.canCreateManualInvoices) {
      setCreateOpen(true)
    }
  }, [actionParam, permissions.canCreateManualInvoices])

  const buildQuery = React.useCallback((): PaymentBillsQuery => {
    const q: PaymentBillsQuery = {
      sort: sortBy,
      limit: PAGE_SIZE,
      offset,
      date_preset: datePreset,
    }
    if (submittedQ.trim()) q.q = submittedQ.trim()
    if (statusFilter !== 'all') q.status = statusFilter
    if (sourceFilter !== 'all') q.source = sourceFilter
    if (riskFilter !== 'all') q.risk = riskFilter
    if (datePreset === 'custom') {
      if (paidFrom) q.paid_from = paidFrom
      if (paidTo) q.paid_to = paidTo
    }
    return q
  }, [sortBy, offset, datePreset, submittedQ, statusFilter, sourceFilter, riskFilter, paidFrom, paidTo])

  const loadBills = React.useCallback(async () => {
    if (!permissions.canAccessPaymentBills) return
    listAbortRef.current?.abort()
    const controller = new AbortController()
    listAbortRef.current = controller
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await adminApi.listPaymentBills(buildQuery(), controller.signal)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setData(res)
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : t('加载支付账单失败', 'Failed to load payment bills'))
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [permissions.canAccessPaymentBills, buildQuery, t])

  React.useEffect(() => {
    void loadBills()
    return () => {
      listAbortRef.current?.abort()
    }
  }, [loadBills])

  const items = React.useMemo(() => data?.items || [], [data?.items])
  const total = data?.total ?? 0
  const summary = data?.summary ?? null
  const visibleSources = data?.visible_sources || []

  const syncUrlWithoutActionOrBill = React.useCallback(
    (patch: { bill?: string | null; action?: string | null }) => {
      const next = new URLSearchParams(searchParams.toString())
      if (patch.bill === null) next.delete('bill')
      else if (patch.bill) next.set('bill', patch.bill)
      if (patch.action === null) next.delete('action')
      else if (patch.action) next.set('action', patch.action)
      const qs = next.toString()
      router.replace(qs ? `/invoices?${qs}` : '/invoices', { scroll: false })
    },
    [router, searchParams]
  )

  const openBillDetail = React.useCallback(
    (ref: PaymentBillRef) => {
      setActiveBill(ref)
      setDetailOpen(true)
      syncUrlWithoutActionOrBill({ bill: encodeBillQueryParam(ref.source, ref.ref) })
    },
    [syncUrlWithoutActionOrBill]
  )

  const handleDetailOpenChange = (nextOpen: boolean) => {
    setDetailOpen(nextOpen)
    if (!nextOpen) {
      setActiveBill(null)
      if (searchParams.has('bill')) {
        syncUrlWithoutActionOrBill({ bill: null })
      }
    }
  }

  const handleCreateOpenChange = (nextOpen: boolean) => {
    setCreateOpen(nextOpen)
    if (!nextOpen && searchParams.get('action') === 'new') {
      syncUrlWithoutActionOrBill({ action: null })
    }
  }

  const handleToggleRowSelect = (row: PaymentBillListItem) => {
    const { next, limitReached } = toggleBillSelection(selectedMap, row.bill_key, {
      source: row.source,
      ref: row.ref,
    })
    if (limitReached) {
      toast.warning(
        t(
          `单次最多导出 ${PAYMENT_BILL_PDF_LIMIT} 笔账单 PDF`,
          `Up to ${PAYMENT_BILL_PDF_LIMIT} bills per PDF export`
        )
      )
      return
    }
    setSelectedMap(next)
  }

  const allCurrentPageSelected =
    items.length > 0 && items.every(row => selectedMap.has(row.bill_key))

  const handleTogglePageSelectAll = (checked: boolean) => {
    const next = new Map(selectedMap)
    if (!checked) {
      for (const row of items) next.delete(row.bill_key)
      setSelectedMap(next)
      return
    }
    let hitCap = false
    for (const row of items) {
      if (next.has(row.bill_key)) continue
      if (next.size >= PAYMENT_BILL_PDF_LIMIT) {
        hitCap = true
        break
      }
      next.set(row.bill_key, { source: row.source, ref: row.ref })
    }
    setSelectedMap(next)
    if (hitCap) {
      toast.warning(
        t(
          `已达到单次导出上限 (${PAYMENT_BILL_PDF_LIMIT} 笔)`,
          `Selection capped at ${PAYMENT_BILL_PDF_LIMIT} bills`
        )
      )
    }
  }

  const handleBatchExportPdf = async () => {
    if (selectedMap.size === 0 || exportingBatch) return
    const refs = Array.from(selectedMap.values())
    setExportingBatch(true)
    try {
      const blob = await adminApi.exportPaymentBillsPdf(refs)
      triggerPdfDownload(blob, '365d4u-payment-bills.pdf')
      toast.success(
        t(`已导出 ${refs.length} 笔账单 PDF`, `Exported ${refs.length} bill(s) to PDF`)
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('PDF 导出失败', 'PDF export failed'))
    } finally {
      setExportingBatch(false)
    }
  }

  const handleCopyText = async (key: string, value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      toast.success(message)
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1800)
    } catch {
      toast.error(t('复制失败', 'Copy failed'))
    }
  }

  // Strictly fetch authoritative detail.payment_url when copying from a list row (never fabricate URLs!)
  const handleQuickCopyPaymentUrl = async (row: PaymentBillListItem) => {
    if (!row.capabilities.can_copy_payment_url || copyingUrlKey) return
    setCopyingUrlKey(row.bill_key)
    try {
      const detail = await adminApi.getPaymentBillDetail(row.source, row.ref)
      if (!detail.capabilities.can_copy_payment_url || !detail.payment_url) {
        toast.warning(t('当前账单无可用支付链接', 'No payment link available'))
        return
      }
      await handleCopyText(`url-${row.bill_key}`, detail.payment_url, t('支付链接已复制', 'Payment link copied'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('获取支付链接失败', 'Failed to fetch link'))
    } finally {
      setCopyingUrlKey(null)
    }
  }

  const resetFilters = () => {
    setSearchInput('')
    setSubmittedQ('')
    setDatePreset('all')
    setPaidFrom('')
    setPaidTo('')
    setStatusFilter('all')
    setSourceFilter('all')
    setRiskFilter('all')
    setSortBy('paid_desc')
    setOffset(0)
  }

  const hasActiveFilters =
    Boolean(submittedQ.trim()) ||
    datePreset !== 'all' ||
    statusFilter !== 'all' ||
    sourceFilter !== 'all' ||
    riskFilter !== 'all' ||
    sortBy !== 'paid_desc'

  if (!permissions.canAccessPaymentBills) {
    return (
      <div className="max-w-lg mx-auto py-12">
        <Alert variant="warning" data-testid="payment-bills-no-access">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无访问权限', 'Access Restricted')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前账号尚未开通「支付账单」或「订单」访问权限，请联系管理员配置。',
              'Your account does not have Payment Bills or Orders access.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const visibleStart = total === 0 ? 0 : offset + 1
  const visibleEnd = Math.min(total, offset + items.length)
  const hasPrev = offset > 0
  const hasNext = offset + PAGE_SIZE < total

  const medusaToday = summary?.today_by_source?.medusa_invoice ?? { count: 0, gross_cents: 0 }
  const wooToday = summary?.today_by_source?.woo_legacy ?? { count: 0, gross_cents: 0 }

  return (
    <div className="space-y-5" data-testid="payment-bills-page">
      {/* Page Title & Primary Action */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('支付账单', 'Payment Bills')}
          </h1>
          {visibleSources.length === 1 && (
            <Badge variant="muted" className="text-[11px]" data-testid="visible-source-scope-badge">
              {visibleSources[0] === 'medusa_invoice'
                ? t('当前可见范围：新账单', 'Scope: New Bills')
                : t('当前可见范围：老 Woo 实付', 'Scope: Legacy Woo')}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadBills()}
            disabled={loading}
            data-testid="payment-bills-refresh"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
          {permissions.canCreateManualInvoices && (
            <Button
              type="button"
              size="sm"
              className="h-9 bg-primary text-primary-foreground hover:bg-primary/90 px-3.5"
              onClick={() => setCreateOpen(true)}
              data-testid="payment-bills-new-btn"
            >
              <Plus className="h-4 w-4" />
              <span>{t('新建支付账单', 'New Payment Bill')}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Compact Top KPI Strip */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="border-[#E5E2DC] dark:border-border bg-card" data-testid="bills-kpi-today">
          <CardContent className="p-4 sm:p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Calendar className="h-3.5 w-3.5" />
                <span>{t('上海今日实付', 'Paid Today (Shanghai)')}</span>
              </div>
              {summary?.shanghai_date && (
                <Badge variant="muted" className="text-[11px] tabular-nums" data-testid="bills-shanghai-date">
                  {summary.shanghai_date}
                </Badge>
              )}
            </div>

            {loading && !summary ? (
              <Skeleton className="h-9 w-48" />
            ) : summary ? (
              <>
                <div className="flex items-baseline gap-3 flex-wrap tabular-nums">
                  <span
                    className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground"
                    data-testid="bills-today-gross"
                  >
                    {formatMoney(summary.today_paid_gross_cents, 'usd', { compactWhole: true })}
                  </span>
                  <span className="text-sm font-medium text-emerald-700 dark:text-emerald-400" data-testid="bills-today-count">
                    {t(`${summary.today_paid_count} 笔`, `${summary.today_paid_count} bills`)}
                  </span>
                </div>
                <div
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums"
                  data-testid="bills-today-breakdown"
                >
                  <span>
                    {t('新账单', 'New Bills')}{' '}
                    <strong className="font-medium text-foreground">{medusaToday.count}</strong>{' '}
                    {t('笔', '')} · {formatMoney(medusaToday.gross_cents, 'usd', { compactWhole: true })}
                  </span>
                  <span className="text-[#E5E2DC] dark:text-border">|</span>
                  <span>
                    {t('老 Woo', 'Legacy Woo')}{' '}
                    <strong className="font-medium text-foreground">{wooToday.count}</strong>{' '}
                    {t('笔', '')} · {formatMoney(wooToday.gross_cents, 'usd', { compactWhole: true })}
                  </span>
                </div>
              </>
            ) : (
              <div className="text-sm text-muted-foreground">—</div>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] dark:border-border bg-card" data-testid="bills-kpi-filtered">
          <CardContent className="p-4 sm:p-5">
            <div className="text-xs font-medium text-muted-foreground mb-3">
              {t('当前筛选统计', 'Filtered Summary')}
            </div>
            {loading && !summary ? (
              <div className="grid grid-cols-4 gap-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : summary ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('总笔数', 'Total')}</div>
                  <div className="text-lg font-bold text-foreground mt-0.5" data-testid="bills-filtered-count">
                    {summary.filtered_count}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('已付毛额', 'Paid Gross')}</div>
                  <div className="text-lg font-bold text-foreground mt-0.5" data-testid="bills-filtered-paid-gross">
                    {formatMoney(summary.filtered_paid_gross_cents, 'usd', { compactWhole: true })}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('已退款', 'Refunded')}</div>
                  <div
                    className={
                      summary.filtered_refunded_cents > 0
                        ? 'text-lg font-bold text-red-600 dark:text-red-400 mt-0.5'
                        : 'text-lg font-bold text-foreground mt-0.5'
                    }
                    data-testid="bills-filtered-refunded"
                  >
                    {formatMoney(summary.filtered_refunded_cents, 'usd', { compactWhole: true })}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('需复核', 'Review')}</div>
                  <div
                    className={
                      summary.filtered_review_count > 0
                        ? 'text-lg font-bold text-amber-700 dark:text-amber-400 mt-0.5'
                        : 'text-lg font-bold text-foreground mt-0.5'
                    }
                    data-testid="bills-filtered-review"
                  >
                    {summary.filtered_review_count}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">—</div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Main Card: Filter Toolbar + Bulk Bar + Table / Mobile Cards + Pagination */}
      <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-card overflow-hidden">
        {/* Search & Filters */}
        <div className="p-3.5 sm:p-4 border-b border-[#E5E2DC] dark:border-border space-y-3 bg-[#F7F6F3]/40 dark:bg-muted/10">
          <div className="flex flex-wrap items-center gap-2">
            {/* Search form */}
            <form
              onSubmit={e => {
                e.preventDefault()
                setOffset(0)
                setSubmittedQ(searchInput.trim())
              }}
              className="flex items-center gap-1.5 flex-1 min-w-[240px] max-w-md"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                  placeholder={t(
                    '单号 / 邮箱 / 客户 / 标题 / 流水号 / 物流号...',
                    'Bill #, email, customer, title, tx ID...'
                  )}
                  className="pl-8 pr-8 h-9 text-xs bg-background"
                  data-testid="bills-search-input"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('')
                      setSubmittedQ('')
                      setOffset(0)
                    }}
                    className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label={t('清空搜索', 'Clear search')}
                    data-testid="bills-search-clear"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <Button type="submit" variant="outline" size="sm" className="h-9 bg-background" data-testid="bills-search-submit">
                {t('搜索', 'Search')}
              </Button>
            </form>

            {/* Date Quick Toggle */}
            <div className="inline-flex items-center rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-0.5">
              {(
                [
                  { id: 'all', zh: '全部', en: 'All' },
                  { id: 'today_shanghai', zh: '今日实付', en: 'Today' },
                  { id: 'last_7d', zh: '近 7 天', en: '7 Days' },
                  { id: 'custom', zh: '自定义', en: 'Custom' },
                ] as Array<{ id: DatePreset; zh: string; en: string }>
              ).map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setDatePreset(preset.id)
                    setOffset(0)
                  }}
                  data-testid={`bills-date-${preset.id}`}
                  className={
                    datePreset === preset.id
                      ? 'rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground cursor-pointer'
                      : 'rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer'
                  }
                >
                  {locale === 'en' ? preset.en : preset.zh}
                </button>
              ))}
            </div>
          </div>

          {/* Custom Date Inputs */}
          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="bills-custom-date-range">
              <span className="text-muted-foreground">{t('实付日期 (上海)', 'Paid Date (Shanghai)')}:</span>
              <Input
                type="date"
                value={paidFrom}
                onChange={e => {
                  setPaidFrom(e.target.value)
                  setOffset(0)
                }}
                className="w-[148px] h-8 text-xs bg-background tabular-nums"
                data-testid="bills-paid-from"
              />
              <span className="text-muted-foreground">–</span>
              <Input
                type="date"
                value={paidTo}
                onChange={e => {
                  setPaidTo(e.target.value)
                  setOffset(0)
                }}
                className="w-[148px] h-8 text-xs bg-background tabular-nums"
                data-testid="bills-paid-to"
              />
            </div>
          )}

          {/* Dropdown Filters Row */}
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={statusFilter}
              onValueChange={v => {
                setStatusFilter(v as 'all' | PaymentBillStatus)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[138px] h-8 text-xs bg-background" data-testid="bills-filter-status">
                <SelectValue placeholder={t('支付状态', 'Status')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部支付状态', 'All Statuses')}</SelectItem>
                {PAYMENT_BILL_STATUSES.map(st => (
                  <SelectItem key={st} value={st}>
                    {translateBillStatus(st, locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={sourceFilter}
              onValueChange={v => {
                setSourceFilter(v as 'all' | PaymentBillSource)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[136px] h-8 text-xs bg-background" data-testid="bills-filter-source">
                <SelectValue placeholder={t('账单来源', 'Source')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部来源', 'All Sources')}</SelectItem>
                <SelectItem value="medusa_invoice">{translateBillSource('medusa_invoice', locale)}</SelectItem>
                <SelectItem value="woo_legacy">{translateBillSource('woo_legacy', locale)}</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={riskFilter}
              onValueChange={v => {
                setRiskFilter(v as 'all' | PaymentBillRiskStatus)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[126px] h-8 text-xs bg-background" data-testid="bills-filter-risk">
                <SelectValue placeholder={t('风险状态', 'Risk')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部风险', 'All Risk')}</SelectItem>
                <SelectItem value="review">{t('仅需复核', 'Review Only')}</SelectItem>
                <SelectItem value="clear">{t('正常', 'Clear')}</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={sortBy}
              onValueChange={v => {
                setSortBy(v as SortOption)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[146px] h-8 text-xs bg-background" data-testid="bills-sort-select">
                <SelectValue placeholder={t('排序方式', 'Sort')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="paid_desc">{t('实付时间倒序', 'Paid Time ↓')}</SelectItem>
                <SelectItem value="created_desc">{t('创建时间倒序', 'Created Time ↓')}</SelectItem>
                <SelectItem value="amount_desc">{t('金额从高到低', 'Amount ↓')}</SelectItem>
                <SelectItem value="number_desc">{t('单号倒序', 'Number ↓')}</SelectItem>
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-muted-foreground"
                onClick={resetFilters}
                data-testid="bills-reset-filters"
              >
                {t('重置筛选', 'Reset')}
              </Button>
            )}
          </div>
        </div>

        {/* Cross-page Bulk Selection Bar */}
        {selectedMap.size > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted/40 px-4 py-2.5 text-xs"
            data-testid="bills-bulk-bar"
          >
            <div className="flex items-center gap-2 tabular-nums">
              <span className="font-semibold text-foreground" data-testid="bills-selected-count">
                {t(
                  `已选 ${selectedMap.size} / ${PAYMENT_BILL_PDF_LIMIT} 条`,
                  `${selectedMap.size} / ${PAYMENT_BILL_PDF_LIMIT} selected`
                )}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={() => setSelectedMap(new Map())}
                data-testid="bills-clear-selection"
              >
                {t('清空已选', 'Clear')}
              </Button>
            </div>
            <Button
              type="button"
              size="sm"
              className="h-8 bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={exportingBatch}
              onClick={() => void handleBatchExportPdf()}
              data-testid="bills-export-pdf-btn"
            >
              <FileDown className="h-3.5 w-3.5" />
              <span>
                {exportingBatch
                  ? t('导出 PDF 中...', 'Exporting PDF...')
                  : t('导出 PDF', 'Export PDF')}
              </span>
            </Button>
          </div>
        )}

        {/* Error Banner */}
        {error && (
          <div className="p-4">
            <Alert variant="destructive" data-testid="bills-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Failed to Load')}</AlertTitle>
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{error}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="bg-background"
                  onClick={() => void loadBills()}
                >
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        )}

        {/* Table (Desktop) & Card List (Mobile) */}
        {loading && !data ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        ) : !error && items.length === 0 ? (
          <div className="p-12 text-center text-sm text-muted-foreground" data-testid="bills-empty">
            {t('当前筛选条件下无支付账单。', 'No payment bills match the current filters.')}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block">
              <Table data-testid="payment-bills-table">
                <TableHeader>
                  <TableRow className="border-b border-[#E5E2DC] dark:border-border">
                    <TableHead className="w-[36px] pl-3 pr-1">
                      <Checkbox
                        checked={allCurrentPageSelected}
                        onCheckedChange={c => handleTogglePageSelectAll(c === true)}
                        aria-label={t('全选本页', 'Select page')}
                        data-testid="bills-select-page"
                      />
                    </TableHead>
                    <TableHead className="px-2.5">{t('单号 / 标题', 'Bill / Title')}</TableHead>
                    <TableHead className="px-2.5">{t('实付时间 (上海)', 'Paid Time (SH)')}</TableHead>
                    <TableHead className="px-2.5 text-right">{t('金额', 'Amount')}</TableHead>
                    <TableHead className="px-2.5">{t('渠道 / 流水', 'Channel / Tx')}</TableHead>
                    <TableHead className="px-2.5">{t('客户 / 邮箱', 'Customer / Email')}</TableHead>
                    <TableHead className="px-2.5">{t('支付状态', 'Payment')}</TableHead>
                    <TableHead className="px-2.5">{t('风险状态', 'Risk')}</TableHead>
                    <TableHead className="pl-2 pr-3 text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map(row => {
                    const selected = selectedMap.has(row.bill_key)
                    const txId = row.transaction_id || row.paypal_order_id
                    const primaryEmail = row.payer_email || row.recipient_email
                    return (
                      <TableRow
                        key={row.bill_key}
                        onClick={() => openBillDetail({ source: row.source, ref: row.ref })}
                        className="cursor-pointer border-b border-[#E5E2DC]/70 dark:border-border hover:bg-[#F7F6F3]/60 dark:hover:bg-muted/30"
                        data-testid={`bill-row-${row.bill_key}`}
                      >
                        <TableCell
                          className="pl-3 pr-1"
                          onClick={e => e.stopPropagation()}
                        >
                          <Checkbox
                            checked={selected}
                            onCheckedChange={() => handleToggleRowSelect(row)}
                            aria-label={`Select #${row.display_number}`}
                            data-testid={`bill-checkbox-${row.bill_key}`}
                          />
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[200px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-foreground tabular-nums">
                              #{row.display_number}
                            </span>
                            <Badge variant="muted" className="px-1.5 py-0 text-[10px] font-normal shrink-0">
                              {translateBillOrigin(row.origin, locale)}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground truncate mt-0.5">
                            {row.title || '—'}
                          </div>
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          <div className="text-xs font-medium text-foreground tabular-nums">
                            {formatShanghaiDateTime(row.paid_at, locale)}
                          </div>
                          <div className="text-[10px] text-muted-foreground mt-0.5">
                            {translateBillTimeBasis(row.time_basis, locale)}
                          </div>
                        </TableCell>
                        <TableCell className="px-2.5 text-right whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-foreground">
                            {formatMoney(row.gross_cents, row.currency_code)}
                          </div>
                          {row.refunded_cents > 0 && (
                            <div className="text-[11px] font-medium text-red-600 dark:text-red-400">
                              {t('已退', 'Ref')} {formatMoney(row.refunded_cents, row.currency_code)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[140px]">
                          <div className="text-xs text-foreground truncate">
                            {translateBillGateway(row.gateway, locale)}
                          </div>
                          {txId ? (
                            <div
                              className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5"
                              onClick={e => e.stopPropagation()}
                            >
                              <span className="font-mono truncate">{truncateId(txId, 6, 4)}</span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                onClick={() =>
                                  void handleCopyText(
                                    `tx-${row.bill_key}`,
                                    txId,
                                    t('流水号已复制', 'Tx ID copied')
                                  )
                                }
                                aria-label={t('复制流水号', 'Copy transaction ID')}
                              >
                                {copiedKey === `tx-${row.bill_key}` ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          ) : (
                            <div className="text-[11px] text-muted-foreground">—</div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[165px]">
                          <div className="text-xs text-foreground truncate">
                            {primaryEmail || '—'}
                          </div>
                          {row.customer_name && (
                            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {row.customer_name}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          <StatusDotPill
                            tone={billStatusTone(row.payment_status)}
                            label={translateBillStatus(row.payment_status, locale)}
                          />
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          {row.risk_status === 'review' ? (
                            <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('正常', 'Clear')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className="pl-2 pr-3 text-right whitespace-nowrap"
                          onClick={e => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            {row.capabilities.can_copy_payment_url && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0"
                                title={t('复制支付链接', 'Copy payment link')}
                                aria-label={t('复制支付链接', 'Copy payment link')}
                                disabled={copyingUrlKey === row.bill_key}
                                onClick={() => void handleQuickCopyPaymentUrl(row)}
                                data-testid={`bill-copy-link-${row.bill_key}`}
                              >
                                {copiedKey === `url-${row.bill_key}` ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => openBillDetail({ source: row.source, ref: row.ref })}
                              data-testid={`bill-view-${row.bill_key}`}
                            >
                              {t('详情', 'View')}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>

            {/* Mobile Card Layout */}
            <div className="md:hidden divide-y divide-[#E5E2DC] dark:divide-border">
              {items.map(row => {
                const selected = selectedMap.has(row.bill_key)
                const primaryEmail = row.payer_email || row.recipient_email
                return (
                  <div
                    key={row.bill_key}
                    onClick={() => openBillDetail({ source: row.source, ref: row.ref })}
                    className="p-4 space-y-2.5 bg-card cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="pt-0.5" onClick={e => e.stopPropagation()}>
                          <Checkbox
                            checked={selected}
                            onCheckedChange={() => handleToggleRowSelect(row)}
                            aria-label={`Select #${row.display_number}`}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-sm text-foreground tabular-nums">
                              #{row.display_number}
                            </span>
                            <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                              {translateBillOrigin(row.origin, locale)}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground truncate mt-0.5">
                            {row.title || '—'}
                          </div>
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="font-semibold text-sm text-foreground">
                          {formatMoney(row.gross_cents, row.currency_code)}
                        </div>
                        {row.refunded_cents > 0 && (
                          <div className="text-[11px] text-red-600 dark:text-red-400">
                            {t('已退', 'Ref')} {formatMoney(row.refunded_cents, row.currency_code)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        <StatusDotPill
                          tone={billStatusTone(row.payment_status)}
                          label={translateBillStatus(row.payment_status, locale)}
                        />
                        {row.risk_status === 'review' && (
                          <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {formatShanghaiDateTime(row.paid_at, locale)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="truncate">{primaryEmail || row.customer_name || '—'}</span>
                      <span className="shrink-0">{translateBillGateway(row.gateway, locale)}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-col gap-2 border-t border-[#E5E2DC] dark:border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between text-xs text-muted-foreground">
          <div className="tabular-nums" data-testid="bills-pagination-summary">
            {t(
              `显示第 ${visibleStart}–${visibleEnd} 条，共 ${total} 条（每页 ${PAGE_SIZE} 条）`,
              `Showing ${visibleStart}–${visibleEnd} of ${total} (${PAGE_SIZE} / page)`
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasPrev || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              data-testid="bills-prev-page"
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasNext || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              data-testid="bills-next-page"
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </div>

      {/* Create Payment Bill Sheet */}
      <CreatePaymentBillSheet
        open={createOpen}
        onOpenChange={handleCreateOpenChange}
        onCreated={() => {
          setOffset(0)
          void loadBills()
        }}
        onViewCreatedBill={displayId => {
          openBillDetail({ source: 'medusa_invoice', ref: displayId })
        }}
      />

      {/* Payment Bill Detail Sheet */}
      <PaymentBillDetailSheet
        billRef={activeBill}
        open={detailOpen}
        onOpenChange={handleDetailOpenChange}
        onMutated={() => void loadBills()}
      />
    </div>
  )
}

export default function InvoicesPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-48" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      }
    >
      <PaymentBillsContent />
    </React.Suspense>
  )
}
