'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Gem,
  Link2,
  MessageSquareText,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
} from 'lucide-react'
import type {
  AdminOrderProgressCreateResponse,
  AdminOrderProgressListResponse,
  AdminOrderProgressSearchResponse,
  OrderProgressFocusStage,
  ProgressMilestoneLabel,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import { formatBigIntUsd, formatPaidRatioPercent } from '@/lib/unified-orders-api'
import { formatMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  buildEnglishSmsTemplate,
  buildProgressLinkCreatePayload,
  FOCUS_STAGE_OPTIONS,
  inferDefaultFocusStage,
  isSafePreviewThumbnailUrl,
  MILESTONE_LABEL_OPTIONS,
  PROGRESS_LINK_DEFAULT_TTL_DAYS,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  STAGE_LABELS_BILINGUAL,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
  type ProgressLinkOrderDraft,
} from '@/lib/progress-links-helpers'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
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

type SearchedCustomer = AdminOrderProgressSearchResponse['customers'][number]
type IssuedLinkRow = AdminOrderProgressListResponse['links'][number]

const HISTORY_PAGE_SIZE = 20

interface GeneratedLinkResult {
  response: AdminOrderProgressCreateResponse
  itemCount: number
  totalAmountCents: number
  orderNumbers: string[]
}

function formatDateTimeDisplay(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(new Date(ts))
}

function customerKey(customer: SearchedCustomer, index: number): string {
  return (
    customer.customer_id ||
    customer.customer_no ||
    customer.crm_id ||
    customer.customer_email ||
    `cust_${index}`
  )
}

export default function ProgressLinksPage() {
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Section 1: Customer search & link creation state
  const [searchQuery, setSearchQuery] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [hasSearched, setHasSearched] = React.useState(false)
  const [customers, setCustomers] = React.useState<SearchedCustomer[]>([])
  const [selectedCustomerIdx, setSelectedCustomerIdx] = React.useState<number>(0)
  const [draftByOrderId, setDraftByOrderId] = React.useState<
    Record<string, ProgressLinkOrderDraft>
  >({})
  const [ttlDaysInput, setTtlDaysInput] = React.useState(
    String(PROGRESS_LINK_DEFAULT_TTL_DAYS)
  )
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const [generated, setGenerated] = React.useState<GeneratedLinkResult | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  // Section 2: Issued links history state
  const [historyLoading, setHistoryLoading] = React.useState(true)
  const [historyError, setHistoryError] = React.useState<string | null>(null)
  const [links, setLinks] = React.useState<IssuedLinkRow[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [offset, setOffset] = React.useState(0)

  // Revoke confirmation dialog state
  const [revokeTarget, setRevokeTarget] = React.useState<IssuedLinkRow | null>(null)
  const [revoking, setRevoking] = React.useState(false)
  const [revokeError, setRevokeError] = React.useState<string | null>(null)

  const selectedCustomer = customers[selectedCustomerIdx] ?? null

  const copyText = React.useCallback(
    async (text: string, key: string, successMessage: string) => {
      try {
        await navigator.clipboard.writeText(text)
        setCopiedKey(key)
        toast.success(successMessage)
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev))
        }, 2000)
      } catch {
        toast.error(t('复制失败，请手动选中复制', 'Failed to copy. Please copy manually.'))
      }
    },
    [t]
  )

  const loadHistory = React.useCallback(
    async (nextOffset: number, signal?: AbortSignal) => {
      if (!permissions.canAccessCustomOrders) return
      setHistoryLoading(true)
      setHistoryError(null)
      try {
        const res = await adminApi.listOrderProgressLinks(
          { limit: HISTORY_PAGE_SIZE, offset: nextOffset },
          signal
        )
        if (!signal?.aborted) {
          setLinks(res.links || [])
          setTotalCount(typeof res.count === 'number' ? res.count : 0)
        }
      } catch (err) {
        if (!signal?.aborted) {
          setHistoryError(
            err instanceof Error
              ? err.message
              : t('加载已发记录失败', 'Failed to load issued progress links.')
          )
        }
      } finally {
        if (!signal?.aborted) setHistoryLoading(false)
      }
    },
    [permissions.canAccessCustomOrders, t]
  )

  React.useEffect(() => {
    if (!permissions.canAccessCustomOrders) return
    const controller = new AbortController()
    void loadHistory(offset, controller.signal)
    return () => controller.abort()
  }, [offset, loadHistory, permissions.canAccessCustomOrders])

  const handleSearchCustomers = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmed = searchQuery.trim()
    if (!trimmed) {
      setSearchError(
        t(
          '请输入客户邮箱、CRM ID、CUS 编号或订单号',
          'Enter an email, CRM ID, CUS ID, or order number.'
        )
      )
      return
    }
    setSearching(true)
    setSearchError(null)
    setCreateError(null)
    setHasSearched(true)
    try {
      const res = await adminApi.searchOrderProgressCustomers(trimmed)
      const found = res.customers || []
      setCustomers(found)
      setSelectedCustomerIdx(0)
      setDraftByOrderId({})
      setGenerated(null)
    } catch (err) {
      setCustomers([])
      setDraftByOrderId({})
      setSearchError(
        err instanceof Error
          ? err.message
          : t('客户检索失败，请稍后重试', 'Customer search failed.')
      )
    } finally {
      setSearching(false)
    }
  }

  const handleSelectCustomer = (index: number) => {
    setSelectedCustomerIdx(index)
    setDraftByOrderId({})
    setCreateError(null)
    setGenerated(null)
  }

  const toggleOrderSelection = (order: SearchedCustomer['orders'][number]) => {
    setCreateError(null)
    setDraftByOrderId((prev) => {
      if (prev[order.order_id]) {
        const next = { ...prev }
        delete next[order.order_id]
        return next
      }
      if (Object.keys(prev).length >= PROGRESS_LINK_MAX_ITEMS) {
        toast.error(
          t(
            `单条短链最多勾选 ${PROGRESS_LINK_MAX_ITEMS} 件产品`,
            `Select at most ${PROGRESS_LINK_MAX_ITEMS} pieces per link.`
          )
        )
        return prev
      }
      return {
        ...prev,
        [order.order_id]: {
          order_id: order.order_id,
          order_no: order.order_no,
          focus_stage: inferDefaultFocusStage(order.media_counts),
          milestone_label: null,
          amount_input: '0',
        },
      }
    })
  }

  const updateOrderDraft = (
    orderId: string,
    patch: Partial<ProgressLinkOrderDraft>
  ) => {
    setCreateError(null)
    setDraftByOrderId((prev) => {
      const existing = prev[orderId]
      if (!existing) return prev
      return {
        ...prev,
        [orderId]: { ...existing, ...patch },
      }
    })
  }

  const orderedDrafts = React.useMemo(() => {
    if (!selectedCustomer) return []
    const out: ProgressLinkOrderDraft[] = []
    for (const order of selectedCustomer.orders) {
      const draft = draftByOrderId[order.order_id]
      if (draft) out.push(draft)
    }
    return out
  }, [selectedCustomer, draftByOrderId])

  const draftSummary = React.useMemo(
    () => summarizeProgressDraft(orderedDrafts, selectedCustomer?.can_collect ?? false),
    [orderedDrafts, selectedCustomer?.can_collect]
  )

  const handleGenerateLink = async () => {
    if (!selectedCustomer) return
    setCreateError(null)

    const built = buildProgressLinkCreatePayload({
      drafts: orderedDrafts,
      ttlDaysInput,
      canCollect: selectedCustomer.can_collect,
    })

    if (!built.ok) {
      setCreateError(t(built.errorZh, built.errorEn))
      return
    }

    setCreating(true)
    try {
      const response = await adminApi.createOrderProgressLink(built.payload)
      setGenerated({
        response,
        itemCount: orderedDrafts.length,
        totalAmountCents: built.totalAmountCents,
        orderNumbers: orderedDrafts.map((d) => d.order_no).filter(Boolean),
      })
      toast.success(
        t('通知短链已生成', 'Progress notification link created.')
      )
      setOffset(0)
      void loadHistory(0)
    } catch (err) {
      setCreateError(
        err instanceof Error
          ? err.message
          : t('生成通知短链失败', 'Failed to create progress link.')
      )
    } finally {
      setCreating(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return
    setRevoking(true)
    setRevokeError(null)
    try {
      await adminApi.revokeOrderProgressLink(revokeTarget.link_id)
      toast.success(t('该通知短链已吊销', 'Progress link revoked.'))
      setRevokeTarget(null)
      void loadHistory(offset)
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'SHORTLINK_REVOKE_FAILED') {
        setRevokeError(
          t(
            '长链已失效，但短链服务回收暂未成功。可立即点击重试以完成短链回收。',
            'The progress link is revoked, but short link revocation failed. Click retry to finish.'
          )
        )
        void loadHistory(offset)
      } else {
        setRevokeError(
          err instanceof Error
            ? err.message
            : t('吊销失败，请重试', 'Failed to revoke link.')
        )
      }
    } finally {
      setRevoking(false)
    }
  }

  if (!permissions.canAccessCustomOrders) {
    return (
      <div className="mx-auto max-w-xl py-10" data-testid="progress-links-forbidden">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              {t('无权访问进度通知短链', 'Access Restricted')}
            </CardTitle>
            <CardDescription>
              {t(
                '当前账号缺少定制订单（custom-orders）权限，请联系超级管理员开通。',
                'Your account requires custom-orders access to issue or manage progress notification links.'
              )}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    )
  }

  const generatedShareUrl = generated
    ? resolvePreferredShareUrl(generated.response)
    : ''
  const generatedSmsText = generated
    ? buildEnglishSmsTemplate({
        url: generatedShareUrl,
        itemCount: generated.itemCount,
        totalAmountCents: generated.totalAmountCents,
        orderNumbers: generated.orderNumbers,
      })
    : ''

  const currentPage = Math.floor(offset / HISTORY_PAGE_SIZE) + 1
  const totalPages = Math.max(1, Math.ceil(totalCount / HISTORY_PAGE_SIZE))

  return (
    <div className="mx-auto max-w-6xl space-y-6" data-testid="progress-links-page">
      {/* Page Header */}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t('进度通知与收款短链', 'Progress & Payment Links')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              '检索同一客户的定制产品，生成匿名进度预览与阶段确认/收款短链，客户点击后可直接查看图集并完成同意或付款。',
              'Look up a customer to issue a multi-piece progress & milestone payment link.'
            )}
          </p>
        </div>
      </div>

      {/* Section 1: CS Link Builder */}
      <Card data-testid="progress-links-builder">
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Send className="h-4 w-4" />
            {t('发起进度通知短链', 'Issue Progress Notification Link')}
          </CardTitle>
          <CardDescription>
            {t(
              '支持通过邮箱、CRM ID、CUS 编号或订单号精确检索客户及其全部制作中订单。',
              'Search by customer email, CRM ID, CUS ID, or order number.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Customer Search Form */}
          <form
            onSubmit={handleSearchCustomers}
            className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(
                  '输入邮箱 / CRM ID / CUS 编号 / 订单号（如 CD26DEC0001）...',
                  'Email, CRM ID, CUS ID, or Order No. (e.g. CD26DEC0001)...'
                )}
                className="pl-9"
                data-testid="progress-customer-search-input"
              />
            </div>
            <Button
              type="submit"
              disabled={searching}
              data-testid="progress-customer-search-btn"
              className="sm:w-auto"
            >
              {searching ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  {t('检索中...', 'Searching...')}
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" />
                  {t('检索客户订单', 'Search Customer')}
                </>
              )}
            </Button>
          </form>

          {searchError ? (
            <Alert variant="destructive" data-testid="progress-search-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('检索失败', 'Search Error')}</AlertTitle>
              <AlertDescription>{searchError}</AlertDescription>
            </Alert>
          ) : null}

          {hasSearched && !searching && !searchError && customers.length === 0 ? (
            <div
              data-testid="progress-search-empty"
              className="rounded-lg border border-dashed border-border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground"
            >
              {t(
                '未匹配到符合条件的客户或制作订单，请核对邮箱、CRM ID、CUS 编号或订单号是否完整。',
                'No matching customer or custom orders found. Check the exact email, CRM ID, CUS ID, or order number.'
              )}
            </div>
          ) : null}

          {/* Multiple matched customers selector */}
          {customers.length > 1 ? (
            <div className="space-y-2">
              <Label className="text-xs font-medium text-muted-foreground">
                {t(
                  `匹配到 ${customers.length} 位客户，请选择一位发起（单条短链仅支持同一客户）：`,
                  `${customers.length} customers matched. Choose one customer:`
                )}
              </Label>
              <div className="flex flex-wrap gap-2">
                {customers.map((cust, idx) => {
                  const active = idx === selectedCustomerIdx
                  return (
                    <button
                      key={customerKey(cust, idx)}
                      type="button"
                      onClick={() => handleSelectCustomer(idx)}
                      className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        active
                          ? 'border-foreground bg-foreground text-background'
                          : 'border-border bg-background text-foreground hover:bg-muted'
                      }`}
                    >
                      <div className="font-semibold">
                        {cust.customer_email || cust.customer_no || cust.crm_id || `#${idx + 1}`}
                      </div>
                      <div className="mt-0.5 opacity-80 tabular-nums">
                        {cust.orders.length} {t('件产品', 'pieces')}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          {/* Selected Customer Summary + Orders List */}
          {selectedCustomer ? (
            <div className="space-y-4">
              {/* Customer summary header */}
              <div
                data-testid="progress-selected-customer"
                className="rounded-xl border border-border bg-muted/30 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold text-foreground">
                      {selectedCustomer.customer_email || t('未绑定收款邮箱', 'No Billing Email')}
                    </span>
                    {selectedCustomer.customer_no ? (
                      <Badge variant="outline" className="font-mono text-[11px]">
                        CUS: {selectedCustomer.customer_no}
                      </Badge>
                    ) : null}
                    {selectedCustomer.crm_id ? (
                      <Badge variant="outline" className="font-mono text-[11px]">
                        CRM: {selectedCustomer.crm_id}
                      </Badge>
                    ) : null}
                  </div>
                  {selectedCustomer.can_collect ? (
                    <Badge variant="success" data-testid="progress-can-collect-badge">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {t('支持收款与确认', 'Collection Ready')}
                    </Badge>
                  ) : (
                    <Badge variant="warning" data-testid="progress-cannot-collect-badge">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t('仅支持 $0 纯确认', '$0 Confirmation Only')}
                    </Badge>
                  )}
                </div>

                {!selectedCustomer.can_collect ? (
                  <Alert
                    variant="default"
                    className="border-amber-300 bg-amber-50 text-amber-900"
                    data-testid="progress-no-billing-email-notice"
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-700" />
                    <AlertTitle>
                      {t('该客户暂无可用收款邮箱', 'No Verified Billing Email')}
                    </AlertTitle>
                    <AlertDescription>
                      {t(
                        '目前仅可向该客户发送 $0 纯进度确认通知（应付金额已自动锁定为 $0）。如需收款，请先为客户绑定有效收款邮箱。',
                        'Only $0 design confirmation notices can be sent. Link a verified billing email before requesting payment.'
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>

              {/* Orders selection list */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    {t(
                      `客户名下制作订单（共 ${selectedCustomer.orders.length} 件，勾选 1–${PROGRESS_LINK_MAX_ITEMS} 件）`,
                      `Customer Orders (${selectedCustomer.orders.length} total, select 1–${PROGRESS_LINK_MAX_ITEMS})`
                    )}
                  </h3>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const next: Record<string, ProgressLinkOrderDraft> = {}
                        for (const order of selectedCustomer.orders.slice(
                          0,
                          PROGRESS_LINK_MAX_ITEMS
                        )) {
                          next[order.order_id] = draftByOrderId[order.order_id] ?? {
                            order_id: order.order_id,
                            order_no: order.order_no,
                            focus_stage: inferDefaultFocusStage(order.media_counts),
                            milestone_label: null,
                            amount_input: '0',
                          }
                        }
                        setDraftByOrderId(next)
                      }}
                    >
                      {t('全选（最多20件）', 'Select All (max 20)')}
                    </Button>
                    {orderedDrafts.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDraftByOrderId({})}
                      >
                        {t('清空勾选', 'Clear')}
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-3">
                  {selectedCustomer.orders.map((order) => {
                    const draft = draftByOrderId[order.order_id]
                    const checked = Boolean(draft)
                    const thumbUrl = isSafePreviewThumbnailUrl(order.thumbnail_url)
                    const stageMeta = order.current_stage
                      ? STAGE_LABELS_BILINGUAL[order.current_stage]
                      : null

                    return (
                      <div
                        key={order.order_id}
                        data-testid={`progress-order-row-${order.order_id}`}
                        className={`rounded-xl border p-3.5 transition-colors ${
                          checked
                            ? 'border-foreground bg-background'
                            : 'border-border bg-background hover:bg-muted/20'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <Checkbox
                            id={`select-${order.order_id}`}
                            checked={checked}
                            onCheckedChange={() => toggleOrderSelection(order)}
                            className="mt-1"
                            data-testid={`progress-order-check-${order.order_id}`}
                          />

                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt=""
                              width={52}
                              height={52}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-[52px] w-[52px] shrink-0 rounded-lg border border-border object-cover bg-muted"
                            />
                          ) : (
                            <div className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                              <Gem className="h-5 w-5" />
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label
                                htmlFor={`select-${order.order_id}`}
                                className="flex flex-wrap items-center gap-2 cursor-pointer"
                              >
                                <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                                  {order.order_no}
                                </span>
                                <span className="text-sm text-muted-foreground">
                                  {order.product_title}
                                </span>
                              </label>
                              {stageMeta ? (
                                <Badge variant="secondary">
                                  {t(stageMeta.zh, stageMeta.en)}
                                </Badge>
                              ) : (
                                <Badge variant="muted">{t('待排产', 'Pending Stage')}</Badge>
                              )}
                            </div>

                            {order.legacy_order_no && order.legacy_order_no !== order.order_no ? (
                              <p className="text-xs text-muted-foreground">
                                {t('原订单号', 'Previous order number')} {order.legacy_order_no}
                              </p>
                            ) : null}
                            {order.thresholds ? (
                              <p className="text-xs tabular-nums text-muted-foreground">
                                {t('商品总价', 'Product price')} {formatBigIntUsd(order.thresholds.product_total_cents)}
                                {' · '}{t('累计实付', 'Paid')} {formatBigIntUsd(order.thresholds.total_paid_cents)}
                                {' ('}{formatPaidRatioPercent(order.paid_ratio_bps)}{')'}
                                {' · '}{t('待付', 'Balance due')} {formatBigIntUsd(order.thresholds.stages[3].shortfall_cents)}
                              </p>
                            ) : null}

                            {/* 4 stage media count pills */}
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                              {(
                                [
                                  ['sketch', t('平面', '2D')],
                                  ['cad', t('3D', '3D')],
                                  ['wax', t('蜡模', 'Wax')],
                                  ['casting', t('银模', 'Casting')],
                                ] as const
                              ).map(([kind, label]) => {
                                const count = order.media_counts[kind] ?? 0
                                return (
                                  <span
                                    key={kind}
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 ${
                                      count > 0
                                        ? 'border-zinc-900/20 bg-zinc-900 text-white font-medium'
                                        : 'border-border bg-muted/50 text-muted-foreground'
                                    }`}
                                  >
                                    {label}: {count}
                                  </span>
                                )
                              })}
                            </div>

                            {/* Per-order milestone settings when checked */}
                            {checked && draft ? (
                              <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/30 p-3 md:grid-cols-3">
                                <div className="space-y-1">
                                  <Label className="text-xs">
                                    {t('置顶展示阶段', 'Highlight Stage')}
                                  </Label>
                                  <Select
                                    value={draft.focus_stage ?? 'none'}
                                    onValueChange={(val) =>
                                      updateOrderDraft(order.order_id, {
                                        focus_stage:
                                          val === 'none'
                                            ? null
                                            : (val as OrderProgressFocusStage),
                                      })
                                    }
                                  >
                                    <SelectTrigger
                                      data-testid={`progress-focus-${order.order_id}`}
                                      className="h-9 bg-background"
                                    >
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {FOCUS_STAGE_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value}>
                                          {t(`${opt.labelZh} (${opt.labelEn})`, opt.labelEn)}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>

                                <div className="space-y-1">
                                  <Label className="text-xs">
                                    {t('阶段款名称（客户可见）', 'Milestone Label')}
                                  </Label>
                                  <Select
                                    value={draft.milestone_label ?? '__none__'}
                                    onValueChange={(val) =>
                                      updateOrderDraft(order.order_id, {
                                        milestone_label:
                                          val === '__none__'
                                            ? null
                                            : (val as ProgressMilestoneLabel),
                                      })
                                    }
                                  >
                                    <SelectTrigger
                                      data-testid={`progress-milestone-${order.order_id}`}
                                      className="h-9 bg-background"
                                    >
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="__none__">
                                        {t('不指定（仅确认设计）', 'None (Design Confirmation)')}
                                      </SelectItem>
                                      {MILESTONE_LABEL_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value}>
                                          {t(`${opt.value} · ${opt.labelZh}`, opt.value)}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>

                                <div className="space-y-1">
                                  <Label className="text-xs">
                                    {t('下一笔应付金额 (USD，可填 0)', 'Next Amount Due (USD)')}
                                  </Label>
                                  <div className="relative">
                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                      $
                                    </span>
                                    <Input
                                      type="text"
                                      inputMode="decimal"
                                      value={selectedCustomer.can_collect ? draft.amount_input : '0'}
                                      disabled={!selectedCustomer.can_collect}
                                      onChange={(e) =>
                                        updateOrderDraft(order.order_id, {
                                          amount_input: e.target.value,
                                        })
                                      }
                                      placeholder="0.00"
                                      className="h-9 bg-background pl-7 tabular-nums"
                                      data-testid={`progress-amount-${order.order_id}`}
                                    />
                                  </div>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Bottom Summary & Submit Bar */}
              <div className="flex flex-col gap-4 rounded-xl border border-border bg-muted/30 p-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="flex flex-wrap items-end gap-5">
                  <div>
                    <p className="text-xs text-muted-foreground">{t('已选件数', 'Selected')}</p>
                    <p
                      data-testid="progress-draft-selected-count"
                      className="text-lg font-semibold text-foreground tabular-nums"
                    >
                      {draftSummary.selectedCount} / {PROGRESS_LINK_MAX_ITEMS}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t('本批应付总额 (USD)', 'Total Due (USD)')}
                    </p>
                    <p
                      data-testid="progress-draft-total-amount"
                      className="text-lg font-semibold text-foreground tabular-nums"
                    >
                      {draftSummary.hasInvalidAmount
                        ? t('金额有误', 'Invalid')
                        : formatMoney(draftSummary.totalAmountCents, 'usd')}
                    </p>
                  </div>
                  <div className="w-28 space-y-1">
                    <Label htmlFor="progress-ttl-days" className="text-xs">
                      {t('有效期（天）', 'Valid (Days)')}
                    </Label>
                    <Input
                      id="progress-ttl-days"
                      type="number"
                      min={1}
                      max={365}
                      value={ttlDaysInput}
                      onChange={(e) => setTtlDaysInput(e.target.value)}
                      className="h-9 bg-background tabular-nums"
                      data-testid="progress-ttl-input"
                    />
                  </div>
                </div>

                <Button
                  type="button"
                  disabled={
                    creating ||
                    draftSummary.selectedCount === 0 ||
                    draftSummary.hasInvalidAmount
                  }
                  onClick={() => void handleGenerateLink()}
                  data-testid="progress-generate-btn"
                  className="sm:min-w-[160px]"
                >
                  {creating ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      {t('生成中...', 'Generating...')}
                    </>
                  ) : (
                    <>
                      <Link2 className="h-4 w-4" />
                      {t('生成通知短链', 'Generate Progress Link')}
                    </>
                  )}
                </Button>
              </div>

              {createError ? (
                <Alert variant="destructive" data-testid="progress-create-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('无法生成短链', 'Unable to Create Link')}</AlertTitle>
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              ) : null}

              {/* Generated Link Result Panel */}
              {generated ? (
                <div
                  data-testid="progress-generated-result"
                  className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 space-y-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                      {t('通知短链已就绪', 'Progress Link Ready')}
                    </div>
                    <span className="text-xs text-emerald-800 tabular-nums">
                      {t('有效期至', 'Expires')}: {formatDateTimeDisplay(generated.response.expires_at)}
                    </span>
                  </div>

                  <div className="space-y-2 rounded-lg border border-emerald-200 bg-white p-3">
                    <div>
                      <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        {generated.response.short_url
                          ? t('客户短链（推荐发送）', 'Short Link (Recommended)')
                          : t('客户进度链接（短链未配置，已降级长链）', 'Progress Link (Long URL Fallback)')}
                      </p>
                      <p
                        data-testid="progress-generated-primary-url"
                        className="mt-0.5 break-all font-mono text-sm font-semibold text-foreground"
                      >
                        {generatedShareUrl}
                      </p>
                    </div>
                    {generated.response.short_url ? (
                      <div className="border-t border-border pt-2">
                        <p className="text-[11px] text-muted-foreground">
                          {t('备用长链', 'Backup Full Link')}
                        </p>
                        <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
                          {generated.response.track_url}
                        </p>
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-lg border border-emerald-200 bg-white p-3 space-y-1.5">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t('英文短信模板预览', 'English SMS Template Preview')}
                    </p>
                    <p
                      data-testid="progress-generated-sms-preview"
                      className="text-xs leading-relaxed text-foreground select-all"
                    >
                      {generatedSmsText}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        void copyText(
                          generatedShareUrl,
                          'generated-url',
                          t('已复制短链', 'Short link copied')
                        )
                      }
                      data-testid="progress-copy-link-btn"
                    >
                      {copiedKey === 'generated-url' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {t('一键复制短链', 'Copy Short Link')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="bg-white"
                      onClick={() =>
                        void copyText(
                          generatedSmsText,
                          'generated-sms',
                          t('已复制英文短信模板', 'English SMS template copied')
                        )
                      }
                      data-testid="progress-copy-sms-btn"
                    >
                      {copiedKey === 'generated-sms' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <MessageSquareText className="h-3.5 w-3.5" />
                      )}
                      {t('一键复制英文短信模板', 'Copy English SMS Template')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      asChild
                    >
                      <a
                        href={generatedShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t('新标签页预览', 'Open Preview')}
                      </a>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Section 2: Issued Links History */}
      <Card data-testid="progress-links-history">
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-4">
          <div>
            <CardTitle className="text-base">
              {t('已发通知记录', 'Issued Progress Links')}
            </CardTitle>
            <CardDescription className="mt-1 tabular-nums">
              {t(`共 ${totalCount} 条记录`, `${totalCount} total links`)}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={historyLoading}
            onClick={() => void loadHistory(offset)}
            data-testid="progress-history-refresh-btn"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
            {t('刷新', 'Refresh')}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {historyError ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
              <AlertDescription>{historyError}</AlertDescription>
            </Alert>
          ) : null}

          {historyLoading && links.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full rounded-xl" />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
          ) : links.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
              {t('暂无已发进度通知短链记录', 'No progress notification links issued yet.')}
            </div>
          ) : (
            <div className="space-y-3">
              {links.map((link) => {
                const statusInfo = translateProgressLinkStatus(link.status)
                const canRevoke = link.status !== 'revoked'
                const shareUrl = link.short_url
                const smsForRow = shareUrl
                  ? buildEnglishSmsTemplate({
                      url: shareUrl,
                      itemCount: link.summary.total_items,
                      totalAmountCents: link.summary.remaining_amount_cents,
                      orderNumbers: link.items.map((i) => i.order_no).filter(Boolean),
                    })
                  : null

                return (
                  <div
                    key={link.link_id}
                    data-testid={`progress-history-row-${link.link_id}`}
                    className="rounded-xl border border-border bg-background p-4 space-y-3"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={statusInfo.variant}>
                            {t(statusInfo.zh, statusInfo.en)}
                          </Badge>
                          {shareUrl ? (
                            <span className="break-all font-mono text-sm font-semibold text-foreground">
                              {shareUrl}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('仅生成长链（无短链）', 'Long link only (no short URL)')}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {link.customer_email || link.customer_no || link.crm_id || '—'}
                          </span>
                          {link.customer_no ? (
                            <span className="font-mono">CUS: {link.customer_no}</span>
                          ) : null}
                          {link.crm_id ? (
                            <span className="font-mono">CRM: {link.crm_id}</span>
                          ) : null}
                          <span className="tabular-nums">
                            {t('共', '')} {link.summary.total_items} {t('件', 'pieces')} ·{' '}
                            {t('总额', 'Total')}{' '}
                            <strong className="text-foreground">
                              {formatMoney(link.summary.total_amount_cents, link.currency_code)}
                            </strong>
                            {link.summary.remaining_amount_cents !== link.summary.total_amount_cents ? (
                              <>
                                {' '}
                                ({t('剩余待付', 'Remaining')}{' '}
                                {formatMoney(
                                  link.summary.remaining_amount_cents,
                                  link.currency_code
                                )}
                                )
                              </>
                            ) : null}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                          <span>
                            {t('签发时间', 'Created')}: {formatDateTimeDisplay(link.created_at)}
                          </span>
                          <span>
                            {t('有效期至', 'Expires')}: {formatDateTimeDisplay(link.expires_at)}
                          </span>
                          <span>
                            {t('签发人', 'By')}: {link.created_by}
                          </span>
                          {link.revoked_at ? (
                            <span className="text-red-600">
                              {t('吊销时间', 'Revoked')}: {formatDateTimeDisplay(link.revoked_at)}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {shareUrl ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              void copyText(
                                shareUrl,
                                `copy-${link.link_id}`,
                                t('已复制短链', 'Short link copied')
                              )
                            }
                            data-testid={`progress-history-copy-${link.link_id}`}
                          >
                            {copiedKey === `copy-${link.link_id}` ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {t('复制短链', 'Copy Link')}
                          </Button>
                        ) : null}
                        {smsForRow && link.status === 'active' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              void copyText(
                                smsForRow,
                                `sms-${link.link_id}`,
                                t('已复制短信模板', 'SMS template copied')
                              )
                            }
                          >
                            <MessageSquareText className="h-3.5 w-3.5" />
                            {t('复制短信', 'Copy SMS')}
                          </Button>
                        ) : null}
                        {canRevoke ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                            onClick={() => {
                              setRevokeError(null)
                              setRevokeTarget(link)
                            }}
                            data-testid={`progress-history-revoke-${link.link_id}`}
                          >
                            <Ban className="h-3.5 w-3.5" />
                            {t('吊销', 'Revoke')}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* Per-item progress badges */}
                    <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                      {link.items.map((item) => {
                        const itemStatus = translateProgressItemStatus(item.status)
                        return (
                          <div
                            key={item.item_id}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-xs"
                          >
                            <span className="font-mono font-semibold text-foreground tabular-nums">
                              {item.order_no}
                            </span>
                            {item.milestone_label ? (
                              <span className="text-muted-foreground">
                                {item.milestone_label}
                              </span>
                            ) : null}
                            <span className="font-medium text-foreground tabular-nums">
                              {formatMoney(item.next_amount_cents, link.currency_code)}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${itemStatus.className}`}
                            >
                              {t(itemStatus.zh, itemStatus.en)}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Pagination */}
          {totalCount > HISTORY_PAGE_SIZE ? (
            <div className="flex items-center justify-between border-t border-border pt-4 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(`第 ${currentPage} / ${totalPages} 页`, `Page ${currentPage} of ${totalPages}`)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset === 0 || historyLoading}
                  onClick={() => setOffset(Math.max(0, offset - HISTORY_PAGE_SIZE))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={offset + HISTORY_PAGE_SIZE >= totalCount || historyLoading}
                  onClick={() => setOffset(offset + HISTORY_PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Two-step Revoke Confirmation Dialog */}
      <Dialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !revoking) {
            setRevokeTarget(null)
            setRevokeError(null)
          }
        }}
      >
        <DialogContent data-testid="progress-revoke-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认吊销该通知短链？', 'Revoke Progress Link?')}</DialogTitle>
            <DialogDescription>
              {t(
                '吊销后，客户再次打开短链或原进度链接将立即提示已失效，无法再从此链接确认设计或发起支付。已完成的付款记录不受影响。',
                'Once revoked, customers opening the short link or progress link will immediately see an expired notice. Completed payments remain unaffected.'
              )}
            </DialogDescription>
          </DialogHeader>

          {revokeTarget ? (
            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1">
              <div className="font-mono font-semibold text-foreground break-all">
                {revokeTarget.short_url || revokeTarget.link_id}
              </div>
              <div className="text-muted-foreground">
                {revokeTarget.customer_email || revokeTarget.customer_no || revokeTarget.crm_id || '—'} ·{' '}
                {revokeTarget.summary.total_items} {t('件产品', 'pieces')}
              </div>
            </div>
          ) : null}

          {revokeError ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{revokeError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revoking}
              onClick={() => {
                setRevokeTarget(null)
                setRevokeError(null)
              }}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              data-testid="progress-revoke-confirm-btn"
            >
              {revoking ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  {t('吊销中...', 'Revoking...')}
                </>
              ) : revokeError ? (
                t('重试吊销', 'Retry Revoke')
              ) : (
                t('确认吊销', 'Confirm Revoke')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
