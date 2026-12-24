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
  UserCheck,
} from 'lucide-react'
import type {
  AdminOrderProgressCreateResponse,
  AdminOrderProgressListResponse,
  AdminOrderProgressOrdersResponse,
  AdminProgressOrderDetail,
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
  centsStringToUsdInput,
  checkDraftExceedsRemaining,
  createInitialOrderDraft,
  FOCUS_STAGE_OPTIONS,
  isSafePreviewThumbnailUrl,
  mergeProgressCustomerCandidates,
  MILESTONE_LABEL_OPTIONS,
  parseProgressAmountCents,
  PROGRESS_LINK_DEFAULT_TTL_DAYS,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  STAGE_LABELS_BILINGUAL,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
  type ProgressCustomerCandidate,
  type ProgressLinkOrderDraft,
} from '@/lib/progress-links-helpers'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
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

export default function ProgressLinksPage() {
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Step 1: Customer search & root customer selection
  const [searchQuery, setSearchQuery] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [hasSearched, setHasSearched] = React.useState(false)
  const [candidates, setCandidates] = React.useState<ProgressCustomerCandidate[]>([])
  const [selectedCustomerNo, setSelectedCustomerNo] = React.useState<string | null>(null)
  const [selectedDisplayName, setSelectedDisplayName] = React.useState<string | null>(null)

  // Step 2: Loaded customer orders + per-order custom amount drafts
  const [ordersLoading, setOrdersLoading] = React.useState(false)
  const [ordersError, setOrdersError] = React.useState<string | null>(null)
  const [customerOrdersData, setCustomerOrdersData] =
    React.useState<AdminOrderProgressOrdersResponse | null>(null)
  const [draftByOrderId, setDraftByOrderId] = React.useState<
    Record<string, ProgressLinkOrderDraft>
  >({})

  // Step 3: Generation & share state
  const [ttlDaysInput, setTtlDaysInput] = React.useState(
    String(PROGRESS_LINK_DEFAULT_TTL_DAYS)
  )
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const [generated, setGenerated] = React.useState<GeneratedLinkResult | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  // Issued links history
  const [historyLoading, setHistoryLoading] = React.useState(true)
  const [historyError, setHistoryError] = React.useState<string | null>(null)
  const [links, setLinks] = React.useState<IssuedLinkRow[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [offset, setOffset] = React.useState(0)
  const [revokingId, setRevokingId] = React.useState<string | null>(null)

  const ordersAbortRef = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    return () => {
      ordersAbortRef.current?.abort()
    }
  }, [])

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
              : t('加载历史推进记录失败', 'Failed to load issued progress links.')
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

  const loadCustomerOrders = React.useCallback(
    async (customerNo: string, displayName: string | null) => {
      ordersAbortRef.current?.abort()
      const controller = new AbortController()
      ordersAbortRef.current = controller

      setSelectedCustomerNo(customerNo)
      setSelectedDisplayName(displayName)
      setOrdersLoading(true)
      setOrdersError(null)
      setCustomerOrdersData(null)
      setDraftByOrderId({})
      setCreateError(null)
      setGenerated(null)

      try {
        const data = await adminApi.getOrderProgressCustomerOrders(customerNo, controller.signal)
        if (!controller.signal.aborted) {
          setCustomerOrdersData(data)
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setOrdersError(
            err instanceof Error
              ? err.message
              : t('加载客户可推进订单失败，请重试', 'Failed to load customer orders.')
          )
        }
      } finally {
        if (!controller.signal.aborted) setOrdersLoading(false)
      }
    },
    [t]
  )

  const handleSearchCustomers = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmed = searchQuery.trim()
    if (!trimmed) {
      setSearchError(
        t(
          '请输入客户编号（CUS）、邮箱、客户名称或订单号',
          'Enter a customer number (CUS), email, name, or order number.'
        )
      )
      return
    }
    setSearching(true)
    setSearchError(null)
    setCreateError(null)
    setHasSearched(true)
    setSelectedCustomerNo(null)
    setSelectedDisplayName(null)
    setCustomerOrdersData(null)
    setDraftByOrderId({})
    setGenerated(null)

    try {
      const [progressRes, profileRes] = await Promise.all([
        adminApi.searchOrderProgressCustomers(trimmed).catch((err) => {
          if (!permissions.canAccessCustomers) throw err
          return { customers: [] }
        }),
        permissions.canAccessCustomers
          ? adminApi
              .listCustomerProfiles({ q: trimmed, status: 'active', limit: 10 })
              .catch(() => ({ profiles: [] }))
          : Promise.resolve({ profiles: [] }),
      ])

      const merged = mergeProgressCustomerCandidates(
        progressRes.customers || [],
        profileRes.profiles || []
      )
      setCandidates(merged)

      if (merged.length === 1) {
        void loadCustomerOrders(merged[0].customer_no, merged[0].display_name)
      }
    } catch (err) {
      setCandidates([])
      setSearchError(
        err instanceof Error
          ? err.message
          : t('客户检索失败，请稍后重试', 'Customer search failed.')
      )
    } finally {
      setSearching(false)
    }
  }

  const toggleOrderSelection = (order: AdminProgressOrderDetail) => {
    if (!customerOrdersData) return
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
            `单条推进短链最多勾选 ${PROGRESS_LINK_MAX_ITEMS} 笔订单`,
            `Select at most ${PROGRESS_LINK_MAX_ITEMS} orders per link.`
          )
        )
        return prev
      }
      return {
        ...prev,
        [order.order_id]: createInitialOrderDraft(order, customerOrdersData.can_collect),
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
    if (!customerOrdersData) return []
    const out: ProgressLinkOrderDraft[] = []
    for (const order of customerOrdersData.orders) {
      const draft = draftByOrderId[order.order_id]
      if (draft) out.push(draft)
    }
    return out
  }, [customerOrdersData, draftByOrderId])

  const draftSummary = React.useMemo(
    () => summarizeProgressDraft(orderedDrafts, customerOrdersData?.can_collect ?? false),
    [orderedDrafts, customerOrdersData?.can_collect]
  )

  const handleGenerateLink = async () => {
    if (!customerOrdersData) return
    setCreateError(null)

    const built = buildProgressLinkCreatePayload({
      drafts: orderedDrafts,
      ttlDaysInput,
      canCollect: customerOrdersData.can_collect,
      createShortLink: true,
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
      toast.success(t('订单推进短链已生成', 'Order progress short link created.'))
      setOffset(0)
      void loadHistory(0)
    } catch (err) {
      setCreateError(
        err instanceof Error
          ? err.message
          : t('生成推进短链失败', 'Failed to create progress link.')
      )
    } finally {
      setCreating(false)
    }
  }

  const handleRevokeLink = async (link: IssuedLinkRow) => {
    if (revokingId) return
    setRevokingId(link.link_id)
    try {
      await adminApi.revokeOrderProgressLink(link.link_id)
      toast.success(t('该推进短链已停用', 'Progress link revoked.'))
      void loadHistory(offset)
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'SHORTLINK_REVOKE_FAILED') {
        toast.error(
          t(
            '推进页已失效，但短链回收暂未完成，请再次点击停用重试',
            'Progress link revoked, but short link revocation failed. Click revoke to retry.'
          )
        )
        void loadHistory(offset)
      } else {
        toast.error(
          err instanceof Error
            ? err.message
            : t('停用失败，请重试', 'Failed to revoke link.')
        )
      }
    } finally {
      setRevokingId(null)
    }
  }

  if (!permissions.canAccessCustomOrders) {
    return (
      <div className="mx-auto max-w-xl py-10" data-testid="progress-links-forbidden">
        <Card className="border-[#E5E2DC] bg-[#FFFFFF]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B]">
              <ShieldAlert className="h-5 w-5 text-amber-600" />
              {t('无权访问订单推进', 'Access Restricted')}
            </CardTitle>
            <CardDescription>
              {t(
                '当前账号缺少定制履约权限，请联系超级管理员开通。',
                'Your account requires custom order access to issue or manage progress links.'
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
          <h1 className="text-xl font-semibold tracking-tight text-[#0B0B0B] dark:text-foreground">
            {t('订单推进', 'Order Progress')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              '选定 1 位客户，多选该客户名下定制订单并逐单填写本次收款金额，一键生成推进短链发送给客户确认或付款。',
              'Select one customer, pick 1–20 custom orders with per-order payment amounts, and generate a shareable progress short link.'
            )}
          </p>
        </div>
      </div>

      {/* Main 3-Step Builder Card */}
      <Card
        data-testid="progress-links-builder"
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-card"
      >
        <CardHeader className="border-b border-[#E5E2DC] bg-[#F7F6F3] pb-4 dark:border-border dark:bg-muted/30">
          <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-foreground">
            <Send className="h-4 w-4" />
            {t('发起订单推进短链', 'Create Order Progress Short Link')}
          </CardTitle>
          <CardDescription>
            {t(
              '第 1 步选定客户 → 第 2 步勾选订单并设置逐单金额 → 第 3 步一键生成推进短链',
              'Step 1: Select customer → Step 2: Choose orders & amounts → Step 3: Generate short link'
            )}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-6 pt-5">
          {/* STEP 1: Select Customer */}
          <div className="space-y-3" data-testid="progress-step-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0B0B0B] text-[11px] font-semibold text-white">
                1
              </span>
              <h2 className="text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                {t('选定客户', 'Select Customer')}
              </h2>
              <span className="text-xs text-muted-foreground">
                {t('单条推进短链仅包含同一客户的订单', 'All orders in one link belong to the same customer')}
              </span>
            </div>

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
                    '按 CUS 编号 / 邮箱 / 客户名称 / 订单号搜索客户...',
                    'Search by CUS ID, email, customer name, or order number...'
                  )}
                  className="border-[#E5E2DC] bg-[#FFFFFF] pl-9 dark:border-border dark:bg-background"
                  data-testid="progress-customer-search-input"
                />
              </div>
              <Button
                type="submit"
                disabled={searching}
                data-testid="progress-customer-search-btn"
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 sm:w-auto"
              >
                {searching ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    {t('搜索中...', 'Searching...')}
                  </>
                ) : (
                  <>
                    <Search className="h-4 w-4" />
                    {t('搜索客户', 'Search Customer')}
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

            {hasSearched && !searching && !searchError && candidates.length === 0 ? (
              <div
                data-testid="progress-search-empty"
                className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3] px-4 py-8 text-center text-sm text-muted-foreground dark:border-border dark:bg-muted/20"
              >
                {t(
                  '未找到匹配的客户，请核对 CUS 编号、邮箱、客户名称或订单号后重试。',
                  'No matching customer found. Check the CUS ID, email, name, or order number.'
                )}
              </div>
            ) : null}

            {candidates.length > 0 ? (
              <div className="space-y-2" data-testid="progress-customer-candidates">
                {candidates.length > 1 ? (
                  <Label className="text-xs font-medium text-muted-foreground">
                    {t(
                      `找到 ${candidates.length} 位客户，请点选 1 位加载名下可推进订单：`,
                      `${candidates.length} customers matched. Choose 1 customer:`
                    )}
                  </Label>
                ) : null}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {candidates.map((cust) => {
                    const active = cust.customer_no === selectedCustomerNo
                    return (
                      <button
                        key={cust.customer_no}
                        type="button"
                        onClick={() => void loadCustomerOrders(cust.customer_no, cust.display_name)}
                        data-testid={`progress-candidate-${cust.customer_no}`}
                        className={`flex items-start justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                          active
                            ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                            : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:border-[#0B0B0B]/50 hover:bg-[#F7F6F3] dark:border-border dark:bg-background dark:text-foreground'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 font-semibold truncate">
                            <span className="truncate">
                              {cust.display_name || cust.customer_email || cust.customer_no}
                            </span>
                          </div>
                          {cust.display_name && cust.customer_email ? (
                            <div className={`truncate ${active ? 'text-white/80' : 'text-muted-foreground'}`}>
                              {cust.customer_email}
                            </div>
                          ) : null}
                          <div
                            className={`flex flex-wrap items-center gap-2 font-mono text-[11px] ${
                              active ? 'text-white/75' : 'text-muted-foreground'
                            }`}
                          >
                            <span>{cust.customer_no}</span>
                            {cust.crm_id ? <span>CRM: {cust.crm_id}</span> : null}
                            {cust.order_count !== null ? (
                              <span>
                                {cust.order_count} {t('单', 'orders')}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        {active ? (
                          <UserCheck className="h-4 w-4 shrink-0 text-white" />
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* STEP 2: Multi-select Orders + Per-Order Custom Payment Amount */}
          {selectedCustomerNo ? (
            <div className="space-y-4 border-t border-[#E5E2DC] pt-5 dark:border-border" data-testid="progress-step-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0B0B0B] text-[11px] font-semibold text-white">
                    2
                  </span>
                  <h2 className="text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                    {t('勾选订单并设置本次收款金额', 'Select Orders & Set Per-Order Amount')}
                  </h2>
                </div>
                {customerOrdersData ? (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="border-[#E5E2DC]"
                      disabled={customerOrdersData.orders.length === 0}
                      onClick={() => {
                        const next: Record<string, ProgressLinkOrderDraft> = {}
                        for (const order of customerOrdersData.orders.slice(
                          0,
                          PROGRESS_LINK_MAX_ITEMS
                        )) {
                          next[order.order_id] =
                            draftByOrderId[order.order_id] ??
                            createInitialOrderDraft(order, customerOrdersData.can_collect)
                        }
                        setDraftByOrderId(next)
                      }}
                      data-testid="progress-select-all-btn"
                    >
                      {t('全选（最多20单）', 'Select All (max 20)')}
                    </Button>
                    {orderedDrafts.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDraftByOrderId({})}
                        data-testid="progress-clear-selection-btn"
                      >
                        {t('清空选择', 'Clear')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {ordersLoading ? (
                <div className="space-y-3" data-testid="progress-orders-loading">
                  <Skeleton className="h-16 w-full rounded-xl" />
                  <Skeleton className="h-24 w-full rounded-xl" />
                  <Skeleton className="h-24 w-full rounded-xl" />
                </div>
              ) : ordersError ? (
                <Alert variant="destructive" data-testid="progress-orders-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('无法加载客户订单', 'Unable to Load Orders')}</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{ordersError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-[#FFFFFF]"
                      onClick={() => void loadCustomerOrders(selectedCustomerNo, selectedDisplayName)}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : customerOrdersData ? (
                <>
                  {/* Root Customer Summary Banner */}
                  <div
                    data-testid="progress-selected-customer"
                    className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 space-y-3 dark:border-border dark:bg-muted/30"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        {selectedDisplayName ? (
                          <span className="font-semibold text-[#0B0B0B] dark:text-foreground">
                            {selectedDisplayName}
                          </span>
                        ) : null}
                        <span className="font-medium text-[#0B0B0B] dark:text-foreground">
                          {customerOrdersData.customer_email || t('未绑定收款邮箱', 'No Billing Email')}
                        </span>
                        <Badge variant="outline" className="border-[#E5E2DC] bg-[#FFFFFF] font-mono text-[11px]">
                          {customerOrdersData.customer_no}
                        </Badge>
                        {customerOrdersData.crm_id ? (
                          <Badge variant="outline" className="border-[#E5E2DC] bg-[#FFFFFF] font-mono text-[11px]">
                            CRM: {customerOrdersData.crm_id}
                          </Badge>
                        ) : null}
                      </div>

                      {customerOrdersData.can_collect ? (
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

                    {!customerOrdersData.can_collect ? (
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
                            '目前仅可发送 $0 进度确认通知（金额已自动锁定为 $0）。如需发起收款，请先在客户档案中绑定有效收款邮箱。',
                            'Only $0 progress confirmations can be sent until a verified billing email is linked.'
                          )}
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Top Live Summary Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E5E2DC] pt-3 text-xs dark:border-border">
                      <div className="flex flex-wrap items-center gap-4 tabular-nums">
                        <span>
                          {t('可推进订单', 'Eligible Orders')}:{' '}
                          <strong className="text-[#0B0B0B] dark:text-foreground">
                            {customerOrdersData.orders.length}
                          </strong>
                        </span>
                        <span>
                          {t('已选订单', 'Selected')}:{' '}
                          <strong
                            className="text-[#0B0B0B] dark:text-foreground"
                            data-testid="progress-top-selected-count"
                          >
                            {draftSummary.selectedCount} / {PROGRESS_LINK_MAX_ITEMS}
                          </strong>
                        </span>
                        {draftSummary.selectedCount > 0 ? (
                          <span className="text-muted-foreground">
                            {t(
                              `其中 ${draftSummary.paidItemsCount} 单收款 · ${draftSummary.zeroItemsCount} 单仅确认`,
                              `${draftSummary.paidItemsCount} with payment · ${draftSummary.zeroItemsCount} confirmation only`
                            )}
                          </span>
                        ) : null}
                      </div>
                      <div className="tabular-nums text-sm">
                        <span className="text-xs text-muted-foreground mr-1.5">
                          {t('本次合计应收 (USD)', 'Total Due (USD)')}
                        </span>
                        <strong
                          className="text-[#0B0B0B] dark:text-foreground"
                          data-testid="progress-top-total-amount"
                        >
                          {draftSummary.hasInvalidAmount
                            ? t('金额格式有误', 'Invalid')
                            : formatMoney(draftSummary.totalAmountCents, 'usd')}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Orders List */}
                  {customerOrdersData.orders.length === 0 ? (
                    <div
                      data-testid="progress-orders-empty"
                      className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3] px-4 py-10 text-center text-sm text-muted-foreground dark:border-border dark:bg-muted/20"
                    >
                      {t(
                        '该客户当前没有可推进的在制或草稿定制订单。',
                        'This customer currently has no eligible custom orders to advance.'
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {customerOrdersData.orders.map((order) => {
                        const draft = draftByOrderId[order.order_id]
                        const checked = Boolean(draft)
                        const thumbUrl = isSafePreviewThumbnailUrl(
                          order.preview_url || order.thumbnail_url
                        )
                        const stageMeta = order.current_stage
                          ? STAGE_LABELS_BILINGUAL[order.current_stage]
                          : null

                        const parsedCents = draft
                          ? customerOrdersData.can_collect
                            ? parseProgressAmountCents(draft.amount_input)
                            : 0
                          : null
                        const isInvalidAmount = checked && parsedCents === null
                        const isZeroAmount = checked && parsedCents === 0
                        const exceedsRemaining =
                          checked &&
                          customerOrdersData.can_collect &&
                          checkDraftExceedsRemaining(parsedCents, order.remaining_cents)
                        const suggestedUsd =
                          order.suggested_payment_cents &&
                          /^\d+$/.test(order.suggested_payment_cents) &&
                          BigInt(order.suggested_payment_cents) > 0n
                            ? centsStringToUsdInput(order.suggested_payment_cents)
                            : null

                        return (
                          <div
                            key={order.order_id}
                            data-testid={`progress-order-row-${order.order_id}`}
                            className={`rounded-xl border p-4 transition-colors ${
                              checked
                                ? 'border-[#0B0B0B] bg-[#FFFFFF] dark:border-foreground dark:bg-background'
                                : 'border-[#E5E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F3]/60 dark:border-border dark:bg-background'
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
                                  width={56}
                                  height={56}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  className="h-14 w-14 shrink-0 rounded-lg border border-[#E5E2DC] object-cover bg-[#F7F6F3]"
                                />
                              ) : (
                                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground">
                                  <Gem className="h-5 w-5" />
                                </div>
                              )}

                              <div className="min-w-0 flex-1 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <label
                                    htmlFor={`select-${order.order_id}`}
                                    className="flex flex-wrap items-center gap-2 cursor-pointer"
                                  >
                                    <span className="font-mono text-sm font-semibold text-[#0B0B0B] dark:text-foreground tabular-nums">
                                      {order.order_no}
                                    </span>
                                    <span className="text-sm font-medium text-[#0B0B0B] dark:text-foreground">
                                      {order.title || order.product_title}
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
                                    {t('原订单号', 'Previous Order No.')} {order.legacy_order_no}
                                  </p>
                                ) : null}

                                {/* Financial Summary: Paid / Grand Total / Remaining */}
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
                                  <span>
                                    {t('总额', 'Total')}:{' '}
                                    <strong className="text-[#0B0B0B] dark:text-foreground">
                                      {order.grand_total_cents !== null
                                        ? formatBigIntUsd(order.grand_total_cents)
                                        : t('待定价', 'Unpriced')}
                                    </strong>
                                  </span>
                                  <span>
                                    {t('已付', 'Paid')}:{' '}
                                    <strong className="text-emerald-700 dark:text-emerald-400">
                                      {formatBigIntUsd(order.total_paid_cents)}
                                    </strong>
                                    {order.paid_ratio_bps !== null ? (
                                      <span className="ml-1">
                                        ({formatPaidRatioPercent(order.paid_ratio_bps)})
                                      </span>
                                    ) : null}
                                  </span>
                                  <span>
                                    {t('剩余待付', 'Remaining')}:{' '}
                                    <strong className="text-[#0B0B0B] dark:text-foreground">
                                      {order.remaining_cents !== null
                                        ? formatBigIntUsd(order.remaining_cents)
                                        : '—'}
                                    </strong>
                                  </span>
                                  {suggestedUsd ? (
                                    <span>
                                      {t('建议收款', 'Suggested')}:{' '}
                                      <strong className="text-[#0B0B0B] dark:text-foreground">
                                        {formatBigIntUsd(order.suggested_payment_cents)}
                                      </strong>
                                    </span>
                                  ) : null}
                                </div>

                                {/* 4 crafting media count badges */}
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
                                            ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white font-medium'
                                            : 'border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted/50'
                                        }`}
                                      >
                                        {label}: {count}
                                      </span>
                                    )
                                  })}
                                </div>

                                {/* Per-order custom payment amount + stage controls when checked */}
                                {checked && draft ? (
                                  <div className="mt-3 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 space-y-3 dark:border-border dark:bg-muted/30">
                                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                                      {/* Primary: Custom Payment Amount (USD) */}
                                      <div className="space-y-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                          <Label
                                            htmlFor={`amount-${order.order_id}`}
                                            className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground"
                                          >
                                            {t('本次收款金额（USD）', 'Payment Amount (USD)')}
                                          </Label>
                                          {customerOrdersData.can_collect ? (
                                            <div className="flex items-center gap-1.5">
                                              {suggestedUsd && draft.amount_input !== suggestedUsd ? (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    updateOrderDraft(order.order_id, {
                                                      amount_input: suggestedUsd,
                                                    })
                                                  }
                                                  className="text-[11px] font-medium text-[#0B0B0B] underline underline-offset-2 hover:opacity-75 cursor-pointer"
                                                >
                                                  {t('填入建议额', 'Suggested')}
                                                </button>
                                              ) : null}
                                              {!isZeroAmount ? (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    updateOrderDraft(order.order_id, {
                                                      amount_input: '0',
                                                    })
                                                  }
                                                  className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-[#0B0B0B] cursor-pointer"
                                                >
                                                  {t('设为 $0', 'Set $0')}
                                                </button>
                                              ) : null}
                                            </div>
                                          ) : null}
                                        </div>
                                        <div className="relative">
                                          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground">
                                            $
                                          </span>
                                          <Input
                                            id={`amount-${order.order_id}`}
                                            type="text"
                                            inputMode="decimal"
                                            value={
                                              customerOrdersData.can_collect
                                                ? draft.amount_input
                                                : '0'
                                            }
                                            disabled={!customerOrdersData.can_collect}
                                            onChange={(e) =>
                                              updateOrderDraft(order.order_id, {
                                                amount_input: e.target.value,
                                              })
                                            }
                                            placeholder="0.00"
                                            className={`h-9 bg-[#FFFFFF] pl-7 tabular-nums font-medium dark:bg-background ${
                                              isInvalidAmount || exceedsRemaining
                                                ? 'border-red-500 focus-visible:ring-red-500'
                                                : 'border-[#E5E2DC] dark:border-border'
                                            }`}
                                            data-testid={`progress-amount-${order.order_id}`}
                                          />
                                        </div>
                                        {isInvalidAmount ? (
                                          <p
                                            className="text-[11px] text-red-600"
                                            data-testid={`progress-amount-invalid-${order.order_id}`}
                                          >
                                            {t(
                                              '请输入有效的非负美元金额（最多两位小数）',
                                              'Enter a valid non-negative USD amount (up to 2 decimals).'
                                            )}
                                          </p>
                                        ) : exceedsRemaining && order.remaining_cents !== null ? (
                                          <p
                                            className="text-[11px] text-red-600 tabular-nums"
                                            data-testid={`progress-amount-over-${order.order_id}`}
                                          >
                                            {t(
                                              `超过剩余待付 ${formatBigIntUsd(order.remaining_cents)}，请调低金额`,
                                              `Exceeds remaining balance (${formatBigIntUsd(order.remaining_cents)}).`
                                            )}
                                          </p>
                                        ) : isZeroAmount ? (
                                          <p
                                            className="text-[11px] font-medium text-[#595959]"
                                            data-testid={`progress-amount-zero-${order.order_id}`}
                                          >
                                            {t('仅确认进度不收款', 'Progress confirmation only ($0)')}
                                          </p>
                                        ) : parsedCents !== null && parsedCents > 0 ? (
                                          <p className="text-[11px] text-muted-foreground tabular-nums">
                                            {t('本次应收', 'Will request')}:{' '}
                                            <span className="font-semibold text-[#0B0B0B] dark:text-foreground">
                                              {formatMoney(parsedCents, 'usd')}
                                            </span>
                                          </p>
                                        ) : null}
                                      </div>

                                      {/* Optional: Highlight Stage */}
                                      <div className="space-y-1.5">
                                        <Label className="text-xs text-muted-foreground">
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
                                            className="h-9 border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-background"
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

                                      {/* Optional: Milestone Label */}
                                      <div className="space-y-1.5">
                                        <Label className="text-xs text-muted-foreground">
                                          {t('款项说明（客户可见）', 'Payment Label (Customer Visible)')}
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
                                            className="h-9 border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-background"
                                          >
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent>
                                            <SelectItem value="__none__">
                                              {t('默认（仅确认进度 / 阶段款）', 'Default')}
                                            </SelectItem>
                                            {MILESTONE_LABEL_OPTIONS.map((opt) => (
                                              <SelectItem key={opt.value} value={opt.value}>
                                                {t(`${opt.value} · ${opt.labelZh}`, opt.value)}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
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
                  )}

                  {/* STEP 3: Summary & Generate Action Bar */}
                  <div
                    data-testid="progress-step-3"
                    className="flex flex-col gap-4 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:flex-row sm:items-end sm:justify-between dark:border-border dark:bg-muted/30"
                  >
                    <div className="flex flex-wrap items-end gap-5">
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {t('已选订单数', 'Selected Orders')}
                        </p>
                        <p
                          data-testid="progress-draft-selected-count"
                          className="text-lg font-semibold text-[#0B0B0B] dark:text-foreground tabular-nums"
                        >
                          {draftSummary.selectedCount} / {PROGRESS_LINK_MAX_ITEMS}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">
                          {t('本次合计应收金额（USD）', 'Total Due (USD)')}
                        </p>
                        <p
                          data-testid="progress-draft-total-amount"
                          className="text-lg font-semibold text-[#0B0B0B] dark:text-foreground tabular-nums"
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
                          className="h-9 border-[#E5E2DC] bg-[#FFFFFF] tabular-nums dark:border-border dark:bg-background"
                          data-testid="progress-ttl-input"
                        />
                      </div>
                    </div>

                    <Button
                      type="button"
                      disabled={
                        creating ||
                        draftSummary.selectedCount === 0 ||
                        draftSummary.hasInvalidAmount ||
                        draftSummary.overRemainingCount > 0
                      }
                      onClick={() => void handleGenerateLink()}
                      data-testid="progress-generate-btn"
                      className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 sm:min-w-[180px]"
                    >
                      {creating ? (
                        <>
                          <RefreshCw className="h-4 w-4 animate-spin" />
                          {t('生成中...', 'Generating...')}
                        </>
                      ) : (
                        <>
                          <Link2 className="h-4 w-4" />
                          {t('一键生成推进短链', 'Generate Short Link')}
                        </>
                      )}
                    </Button>
                  </div>

                  {createError ? (
                    <Alert variant="destructive" data-testid="progress-create-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>{t('无法生成推进短链', 'Unable to Create Link')}</AlertTitle>
                      <AlertDescription>{createError}</AlertDescription>
                    </Alert>
                  ) : null}

                  {/* Generated Link One-Click Copy Card */}
                  {generated ? (
                    <div
                      data-testid="progress-generated-result"
                      className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                          <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                          {t('推进短链已生成', 'Progress Short Link Ready')}
                        </div>
                        <span className="text-xs text-emerald-800 tabular-nums">
                          {t('有效期至', 'Expires')}: {formatDateTimeDisplay(generated.response.expires_at)}
                        </span>
                      </div>

                      <div className="space-y-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-3">
                        <div>
                          <p className="text-[11px] font-medium text-muted-foreground">
                            {generated.response.short_url
                              ? t('客户推进短链（推荐发送）', 'Customer Short Link')
                              : t('客户推进链接', 'Customer Progress Link')}
                          </p>
                          <p
                            data-testid="progress-generated-primary-url"
                            className="mt-0.5 break-all font-mono text-sm font-semibold text-[#0B0B0B]"
                          >
                            {generatedShareUrl}
                          </p>
                        </div>
                        {generated.response.short_url ? (
                          <div className="border-t border-[#E5E2DC] pt-2">
                            <p className="text-[11px] text-muted-foreground">
                              {t('备用完整链接', 'Backup Full Link')}
                            </p>
                            <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
                              {generated.response.track_url}
                            </p>
                          </div>
                        ) : null}
                      </div>

                      <div className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-3 space-y-1.5">
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t('英文短信模板预览', 'English SMS Template')}
                        </p>
                        <p
                          data-testid="progress-generated-sms-preview"
                          className="text-xs leading-relaxed text-[#0B0B0B] select-all"
                        >
                          {generatedSmsText}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <Button
                          type="button"
                          size="sm"
                          className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                          onClick={() =>
                            void copyText(
                              generatedShareUrl,
                              'generated-url',
                              t('推进短链已复制', 'Short link copied')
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
                          className="border-[#E5E2DC] bg-[#FFFFFF]"
                          onClick={() =>
                            void copyText(
                              generatedSmsText,
                              'generated-sms',
                              t('英文短信模板已复制', 'English SMS template copied')
                            )
                          }
                          data-testid="progress-copy-sms-btn"
                        >
                          {copiedKey === 'generated-sms' ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <MessageSquareText className="h-3.5 w-3.5" />
                          )}
                          {t('复制英文短信模板', 'Copy SMS Template')}
                        </Button>
                        <Button type="button" variant="ghost" size="sm" asChild>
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
                </>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Issued Links History */}
      <Card
        data-testid="progress-links-history"
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-card"
      >
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 border-b border-[#E5E2DC] bg-[#F7F6F3] pb-4 dark:border-border dark:bg-muted/30">
          <div>
            <CardTitle className="text-base text-[#0B0B0B] dark:text-foreground">
              {t('历史推进记录', 'Issued Progress Links')}
            </CardTitle>
            <CardDescription className="mt-1 tabular-nums">
              {t(`共 ${totalCount} 条记录`, `${totalCount} total links`)}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-[#E5E2DC] bg-[#FFFFFF]"
            disabled={historyLoading}
            onClick={() => void loadHistory(offset)}
            data-testid="progress-history-refresh-btn"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
            {t('刷新', 'Refresh')}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 pt-5">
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
            <div className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3] px-4 py-10 text-center text-sm text-muted-foreground dark:border-border dark:bg-muted/20">
              {t('暂无已发订单推进记录', 'No order progress links issued yet.')}
            </div>
          ) : (
            <div className="space-y-3">
              {links.map((link) => {
                const statusInfo = translateProgressLinkStatus(link.status)
                const canRevoke = link.status !== 'revoked'
                const shareUrl = link.short_url
                const isRevoking = revokingId === link.link_id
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
                    className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 space-y-3 dark:border-border dark:bg-background"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={statusInfo.variant}>
                            {t(statusInfo.zh, statusInfo.en)}
                          </Badge>
                          {shareUrl ? (
                            <span className="break-all font-mono text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                              {shareUrl}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('仅生成完整链接（无短链）', 'Full link only')}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-medium text-[#0B0B0B] dark:text-foreground">
                            {link.customer_email || link.customer_no || link.crm_id || '—'}
                          </span>
                          {link.customer_no ? (
                            <span className="font-mono">{link.customer_no}</span>
                          ) : null}
                          {link.crm_id ? (
                            <span className="font-mono">CRM: {link.crm_id}</span>
                          ) : null}
                          <span className="tabular-nums">
                            {t('共', '')} {link.summary.total_items} {t('单', 'orders')} ·{' '}
                            {t('本次应收', 'Total')}{' '}
                            <strong className="text-[#0B0B0B] dark:text-foreground">
                              {formatMoney(link.summary.total_amount_cents, link.currency_code)}
                            </strong>
                            {link.summary.remaining_amount_cents !== link.summary.total_amount_cents ? (
                              <>
                                {' '}
                                ({t('待付', 'Remaining')}{' '}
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
                            {t('创建时间', 'Created')}: {formatDateTimeDisplay(link.created_at)}
                          </span>
                          <span>
                            {t('有效期至', 'Expires')}: {formatDateTimeDisplay(link.expires_at)}
                          </span>
                          <span>
                            {t('创建人', 'By')}: {link.created_by}
                          </span>
                          {link.revoked_at ? (
                            <span className="text-red-600">
                              {t('停用时间', 'Revoked')}: {formatDateTimeDisplay(link.revoked_at)}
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
                            className="border-[#E5E2DC]"
                            onClick={() =>
                              void copyText(
                                shareUrl,
                                `copy-${link.link_id}`,
                                t('短链已复制', 'Short link copied')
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
                            className="border-[#E5E2DC]"
                            onClick={() =>
                              void copyText(
                                smsForRow,
                                `sms-${link.link_id}`,
                                t('短信模板已复制', 'SMS template copied')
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
                            disabled={revokingId !== null}
                            className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                            onClick={() => void handleRevokeLink(link)}
                            data-testid={`progress-history-revoke-${link.link_id}`}
                          >
                            {isRevoking ? (
                              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Ban className="h-3.5 w-3.5" />
                            )}
                            {isRevoking ? t('停用中...', 'Revoking...') : t('停用', 'Revoke')}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* Per-order badges */}
                    <div className="flex flex-wrap gap-2 border-t border-[#E5E2DC] pt-3 dark:border-border">
                      {link.items.map((item) => {
                        const itemStatus = translateProgressItemStatus(item.status)
                        const itemAmountCents = item.amount_cents ?? item.next_amount_cents
                        return (
                          <div
                            key={item.item_id}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-1.5 text-xs dark:border-border dark:bg-muted/30"
                          >
                            <span className="font-mono font-semibold text-[#0B0B0B] dark:text-foreground tabular-nums">
                              {item.order_no}
                            </span>
                            {item.milestone_label ? (
                              <span className="text-muted-foreground">
                                {item.milestone_label}
                              </span>
                            ) : null}
                            <span className="font-medium text-[#0B0B0B] dark:text-foreground tabular-nums">
                              {itemAmountCents > 0
                                ? formatMoney(itemAmountCents, link.currency_code)
                                : t('$0 · 仅确认', '$0 · Confirm')}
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
            <div className="flex items-center justify-between border-t border-[#E5E2DC] pt-4 text-xs text-muted-foreground dark:border-border">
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
    </div>
  )
}
