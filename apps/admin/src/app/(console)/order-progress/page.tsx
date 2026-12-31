'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Gem,
  Layers,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react'
import type {
  AdminOrderProgressCreateResponse,
  AdminOrderProgressListResponse,
  AdminOrderProgressOrdersResponse,
  AdminOrderProgressQueueCustomerGroup,
  AdminOrderProgressQueueItem,
  AdminOrderProgressQueueResponse,
  AdminProgressOrderDetail,
  OrderProgressFocusStage,
  OrderProgressNotifyBucket,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import { formatMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  isAdminOrderStageLiveChatNoticeEnabled,
  MAX_BATCH_STAGE_NOTICES,
  resolveBatchSelectionState,
  resolveManualStageNoticeState,
  resolveQueueRowLiveChatBadge,
} from '@/lib/stage-live-chat-notice-helpers'
import { formatBigIntUsd } from '@/lib/unified-orders-api'
import {
  buildCustomerProgressMessage,
  buildIssuedLinkFollowUpMessage,
  buildProgressLinkCreatePayload,
  checkDraftExceedsRemaining,
  createDraftFromQueueItem,
  createInitialOrderDraft,
  findExactMatchedOrderFromSearch,
  formatNotifyBucketBadge,
  isOrderCollectionLocked,
  isSafePreviewThumbnailUrl,
  mergeProgressCustomerCandidates,
  NOTIFY_BUCKET_FILTER_OPTIONS,
  parseProgressAmountCents,
  PROGRESS_LINK_DEFAULT_TTL_DAYS,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
  translateTriggerSource,
  type ProgressCustomerCandidate,
  type ProgressLinkOrderDraft,
} from '@/lib/progress-links-helpers'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { Skeleton } from '@/components/ui/skeleton'
import { StageLiveChatNoticeModal } from '@/components/orders/StageLiveChatNoticeModal'
import { BatchStageNoticeModal } from '@/components/orders/BatchStageNoticeModal'

type TopTab = 'pending' | 'notified' | 'confirmed' | 'history'
type HistoryStatusFilter = 'all' | 'active' | 'revoked' | 'expired'
type IssuedLinkRow = AdminOrderProgressListResponse['links'][number]

const QUEUE_PAGE_SIZE = 20
const HISTORY_PAGE_SIZE = 20

const EMPTY_COUNTS: AdminOrderProgressQueueResponse['counts'] = {
  pending: 0,
  notified: 0,
  confirmed: 0,
  by_bucket: {
    sketch: 0,
    cad: 0,
    wax: 0,
    casting: 0,
    finished: 0,
  },
}

interface GeneratedLinkResult {
  response: AdminOrderProgressCreateResponse
  customerNo: string
  itemCount: number
  totalAmountCents: number
  orderNumbers: string[]
  includesStandard: boolean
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

function computeThresholdShortfallCents(item: AdminOrderProgressQueueItem): bigint | null {
  if (!item.target_threshold_cents) return null
  try {
    const target = BigInt(item.target_threshold_cents)
    const paid = BigInt(item.total_paid_cents || '0')
    const diff = target - paid
    return diff > 0n ? diff : 0n
  } catch {
    return null
  }
}

function OrderProgressWorkbenchInner() {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities, syncTransitionCapabilities } = useStaffSession()
  const progressPaymentEnabled = transitionCapabilities.order_progress_payment_enabled
  const stageLiveChatNoticeEnabled = isAdminOrderStageLiveChatNoticeEnabled()
  const searchParams = useSearchParams()

  const initialCustomerNo = (searchParams.get('customer_no') || '').trim().toUpperCase()
  const initialOrderId = (searchParams.get('order_id') || '').trim()

  // Top-level navigation & filters
  const [activeTab, setActiveTab] = React.useState<TopTab>('pending')
  const [bucketFilter, setBucketFilter] = React.useState<OrderProgressNotifyBucket | 'all'>('all')
  const [searchInput, setSearchInput] = React.useState(initialCustomerNo)
  const [debouncedQuery, setDebouncedQuery] = React.useState(initialCustomerNo)
  const [queueOffset, setQueueOffset] = React.useState(0)

  // Queue data
  const [queueLoading, setQueueLoading] = React.useState(true)
  const [queueError, setQueueError] = React.useState<string | null>(null)
  const [groups, setGroups] = React.useState<AdminOrderProgressQueueCustomerGroup[]>([])
  const [counts, setCounts] = React.useState<AdminOrderProgressQueueResponse['counts']>(EMPTY_COUNTS)
  const [totalQueueCustomers, setTotalQueueCustomers] = React.useState(0)
  const [dismissingOrderId, setDismissingOrderId] = React.useState<string | null>(null)

  // Selection & per-order drafts (strictly single-customer)
  const [selectedCustomerNo, setSelectedCustomerNo] = React.useState<string | null>(null)
  const [selectedCustomerCanCollect, setSelectedCustomerCanCollect] = React.useState(true)
  const [draftByOrderId, setDraftByOrderId] = React.useState<
    Record<string, ProgressLinkOrderDraft>
  >({})

  // Link creation & result
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const [generated, setGenerated] = React.useState<GeneratedLinkResult | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  // History tab state
  const [historyStatus, setHistoryStatus] = React.useState<HistoryStatusFilter>('all')
  const [historySearchInput, setHistorySearchInput] = React.useState('')
  const [historyDebouncedQuery, setHistoryDebouncedQuery] = React.useState('')
  const [historyCustomerFilter, setHistoryCustomerFilter] = React.useState(initialCustomerNo)
  const [historyOffset, setHistoryOffset] = React.useState(0)
  const [historyLoading, setHistoryLoading] = React.useState(false)
  const [historyError, setHistoryError] = React.useState<string | null>(null)
  const [historyLinks, setHistoryLinks] = React.useState<IssuedLinkRow[]>([])
  const [historyTotalCount, setHistoryTotalCount] = React.useState(0)
  const [revokeConfirmTarget, setRevokeConfirmTarget] = React.useState<IssuedLinkRow | null>(null)
  const [revokingId, setRevokingId] = React.useState<string | null>(null)

  // Manual Launch Dialog state
  const [manualOpen, setManualOpen] = React.useState(false)
  const [manualQuery, setManualQuery] = React.useState('')
  const [manualSearching, setManualSearching] = React.useState(false)
  const [manualSearchError, setManualSearchError] = React.useState<string | null>(null)
  const [manualHasSearched, setManualHasSearched] = React.useState(false)
  const [manualCandidates, setManualCandidates] = React.useState<ProgressCustomerCandidate[]>([])
  const [manualCustomerNo, setManualCustomerNo] = React.useState<string | null>(null)
  const [manualOrdersLoading, setManualOrdersLoading] = React.useState(false)
  const [manualOrdersError, setManualOrdersError] = React.useState<string | null>(null)
  const [manualOrdersData, setManualOrdersData] =
    React.useState<AdminOrderProgressOrdersResponse | null>(null)
  const [manualDrafts, setManualDrafts] = React.useState<Record<string, ProgressLinkOrderDraft>>({})
  const [manualCreateError, setManualCreateError] = React.useState<string | null>(null)
  const [manualCreating, setManualCreating] = React.useState(false)

  // Live Chat Stage Notice Modal state
  const [liveChatModal, setLiveChatModal] = React.useState<{
    open: boolean
    orderId: string | null
    stageBucket?: OrderProgressFocusStage | null
    versionNo?: number | null
  }>({ open: false, orderId: null })
  const [batchStageNoticeModal, setBatchStageNoticeModal] = React.useState<{
    open: boolean
    orderIds: string[]
  }>({ open: false, orderIds: [] })

  const deepLinkHandledRef = React.useRef(false)
  const manualOrdersAbortRef = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    return () => {
      manualOrdersAbortRef.current?.abort()
    }
  }, [])

  // Debounce queue search
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
      setQueueOffset(0)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Debounce history search
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setHistoryDebouncedQuery(historySearchInput.trim())
      setHistoryOffset(0)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [historySearchInput])

  const copyText = React.useCallback(
    async (text: string, key: string, successMessage: string) => {
      try {
        await navigator.clipboard.writeText(text)
        setCopiedKey(key)
        toast.success(successMessage)
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev))
        }, 1800)
      } catch {
        toast.error(t('复制失败，请手动选中复制', 'Copy failed. Please copy manually.'))
      }
    },
    [t]
  )

  const loadManualCustomerOrders = React.useCallback(
    async (customerNo: string, preselectOrderId?: string) => {
      manualOrdersAbortRef.current?.abort()
      const controller = new AbortController()
      manualOrdersAbortRef.current = controller

      setManualCustomerNo(customerNo)
      setManualOrdersLoading(true)
      setManualOrdersError(null)
      setManualOrdersData(null)
      setManualDrafts({})
      setManualCreateError(null)

      try {
        const data = await adminApi.getOrderProgressCustomerOrders(customerNo, controller.signal)
        if (controller.signal.aborted) return
        setManualOrdersData(data)
        if (preselectOrderId) {
          const matched = data.orders.find((o) => o.order_id === preselectOrderId)
          if (matched) {
            setManualDrafts({
              [matched.order_id]: createInitialOrderDraft(
                matched,
                data.can_collect,
                progressPaymentEnabled
              ),
            })
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setManualOrdersError(
            err instanceof Error
              ? err.message
              : t('加载客户订单失败，请重试', 'Failed to load customer orders.')
          )
        }
      } finally {
        if (!controller.signal.aborted) setManualOrdersLoading(false)
      }
    },
    [progressPaymentEnabled, t]
  )

  const loadQueue = React.useCallback(
    async (
      params: {
        status: Exclude<TopTab, 'history'>
        bucket: OrderProgressNotifyBucket | 'all'
        q: string
        offset: number
      },
      signal?: AbortSignal
    ) => {
      if (!permissions.canAccessUnifiedOrders) return
      setQueueLoading(true)
      setQueueError(null)
      try {
        const res = await adminApi.getOrderProgressQueue(
          {
            status: params.status,
            bucket: params.bucket,
            q: params.q || undefined,
            limit: QUEUE_PAGE_SIZE,
            offset: params.offset,
          },
          signal
        )
        if (signal?.aborted) return
        if (res.transition_capabilities) {
          syncTransitionCapabilities(res.transition_capabilities)
        }
        const effectivePaymentEnabled =
          res.transition_capabilities !== undefined
            ? res.transition_capabilities.order_progress_payment_enabled === true
            : progressPaymentEnabled
        setGroups(res.groups || [])
        setCounts(res.counts || EMPTY_COUNTS)
        setTotalQueueCustomers(typeof res.total_customers === 'number' ? res.total_customers : 0)

        // Deep-link pre-selection from UnifiedOrderDetailSheet (?customer_no=...&order_id=...)
        if (!deepLinkHandledRef.current && initialOrderId && params.status === 'pending') {
          deepLinkHandledRef.current = true
          let foundGroup: AdminOrderProgressQueueCustomerGroup | null = null
          let foundOrder: AdminOrderProgressQueueItem | null = null
          for (const g of res.groups || []) {
            const match = g.orders.find((o) => o.order_id === initialOrderId)
            if (match) {
              foundGroup = g
              foundOrder = match
              break
            }
          }
          if (foundGroup && foundOrder) {
            setSelectedCustomerNo(foundGroup.customer_no)
            setSelectedCustomerCanCollect(foundGroup.can_collect)
            setDraftByOrderId({
              [foundOrder.order_id]: createDraftFromQueueItem(
                foundOrder,
                foundGroup.can_collect,
                effectivePaymentEnabled
              ),
            })
          } else if (initialCustomerNo) {
            // Order is not currently in pending queue -> open manual launch preloaded with that customer & order
            setManualOpen(true)
            setManualQuery(initialCustomerNo)
            void loadManualCustomerOrders(initialCustomerNo, initialOrderId)
          }
        }
      } catch (err) {
        if (!signal?.aborted) {
          setQueueError(
            err instanceof Error
              ? err.message
              : t('加载订单推进队列失败，请重试', 'Failed to load order progress queue.')
          )
        }
      } finally {
        if (!signal?.aborted) setQueueLoading(false)
      }
    },
    [
      initialCustomerNo,
      initialOrderId,
      loadManualCustomerOrders,
      permissions.canAccessUnifiedOrders,
      progressPaymentEnabled,
      syncTransitionCapabilities,
      t,
    ]
  )

  React.useEffect(() => {
    if (!permissions.canAccessUnifiedOrders || activeTab === 'history') return
    const controller = new AbortController()
    void loadQueue(
      {
        status: activeTab,
        bucket: bucketFilter,
        q: debouncedQuery,
        offset: queueOffset,
      },
      controller.signal
    )
    return () => controller.abort()
  }, [activeTab, bucketFilter, debouncedQuery, queueOffset, loadQueue, permissions.canAccessUnifiedOrders])

  const loadHistory = React.useCallback(
    async (
      params: {
        status: HistoryStatusFilter
        q: string
        customerNo: string
        offset: number
      },
      signal?: AbortSignal
    ) => {
      if (!permissions.canAccessUnifiedOrders) return
      setHistoryLoading(true)
      setHistoryError(null)
      try {
        const res = await adminApi.listOrderProgressLinks(
          {
            status: params.status,
            q: params.q || undefined,
            customer_no: params.customerNo || undefined,
            limit: HISTORY_PAGE_SIZE,
            offset: params.offset,
          },
          signal
        )
        if (!signal?.aborted) {
          setHistoryLinks(res.links || [])
          setHistoryTotalCount(typeof res.count === 'number' ? res.count : 0)
        }
      } catch (err) {
        if (!signal?.aborted) {
          setHistoryError(
            err instanceof Error
              ? err.message
              : t('加载已发推进记录失败，请重试', 'Failed to load issued progress links.')
          )
        }
      } finally {
        if (!signal?.aborted) setHistoryLoading(false)
      }
    },
    [permissions.canAccessUnifiedOrders, t]
  )

  React.useEffect(() => {
    if (!permissions.canAccessUnifiedOrders || activeTab !== 'history') return
    const controller = new AbortController()
    void loadHistory(
      {
        status: historyStatus,
        q: historyDebouncedQuery,
        customerNo: historyCustomerFilter,
        offset: historyOffset,
      },
      controller.signal
    )
    return () => controller.abort()
  }, [
    activeTab,
    historyStatus,
    historyDebouncedQuery,
    historyCustomerFilter,
    historyOffset,
    loadHistory,
    permissions.canAccessUnifiedOrders,
  ])

  const clearSelection = React.useCallback(() => {
    setSelectedCustomerNo(null)
    setSelectedCustomerCanCollect(true)
    setDraftByOrderId({})
    setCreateError(null)
  }, [])

  const toggleQueueOrder = (
    group: AdminOrderProgressQueueCustomerGroup,
    order: AdminOrderProgressQueueItem
  ) => {
    setCreateError(null)
    const isSwitchingCustomer =
      selectedCustomerNo !== null &&
      selectedCustomerNo !== group.customer_no &&
      Object.keys(draftByOrderId).length > 0

    if (isSwitchingCustomer) {
      setSelectedCustomerNo(group.customer_no)
      setSelectedCustomerCanCollect(group.can_collect)
      setDraftByOrderId({
        [order.order_id]: createDraftFromQueueItem(
          order,
          group.can_collect,
          progressPaymentEnabled
        ),
      })
      toast.info(
        t(
          `已切换至客户 ${group.customer_no}（单条推进链仅限同一客户）`,
          `Switched selection to ${group.customer_no} (one customer per link).`
        )
      )
      return
    }

    setDraftByOrderId((prev) => {
      if (prev[order.order_id]) {
        const next = { ...prev }
        delete next[order.order_id]
        if (Object.keys(next).length === 0) {
          setSelectedCustomerNo(null)
        }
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
      setSelectedCustomerNo(group.customer_no)
      setSelectedCustomerCanCollect(group.can_collect)
      return {
        ...prev,
        [order.order_id]: createDraftFromQueueItem(
          order,
          group.can_collect,
          progressPaymentEnabled
        ),
      }
    })
  }

  const toggleSelectAllForCustomer = (group: AdminOrderProgressQueueCustomerGroup) => {
    setCreateError(null)
    const capOrders = group.orders.slice(0, PROGRESS_LINK_MAX_ITEMS)
    const allSelected =
      selectedCustomerNo === group.customer_no &&
      capOrders.length > 0 &&
      capOrders.every((o) => Boolean(draftByOrderId[o.order_id]))

    if (allSelected) {
      clearSelection()
      return
    }

    const switching =
      selectedCustomerNo !== null &&
      selectedCustomerNo !== group.customer_no &&
      Object.keys(draftByOrderId).length > 0

    const nextDrafts: Record<string, ProgressLinkOrderDraft> = {}
    for (const order of capOrders) {
      nextDrafts[order.order_id] =
        draftByOrderId[order.order_id] ??
        createDraftFromQueueItem(order, group.can_collect, progressPaymentEnabled)
    }
    setSelectedCustomerNo(group.customer_no)
    setSelectedCustomerCanCollect(group.can_collect)
    setDraftByOrderId(nextDrafts)

    if (switching) {
      toast.info(
        t(
          `已切换至客户 ${group.customer_no}（单条推进链仅限同一客户）`,
          `Switched selection to ${group.customer_no} (one customer per link).`
        )
      )
    } else if (group.orders.length > PROGRESS_LINK_MAX_ITEMS) {
      toast.info(
        t(
          `已选中前 ${PROGRESS_LINK_MAX_ITEMS} 笔订单（单条推进链上限）`,
          `Selected first ${PROGRESS_LINK_MAX_ITEMS} orders (maximum per link).`
        )
      )
    }
  }

  const updateQueueDraft = (
    group: AdminOrderProgressQueueCustomerGroup,
    order: AdminOrderProgressQueueItem,
    patch: Partial<ProgressLinkOrderDraft>
  ) => {
    setCreateError(null)
    const isSwitchingCustomer =
      selectedCustomerNo !== null &&
      selectedCustomerNo !== group.customer_no &&
      Object.keys(draftByOrderId).length > 0

    if (isSwitchingCustomer) {
      const base = createDraftFromQueueItem(order, group.can_collect, progressPaymentEnabled)
      setSelectedCustomerNo(group.customer_no)
      setSelectedCustomerCanCollect(group.can_collect)
      setDraftByOrderId({ [order.order_id]: { ...base, ...patch } })
      toast.info(
        t(
          `已切换至客户 ${group.customer_no}（单条推进链仅限同一客户）`,
          `Switched selection to ${group.customer_no} (one customer per link).`
        )
      )
      return
    }

    setSelectedCustomerNo(group.customer_no)
    setSelectedCustomerCanCollect(group.can_collect)
    setDraftByOrderId((prev) => {
      const base =
        prev[order.order_id] ??
        createDraftFromQueueItem(order, group.can_collect, progressPaymentEnabled)
      return {
        ...prev,
        [order.order_id]: { ...base, ...patch },
      }
    })
  }

  const handleDismissQueueItem = async (order: AdminOrderProgressQueueItem) => {
    if (dismissingOrderId) return
    setDismissingOrderId(order.order_id)
    try {
      await adminApi.dismissOrderProgressQueueItem(order.order_id)
      toast.success(t(`已忽略 ${order.order_no}`, `Dismissed ${order.order_no}`))
      setDraftByOrderId((prev) => {
        if (!prev[order.order_id]) return prev
        const next = { ...prev }
        delete next[order.order_id]
        if (Object.keys(next).length === 0) setSelectedCustomerNo(null)
        return next
      })
      if (activeTab !== 'history') {
        void loadQueue({
          status: activeTab,
          bucket: bucketFilter,
          q: debouncedQuery,
          offset: queueOffset,
        })
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'PROGRESS_NOT_PENDING') {
        toast.info(t('该订单状态已变更，正在刷新列表', 'Status changed, refreshing queue.'))
        if (activeTab !== 'history') {
          void loadQueue({
            status: activeTab,
            bucket: bucketFilter,
            q: debouncedQuery,
            offset: queueOffset,
          })
        }
      } else {
        toast.error(
          err instanceof Error ? err.message : t('忽略失败，请重试', 'Failed to dismiss item.')
        )
      }
    } finally {
      setDismissingOrderId(null)
    }
  }

  const orderedSelectedDrafts = React.useMemo(() => {
    const out: ProgressLinkOrderDraft[] = []
    const seen = new Set<string>()
    for (const group of groups) {
      if (selectedCustomerNo && group.customer_no !== selectedCustomerNo) continue
      for (const order of group.orders) {
        const draft = draftByOrderId[order.order_id]
        if (draft) {
          out.push(draft)
          seen.add(order.order_id)
        }
      }
    }
    for (const draft of Object.values(draftByOrderId)) {
      if (!seen.has(draft.order_id)) out.push(draft)
    }
    return out
  }, [groups, selectedCustomerNo, draftByOrderId])

  const selectionSummary = React.useMemo(
    () =>
      summarizeProgressDraft(
        orderedSelectedDrafts,
        selectedCustomerCanCollect,
        progressPaymentEnabled
      ),
    [orderedSelectedDrafts, selectedCustomerCanCollect, progressPaymentEnabled]
  )

  const handleGenerateFromQueue = async () => {
    if (orderedSelectedDrafts.length === 0 || !selectedCustomerNo) return
    setCreateError(null)
    const built = buildProgressLinkCreatePayload({
      drafts: orderedSelectedDrafts,
      canCollect: selectedCustomerCanCollect,
      paymentEnabled: progressPaymentEnabled,
      ttlDays: PROGRESS_LINK_DEFAULT_TTL_DAYS,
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
        customerNo: selectedCustomerNo,
        itemCount: orderedSelectedDrafts.length,
        totalAmountCents: built.totalAmountCents,
        includesStandard: orderedSelectedDrafts.some(d => d.fulfillment_mode === 'standard'),
        orderNumbers: orderedSelectedDrafts.map((d) => d.order_no).filter(Boolean),
      })
      toast.success(t('推进短链已生成', 'Progress short link created.'))
      clearSelection()
      if (activeTab !== 'history') {
        void loadQueue({
          status: activeTab,
          bucket: bucketFilter,
          q: debouncedQuery,
          offset: queueOffset,
        })
      }
    } catch (err) {
      setCreateError(
        err instanceof Error
          ? err.message
          : t('生成推进短链失败，请重试', 'Failed to generate progress link.')
      )
    } finally {
      setCreating(false)
    }
  }

  // Manual Launch handlers
  const handleManualSearch = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmed = manualQuery.trim()
    if (!trimmed) {
      setManualSearchError(
        t('请输入客户编号、邮箱、姓名或精确订单号', 'Enter CUS ID, email, name, or order number.')
      )
      return
    }
    setManualSearching(true)
    setManualSearchError(null)
    setManualHasSearched(true)
    setManualCustomerNo(null)
    setManualOrdersData(null)
    setManualDrafts({})
    setManualCreateError(null)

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

      const exactMatch = findExactMatchedOrderFromSearch(trimmed, progressRes.customers || [])
      const merged = mergeProgressCustomerCandidates(
        progressRes.customers || [],
        profileRes.profiles || []
      )
      setManualCandidates(merged)

      if (exactMatch) {
        void loadManualCustomerOrders(exactMatch.customer_no, exactMatch.order_id)
      } else if (merged.length === 1) {
        void loadManualCustomerOrders(merged[0].customer_no)
      }
    } catch (err) {
      setManualCandidates([])
      setManualSearchError(
        err instanceof Error ? err.message : t('搜索失败，请重试', 'Search failed.')
      )
    } finally {
      setManualSearching(false)
    }
  }

  const toggleManualOrder = (order: AdminProgressOrderDetail) => {
    if (!manualOrdersData) return
    setManualCreateError(null)
    setManualDrafts((prev) => {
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
        [order.order_id]: createInitialOrderDraft(
          order,
          manualOrdersData.can_collect,
          progressPaymentEnabled
        ),
      }
    })
  }

  const updateManualDraft = (
    order: AdminProgressOrderDetail,
    patch: Partial<ProgressLinkOrderDraft>
  ) => {
    if (!manualOrdersData) return
    setManualCreateError(null)
    setManualDrafts((prev) => {
      const base =
        prev[order.order_id] ??
        createInitialOrderDraft(order, manualOrdersData.can_collect, progressPaymentEnabled)
      return {
        ...prev,
        [order.order_id]: { ...base, ...patch },
      }
    })
  }

  const orderedManualDrafts = React.useMemo(() => {
    if (!manualOrdersData) return []
    const out: ProgressLinkOrderDraft[] = []
    for (const order of manualOrdersData.orders) {
      const draft = manualDrafts[order.order_id]
      if (draft) out.push(draft)
    }
    return out
  }, [manualOrdersData, manualDrafts])

  const manualSummary = React.useMemo(
    () =>
      summarizeProgressDraft(
        orderedManualDrafts,
        manualOrdersData?.can_collect ?? false,
        progressPaymentEnabled
      ),
    [orderedManualDrafts, manualOrdersData?.can_collect, progressPaymentEnabled]
  )

  const handleGenerateFromManual = async () => {
    if (!manualOrdersData || orderedManualDrafts.length === 0) return
    setManualCreateError(null)
    const built = buildProgressLinkCreatePayload({
      drafts: orderedManualDrafts,
      canCollect: manualOrdersData.can_collect,
      paymentEnabled: progressPaymentEnabled,
      ttlDays: PROGRESS_LINK_DEFAULT_TTL_DAYS,
      createShortLink: true,
    })
    if (!built.ok) {
      setManualCreateError(t(built.errorZh, built.errorEn))
      return
    }
    setManualCreating(true)
    try {
      const response = await adminApi.createOrderProgressLink(built.payload)
      setGenerated({
        response,
        customerNo: manualOrdersData.customer_no,
        itemCount: orderedManualDrafts.length,
        totalAmountCents: built.totalAmountCents,
        includesStandard: orderedManualDrafts.some(d => d.fulfillment_mode === 'standard'),
        orderNumbers: orderedManualDrafts.map((d) => d.order_no).filter(Boolean),
      })
      setManualOpen(false)
      setManualDrafts({})
      toast.success(t('推进短链已生成', 'Progress short link created.'))
      if (activeTab === 'history') {
        void loadHistory({
          status: historyStatus,
          q: historyDebouncedQuery,
          customerNo: historyCustomerFilter,
          offset: 0,
        })
        setHistoryOffset(0)
      } else {
        void loadQueue({
          status: activeTab,
          bucket: bucketFilter,
          q: debouncedQuery,
          offset: queueOffset,
        })
      }
    } catch (err) {
      setManualCreateError(
        err instanceof Error
          ? err.message
          : t('生成推进短链失败，请重试', 'Failed to generate progress link.')
      )
    } finally {
      setManualCreating(false)
    }
  }

  const handleConfirmRevokeLink = async () => {
    if (!revokeConfirmTarget || revokingId) return
    const target = revokeConfirmTarget
    setRevokingId(target.link_id)
    try {
      await adminApi.revokeOrderProgressLink(target.link_id)
      toast.success(t('该推进短链已停用', 'Progress link revoked.'))
      setRevokeConfirmTarget(null)
      void loadHistory({
        status: historyStatus,
        q: historyDebouncedQuery,
        customerNo: historyCustomerFilter,
        offset: historyOffset,
      })
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'SHORTLINK_REVOKE_FAILED') {
        toast.error(
          t(
            '推进页已失效，但短链回收暂未完成，请再次点击停用重试',
            'Progress link revoked, but short link revocation failed. Retry revoke.'
          )
        )
        setRevokeConfirmTarget(null)
        void loadHistory({
          status: historyStatus,
          q: historyDebouncedQuery,
          customerNo: historyCustomerFilter,
          offset: historyOffset,
        })
      } else {
        toast.error(
          err instanceof Error ? err.message : t('停用失败，请重试', 'Failed to revoke link.')
        )
      }
    } finally {
      setRevokingId(null)
    }
  }

  if (!permissions.canAccessUnifiedOrders) {
    return (
      <div className="mx-auto max-w-xl py-10" data-testid="order-progress-forbidden">
        <div className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-6 space-y-2 dark:border-border dark:bg-card">
          <div className="flex items-center gap-2 text-base font-semibold text-[#0B0B0B] dark:text-foreground">
            <ShieldAlert className="h-5 w-5 text-amber-600" />
            {t('无权访问订单推进', 'Access Restricted')}
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              '请联系超级管理员开通产品订单或定制履约权限。',
              'Your account requires product or custom order permission to access Order Progress.'
            )}
          </p>
        </div>
      </div>
    )
  }

  const generatedShareUrl = generated ? resolvePreferredShareUrl(generated.response) : ''
  const generatedMessage = generated
    ? buildCustomerProgressMessage({
        url: generatedShareUrl,
        itemCount: generated.itemCount,
        totalAmountCents: generated.totalAmountCents,
        orderNumbers: generated.orderNumbers,
        includesStandard: generated.includesStandard,
      })
    : ''

  const queuePage = Math.floor(queueOffset / QUEUE_PAGE_SIZE) + 1
  const queueTotalPages = Math.max(1, Math.ceil(totalQueueCustomers / QUEUE_PAGE_SIZE))
  const historyPage = Math.floor(historyOffset / HISTORY_PAGE_SIZE) + 1
  const historyTotalPages = Math.max(1, Math.ceil(historyTotalCount / HISTORY_PAGE_SIZE))

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-6" data-testid="order-progress-page">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-[#0B0B0B] dark:text-foreground">
          {t('订单推进', 'Order Progress')}
        </h1>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-background"
            disabled={activeTab === 'history' ? historyLoading : queueLoading}
            onClick={() => {
              if (activeTab === 'history') {
                void loadHistory({
                  status: historyStatus,
                  q: historyDebouncedQuery,
                  customerNo: historyCustomerFilter,
                  offset: historyOffset,
                })
              } else {
                void loadQueue({
                  status: activeTab,
                  bucket: bucketFilter,
                  q: debouncedQuery,
                  offset: queueOffset,
                })
              }
            }}
            data-testid="order-progress-refresh-btn"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${(activeTab === 'history' ? historyLoading : queueLoading) ? 'animate-spin' : ''}`}
            />
            {t('刷新', 'Refresh')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="border-[#0B0B0B] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-foreground dark:bg-background dark:text-foreground"
            onClick={() => {
              setManualOpen(true)
              setManualCreateError(null)
            }}
            data-testid="open-manual-launch-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('手动补充发起', 'Manual Launch')}
          </Button>
        </div>
      </div>

      {/* Generated Link Result Banner (only 1 short link + copy + copy message + preview) */}
      {generated ? (
        <section
          data-testid="generated-progress-link-result"
          className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-3 dark:border-primary dark:bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
              <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              <span>{t('推进短链已生成', 'Progress Short Link Ready')}</span>
              <span className="font-mono text-xs font-normal text-muted-foreground">
                {generated.customerNo} · {generated.itemCount} {t('单', 'orders')}
                {generated.totalAmountCents > 0
                  ? ` · ${formatMoney(generated.totalAmountCents, 'usd')}`
                  : progressPaymentEnabled
                    ? ` · ${t('$0 确认', '$0 Confirm')}`
                    : ` · ${t('纯进度通知', 'Progress Notice')}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setGenerated(null)}
              aria-label={t('关闭结果栏', 'Dismiss result')}
              className="rounded p-1 text-muted-foreground hover:bg-[#F7F6F3] hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 dark:border-border dark:bg-muted/40">
            <span
              data-testid="generated-short-url"
              className="break-all font-mono text-sm font-semibold text-[#0B0B0B] dark:text-foreground"
            >
              {generatedShareUrl}
            </span>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                size="sm"
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                onClick={() =>
                  void copyText(
                    generatedShareUrl,
                    'gen-url',
                    t('推进短链已复制', 'Short link copied')
                  )
                }
                data-testid="generated-copy-url-btn"
              >
                {copiedKey === 'gen-url' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {t('复制短链', 'Copy Link')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="border-[#E5E2DC] bg-[#FFFFFF]"
                onClick={() =>
                  void copyText(
                    generatedMessage,
                    'gen-msg',
                    t('英文消息模板已复制', 'Message copied')
                  )
                }
                data-testid="generated-copy-msg-btn"
              >
                {copiedKey === 'gen-msg' ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <MessageSquareText className="h-3.5 w-3.5" />
                )}
                {t('复制英文消息', 'Copy Message')}
              </Button>
              <Button
                asChild
                type="button"
                size="sm"
                variant="outline"
                className="border-[#E5E2DC] bg-[#FFFFFF]"
                data-testid="generated-preview-link"
              >
                <a href={generatedShareUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t('预览', 'Preview')}
                </a>
              </Button>
            </div>
          </div>

          <p
            data-testid="generated-message-preview"
            className="text-xs leading-relaxed text-muted-foreground"
          >
            {generatedMessage}
          </p>
        </section>
      ) : null}

      {/* Top Status Tabs */}
      <div
        role="tablist"
        aria-label={t('推进队列状态', 'Order progress tabs')}
        className="flex flex-wrap items-center gap-1.5 border-b border-[#E5E2DC] pb-3 dark:border-border"
      >
        {(
          [
            { key: 'pending', labelZh: '待通知', labelEn: 'Pending', count: counts.pending },
            {
              key: 'notified',
              labelZh: '已通知待确认',
              labelEn: 'Notified',
              count: counts.notified,
            },
            { key: 'confirmed', labelZh: '已确认', labelEn: 'Confirmed', count: counts.confirmed },
            { key: 'history', labelZh: '全部已发记录', labelEn: 'Issued History', count: null },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`progress-tab-${tab.key}`}
              onClick={() => {
                setActiveTab(tab.key)
                if (tab.key !== 'history') {
                  setQueueOffset(0)
                  clearSelection()
                }
              }}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                active
                  ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white dark:border-primary dark:bg-primary dark:text-primary-foreground'
                  : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-border dark:bg-card dark:text-foreground'
              }`}
            >
              <span>{t(tab.labelZh, tab.labelEn)}</span>
              {tab.count !== null ? (
                <span
                  data-testid={`progress-tab-count-${tab.key}`}
                  className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-[#F7F6F3] text-[#0B0B0B] dark:bg-muted dark:text-foreground'
                  }`}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      {/* QUEUE TABS (pending / notified / confirmed) */}
      {activeTab !== 'history' ? (
        <div className="space-y-4">
          {/* Bucket Filter Strip + Search Box */}
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div
              className="flex flex-wrap items-center gap-1.5"
              data-testid="progress-bucket-filters"
            >
              {NOTIFY_BUCKET_FILTER_OPTIONS.map((opt) => {
                const active = bucketFilter === opt.value
                const bucketCount =
                  opt.value === 'all' ? counts.pending : (counts.by_bucket[opt.value] ?? 0)
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`bucket-filter-${opt.value}`}
                    onClick={() => {
                      setBucketFilter(opt.value)
                      setQueueOffset(0)
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white dark:border-primary dark:bg-primary dark:text-primary-foreground'
                        : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:border-[#0B0B0B]/50 hover:bg-[#F7F6F3] dark:border-border dark:bg-card dark:text-foreground'
                    }`}
                  >
                    <span>{t(opt.labelZh, opt.labelEn)}</span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        active ? 'text-white/80' : 'text-muted-foreground'
                      }`}
                    >
                      {bucketCount}
                    </span>
                  </button>
                )
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                setDebouncedQuery(searchInput.trim())
                setQueueOffset(0)
              }}
              className="relative w-full md:w-80"
            >
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t('搜客户名 / 邮箱 / CUS / 订单号...', 'Search name, email, CUS, order...')}
                className="h-9 border-[#E5E2DC] bg-[#FFFFFF] pl-9 pr-8 text-xs dark:border-border dark:bg-background"
                data-testid="queue-search-input"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('')
                    setDebouncedQuery('')
                    setQueueOffset(0)
                  }}
                  aria-label={t('清空搜索', 'Clear search')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </form>
          </div>

          {queueError ? (
            <Alert variant="destructive" data-testid="queue-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
              <AlertDescription>{queueError}</AlertDescription>
            </Alert>
          ) : null}

          {createError ? (
            <Alert variant="destructive" data-testid="queue-create-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('无法生成推进短链', 'Unable to Create Link')}</AlertTitle>
              <AlertDescription>{createError}</AlertDescription>
            </Alert>
          ) : null}

          {/* Customer Grouped Cards */}
          {queueLoading && groups.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-40 w-full rounded-xl" />
              <Skeleton className="h-40 w-full rounded-xl" />
            </div>
          ) : groups.length === 0 ? (
            <div
              data-testid="queue-empty-state"
              className="rounded-xl border border-dashed border-[#E5E2DC] bg-[#FFFFFF] px-6 py-12 text-center space-y-2 dark:border-border dark:bg-card"
            >
              <p className="text-sm font-medium text-[#0B0B0B] dark:text-foreground">
                {activeTab === 'pending'
                  ? t('当前没有待通知的订单', 'No orders pending notification')
                  : activeTab === 'notified'
                    ? t('当前没有已通知待确认的订单', 'No orders awaiting confirmation')
                    : t('暂无已确认订单', 'No confirmed orders')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  '上传新的阶段素材或新版本后将自动出现在此队列；也可点击右上角「手动补充发起」。',
                  'New stage media or versions appear here automatically, or use Manual Launch.'
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-4" data-testid="queue-customer-groups">
              {groups.map((group) => {
                const capOrders = group.orders.slice(0, PROGRESS_LINK_MAX_ITEMS)
                const groupAllSelected =
                  selectedCustomerNo === group.customer_no &&
                  capOrders.length > 0 &&
                  capOrders.every((o) => Boolean(draftByOrderId[o.order_id]))
                const groupSelectedCount =
                  selectedCustomerNo === group.customer_no
                    ? group.orders.filter((o) => Boolean(draftByOrderId[o.order_id])).length
                    : 0

                return (
                  <section
                    key={group.customer_no}
                    data-testid={`customer-group-card-${group.customer_no}`}
                    className={`rounded-xl border bg-[#FFFFFF] overflow-hidden dark:bg-card ${
                      groupSelectedCount > 0
                        ? 'border-[#0B0B0B] dark:border-primary'
                        : 'border-[#E5E2DC] dark:border-border'
                    }`}
                  >
                    {/* Customer Card Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3 dark:border-border dark:bg-muted/30">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-[#0B0B0B] dark:text-foreground truncate">
                          {group.customer_name || group.customer_email || group.customer_no}
                        </span>
                        <span className="rounded bg-[#0B0B0B] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                          {group.customer_no}
                        </span>
                        {group.customer_name && group.customer_email ? (
                          <span className="text-xs text-muted-foreground truncate">
                            {group.customer_email}
                          </span>
                        ) : null}
                        {progressPaymentEnabled && !group.can_collect ? (
                          <Badge
                            variant="warning"
                            className="text-[11px]"
                            data-testid={`group-zero-only-${group.customer_no}`}
                          >
                            {t('仅支持 $0 确认', '$0 Confirm Only')}
                          </Badge>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {group.orders.length} {t('单', 'orders')}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-xs hover:border-[#0B0B0B]"
                          onClick={() => toggleSelectAllForCustomer(group)}
                          data-testid={`group-select-all-${group.customer_no}`}
                        >
                          {groupAllSelected
                            ? t('取消全选', 'Deselect All')
                            : t('本客全选', 'Select All')}
                        </Button>
                      </div>
                    </div>

                    {/* Orders inside Customer Group */}
                    <div className="divide-y divide-[#E5E2DC] dark:divide-border">
                      {group.orders.map((order) => {
                        const selected = Boolean(draftByOrderId[order.order_id])
                        const activeDraft =
                          draftByOrderId[order.order_id] ??
                          createDraftFromQueueItem(order, group.can_collect, progressPaymentEnabled)
                        const lockedZero = isOrderCollectionLocked(
                          group.can_collect,
                          order.grand_total_cents,
                          progressPaymentEnabled
                        )
                        const isUnpriced = order.grand_total_cents === null
                        const parsedCents = lockedZero
                          ? 0
                          : parseProgressAmountCents(activeDraft.amount_input)
                        const isOverRemaining =
                          !lockedZero &&
                          checkDraftExceedsRemaining(parsedCents, order.remaining_cents)
                        const thumbUrl = isSafePreviewThumbnailUrl(order.preview_url)
                        const triggerMeta = translateTriggerSource(order.trigger_source)
                        const bucketLabel = formatNotifyBucketBadge(
                          order.notify_bucket,
                          order.version_no,
                          locale === 'en' ? 'en' : 'zh'
                        )
                        const thresholdGap = computeThresholdShortfallCents(order)
                        const liveChatBadge = stageLiveChatNoticeEnabled
                          ? resolveQueueRowLiveChatBadge(order)
                          : null
                        const suggestedInput =
                          activeDraft.suggested_amount_input ??
                          createDraftFromQueueItem(order, group.can_collect, progressPaymentEnabled)
                            .suggested_amount_input ??
                          '0'

                        return (
                          <div
                            key={order.order_id}
                            data-testid={`queue-order-row-${order.order_id}`}
                            className={`flex flex-col gap-3 px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between transition-colors ${
                              selected ? 'bg-[#F7F6F3]/80 dark:bg-muted/30' : ''
                            }`}
                          >
                            {/* Left: Checkbox + Thumbnail + Order Info */}
                            <div className="flex items-start gap-3 min-w-0 flex-1">
                              <Checkbox
                                checked={selected}
                                onCheckedChange={() => toggleQueueOrder(group, order)}
                                aria-label={t(`选择订单 ${order.order_no}`, `Select ${order.order_no}`)}
                                data-testid={`queue-order-checkbox-${order.order_id}`}
                                className="mt-1"
                              />

                              {thumbUrl ? (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img
                                  src={thumbUrl}
                                  alt={order.title}
                                  className="h-12 w-12 shrink-0 rounded-lg border border-[#E5E2DC] bg-[#F5F4F1] p-0.5 object-contain"
                                />
                              ) : (
                                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground">
                                  <Gem className="h-4 w-4" />
                                </div>
                              )}

                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-xs font-semibold text-[#0B0B0B] dark:text-foreground tabular-nums">
                                    {order.order_no}
                                  </span>
                                  <span
                                    className="truncate text-sm font-medium text-[#0B0B0B] dark:text-foreground max-w-[260px]"
                                    title={order.title}
                                  >
                                    {order.title}
                                  </span>
                                  <span
                                    data-testid={`queue-order-bucket-${order.order_id}`}
                                    className="inline-flex items-center rounded-full bg-[#0B0B0B] px-2 py-0.5 text-[11px] font-medium text-white tabular-nums"
                                  >
                                    {order.fulfillment_mode === 'standard' ? t('标品 · ', 'Standard · ') : null}
                                    {bucketLabel}
                                  </span>
                                  <span className="inline-flex items-center rounded-full border border-[#E5E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[11px] text-muted-foreground dark:border-border dark:bg-background">
                                    {t(triggerMeta.zh, triggerMeta.en)}
                                  </span>
                                  {liveChatBadge ? (
                                    liveChatBadge.clickable ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLiveChatModal({
                                            open: true,
                                            orderId: order.order_id,
                                            stageBucket: order.notify_bucket,
                                            versionNo: order.version_no,
                                          })
                                        }
                                        data-testid={`queue-live-chat-badge-${order.order_id}`}
                                        data-live-chat-kind={liveChatBadge.kind}
                                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${liveChatBadge.className}`}
                                      >
                                        {t(liveChatBadge.zh, liveChatBadge.en)}
                                      </button>
                                    ) : (
                                      <span
                                        data-testid={`queue-live-chat-badge-${order.order_id}`}
                                        data-live-chat-kind={liveChatBadge.kind}
                                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${liveChatBadge.className}`}
                                      >
                                        {t(liveChatBadge.zh, liveChatBadge.en)}
                                      </span>
                                    )
                                  ) : null}
                                </div>

                                {/* Money summary line */}
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                                  <span>
                                    {t('总价', 'Total')}{' '}
                                    <strong className="font-medium text-[#0B0B0B] dark:text-foreground">
                                      {order.grand_total_cents !== null
                                        ? formatBigIntUsd(order.grand_total_cents)
                                        : t('未定价', 'Unpriced')}
                                    </strong>
                                  </span>
                                  <span>
                                    {t('已付', 'Paid')}{' '}
                                    <strong className="font-medium text-[#0B0B0B] dark:text-foreground">
                                      {formatBigIntUsd(order.total_paid_cents)}
                                    </strong>
                                  </span>
                                  {progressPaymentEnabled &&
                                  order.threshold_status === 'below_threshold' &&
                                  thresholdGap !== null &&
                                  thresholdGap > 0n ? (
                                    <span className="text-amber-800 dark:text-amber-300 font-medium">
                                      {t('门槛差额', 'Threshold gap')}{' '}
                                      {formatBigIntUsd(thresholdGap)}
                                    </span>
                                  ) : order.remaining_cents !== null ? (
                                    <span>
                                      {t('余款', 'Remaining')}{' '}
                                      <strong className="font-medium text-[#0B0B0B] dark:text-foreground">
                                        {formatBigIntUsd(order.remaining_cents)}
                                      </strong>
                                    </span>
                                  ) : null}
                                  {order.latest_media_at ? (
                                    <span className="text-[11px]">
                                      {formatDateTimeDisplay(order.latest_media_at)}
                                    </span>
                                  ) : null}
                                </div>

                                {/* Notified/Confirmed status detail + quick short URL copy */}
                                {activeTab !== 'pending' &&
                                (order.latest_short_url || order.notified_at || order.confirmed_at) ? (
                                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted-foreground tabular-nums">
                                    {order.notified_at ? (
                                      <span>
                                        {t('通知于', 'Notified')}{' '}
                                        {formatDateTimeDisplay(order.notified_at)}
                                      </span>
                                    ) : null}
                                    {order.confirmed_at ? (
                                      <span className="text-emerald-700 dark:text-emerald-400">
                                        {t('确认于', 'Confirmed')}{' '}
                                        {formatDateTimeDisplay(order.confirmed_at)}
                                      </span>
                                    ) : null}
                                    {order.latest_short_url ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void copyText(
                                            order.latest_short_url!,
                                            `row-url-${order.order_id}`,
                                            t('短链已复制', 'Short link copied')
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 font-mono text-[11px] text-[#0B0B0B] hover:border-[#0B0B0B] cursor-pointer"
                                      >
                                        {copiedKey === `row-url-${order.order_id}` ? (
                                          <Check className="h-3 w-3 text-emerald-700" />
                                        ) : (
                                          <Copy className="h-3 w-3 text-muted-foreground" />
                                        )}
                                        {order.latest_short_url}
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            {/* Right: Suggested Amount Input + $0 Toggle + Live Chat Notice + Dismiss */}
                            {progressPaymentEnabled ||
                            stageLiveChatNoticeEnabled ||
                            activeTab === 'pending' ? (
                              <div className="flex flex-col items-start gap-1.5 pl-7 lg:items-end lg:pl-0 shrink-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  {progressPaymentEnabled ? (
                                    <>
                                      <div className="relative w-28">
                                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                          $
                                        </span>
                                        <Input
                                          type="text"
                                          inputMode="decimal"
                                          disabled={lockedZero}
                                          value={lockedZero ? '0' : activeDraft.amount_input}
                                          onChange={(e) =>
                                            updateQueueDraft(group, order, {
                                              amount_input: e.target.value,
                                            })
                                          }
                                          aria-label={t(
                                            `订单 ${order.order_no} 本次收款金额`,
                                            `Amount for ${order.order_no}`
                                          )}
                                          data-testid={`queue-amount-input-${order.order_id}`}
                                          className={`h-8 bg-[#FFFFFF] pl-6 text-xs font-mono tabular-nums ${
                                            parsedCents === null || isOverRemaining
                                              ? 'border-red-500 focus-visible:ring-red-500'
                                              : 'border-[#E5E2DC]'
                                          }`}
                                        />
                                      </div>

                                      {!lockedZero ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant={parsedCents === 0 ? 'default' : 'outline'}
                                          onClick={() => {
                                            const nextVal =
                                              parsedCents === 0 && suggestedInput !== '0'
                                                ? suggestedInput
                                                : '0'
                                            updateQueueDraft(group, order, { amount_input: nextVal })
                                          }}
                                          data-testid={`queue-zero-toggle-${order.order_id}`}
                                          className={
                                            parsedCents === 0
                                              ? 'h-8 bg-[#0B0B0B] px-2.5 text-xs text-white hover:bg-[#0B0B0B]/90'
                                              : 'h-8 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-xs'
                                          }
                                        >
                                          $0
                                        </Button>
                                      ) : null}
                                    </>
                                  ) : null}

                                  {stageLiveChatNoticeEnabled ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        setLiveChatModal({
                                          open: true,
                                          orderId: order.order_id,
                                          stageBucket: order.notify_bucket,
                                          versionNo: order.version_no,
                                        })
                                      }
                                      data-testid={`queue-send-live-chat-btn-${order.order_id}`}
                                      className="h-8 border-[#0B0B0B] bg-[#FFFFFF] px-2.5 text-xs font-medium text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white dark:border-foreground dark:bg-background dark:text-foreground"
                                    >
                                      <Send className="h-3 w-3" />
                                      {order.live_chat_recipient_mode === 'no_account'
                                        ? t('发邮件通知', 'Send Email Notice')
                                        : t('发 Live Chat 通知', 'Send Live Chat')}
                                    </Button>
                                  ) : null}

                                  {activeTab === 'pending' ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      disabled={dismissingOrderId !== null}
                                      onClick={() => void handleDismissQueueItem(order)}
                                      data-testid={`queue-dismiss-btn-${order.order_id}`}
                                      className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                                    >
                                      {dismissingOrderId === order.order_id
                                        ? t('忽略中...', 'Dismissing...')
                                        : t('忽略', 'Dismiss')}
                                    </Button>
                                  ) : null}
                                </div>

                                {/* Inline hints (only relevant when progress payment collection is enabled) */}
                                {progressPaymentEnabled ? (
                                  isUnpriced ? (
                                    <span
                                      data-testid={`queue-unpriced-hint-${order.order_id}`}
                                      className="text-[11px] text-amber-800 dark:text-amber-300"
                                    >
                                      {t('未定价仅支持 $0 确认', 'Unpriced · $0 confirmation only')}
                                    </span>
                                  ) : !group.can_collect ? (
                                    <span className="text-[11px] text-amber-800 dark:text-amber-300">
                                      {t('缺收款邮箱，仅支持 $0 确认', 'No billing email · $0 only')}
                                    </span>
                                  ) : parsedCents === null ? (
                                    <span className="text-[11px] text-red-600">
                                      {t('金额格式无效', 'Invalid amount')}
                                    </span>
                                  ) : isOverRemaining ? (
                                    <span className="text-[11px] text-red-600">
                                      {t('超出剩余待付金额', 'Exceeds remaining balance')}
                                    </span>
                                  ) : null
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
            </div>
          )}

          {/* Queue Pagination */}
          {totalQueueCustomers > QUEUE_PAGE_SIZE ? (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
                  `第 ${queuePage} / ${queueTotalPages} 页（共 ${totalQueueCustomers} 位客户）`,
                  `Page ${queuePage} of ${queueTotalPages} (${totalQueueCustomers} customers)`
                )}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={queueOffset === 0 || queueLoading}
                  onClick={() => setQueueOffset(Math.max(0, queueOffset - QUEUE_PAGE_SIZE))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={queueOffset + QUEUE_PAGE_SIZE >= totalQueueCustomers || queueLoading}
                  onClick={() => setQueueOffset(queueOffset + QUEUE_PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          ) : null}

          {/* Single In-Flow Sticky Action Bar */}
          {orderedSelectedDrafts.length > 0 ? (
            <div
              data-testid="order-progress-action-bar"
              className="sticky bottom-4 z-20 rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] px-4 py-3 shadow-sm dark:border-primary dark:bg-card"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="rounded bg-[#0B0B0B] px-2 py-0.5 font-mono text-xs font-semibold text-white">
                    {selectedCustomerNo}
                  </span>
                  <span className="font-medium text-[#0B0B0B] dark:text-foreground tabular-nums">
                    {t(
                      `已选 ${selectionSummary.selectedCount} 单`,
                      `${selectionSummary.selectedCount} selected`
                    )}
                  </span>
                  {progressPaymentEnabled ? (
                    <>
                      <span className="text-muted-foreground tabular-nums">
                        {t('本次合计', 'Total')}{' '}
                        <strong className="text-base font-semibold text-[#0B0B0B] dark:text-foreground">
                          {selectionSummary.totalAmountCents > 0
                            ? formatMoney(selectionSummary.totalAmountCents, 'usd')
                            : '$0'}
                        </strong>
                      </span>
                      {selectionSummary.hasInvalidAmount ? (
                        <span className="text-xs font-medium text-red-600">
                          {t('请修正无效金额', 'Fix invalid amount')}
                        </span>
                      ) : selectionSummary.overRemainingCount > 0 ? (
                        <span className="text-xs font-medium text-red-600">
                          {t('有订单超出剩余待付金额', 'Amount exceeds remaining balance')}
                        </span>
                      ) : null}
                    </>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="border-[#E5E2DC]"
                    disabled={creating}
                    onClick={clearSelection}
                    data-testid="action-bar-clear-btn"
                  >
                    {t('清空', 'Clear')}
                  </Button>
                  {stageLiveChatNoticeEnabled &&
                  resolveBatchSelectionState(orderedSelectedDrafts.length) === 'ready' ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        setBatchStageNoticeModal({
                          open: true,
                          orderIds: orderedSelectedDrafts.map((d) => d.order_id),
                        })
                      }
                      className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                      data-testid="batch-stage-notice-btn"
                    >
                      <Layers className="h-3.5 w-3.5" />
                      {t(
                        `批量发阶段通知（${orderedSelectedDrafts.length} 单）`,
                        `Batch Stage Notice (${orderedSelectedDrafts.length})`
                      )}
                    </Button>
                  ) : stageLiveChatNoticeEnabled &&
                    resolveBatchSelectionState(orderedSelectedDrafts.length) === 'too_many' ? (
                    <span
                      data-testid="batch-stage-notice-limit-hint"
                      className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900"
                    >
                      {t(
                        `批量阶段通知单次最多 ${MAX_BATCH_STAGE_NOTICES} 单`,
                        `Batch stage notice supports up to ${MAX_BATCH_STAGE_NOTICES} orders`
                      )}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      creating ||
                      selectionSummary.hasInvalidAmount ||
                      selectionSummary.overRemainingCount > 0
                    }
                    onClick={() => void handleGenerateFromQueue()}
                    className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                    data-testid="generate-progress-link-btn"
                  >
                    {creating ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    {creating
                      ? t('生成中...', 'Generating...')
                      : t('生成推进短链', 'Create Progress Short Link')}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        /* ALL ISSUED HISTORY TAB */
        <div className="space-y-4" data-testid="order-progress-history-tab">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', zh: '全部', en: 'All' },
                  { key: 'active', zh: '有效', en: 'Active' },
                  { key: 'revoked', zh: '已停用', en: 'Revoked' },
                  { key: 'expired', zh: '已过期', en: 'Expired' },
                ] as const
              ).map((opt) => {
                const active = historyStatus === opt.key
                return (
                  <button
                    key={opt.key}
                    type="button"
                    data-testid={`history-status-${opt.key}`}
                    onClick={() => {
                      setHistoryStatus(opt.key)
                      setHistoryOffset(0)
                    }}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                        : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-border dark:bg-card dark:text-foreground'
                    }`}
                  >
                    {t(opt.zh, opt.en)}
                  </button>
                )
              })}

              {historyCustomerFilter ? (
                <span
                  data-testid="history-customer-chip"
                  className="inline-flex items-center gap-1 rounded-full border border-[#0B0B0B] bg-[#F7F6F3] px-2.5 py-1 font-mono text-xs text-[#0B0B0B]"
                >
                  {t('客户:', 'CUS:')} {historyCustomerFilter}
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryCustomerFilter('')
                      setHistoryOffset(0)
                    }}
                    aria-label={t('移除客户筛选', 'Clear customer filter')}
                    className="ml-0.5 hover:text-red-600 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ) : null}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                setHistoryDebouncedQuery(historySearchInput.trim())
                setHistoryOffset(0)
              }}
              className="relative w-full md:w-80"
            >
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={historySearchInput}
                onChange={(e) => setHistorySearchInput(e.target.value)}
                placeholder={t(
                  '搜短链 / 客户 / 订单号 / 标题...',
                  'Search link, customer, order no, title...'
                )}
                className="h-9 border-[#E5E2DC] bg-[#FFFFFF] pl-9 pr-8 text-xs dark:border-border dark:bg-background"
                data-testid="history-search-input"
              />
              {historySearchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setHistorySearchInput('')
                    setHistoryDebouncedQuery('')
                    setHistoryOffset(0)
                  }}
                  aria-label={t('清空搜索', 'Clear search')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </form>
          </div>

          {historyError ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
              <AlertDescription>{historyError}</AlertDescription>
            </Alert>
          ) : null}

          {historyLoading && historyLinks.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          ) : historyLinks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E5E2DC] bg-[#FFFFFF] px-6 py-12 text-center text-sm text-muted-foreground dark:border-border dark:bg-card">
              {t('暂无符合条件的已发推进记录', 'No issued progress links match the current filters.')}
            </div>
          ) : (
            <div className="space-y-3">
              {historyLinks.map((link) => {
                const statusInfo = translateProgressLinkStatus(link.status)
                const canRevoke = link.status === 'active'
                const shareUrl = link.short_url
                const followUpMessage = buildIssuedLinkFollowUpMessage(link)

                return (
                  <div
                    key={link.link_id}
                    data-testid={`progress-history-row-${link.link_id}`}
                    className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 space-y-3 dark:border-border dark:bg-card"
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
                              {t('未绑定短链', 'No short link')}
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
                          <span className="tabular-nums">
                            {link.summary.total_items} {t('单', 'orders')} ·{' '}
                            {t('本次应收', 'Total')}{' '}
                            <strong className="text-[#0B0B0B] dark:text-foreground">
                              {formatMoney(link.summary.total_amount_cents, link.currency_code)}
                            </strong>
                            {link.summary.remaining_amount_cents !== link.summary.total_amount_cents ? (
                              <>
                                {' '}
                                ({t('未结待付', 'Remaining')}{' '}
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
                            {t('创建', 'Created')}: {formatDateTimeDisplay(link.created_at)}
                          </span>
                          <span>
                            {t('有效至', 'Expires')}: {formatDateTimeDisplay(link.expires_at)}
                          </span>
                          <span>
                            {t('操作人', 'By')}: {link.created_by}
                          </span>
                          {link.revoked_at ? (
                            <span className="text-red-600">
                              {t('停用于', 'Revoked')}: {formatDateTimeDisplay(link.revoked_at)}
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
                        {followUpMessage ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="border-[#E5E2DC]"
                            onClick={() =>
                              void copyText(
                                followUpMessage,
                                `msg-${link.link_id}`,
                                t('英文消息已复制', 'Message copied')
                              )
                            }
                            data-testid={`progress-history-copy-msg-${link.link_id}`}
                          >
                            {copiedKey === `msg-${link.link_id}` ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <MessageSquareText className="h-3.5 w-3.5" />
                            )}
                            {t('复制英文消息', 'Copy Message')}
                          </Button>
                        ) : null}
                        {shareUrl && link.status === 'active' ? (
                          <Button
                            asChild
                            type="button"
                            variant="outline"
                            size="sm"
                            className="border-[#E5E2DC]"
                          >
                            <a href={shareUrl} target="_blank" rel="noopener noreferrer">
                              <ExternalLink className="h-3.5 w-3.5" />
                              {t('预览', 'Preview')}
                            </a>
                          </Button>
                        ) : null}
                        {canRevoke ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={revokingId !== null}
                            className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                            onClick={() => setRevokeConfirmTarget(link)}
                            data-testid={`progress-history-revoke-${link.link_id}`}
                          >
                            <Ban className="h-3.5 w-3.5" />
                            {t('停用', 'Revoke')}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* Per-item breakdown */}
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
                            {item.product_title ? (
                              <span className="max-w-[160px] truncate text-muted-foreground">
                                {item.product_title}
                              </span>
                            ) : null}
                            <span className="font-medium text-[#0B0B0B] dark:text-foreground tabular-nums">
                              {itemAmountCents > 0
                                ? formatMoney(itemAmountCents, link.currency_code)
                                : t('$0 确认', '$0 Confirm')}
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

          {historyTotalCount > HISTORY_PAGE_SIZE ? (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
                  `第 ${historyPage} / ${historyTotalPages} 页（共 ${historyTotalCount} 条）`,
                  `Page ${historyPage} of ${historyTotalPages} (${historyTotalCount} total)`
                )}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={historyOffset === 0 || historyLoading}
                  onClick={() => setHistoryOffset(Math.max(0, historyOffset - HISTORY_PAGE_SIZE))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={historyOffset + HISTORY_PAGE_SIZE >= historyTotalCount || historyLoading}
                  onClick={() => setHistoryOffset(historyOffset + HISTORY_PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* Revoke Secondary Confirmation Dialog */}
      <Dialog
        open={revokeConfirmTarget !== null}
        onOpenChange={(open) => {
          if (!open && !revokingId) setRevokeConfirmTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-md bg-[#FFFFFF] border-[#E5E2DC]" data-testid="revoke-confirm-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认停用推进短链？', 'Revoke Progress Short Link?')}</DialogTitle>
            <DialogDescription>
              {t(
                '停用后客户将无法再通过该链接查看进度或付款；尚未确认的订单将自动回到「待通知」队列。',
                'Customers will no longer be able to view progress or pay via this link. Unconfirmed orders will return to Pending.'
              )}
            </DialogDescription>
          </DialogHeader>
          {revokeConfirmTarget?.short_url ? (
            <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 font-mono text-xs text-[#0B0B0B] break-all">
              {revokeConfirmTarget.short_url}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revokingId !== null}
              onClick={() => setRevokeConfirmTarget(null)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revokingId !== null}
              onClick={() => void handleConfirmRevokeLink()}
              data-testid="confirm-revoke-link-btn"
            >
              {revokingId ? t('停用中...', 'Revoking...') : t('确认停用', 'Confirm Revoke')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lightweight Manual Launch Dialog */}
      <Dialog open={manualOpen} onOpenChange={setManualOpen}>
        <DialogContent
          className="sm:max-w-3xl max-h-[85vh] overflow-y-auto bg-[#FFFFFF] border-[#E5E2DC]"
          data-testid="manual-launch-dialog"
        >
          <DialogHeader>
            <DialogTitle>{t('手动补充发起订单推进', 'Manual Order Progress Launch')}</DialogTitle>
            <DialogDescription>
              {stageLiveChatNoticeEnabled
                ? t(
                    '搜索任意客户或精确订单号，选择同一客户订单发送阶段通知或生成推进短链。',
                    'Search any customer or exact order number to send stage notices or create a progress link.'
                  )
                : t(
                    '搜索任意客户或精确订单号，选择同一客户的 1–20 笔订单生成推进短链。',
                    'Search any customer or exact order number to create a progress link for 1–20 orders.'
                  )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <form onSubmit={handleManualSearch} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={manualQuery}
                  onChange={(e) => setManualQuery(e.target.value)}
                  placeholder={t(
                    '输入 CUS 编号 / 邮箱 / 客户名 / 精确订单号...',
                    'Enter CUS ID, email, customer name, or exact order number...'
                  )}
                  className="border-[#E5E2DC] bg-[#FFFFFF] pl-9 text-xs"
                  data-testid="manual-search-input"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={manualSearching}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                data-testid="manual-search-btn"
              >
                {manualSearching ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {t('搜索', 'Search')}
              </Button>
            </form>

            {manualSearchError ? (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{manualSearchError}</AlertDescription>
              </Alert>
            ) : null}

            {manualHasSearched &&
            !manualSearching &&
            !manualSearchError &&
            manualCandidates.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3] px-4 py-6 text-center text-xs text-muted-foreground">
                {t('未找到匹配的客户或订单', 'No matching customer or order found.')}
              </div>
            ) : null}

            {manualCandidates.length > 1 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {manualCandidates.map((cust) => {
                  const active = cust.customer_no === manualCustomerNo
                  return (
                    <button
                      key={cust.customer_no}
                      type="button"
                      onClick={() => void loadManualCustomerOrders(cust.customer_no)}
                      className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                          : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3]'
                      }`}
                    >
                      <div className="font-semibold truncate">
                        {cust.display_name || cust.customer_email || cust.customer_no}
                      </div>
                      <div className={`font-mono text-[11px] ${active ? 'text-white/80' : 'text-muted-foreground'}`}>
                        {cust.customer_no}
                        {cust.customer_email && cust.display_name ? ` · ${cust.customer_email}` : ''}
                      </div>
                    </button>
                  )
                })}
              </div>
            ) : null}

            {manualOrdersLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
              </div>
            ) : manualOrdersError ? (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{manualOrdersError}</AlertDescription>
              </Alert>
            ) : manualOrdersData ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-[#0B0B0B] px-1.5 py-0.5 font-mono font-semibold text-white">
                      {manualOrdersData.customer_no}
                    </span>
                    {manualOrdersData.customer_email ? (
                      <span>{manualOrdersData.customer_email}</span>
                    ) : null}
                    {progressPaymentEnabled && !manualOrdersData.can_collect ? (
                      <Badge variant="warning" className="text-[11px]">
                        {t('仅支持 $0 确认', '$0 Confirm Only')}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="text-muted-foreground tabular-nums">
                    {manualOrdersData.orders.length} {t('单', 'orders')}
                  </span>
                </div>

                {manualOrdersData.orders.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#E5E2DC] px-4 py-6 text-center text-xs text-muted-foreground">
                    {t('该客户暂无可推进订单', 'No eligible orders for this customer.')}
                  </div>
                ) : (
                  <div className="divide-y divide-[#E5E2DC] rounded-lg border border-[#E5E2DC]">
                    {manualOrdersData.orders.map((order) => {
                      const selected = Boolean(manualDrafts[order.order_id])
                      const draft =
                        manualDrafts[order.order_id] ??
                        createInitialOrderDraft(
                          order,
                          manualOrdersData.can_collect,
                          progressPaymentEnabled
                        )
                      const lockedZero = isOrderCollectionLocked(
                        manualOrdersData.can_collect,
                        order.grand_total_cents,
                        progressPaymentEnabled
                      )
                      const isUnpriced = order.grand_total_cents === null
                      const parsedCents = lockedZero
                        ? 0
                        : parseProgressAmountCents(draft.amount_input)
                      const isOver =
                        !lockedZero &&
                        checkDraftExceedsRemaining(parsedCents, order.remaining_cents)
                      const suggested =
                        draft.suggested_amount_input ??
                        createInitialOrderDraft(
                          order,
                          manualOrdersData.can_collect,
                          progressPaymentEnabled
                        ).suggested_amount_input ??
                        '0'

                      return (
                        <div
                          key={order.order_id}
                          data-testid={`manual-order-row-${order.order_id}`}
                          className={`flex flex-col gap-2.5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                            selected ? 'bg-[#F7F6F3]' : ''
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <Checkbox
                              checked={selected}
                              onCheckedChange={() => toggleManualOrder(order)}
                              data-testid={`manual-order-checkbox-${order.order_id}`}
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs font-semibold text-[#0B0B0B]">
                                  {order.order_no}
                                </span>
                                <span className="truncate text-xs font-medium text-[#0B0B0B] max-w-[220px]">
                                  {order.title || order.product_title}
                                </span>
                                {order.fulfillment_mode === 'standard' ? t('标品', 'Standard') : null}
                                {draft.notify_bucket ? (
                                  <span className="text-xs text-[#0B0B0B]">
                                    {formatNotifyBucketBadge(draft.notify_bucket, null, locale === 'en' ? 'en' : 'zh')}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2.5 text-[11px] text-muted-foreground tabular-nums">
                                <span>
                                  {t('总价', 'Total')}{' '}
                                  {order.grand_total_cents !== null
                                    ? formatBigIntUsd(order.grand_total_cents)
                                    : t('未定价', 'Unpriced')}
                                </span>
                                <span>
                                  {t('已付', 'Paid')} {formatBigIntUsd(order.total_paid_cents)}
                                </span>
                                {order.remaining_cents !== null ? (
                                  <span>
                                    {t('余款', 'Remaining')}{' '}
                                    {formatBigIntUsd(order.remaining_cents)}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>

                          {progressPaymentEnabled ? (
                            <div className="flex flex-col items-start gap-1 pl-6 sm:items-end sm:pl-0 shrink-0">
                              <div className="flex items-center gap-1.5">
                                <div className="relative w-24">
                                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                    $
                                  </span>
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    disabled={lockedZero}
                                    value={lockedZero ? '0' : draft.amount_input}
                                    onChange={(e) =>
                                      updateManualDraft(order, { amount_input: e.target.value })
                                    }
                                    className={`h-7 bg-[#FFFFFF] pl-5 text-xs font-mono tabular-nums ${
                                      parsedCents === null || isOver
                                        ? 'border-red-500'
                                        : 'border-[#E5E2DC]'
                                    }`}
                                  />
                                </div>
                                {!lockedZero ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant={parsedCents === 0 ? 'default' : 'outline'}
                                    onClick={() =>
                                      updateManualDraft(order, {
                                        amount_input:
                                          parsedCents === 0 && suggested !== '0' ? suggested : '0',
                                      })
                                    }
                                    className={
                                      parsedCents === 0
                                        ? 'h-7 bg-[#0B0B0B] px-2 text-xs text-white'
                                        : 'h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2 text-xs'
                                    }
                                  >
                                    $0
                                  </Button>
                                ) : null}
                              </div>

                              {isUnpriced ? (
                                <span className="text-[11px] text-amber-800">
                                  {t('未定价仅支持 $0 确认', 'Unpriced · $0 only')}
                                </span>
                              ) : isOver ? (
                                <span className="text-[11px] text-red-600">
                                  {t('超出余款', 'Exceeds remaining')}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}

                {manualCreateError ? (
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>{manualCreateError}</AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}
          </div>

          <DialogFooter className="border-t border-[#E5E2DC] pt-3">
            {(() => {
              const manualNoticeState = stageLiveChatNoticeEnabled
                ? resolveManualStageNoticeState(orderedManualDrafts.length)
                : 'none'
              const handleOpenManualStageNotice = () => {
                if (manualNoticeState === 'single') {
                  const target = orderedManualDrafts[0]
                  if (!target) return
                  setManualOpen(false)
                  setLiveChatModal({
                    open: true,
                    orderId: target.order_id,
                    stageBucket: target.notify_bucket ?? null,
                    versionNo: null,
                  })
                } else if (manualNoticeState === 'batch') {
                  const targetOrderIds = orderedManualDrafts.map((d) => d.order_id)
                  if (targetOrderIds.length < 2) return
                  setManualOpen(false)
                  setBatchStageNoticeModal({
                    open: true,
                    orderIds: targetOrderIds,
                  })
                }
              }

              return (
                <div className="flex w-full flex-col gap-2">
                  {manualNoticeState === 'too_many' ? (
                    <div
                      data-testid="manual-stage-notice-limit-hint"
                      className="rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-1.5 text-xs text-[#0B0B0B]"
                    >
                      {t(
                        `阶段通知单次最多 ${MAX_BATCH_STAGE_NOTICES} 单，推进短链支持 1–${PROGRESS_LINK_MAX_ITEMS} 单`,
                        `Stage notices support up to ${MAX_BATCH_STAGE_NOTICES} orders; progress links support 1–${PROGRESS_LINK_MAX_ITEMS} orders`
                      )}
                    </div>
                  ) : null}
                  <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {orderedManualDrafts.length > 0 ? (
                        <>
                          {t(
                            `已选 ${manualSummary.selectedCount} 单`,
                            `${manualSummary.selectedCount} selected`
                          )}
                          {progressPaymentEnabled ? (
                            <>
                              {' · '}
                              <strong className="text-[#0B0B0B]">
                                {manualSummary.totalAmountCents > 0
                                  ? formatMoney(manualSummary.totalAmountCents, 'usd')
                                  : '$0'}
                              </strong>
                            </>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={manualCreating}
                        onClick={() => setManualOpen(false)}
                      >
                        {t('关闭', 'Close')}
                      </Button>
                      {manualNoticeState === 'single' ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={manualCreating}
                          onClick={handleOpenManualStageNotice}
                          className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                          data-testid="manual-stage-notice-btn"
                        >
                          <MessageSquareText className="h-3.5 w-3.5" />
                          {t('发阶段通知', 'Send Stage Notice')}
                        </Button>
                      ) : manualNoticeState === 'batch' ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={manualCreating}
                          onClick={handleOpenManualStageNotice}
                          className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                          data-testid="manual-batch-stage-notice-btn"
                        >
                          <Layers className="h-3.5 w-3.5" />
                          {t(
                            `批量发阶段通知（${orderedManualDrafts.length} 单）`,
                            `Batch Stage Notice (${orderedManualDrafts.length})`
                          )}
                        </Button>
                      ) : manualNoticeState === 'too_many' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled
                          className="border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground"
                          data-testid="manual-stage-notice-disabled-btn"
                        >
                          <Layers className="h-3.5 w-3.5" />
                          {t(
                            `批量发阶段通知（${orderedManualDrafts.length} 单）`,
                            `Batch Stage Notice (${orderedManualDrafts.length})`
                          )}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          manualCreating ||
                          orderedManualDrafts.length === 0 ||
                          manualSummary.hasInvalidAmount ||
                          manualSummary.overRemainingCount > 0
                        }
                        onClick={() => void handleGenerateFromManual()}
                        className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90"
                        data-testid="manual-generate-btn"
                      >
                        {manualCreating ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        {manualCreating
                          ? t('生成中...', 'Generating...')
                          : t('生成推进短链', 'Create Progress Short Link')}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            })()}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Live Chat Stage Progress Notice Modal */}
      {stageLiveChatNoticeEnabled ? (
        <StageLiveChatNoticeModal
          open={liveChatModal.open}
          onOpenChange={(nextOpen) =>
            setLiveChatModal((prev) => ({ ...prev, open: nextOpen }))
          }
          orderId={liveChatModal.orderId}
          initialStageBucket={liveChatModal.stageBucket}
          initialVersionNo={liveChatModal.versionNo}
          onSent={() => {
            if (activeTab !== 'history') {
              void loadQueue({
                status: activeTab,
                bucket: bucketFilter,
                q: debouncedQuery,
                offset: queueOffset,
              })
            }
          }}
        />
      ) : null}

      {/* Batch Multi-Order Stage Notice Modal */}
      {stageLiveChatNoticeEnabled ? (
        <BatchStageNoticeModal
          open={batchStageNoticeModal.open}
          onOpenChange={(nextOpen) =>
            setBatchStageNoticeModal((prev) => ({
              open: nextOpen,
              orderIds: nextOpen ? prev.orderIds : [],
            }))
          }
          orderIds={batchStageNoticeModal.orderIds}
          onSent={() => {
            if (activeTab !== 'history') {
              void loadQueue({
                status: activeTab,
                bucket: bucketFilter,
                q: debouncedQuery,
                offset: queueOffset,
              })
            }
          }}
        />
      ) : null}
    </div>
  )
}

export default function OrderProgressPage() {
  return (
    <React.Suspense
      fallback={
        <div className="mx-auto max-w-6xl space-y-4">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      }
    >
      <OrderProgressWorkbenchInner />
    </React.Suspense>
  )
}
