'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type {
  CustomOrderDetailResponse,
  CustomOutboxEventRecord,
  CustomRefundRecord,
  OutboxStatus,
  PaymentAnomalyRecord,
  RefundStatus,
  WorkbenchContext,
} from '@/lib/admin-types'
import {
  formatDateTime,
  formatMoney,
  generateIdempotencyKey,
  parseMajorToCents,
  translateAnomalyKind,
  translateAnomalyStatus,
  translateOutboxStatus,
  translateRefundStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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

const PAGE_SIZE = 20
const PENDING_REFUND_STORE_KEY = 'd4u_admin_refund_intents_v2'

interface PersistedRefundIntent {
  orderId: string
  orderNo?: string
  trancheId: string
  amountCents: number
  amountMajor: string
  reason: string
  offlineRef: string
  idempotencyKey: string
  lastStatus?: RefundStatus
  refundNo?: string
}

function readAllPendingRefunds(): Record<string, PersistedRefundIntent> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.sessionStorage.getItem(PENDING_REFUND_STORE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, PersistedRefundIntent>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function findPendingRefund(orderIdOrNo: string, secondaryOrderNo?: string): PersistedRefundIntent | null {
  const map = readAllPendingRefunds()
  const needle = orderIdOrNo.trim()
  if (!needle) return null
  if (map[needle]) return map[needle]
  const upper = needle.toUpperCase()
  const secUpper = secondaryOrderNo?.trim().toUpperCase()
  for (const intent of Object.values(map)) {
    if (
      intent.orderId === needle ||
      (intent.orderNo && intent.orderNo.toUpperCase() === upper) ||
      (secUpper && intent.orderNo && intent.orderNo.toUpperCase() === secUpper)
    ) {
      return intent
    }
  }
  return null
}

function savePendingRefund(intent: PersistedRefundIntent) {
  if (typeof window === 'undefined') return
  try {
    const map = readAllPendingRefunds()
    map[intent.orderId] = intent
    window.sessionStorage.setItem(PENDING_REFUND_STORE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage errors
  }
}

function clearPendingRefund(orderIdOrNo: string) {
  if (typeof window === 'undefined' || !orderIdOrNo.trim()) return
  try {
    const map = readAllPendingRefunds()
    const target = findPendingRefund(orderIdOrNo)
    if (target) delete map[target.orderId]
    delete map[orderIdOrNo.trim()]
    window.sessionStorage.setItem(PENDING_REFUND_STORE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage errors
  }
}

function formatAnomalyAmount(
  amountMinor: number | string | null | undefined,
  currencyCode: string | null | undefined
): string {
  if (amountMinor === null || amountMinor === undefined || amountMinor === '') return '—'
  const num = typeof amountMinor === 'number' ? amountMinor : Number(amountMinor)
  if (!Number.isFinite(num)) return '—'
  return formatMoney(Math.trunc(num), currencyCode || 'usd')
}

export default function FinanceReconciliationPage() {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  // P1-16: Strict authoritative actor.can_admin === true (NEVER fallback to local role when context fails!)
  // Custom-order finance sub-resources (/custom-orders/context, /refunds, /outbox) require BOTH finance role AND custom-orders page access.
  const canAccessCustomFinance = permissions.canAccessFinance && permissions.canAccessCustomOrders
  const [workbenchCtx, setWorkbenchCtx] = React.useState<WorkbenchContext | null>(null)
  const [contextLoading, setContextLoading] = React.useState(true)
  const [contextError, setContextError] = React.useState<string | null>(null)
  const canAdmin = canAccessCustomFinance && workbenchCtx?.actor.can_admin === true

  // Anomalies
  const [anomalies, setAnomalies] = React.useState<PaymentAnomalyRecord[]>([])
  const [anomOffset, setAnomOffset] = React.useState(0)
  const [anomSearchInput, setAnomSearchInput] = React.useState('')
  const [anomQ, setAnomQ] = React.useState('')
  const [anomLoading, setAnomLoading] = React.useState(true)
  const [anomError, setAnomError] = React.useState<string | null>(null)

  // Refunds
  const [refunds, setRefunds] = React.useState<CustomRefundRecord[]>([])
  const [refundsCount, setRefundsCount] = React.useState<number | null>(null)
  const [refundOffset, setRefundOffset] = React.useState(0)
  const [refundStatus, setRefundStatus] = React.useState<'all' | RefundStatus>('all')
  const [refundLoading, setRefundLoading] = React.useState(true)
  const [refundError, setRefundError] = React.useState<string | null>(null)

  // Issue Refund Dialog (P1-15: strict order/tranche binding + refresh-safe direct-entry idempotency)
  const [refundDialogOpen, setRefundDialogOpen] = React.useState(false)
  const [refundOrderId, setRefundOrderId] = React.useState('')
  const [refundOrderDetail, setRefundOrderDetail] = React.useState<CustomOrderDetailResponse | null>(
    null
  )
  const [loadingRefundOrder, setLoadingRefundOrder] = React.useState(false)
  const [refundTrancheId, setRefundTrancheId] = React.useState('')
  const [refundAmountMajor, setRefundAmountMajor] = React.useState('')
  const [refundReason, setRefundReason] = React.useState('')
  const [refundOfflineRef, setRefundOfflineRef] = React.useState('')
  const [refundProviderRef, setRefundProviderRef] = React.useState('')
  const [refundIdemKey, setRefundIdemKey] = React.useState(() => generateIdempotencyKey('refund'))
  const [refundKeyLocked, setRefundKeyLocked] = React.useState(false)
  const [refundReceiptNotice, setRefundReceiptNotice] = React.useState<{
    tone: 'warning' | 'destructive'
    title: string
    message: string
  } | null>(null)
  const [refundSubmitting, setRefundSubmitting] = React.useState(false)
  const refundLookupAbortRef = React.useRef<AbortController | null>(null)
  const refundLookupSeqRef = React.useRef(0)
  const refundOrderInputRef = React.useRef('')
  const refundTrancheInputRef = React.useRef('')

  // Close Pending Refund Confirmation Dialog
  const [closeTarget, setCloseTarget] = React.useState<CustomRefundRecord | null>(null)
  const [closeReason, setCloseReason] = React.useState('')
  const [closingRefundIds, setClosingRefundIds] = React.useState<Set<string>>(new Set())

  // Outbox
  const [outboxEvents, setOutboxEvents] = React.useState<CustomOutboxEventRecord[]>([])
  const [outboxCount, setOutboxCount] = React.useState<number | null>(null)
  const [outboxOffset, setOutboxOffset] = React.useState(0)
  const [outboxStatus, setOutboxStatus] = React.useState<'all' | OutboxStatus>('all')
  const [outboxLoading, setOutboxLoading] = React.useState(true)
  const [outboxError, setOutboxError] = React.useState<string | null>(null)
  const [replayingOutboxIds, setReplayingOutboxIds] = React.useState<Set<string>>(new Set())

  const loadContext = React.useCallback(async () => {
    if (!canAccessCustomFinance) {
      setContextLoading(false)
      setWorkbenchCtx(null)
      setContextError(null)
      return
    }
    setContextLoading(true)
    setContextError(null)
    try {
      const ctx = await adminApi.getCustomContext()
      setWorkbenchCtx(ctx)
    } catch (err) {
      setWorkbenchCtx(null)
      setContextError(err instanceof Error ? err.message : 'Failed to verify admin capabilities')
    } finally {
      setContextLoading(false)
    }
  }, [canAccessCustomFinance])

  React.useEffect(() => {
    void loadContext()
  }, [loadContext])

  const loadAnomalies = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!permissions.canAccessFinance) return { ok: true }
    setAnomLoading(true)
    setAnomError(null)
    try {
      const res = await adminApi.listPaymentAnomalies({
        ...(anomQ.trim() ? { q: anomQ.trim() } : {}),
        limit: PAGE_SIZE,
        offset: anomOffset,
      })
      setAnomalies(res.anomalies || [])
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load payment anomalies'
      setAnomalies([])
      setAnomError(msg)
      return { ok: false, error: msg }
    } finally {
      setAnomLoading(false)
    }
  }, [permissions.canAccessFinance, anomOffset, anomQ])

  const loadRefunds = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!canAccessCustomFinance) {
      setRefundLoading(false)
      return { ok: true }
    }
    setRefundLoading(true)
    setRefundError(null)
    try {
      const res = await adminApi.listRefunds({
        ...(refundStatus !== 'all' ? { status: refundStatus } : {}),
        limit: PAGE_SIZE,
        offset: refundOffset,
      })
      setRefunds(res.refunds || [])
      setRefundsCount(res.count ?? 0)
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load refunds'
      setRefunds([])
      setRefundsCount(null)
      setRefundError(msg)
      return { ok: false, error: msg }
    } finally {
      setRefundLoading(false)
    }
  }, [canAccessCustomFinance, refundStatus, refundOffset])

  const loadOutbox = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!canAccessCustomFinance) {
      setOutboxLoading(false)
      return { ok: true }
    }
    setOutboxLoading(true)
    setOutboxError(null)
    try {
      const res = await adminApi.listOutboxEvents({
        ...(outboxStatus !== 'all' ? { status: outboxStatus } : {}),
        limit: PAGE_SIZE,
        offset: outboxOffset,
      })
      setOutboxEvents(res.events || [])
      setOutboxCount(res.count ?? 0)
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load outbox events'
      setOutboxEvents([])
      setOutboxCount(null)
      setOutboxError(msg)
      return { ok: false, error: msg }
    } finally {
      setOutboxLoading(false)
    }
  }, [canAccessCustomFinance, outboxStatus, outboxOffset])

  React.useEffect(() => {
    if (!permissions.canAccessFinance) return
    void loadAnomalies()
  }, [permissions.canAccessFinance, loadAnomalies])

  React.useEffect(() => {
    if (!canAccessCustomFinance) return
    void loadRefunds()
  }, [canAccessCustomFinance, loadRefunds])

  React.useEffect(() => {
    if (!canAccessCustomFinance) return
    void loadOutbox()
  }, [canAccessCustomFinance, loadOutbox])

  // P1-15: Changing order input immediately unbinds old orderDetail, clears tranche, aborts stale lookups!
  const handleRefundOrderInputChange = (nextVal: string) => {
    if (refundSubmitting) return
    refundLookupAbortRef.current?.abort()
    refundLookupSeqRef.current += 1
    refundOrderInputRef.current = nextVal
    refundTrancheInputRef.current = ''
    setLoadingRefundOrder(false)
    setRefundOrderId(nextVal)
    setRefundOrderDetail(null)
    setRefundTrancheId('')
    setRefundReceiptNotice(null)

    const existing = findPendingRefund(nextVal)
    if (existing) {
      setRefundIdemKey(existing.idempotencyKey)
    }
  }

  const updateRefundTrancheId = (nextVal: string) => {
    refundTrancheInputRef.current = nextVal
    setRefundTrancheId(nextVal)
  }

  const handleLoadOrderForRefund = async () => {
    const cleanId = refundOrderId.trim()
    if (!cleanId) return
    refundLookupAbortRef.current?.abort()
    const controller = new AbortController()
    refundLookupAbortRef.current = controller
    const seq = ++refundLookupSeqRef.current

    setLoadingRefundOrder(true)
    setRefundOrderDetail(null)
    updateRefundTrancheId('')
    try {
      const detail = await adminApi.getCustomOrderDetail(cleanId, controller.signal)
      if (controller.signal.aborted || seq !== refundLookupSeqRef.current) return
      setRefundOrderDetail(detail)
      const persisted = findPendingRefund(detail.order.id, detail.order.order_no)
      if (persisted) {
        updateRefundTrancheId(persisted.trancheId)
        setRefundAmountMajor(persisted.amountMajor)
        setRefundReason(persisted.reason)
        setRefundOfflineRef(persisted.offlineRef)
        setRefundIdemKey(persisted.idempotencyKey)
        setRefundKeyLocked(true)
        if (!customOrderMutationsEnabled && persisted.offlineRef.trim()) {
          setRefundReceiptNotice({
            tone: 'warning',
            title: t('原草稿包含已停用的线下退款登记', 'Restored Draft Includes Disabled Offline Refund'),
            message: t(
              '当前过渡期暂不支持登记线下退款凭据，请点击「放弃并重新发起」清理原草稿；原路网关退款不受影响。',
              'Offline refund recording is currently disabled. Discard this draft to start a gateway refund instead.'
            ),
          })
        } else {
          toast.info(
            t(
              '已恢复该订单未完成的退款记录，可直接安全重试。',
              'Restored unfinished refund request for safe retry.'
            )
          )
        }
      } else {
        const firstCaptured = detail.payments.find(p => p.status === 'captured')
        if (firstCaptured) updateRefundTrancheId(firstCaptured.id)
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== refundLookupSeqRef.current) return
      toast.error(err instanceof Error ? err.message : t('加载定制单流水失败', 'Failed to load order tranches'))
    } finally {
      if (seq === refundLookupSeqRef.current) setLoadingRefundOrder(false)
    }
  }

  const resetRefundDialogState = () => {
    refundLookupAbortRef.current?.abort()
    refundLookupSeqRef.current += 1
    refundOrderInputRef.current = ''
    refundTrancheInputRef.current = ''
    if (refundOrderDetail?.order.id) clearPendingRefund(refundOrderDetail.order.id)
    if (refundOrderId.trim()) clearPendingRefund(refundOrderId.trim())
    setRefundOrderId('')
    setRefundOrderDetail(null)
    setRefundTrancheId('')
    setRefundAmountMajor('')
    setRefundReason('')
    setRefundOfflineRef('')
    setRefundProviderRef('')
    setRefundIdemKey(generateIdempotencyKey('refund'))
    setRefundKeyLocked(false)
    setRefundReceiptNotice(null)
  }

  /**
   * P1-15: Strict target order resolution & tranche ownership check + refresh-safe direct-entry
   * idempotency recovery WITHOUT requiring the optional "Load Tranches" button!
   */
  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault()
    setRefundReceiptNotice(null)

    const inputClean = refundOrderId.trim()
    const trancheClean = refundTrancheId.trim()
    const reasonClean = refundReason.trim()
    const offlineClean = refundOfflineRef.trim()
    const cents = parseMajorToCents(refundAmountMajor)

    if (!inputClean || !trancheClean || !cents || !reasonClean) {
      toast.error(t('请完整填写定制单 ID、支付流水 ID、退款金额与原因', 'Fill all required refund fields'))
      return
    }
    if (!customOrderMutationsEnabled && offlineClean) {
      setRefundReceiptNotice({
        tone: 'warning',
        title: t('当前暂不支持登记线下退款', 'Offline Refund Recording Disabled'),
        message: t(
          '当前过渡期暂不支持提交线下退款凭据，请点击「放弃并重新发起」清理草稿后再发起原路网关退款。',
          'Offline refund recording is disabled right now. Discard the restored draft before submitting a gateway refund.'
        ),
      })
      return
    }

    setRefundSubmitting(true)
    try {
      // 1. Always resolve & bind canonical order for the CURRENT input (never post to stale order!)
      let resolvedDetail = refundOrderDetail
      const detailMatchesInput =
        resolvedDetail &&
        (resolvedDetail.order.id === inputClean ||
          resolvedDetail.order.order_no.toUpperCase() === inputClean.toUpperCase())

      if (!detailMatchesInput) {
        refundLookupAbortRef.current?.abort()
        setLoadingRefundOrder(false)
        const controller = new AbortController()
        refundLookupAbortRef.current = controller
        const submitSeq = ++refundLookupSeqRef.current
        try {
          const fetched = await adminApi.getCustomOrderDetail(inputClean, controller.signal)
          if (
            controller.signal.aborted ||
            submitSeq !== refundLookupSeqRef.current ||
            refundOrderInputRef.current.trim() !== inputClean ||
            refundTrancheInputRef.current.trim() !== trancheClean
          ) {
            return
          }
          resolvedDetail = fetched
          setRefundOrderDetail(fetched)
        } catch (resolveErr) {
          if (controller.signal.aborted || submitSeq !== refundLookupSeqRef.current) return
          toast.error(
            resolveErr instanceof Error
              ? resolveErr.message
              : t('无法解析目标定制单，请核对单号/ID', 'Unable to resolve target custom order')
          )
          return
        }
      }

      // Final synchronous target verification right before POST
      if (
        refundOrderInputRef.current.trim() !== inputClean ||
        refundTrancheInputRef.current.trim() !== trancheClean
      ) {
        return
      }

      const canonicalOrderId = resolvedDetail!.order.id
      const canonicalOrderNo = resolvedDetail!.order.order_no

      // 2. Verify tranche belongs to this exact canonical order
      const ownsTranche = resolvedDetail!.payments.some(p => p.id === trancheClean)
      if (!ownsTranche) {
        toast.error(
          t(
            `流水 ${trancheClean} 不属于定制单 ${canonicalOrderNo}（${canonicalOrderId}），请先选择该单的正确流水。`,
            `Tranche ${trancheClean} does not belong to order ${canonicalOrderNo}.`
          )
        )
        return
      }

      // 3. Refresh-safe direct-entry idempotency recovery: check persisted intent for this canonical order!
      const persisted = findPendingRefund(canonicalOrderId, canonicalOrderNo)
      let effectiveKey = refundIdemKey

      if (persisted) {
        const sameBusinessParams =
          persisted.trancheId === trancheClean &&
          persisted.amountCents === cents &&
          persisted.reason === reasonClean &&
          persisted.offlineRef === offlineClean

        if (sameBusinessParams) {
          effectiveKey = persisted.idempotencyKey
          setRefundIdemKey(effectiveKey)
          setRefundKeyLocked(true)
        } else {
          setRefundIdemKey(persisted.idempotencyKey)
          setRefundKeyLocked(true)
          setRefundReceiptNotice({
            tone: 'warning',
            title: t('存在未完成的同订单退款请求', 'Unfinished Refund Request Exists for This Order'),
            message: t(
              `检测到未完成的退款请求 ${persisted.idempotencyKey}（流水 ${persisted.trancheId} · ${formatMoney(persisted.amountCents)}）。请先按原参数核对重试，或确认无误后点击「放弃并重新发起」。`,
              `Found unfinished refund request ${persisted.idempotencyKey} (${persisted.trancheId} · ${formatMoney(persisted.amountCents)}). Retry with original params or discard to start a new one.`
            ),
          })
          return
        }
      }

      const intent: PersistedRefundIntent = {
        orderId: canonicalOrderId,
        orderNo: canonicalOrderNo,
        trancheId: trancheClean,
        amountCents: cents,
        amountMajor: refundAmountMajor.trim(),
        reason: reasonClean,
        offlineRef: offlineClean,
        idempotencyKey: effectiveKey,
      }
      savePendingRefund(intent)
      setRefundKeyLocked(true)

      const receipt = await adminApi.refundCustomOrder(canonicalOrderId, {
        idempotency_key: effectiveKey,
        tranche_id: trancheClean,
        amount_cents: cents,
        reason: reasonClean,
        ...(offlineClean ? { offline_reference: offlineClean } : {}),
        ...(refundProviderRef.trim() ? { provider_refund_id: refundProviderRef.trim() } : {}),
      })

      if (receipt.status === 'succeeded') {
        clearPendingRefund(canonicalOrderId)
        toast.success(
          t(`退款已完成：${receipt.refund_no}`, `Refund succeeded: ${receipt.refund_no}`)
        )
        resetRefundDialogState()
        setRefundDialogOpen(false)
        const reloadRes = await loadRefunds()
        if (!reloadRes.ok) {
          toast.warning(t('退款已成功，但刷新退款列表失败。', 'Refund succeeded, but list refresh failed.'))
        }
      } else if (receipt.status === 'pending') {
        savePendingRefund({ ...intent, lastStatus: 'pending', refundNo: receipt.refund_no })
        setRefundReceiptNotice({
          tone: 'warning',
          title: t(`退款处理中 (${receipt.refund_no})`, `Refund Pending (${receipt.refund_no})`),
          message: t(
            '支付渠道尚未返回最终结果，系统已启用防重保护。请勿新建退款单，稍后直接重试核对即可。',
            'Payment provider has not returned a final status yet. Duplicate protection is active — do not create a new refund.'
          ),
        })
        toast.warning(
          t(`退款 ${receipt.refund_no} 处理中，已启用防重保护`, `Refund ${receipt.refund_no} is pending`)
        )
        void loadRefunds()
      } else {
        clearPendingRefund(canonicalOrderId)
        setRefundKeyLocked(false)
        setRefundIdemKey(generateIdempotencyKey('refund'))
        const reasonText =
          receipt.failure_reason ||
          t('网关拒绝本次退款，请检查通道余额或流水状态。', 'Gateway rejected the refund.')
        setRefundReceiptNotice({
          tone: 'destructive',
          title: t(`退款失败 (${receipt.refund_no})`, `Refund Failed (${receipt.refund_no})`),
          message: reasonText,
        })
        toast.error(reasonText)
        void loadRefunds()
      }
    } catch (err) {
      // P1-15: NEVER drop key on 409, 5xx, 408, 429, or network error! Only clear on definite 400/422 before reservation.
      const definitePreReservationReject =
        err instanceof AdminApiError &&
        (err.status === 400 || err.status === 422) &&
        err.code !== 'REFUND_RECONCILIATION_REQUIRED'

      if (definitePreReservationReject) {
        if (refundOrderDetail?.order.id) clearPendingRefund(refundOrderDetail.order.id)
        clearPendingRefund(inputClean)
        setRefundKeyLocked(false)
        setRefundIdemKey(generateIdempotencyKey('refund'))
      } else {
        setRefundReceiptNotice({
          tone: 'warning',
          title:
            err instanceof AdminApiError && err.status === 409
              ? t('退款请求或订单状态冲突，请核对后再操作', 'Refund or Order Conflict — Verify Status')
              : t('请求结果未知，已启用防重保护', 'Outcome Unknown — Retry Protected'),
          message: t(
            `防重编号 ${refundIdemKey} 已锁定保留。刷新后按原参数重试会自动去重；如确认无需重试请手动点击放弃。`,
            `Request ref ${refundIdemKey} is preserved for safe retry. Re-submitting identical parameters will not duplicate the refund.`
          ),
        })
      }
      toast.error(err instanceof Error ? err.message : t('发起退款失败', 'Refund failed'))
    } finally {
      setRefundSubmitting(false)
      setLoadingRefundOrder(false)
    }
  }

  // P1-16 & P2-1: Honest "confirm NOT refunded -> mark failed" with explicit reload status check
  const handleConfirmCloseRefund = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!closeTarget || !canAdmin) return
    if (!closeReason.trim()) {
      toast.error(
        t('必须填写核实渠道未退款的依据与理由', 'Provide verification reason before closing as failed')
      )
      return
    }
    const target = closeTarget
    if (closingRefundIds.has(target.id)) return
    setClosingRefundIds(prev => new Set(prev).add(target.id))
    try {
      await adminApi.closePendingRefund(target.id, { reason: closeReason.trim() })
      toast.success(
        t(
          `已将挂起退款 ${target.refund_no} 关闭为失败（failed）并释放挂起额度`,
          `Closed ${target.refund_no} as failed (not refunded)`
        )
      )
      setCloseTarget(null)
      setCloseReason('')
      const reloadRes = await loadRefunds()
      if (!reloadRes.ok) {
        toast.warning(t('关闭已成功，但刷新退款列表失败，请手动刷新。', 'Closed, but refresh failed.'))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('关闭退款失败', 'Failed to close refund'))
    } finally {
      setClosingRefundIds(prev => {
        const next = new Set(prev)
        next.delete(target.id)
        return next
      })
    }
  }

  // P1-16 & P2-1: Per-row lock + strict actor.can_admin gate + explicit reload check
  const handleReplayOutbox = async (ev: CustomOutboxEventRecord) => {
    if (!canAdmin || replayingOutboxIds.has(ev.id)) return
    setReplayingOutboxIds(prev => new Set(prev).add(ev.id))
    try {
      await adminApi.replayOutboxEvent(ev.id)
      toast.success(t(`已触发事件 ${ev.event_key} 重试投递`, `Replayed ${ev.event_key}`))
      const reloadRes = await loadOutbox()
      if (!reloadRes.ok) {
        toast.warning(t('已触发重播，但刷新事件列表失败。', 'Replayed, but refresh failed.'))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('重试失败', 'Replay failed'))
    } finally {
      setReplayingOutboxIds(prev => {
        const next = new Set(prev)
        next.delete(ev.id)
        return next
      })
    }
  }

  if (!permissions.canAccessFinance) {
    return (
      <Card className="max-w-xl" data-testid="finance-access-denied">
        <CardHeader>
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无财务对账权限', 'Finance Access Required')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号角色无权访问收款对账、异常支付监控与退款操作。如需查看，请联系超级管理员授予「财务」或「管理员」角色。',
              'Your current role does not grant access to payment reconciliation, refunds, or event delivery.'
            )}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('收款对账与异常', 'Payment Reconciliation & Finance')}
        </h1>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadContext()
              void loadAnomalies()
              void loadRefunds()
              void loadOutbox()
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('全部刷新', 'Refresh All')}</span>
          </Button>
          {canAccessCustomFinance && (
            <Button
              size="sm"
              onClick={() => setRefundDialogOpen(true)}
              data-testid="open-refund-dialog-btn"
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('发起定制单退款', 'Issue Custom Refund')}</span>
            </Button>
          )}
        </div>
      </div>

      {/* P1-16: Explicitly warn if /custom-orders/context failed — admin buttons stay hidden */}
      {contextError && (
        <Alert variant="warning" data-testid="finance-context-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('未能确认管理员操作权限', 'Admin Capabilities Unverified')}</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>
              {t(
                `工作台能力接口暂不可用（${contextError}），关闭退款与事件重试等管理员操作已安全隐藏。`,
                `Workbench context unavailable (${contextError}); admin-only close/replay actions remain locked.`
              )}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="bg-background shrink-0"
              disabled={contextLoading}
              onClick={() => void loadContext()}
            >
              {t('重试校验', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="anomalies">
        <TabsList>
          <TabsTrigger value="anomalies" data-testid="tab-finance-anomalies">
            {t(
              `异常支付监控 (${anomError ? '!' : anomalies.length})`,
              `Anomalies (${anomError ? '!' : anomalies.length})`
            )}
          </TabsTrigger>
          <TabsTrigger value="refunds" data-testid="tab-finance-refunds">
            {t(
              `退款记录 (${refundsCount !== null ? refundsCount : '—'})`,
              `Refunds (${refundsCount !== null ? refundsCount : '—'})`
            )}
          </TabsTrigger>
          <TabsTrigger value="outbox" data-testid="tab-finance-outbox">
            {t(
              `事件推送队列 (${outboxCount !== null ? outboxCount : '—'})`,
              `Event Delivery Queue (${outboxCount !== null ? outboxCount : '—'})`
            )}
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Anomalies */}
        <TabsContent value="anomalies">
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3.5">
              <form
                onSubmit={e => {
                  e.preventDefault()
                  setAnomOffset(0)
                  setAnomQ(anomSearchInput.trim())
                }}
                className="flex items-center gap-2 flex-1 min-w-[220px] max-w-md"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    value={anomSearchInput}
                    onChange={e => setAnomSearchInput(e.target.value)}
                    placeholder={t(
                      '搜索支付方单号 / 流水号 / 关联目标...',
                      'Search gateway order #, tx ID, target...'
                    )}
                    className="pl-8 h-8 text-xs bg-background"
                    data-testid="finance-anomalies-search-input"
                  />
                </div>
                <Button type="submit" variant="outline" size="sm" className="h-8 text-xs">
                  {t('搜索', 'Search')}
                </Button>
                {anomQ && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs text-muted-foreground"
                    onClick={() => {
                      setAnomSearchInput('')
                      setAnomQ('')
                      setAnomOffset(0)
                    }}
                  >
                    {t('重置', 'Reset')}
                  </Button>
                )}
              </form>
            </div>
            {anomLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : anomError ? (
              <div className="p-6" data-testid="finance-anomalies-error">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('异常支付监控加载失败', 'Failed to Load Anomalies')}</AlertTitle>
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{anomError}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={() => void loadAnomalies()}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : anomalies.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {t('当前页无待处理的异常支付或对账缺口。', 'No payment anomalies on this page.')}
              </div>
            ) : (
              <Table data-testid="finance-anomalies-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('异常类型', 'Kind')}</TableHead>
                    <TableHead>{t('支付通道 / PSP 流水号', 'Gateway / PSP Tx')}</TableHead>
                    <TableHead>{t('支付方单号', 'Gateway Order #')}</TableHead>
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
                          <span>{translateAnomalyKind(item.kind, locale)}</span>
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs font-medium">{item.gateway_family || '—'}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {item.psp_transaction_id || '—'}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="font-mono text-xs font-medium text-foreground">
                          {item.gateway_order_no || item.intent_no || '—'}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs">{item.target_type || '—'}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {item.target_ref || '—'}
                        </div>
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums">
                        {formatAnomalyAmount(item.amount_minor, item.currency_code)}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone="red"
                          label={translateAnomalyStatus(item.status, locale)}
                        />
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

            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
                  `当前偏移 ${anomOffset}，本页 ${anomalies.length} 条`,
                  `Offset ${anomOffset}, ${anomalies.length} rows`
                )}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={anomOffset === 0 || anomLoading}
                  onClick={() => setAnomOffset(Math.max(0, anomOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Prev')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={anomalies.length < PAGE_SIZE || anomLoading}
                  onClick={() => setAnomOffset(anomOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>

        {/* Tab 2: Refunds */}
        <TabsContent value="refunds">
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
              <Select
                value={refundStatus}
                onValueChange={v => {
                  setRefundStatus(v as typeof refundStatus)
                  setRefundOffset(0)
                }}
              >
                <SelectTrigger className="w-[150px] h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部退款状态', 'All Statuses')}</SelectItem>
                  <SelectItem value="pending">{t('处理中 / 挂起', 'Pending')}</SelectItem>
                  <SelectItem value="succeeded">{t('已成功', 'Succeeded')}</SelectItem>
                  <SelectItem value="failed">{t('已失败', 'Failed')}</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => void loadRefunds()}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            {!canAccessCustomFinance ? (
              <div className="p-6" data-testid="finance-refunds-no-custom-access">
                <Alert variant="warning">
                  <ShieldAlert className="h-4 w-4" />
                  <AlertTitle>{t('缺少定制订单页面权限', 'Custom Orders Page Access Required')}</AlertTitle>
                  <AlertDescription>
                    {t(
                      '定制单退款流水需同时具备财务角色与「定制订单」页面权限。',
                      'Viewing or issuing custom order refunds requires both the Finance role and Custom Orders page access.'
                    )}
                  </AlertDescription>
                </Alert>
              </div>
            ) : refundLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
              </div>
            ) : refundError ? (
              <div className="p-6" data-testid="finance-refunds-error">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('加载退款列表失败', 'Failed to Load Refunds')}</AlertTitle>
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{refundError}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={() => void loadRefunds()}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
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
                          label={translateRefundStatus(r.status, locale)}
                        />
                      </TableCell>
                      <TableCell className="text-xs max-w-[220px] truncate">{r.reason}</TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(r.created_at, locale)}
                      </TableCell>
                      <TableCell className="text-right">
                        {r.can_admin_close && canAdmin && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={closingRefundIds.has(r.id)}
                            onClick={() => {
                              setCloseTarget(r)
                              setCloseReason('')
                            }}
                            data-testid={`close-refund-btn-${r.refund_no}`}
                          >
                            {t('确认未退款并关闭失败', 'Mark Not Refunded (Failed)')}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {refundsCount !== null
                  ? t(`共 ${refundsCount} 条退款记录`, `${refundsCount} refund records`)
                  : '—'}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={refundOffset === 0 || refundLoading}
                  onClick={() => setRefundOffset(Math.max(0, refundOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Prev')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    refundsCount === null || refundOffset + PAGE_SIZE >= refundsCount || refundLoading
                  }
                  onClick={() => setRefundOffset(refundOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>

        {/* Tab 3: Outbox */}
        <TabsContent value="outbox">
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
              <Select
                value={outboxStatus}
                onValueChange={v => {
                  setOutboxStatus(v as typeof outboxStatus)
                  setOutboxOffset(0)
                }}
              >
                <SelectTrigger className="w-[175px] h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部投递状态', 'All Statuses')}</SelectItem>
                  <SelectItem value="dead_letter">{t('推送异常', 'Delivery Error')}</SelectItem>
                  <SelectItem value="pending">{t('待投递', 'Pending')}</SelectItem>
                  <SelectItem value="delivered">{t('已送达', 'Delivered')}</SelectItem>
                  <SelectItem value="suppressed">{t('已抑制', 'Suppressed')}</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => void loadOutbox()}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            {!canAccessCustomFinance ? (
              <div className="p-6" data-testid="finance-outbox-no-custom-access">
                <Alert variant="warning">
                  <ShieldAlert className="h-4 w-4" />
                  <AlertTitle>{t('缺少定制订单页面权限', 'Custom Orders Page Access Required')}</AlertTitle>
                  <AlertDescription>
                    {t(
                      '事件推送队列监控需同时具备财务角色与「定制订单」页面权限。',
                      'Viewing the event delivery queue requires both the Finance role and Custom Orders page access.'
                    )}
                  </AlertDescription>
                </Alert>
              </div>
            ) : outboxLoading ? (
              <div className="p-5 space-y-2.5">
                <Skeleton className="h-10 w-full" />
              </div>
            ) : outboxError ? (
              <div className="p-6" data-testid="finance-outbox-error">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('加载推送队列失败', 'Failed to Load Event Queue')}</AlertTitle>
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{outboxError}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={() => void loadOutbox()}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : outboxEvents.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {t('暂无事件推送记录。', 'No delivery events found.')}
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
                      canAdmin &&
                      (ev.status === 'dead_letter' || (ev.status === 'pending' && ev.attempts > 0))
                    const isReplaying = replayingOutboxIds.has(ev.id)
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
                                  : ev.status === 'suppressed'
                                    ? 'zinc'
                                    : 'blue'
                            }
                            label={translateOutboxStatus(ev.status, locale)}
                          />
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {ev.attempts} / {ev.max_attempts}
                        </TableCell>
                        <TableCell className="text-xs text-red-700 dark:text-red-400 max-w-[240px] truncate">
                          {ev.last_error || '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          {retryable && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isReplaying}
                              onClick={() => void handleReplayOutbox(ev)}
                              data-testid={`replay-outbox-${ev.id}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>
                                {isReplaying ? t('重播中...', 'Replaying...') : t('重试投递', 'Replay')}
                              </span>
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {outboxCount !== null
                  ? t(`共 ${outboxCount} 条推送事件`, `${outboxCount} delivery events`)
                  : '—'}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={outboxOffset === 0 || outboxLoading}
                  onClick={() => setOutboxOffset(Math.max(0, outboxOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Prev')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    outboxCount === null || outboxOffset + PAGE_SIZE >= outboxCount || outboxLoading
                  }
                  onClick={() => setOutboxOffset(outboxOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Issue Refund Dialog (P1-15) */}
      <Dialog open={refundDialogOpen} onOpenChange={setRefundDialogOpen}>
        <DialogContent className="max-w-xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('发起定制单退款', 'Issue Custom Order Refund')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmitRefund} className="space-y-3.5">
            {refundReceiptNotice && (
              <Alert variant={refundReceiptNotice.tone} data-testid="refund-receipt-alert">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{refundReceiptNotice.title}</AlertTitle>
                <AlertDescription>{refundReceiptNotice.message}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-1.5">
              <Label>{t('定制单 ID / 单号 *', 'Custom Order ID / No *')}</Label>
              <div className="flex gap-2">
                <Input
                  value={refundOrderId}
                  onChange={e => handleRefundOrderInputChange(e.target.value)}
                  disabled={refundKeyLocked || refundSubmitting}
                  placeholder="co_01..."
                  data-testid="refund-order-id-input"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loadingRefundOrder || refundSubmitting || !refundOrderId.trim()}
                  onClick={() => void handleLoadOrderForRefund()}
                  data-testid="refund-load-tranches-btn"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>{t('查可退流水', 'Load Tranches')}</span>
                </Button>
              </div>
            </div>

            {refundOrderDetail && (
              <div
                className="rounded-lg border border-border bg-muted/40 p-3 space-y-2 text-xs"
                data-testid="refund-loaded-order-box"
              >
                <div className="flex justify-between">
                  <span className="font-medium">
                    {refundOrderDetail.order.order_no} ({refundOrderDetail.order.id})
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {t('订单可退上限', 'Order Refundable Cap')}:{' '}
                    <strong className="text-foreground">
                      {formatMoney(
                        refundOrderDetail.order_refundable_cents ??
                          refundOrderDetail.progress.total_paid_cents,
                        refundOrderDetail.order.currency_code
                      )}
                    </strong>
                  </span>
                </div>
                {refundOrderDetail.payments.length > 0 && (
                  <div className="space-y-1">
                    {refundOrderDetail.payments.map(p => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={refundKeyLocked || refundSubmitting}
                        onClick={() => updateRefundTrancheId(p.id)}
                        className={`w-full flex justify-between rounded border px-2.5 py-1.5 text-left cursor-pointer ${
                          refundTrancheId === p.id
                            ? 'border-primary bg-card font-medium'
                            : 'border-border bg-card/60'
                        }`}
                      >
                        <span className="font-mono">
                          {p.id} ({p.provider})
                        </span>
                        <span className="tabular-nums">
                          {t('可退', 'Cap')}:{' '}
                          {formatMoney(
                            p.effective_refundable_cents ?? p.refundable_cents ?? p.amount_cents,
                            p.currency_code
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t('支付流水 Tranche ID *', 'Tranche ID *')}</Label>
                <Input
                  value={refundTrancheId}
                  onChange={e => updateRefundTrancheId(e.target.value)}
                  disabled={refundKeyLocked || refundSubmitting}
                  placeholder="tr_01..."
                  data-testid="refund-tranche-id-input"
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('退款金额 (USD) *', 'Refund Amount (USD) *')}</Label>
                <Input
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  disabled={refundKeyLocked || refundSubmitting}
                  placeholder="100.00"
                  className="tabular-nums"
                  data-testid="refund-amount-input"
                />
              </div>
            </div>

            <div className={customOrderMutationsEnabled ? 'grid grid-cols-2 gap-3' : 'space-y-1.5'}>
              {customOrderMutationsEnabled ? (
                <div className="space-y-1.5">
                  <Label>{t('线下退款凭据 (非网关流水必填)', 'Offline Reference (Non-Gateway)')}</Label>
                  <Input
                    value={refundOfflineRef}
                    onChange={e => setRefundOfflineRef(e.target.value)}
                    disabled={refundKeyLocked || refundSubmitting}
                    placeholder="WIRE-REF-20261216"
                    data-testid="refund-offline-ref-input"
                  />
                </div>
              ) : null}
              <div className="space-y-1.5">
                <Label>
                  {t('渠道退款单号（挂起核对选填）', 'Provider Refund ID (Pending Reconcile)')}
                </Label>
                <Input
                  value={refundProviderRef}
                  onChange={e => setRefundProviderRef(e.target.value)}
                  disabled={refundSubmitting}
                  placeholder="PP-REF-..."
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t('退款原因（必填审计说明）*', 'Refund Reason *')}</Label>
              <Textarea
                value={refundReason}
                onChange={e => setRefundReason(e.target.value)}
                disabled={refundKeyLocked || refundSubmitting}
                placeholder={t(
                  '例如：客户方案改轻克重退还差价',
                  'e.g. Partial refund after quote downgrade'
                )}
                data-testid="refund-reason-input"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg bg-muted/50 border border-border px-3 py-2 text-[11px] text-muted-foreground">
              <span className="font-mono truncate" data-testid="refund-idempotency-key">
                Key: {refundIdemKey}
              </span>
              {refundKeyLocked && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  disabled={refundSubmitting}
                  onClick={resetRefundDialogState}
                  data-testid="refund-reset-key-btn"
                >
                  {t('放弃并重新发起', 'Discard & Start New')}
                </Button>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRefundDialogOpen(false)}>
                {t('关闭', 'Close')}
              </Button>
              <Button
                type="submit"
                disabled={refundSubmitting || (!customOrderMutationsEnabled && Boolean(refundOfflineRef.trim()))}
                data-testid="refund-submit-btn"
              >
                {refundSubmitting
                  ? t('提交中...', 'Submitting...')
                  : refundKeyLocked
                    ? t('安全重试原退款', 'Retry Original Refund')
                    : t('确认发起退款', 'Submit Refund')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Close Pending Refund Confirmation Dialog */}
      <Dialog open={Boolean(closeTarget)} onOpenChange={open => !open && setCloseTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t('确认渠道未退款并标记为失败', 'Confirm Not Refunded & Mark Failed')}
            </DialogTitle>
            <DialogDescription>
              {t(
                `将挂起退款 ${closeTarget?.refund_no || ''} 标记为失败并释放挂起额度。仅在确认渠道未实际退款时执行。`,
                `Marks pending refund ${closeTarget?.refund_no || ''} as failed and releases the held amount. Only confirm if the payment provider did NOT refund.`
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmCloseRefund} className="space-y-3.5">
            <div className="space-y-1.5">
              <Label>{t('人工核实依据与理由 *', 'Verification Evidence & Reason *')}</Label>
              <Textarea
                value={closeReason}
                onChange={e => setCloseReason(e.target.value)}
                placeholder={t(
                  '例如：已在 PayPal 商户后台核实交易 CAP-xxx 无退款记录，确认未发生退款',
                  'e.g. Verified in PayPal dashboard that capture CAP-xxx has no refund'
                )}
                data-testid="close-refund-reason-input"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCloseTarget(null)}>
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={!closeTarget || closingRefundIds.has(closeTarget.id)}
                data-testid="close-refund-confirm-btn"
              >
                {t('确认未退款，关闭为失败', 'Confirm Mark Failed')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
