import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Container,
  FocusModal,
  Heading,
  Input,
  Label,
  Select,
  StatusBadge,
  Table,
  Text,
  Textarea,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  CurrencyDollar,
  ExclamationCircleSolid,
  Plus,
  ShieldCheck,
} from '@medusajs/icons'
import {
  clearPendingFinanceOp,
  customOrdersApi,
  formatCentsToMajor,
  formatCurrencyCode,
  formatDateTime,
  formatMoney,
  generateIdempotencyKey,
  getEffectiveTrancheRefundableCents,
  getEventTypeLabel,
  getOrderRefundableCents,
  getOrderStatusMeta,
  getOutboxChannelMeta,
  getOutboxStatusMeta,
  getPaymentIntentStatusMeta,
  getProviderLabel,
  getRefundStatusMeta,
  getTrancheRefundSummary,
  isOutboxRetryable,
  loadPendingFinanceOp,
  matchesOrderLookup,
  parseMajorToCents,
  savePendingFinanceOp,
  shouldKeepPendingIdempotencyKey,
  type CustomOrderDetailResponse,
  type CustomOutboxEventRecord,
  type CustomPaymentIntentRecord,
  type CustomRefundRecord,
  type FinanceShortcutRequest,
  type OutboxDeliveryChannel,
  type OutboxStatus,
  type PaymentIntentStatus,
  type PaymentMode,
  type PaymentProviderCode,
  type PendingFinanceOpRecord,
  type RefundStatus,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'

interface FinanceOutboxTabProps {
  context: WorkbenchContext
  onInspectOrder: (orderId: string) => void
  onDataMutated?: () => void
  pendingShortcut?: FinanceShortcutRequest | null
  onConsumeShortcut?: (nonce: number) => void
}

const INTENTS_LIMIT = 20
const REFUNDS_LIMIT = 20
const OUTBOX_LIMIT = 20

const FINANCE_PAYMENT_PROVIDERS: Array<{
  value: PaymentProviderCode
  label: string
  online: boolean
}> = [
  { value: 'manual_recorded', label: '线下人工录款（现金 / 转账 / 刷卡）', online: false },
  { value: 'bank_wire', label: '银行电汇', online: false },
  { value: 'klarna', label: 'Klarna 分期', online: true },
  { value: 'afterpay', label: 'Afterpay 分期', online: true },
  { value: 'affirm', label: 'Affirm 分期', online: true },
]

const MANUAL_BNPL_PROVIDERS: ReadonlyArray<PaymentProviderCode> = ['klarna', 'afterpay', 'affirm']

const OUTBOX_EVENT_TYPE_OPTIONS = [
  'all',
  'custom_order.promoted',
  'custom_order.payment_recorded',
  'custom_order.fully_paid',
  'custom_order.stage_unlocked',
  'custom_order.stage_advanced',
  'custom_order.artifact_reviewed',
  'custom_order.shipped',
  'custom_order.completed',
  'custom_order.quote_revised',
  'custom_order.cancelled',
  'custom_order.refund_recorded',
  'custom_payment_card.settled',
  'custom_payment_intent.unallocated_needs_refund',
  'custom_payment_intent.refund_recorded',
] as const

export function FinanceOutboxTab({
  context,
  onInspectOrder,
  onDataMutated,
  pendingShortcut,
  onConsumeShortcut,
}: FinanceOutboxTabProps) {
  // --- Section 1: Payment Intents (Unallocated Exception Queue) ---
  const [intentStatus, setIntentStatus] = useState<'all' | PaymentIntentStatus>(
    'unallocated_needs_refund'
  )
  const [intentsOffset, setIntentsOffset] = useState(0)
  const [intents, setIntents] = useState<CustomPaymentIntentRecord[]>([])
  const [intentsCount, setIntentsCount] = useState(0)
  const [loadingIntents, setLoadingIntents] = useState(false)
  const [intentsError, setIntentsError] = useState<string | null>(null)

  // Intent refund modal
  const [refundingIntent, setRefundingIntent] = useState<CustomPaymentIntentRecord | null>(null)
  const [intentRefundAmount, setIntentRefundAmount] = useState('')
  const [intentRefundReason, setIntentRefundReason] = useState('')
  const [intentRefundProviderRefundId, setIntentRefundProviderRefundId] = useState('')
  const [intentRefundKey, setIntentRefundKey] = useState('')
  const [intentRefundRecovered, setIntentRefundRecovered] = useState<PendingFinanceOpRecord | null>(null)
  const [intentRefundBusy, setIntentRefundBusy] = useState(false)

  // --- Section 2: Refunds + Order Refund + Manual/BNPL Payment ---
  const [refundStatus, setRefundStatus] = useState<'all' | RefundStatus>('all')
  const [refundOrderFilter, setRefundOrderFilter] = useState('')
  const [appliedRefundOrder, setAppliedRefundOrder] = useState('')
  const [refundsOffset, setRefundsOffset] = useState(0)
  const [refunds, setRefunds] = useState<CustomRefundRecord[]>([])
  const [refundsCount, setRefundsCount] = useState(0)
  const [loadingRefunds, setLoadingRefunds] = useState(false)
  const [refundsError, setRefundsError] = useState<string | null>(null)

  // Admin close pending refund modal
  const [closingRefund, setClosingRefund] = useState<CustomRefundRecord | null>(null)
  const [closeReason, setCloseReason] = useState('')
  const [closeBusy, setCloseBusy] = useState(false)

  // Order Refund Modal
  const [orderRefundOpen, setOrderRefundOpen] = useState(false)
  const [orderRefundLookupId, setOrderRefundLookupId] = useState('')
  const [orderRefundDetail, setOrderRefundDetail] = useState<CustomOrderDetailResponse | null>(null)
  const [orderRefundLoading, setOrderRefundLoading] = useState(false)
  const [orderRefundTrancheId, setOrderRefundTrancheId] = useState('')
  const [orderRefundAmount, setOrderRefundAmount] = useState('')
  const [orderRefundReason, setOrderRefundReason] = useState('')
  const [orderRefundOfflineRef, setOrderRefundOfflineRef] = useState('')
  const [orderRefundProviderRefundId, setOrderRefundProviderRefundId] = useState('')
  const [orderRefundKey, setOrderRefundKey] = useState('')
  const [orderRefundRecovered, setOrderRefundRecovered] = useState<PendingFinanceOpRecord | null>(null)
  const [orderRefundBusy, setOrderRefundBusy] = useState(false)

  // Finance Record Payment Modal
  const [recordPayOpen, setRecordPayOpen] = useState(false)
  const [recordPayLookupId, setRecordPayLookupId] = useState('')
  const [recordPayDetail, setRecordPayDetail] = useState<CustomOrderDetailResponse | null>(null)
  const [recordPayLoading, setRecordPayLoading] = useState(false)
  const [recordPayProvider, setRecordPayProvider] = useState<PaymentProviderCode>('manual_recorded')
  const [recordPayMode, setRecordPayMode] = useState<PaymentMode>('partial')
  const [recordPayAmount, setRecordPayAmount] = useState('')
  const [recordPayTxId, setRecordPayTxId] = useState('')
  const [recordPayNote, setRecordPayNote] = useState('')
  const [recordPayInstallmentCount, setRecordPayInstallmentCount] = useState('')
  const [recordPayPlanRef, setRecordPayPlanRef] = useState('')
  const [recordPaySettledUpfront, setRecordPaySettledUpfront] = useState(true)
  const [recordPayKey, setRecordPayKey] = useState('')
  const [recordPayRecovered, setRecordPayRecovered] = useState<PendingFinanceOpRecord | null>(null)
  const [recordPayBusy, setRecordPayBusy] = useState(false)

  // --- Section 3: Outbox Events ---
  const [outboxChannel, setOutboxChannel] = useState<'all' | OutboxDeliveryChannel>('all')
  const [outboxStatus, setOutboxStatus] = useState<'all' | OutboxStatus>('all')
  const [outboxEventType, setOutboxEventType] = useState<string>('all')
  const [outboxAggregateInput, setOutboxAggregateInput] = useState('')
  const [appliedOutboxAggregate, setAppliedOutboxAggregate] = useState('')
  const [outboxOffset, setOutboxOffset] = useState(0)
  const [events, setEvents] = useState<CustomOutboxEventRecord[]>([])
  const [outboxCount, setOutboxCount] = useState(0)
  const [loadingOutbox, setLoadingOutbox] = useState(false)
  const [outboxError, setOutboxError] = useState<string | null>(null)
  const [retryingEventId, setRetryingEventId] = useState<string | null>(null)

  // Concurrency / race guards
  const intentsReqSeqRef = useRef(0)
  const refundsReqSeqRef = useRef(0)
  const outboxReqSeqRef = useRef(0)
  const orderRefundLookupSeqRef = useRef(0)
  const recordPayLookupSeqRef = useRef(0)
  const lastConsumedShortcutNonceRef = useRef(0)

  const loadIntents = useCallback(async () => {
    const seq = ++intentsReqSeqRef.current
    setLoadingIntents(true)
    setIntentsError(null)
    try {
      const res = await customOrdersApi.listPaymentIntents({
        status: intentStatus === 'all' ? undefined : intentStatus,
        limit: INTENTS_LIMIT,
        offset: intentsOffset,
      })
      if (seq !== intentsReqSeqRef.current) return
      setIntents(res.payment_intents)
      setIntentsCount(typeof res.count === 'number' ? res.count : res.payment_intents.length)
    } catch (err) {
      if (seq !== intentsReqSeqRef.current) return
      setIntentsError(err instanceof Error ? err.message : '加载异常支付意图失败')
    } finally {
      if (seq === intentsReqSeqRef.current) {
        setLoadingIntents(false)
      }
    }
  }, [intentStatus, intentsOffset])

  const loadRefunds = useCallback(async () => {
    const seq = ++refundsReqSeqRef.current
    setLoadingRefunds(true)
    setRefundsError(null)
    try {
      const res = await customOrdersApi.listRefunds({
        status: refundStatus === 'all' ? undefined : refundStatus,
        custom_order_id: appliedRefundOrder || undefined,
        limit: REFUNDS_LIMIT,
        offset: refundsOffset,
      })
      if (seq !== refundsReqSeqRef.current) return
      setRefunds(res.refunds)
      setRefundsCount(res.count)
    } catch (err) {
      if (seq !== refundsReqSeqRef.current) return
      setRefunds([])
      setRefundsCount(0)
      setRefundsError(err instanceof Error ? err.message : '加载退款流水失败')
    } finally {
      if (seq === refundsReqSeqRef.current) {
        setLoadingRefunds(false)
      }
    }
  }, [refundStatus, appliedRefundOrder, refundsOffset])

  const loadOutbox = useCallback(async () => {
    const seq = ++outboxReqSeqRef.current
    setLoadingOutbox(true)
    setOutboxError(null)
    try {
      const res = await customOrdersApi.listOutboxEvents({
        delivery_channel: outboxChannel === 'all' ? undefined : outboxChannel,
        status: outboxStatus === 'all' ? undefined : outboxStatus,
        event_type: outboxEventType === 'all' ? undefined : outboxEventType,
        aggregate_id: appliedOutboxAggregate || undefined,
        limit: OUTBOX_LIMIT,
        offset: outboxOffset,
      })
      if (seq !== outboxReqSeqRef.current) return
      setEvents(res.events)
      setOutboxCount(typeof res.count === 'number' ? res.count : res.events.length)
    } catch (err) {
      if (seq !== outboxReqSeqRef.current) return
      setOutboxError(err instanceof Error ? err.message : '加载 Outbox 事件失败')
    } finally {
      if (seq === outboxReqSeqRef.current) {
        setLoadingOutbox(false)
      }
    }
  }, [outboxChannel, outboxStatus, outboxEventType, appliedOutboxAggregate, outboxOffset])

  useEffect(() => {
    void loadIntents()
    return () => {
      intentsReqSeqRef.current += 1
    }
  }, [loadIntents])

  useEffect(() => {
    void loadRefunds()
    return () => {
      refundsReqSeqRef.current += 1
    }
  }, [loadRefunds])

  useEffect(() => {
    void loadOutbox()
    return () => {
      outboxReqSeqRef.current += 1
    }
  }, [loadOutbox])

  // --- Handlers: Unallocated Intent Refund ---
  const openIntentRefundModal = (intent: CustomPaymentIntentRecord) => {
    const saved = loadPendingFinanceOp('intent_refund', intent.id)
    setRefundingIntent(intent)
    if (saved) {
      setIntentRefundRecovered(saved)
      setIntentRefundAmount(saved.amount_major)
      setIntentRefundReason(saved.reason ?? (intent.failure_reason || '异常未拆账扣款原路退回'))
      setIntentRefundProviderRefundId(saved.provider_refund_id ?? '')
      setIntentRefundKey(saved.idempotency_key)
    } else {
      setIntentRefundRecovered(null)
      setIntentRefundAmount(formatCentsToMajor(intent.amount_cents))
      setIntentRefundReason(intent.failure_reason || '异常未拆账扣款原路退回')
      setIntentRefundProviderRefundId('')
      setIntentRefundKey(generateIdempotencyKey('rf_intent'))
    }
  }

  const handleDiscardRecoveredIntentRefund = () => {
    if (!refundingIntent) return
    clearPendingFinanceOp('intent_refund', refundingIntent.id)
    setIntentRefundRecovered(null)
    setIntentRefundKey(generateIdempotencyKey('rf_intent'))
    toast.info('已放弃上次未明结果的防重键并生成全新防重键')
  }

  const handleSubmitIntentRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!refundingIntent) return
    const targetIntent = refundingIntent
    const isRestored = Boolean(intentRefundRecovered)
    const effectiveKey = (
      intentRefundRecovered ? intentRefundRecovered.idempotency_key : intentRefundKey
    ).trim()
    const effectiveAmountMajor = (
      intentRefundRecovered ? intentRefundRecovered.amount_major : intentRefundAmount
    ).trim()
    const effectiveReason = (
      intentRefundRecovered?.reason !== undefined
        ? intentRefundRecovered.reason
        : intentRefundReason
    ).trim()
    const effectiveProviderRefundId = intentRefundProviderRefundId.trim()

    const amountCents = parseMajorToCents(effectiveAmountMajor, {
      maxCents: targetIntent.amount_cents,
    })
    if (amountCents === null || amountCents > targetIntent.amount_cents) {
      toast.error(
        `退款金额必须大于 ${formatMoney(0, targetIntent.currency_code)}、不使用逗号作为小数点，且不超过捕获金额 ${formatMoney(targetIntent.amount_cents, targetIntent.currency_code)}`
      )
      return
    }
    if (!effectiveReason) {
      toast.error('请填写退款原因')
      return
    }
    if (!effectiveKey) {
      toast.error('请填写防重幂等键')
      return
    }

    const basePendingRecord: PendingFinanceOpRecord = intentRefundRecovered ?? {
      op: 'intent_refund',
      target_id: targetIntent.id,
      idempotency_key: effectiveKey,
      amount_major: effectiveAmountMajor,
      reason: effectiveReason,
      provider_refund_id: effectiveProviderRefundId || undefined,
      summary: `异常意图 ${targetIntent.intent_no} 原路退款 ${formatMoney(amountCents, targetIntent.currency_code)}`,
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(
          '浏览器会话存储不可用，无法自动暂存防重键；如遇超时请手动记下当前防重幂等键再核对重试'
        )
      }
    }

    setIntentRefundBusy(true)
    try {
      const res = await customOrdersApi.refundPaymentIntent(targetIntent.id, {
        idempotency_key: effectiveKey,
        amount_cents: amountCents,
        reason: effectiveReason,
        ...(effectiveProviderRefundId ? { provider_refund_id: effectiveProviderRefundId } : {}),
      })
      if (shouldKeepPendingIdempotencyKey(null, { receiptStatus: res.status })) {
        const pendingReceiptRecord: PendingFinanceOpRecord = {
          ...basePendingRecord,
          status: res.status,
          refund_id: res.id,
          refund_no: res.refund_no,
          provider_refund_id:
            res.provider_refund_id ??
            (effectiveProviderRefundId || basePendingRecord.provider_refund_id),
        }
        const persisted = savePendingFinanceOp(pendingReceiptRecord)
        if (!persisted) {
          toast.warning(
            '浏览器会话存储不可用，未能持久化在途退款防重键，请手动记录原防重幂等键与退款单号'
          )
        }
        setIntentRefundRecovered(pendingReceiptRecord)
        toast.warning(
          `退款单 ${res.refund_no} 在途处理中（pending），已保留原防重键；如超时请重开并填写 PayPal 商户退款号继续使用原防重键对账`
        )
      } else {
        clearPendingFinanceOp('intent_refund', targetIntent.id)
        setIntentRefundRecovered(null)
        if (res.status === 'failed') {
          toast.error(
            `原路退款单 ${res.refund_no} 执行失败${res.failure_reason ? `：${res.failure_reason}` : ''}`
          )
        } else {
          toast.success(
            `原路退款单 ${res.refund_no} 已提交（当前状态：${getRefundStatusMeta(res.status).label}）`
          )
        }
      }
      setRefundingIntent(null)
      await Promise.all([loadIntents(), loadRefunds(), loadOutbox()])
      onDataMutated?.()
    } catch (err) {
      if (shouldKeepPendingIdempotencyKey(err, { isRestored })) {
        if (!isRestored) {
          setIntentRefundRecovered(basePendingRecord)
        }
      } else {
        clearPendingFinanceOp('intent_refund', targetIntent.id)
        setIntentRefundRecovered(null)
      }
      toast.error(err instanceof Error ? err.message : '发起异常意图原路退款失败')
    } finally {
      setIntentRefundBusy(false)
    }
  }

  // --- Handlers: Admin Close Pending Refund ---
  const handleConfirmCloseRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!closingRefund) return
    if (!closeReason.trim()) {
      toast.error('请填写商户后台核对未执行退款的明确依据')
      return
    }
    setCloseBusy(true)
    try {
      await customOrdersApi.closePendingRefund(closingRefund.id, {
        reason: closeReason.trim(),
      })
      toast.success(`退款单 ${closingRefund.refund_no} 已人工结案并释放预留额度`)
      setClosingRefund(null)
      setCloseReason('')
      await loadRefunds()
      onDataMutated?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '人工结案失败')
    } finally {
      setCloseBusy(false)
    }
  }

  // --- Handlers: Order Refund Modal ---
  const resetOrderRefundForm = useCallback(() => {
    setOrderRefundTrancheId('')
    setOrderRefundAmount('')
    setOrderRefundReason('')
    setOrderRefundOfflineRef('')
    setOrderRefundProviderRefundId('')
    setOrderRefundRecovered(null)
    setOrderRefundKey(generateIdempotencyKey('rf_ord'))
  }, [])

  const openOrderRefundModal = () => {
    orderRefundLookupSeqRef.current += 1
    setOrderRefundOpen(true)
    setOrderRefundLookupId('')
    setOrderRefundDetail(null)
    setOrderRefundLoading(false)
    resetOrderRefundForm()
  }

  const handleOrderRefundLookupIdChange = (nextVal: string) => {
    setOrderRefundLookupId(nextVal)
    if (!orderRefundDetail || !matchesOrderLookup(orderRefundDetail.order, nextVal)) {
      orderRefundLookupSeqRef.current += 1
      setOrderRefundLoading(false)
      setOrderRefundDetail(null)
      resetOrderRefundForm()
    }
  }

  const handleLoadOrderForRefund = useCallback(
    async (overrideId?: string) => {
      const id = (overrideId ?? orderRefundLookupId).trim()
      if (!id) {
        toast.error('请输入定制业务单号（CO_...）或内部主键（co_...）')
        return
      }
      const seq = ++orderRefundLookupSeqRef.current
      setOrderRefundLoading(true)
      setOrderRefundDetail(null)
      resetOrderRefundForm()
      try {
        const detail = await customOrdersApi.getOrderDetail(id)
        if (seq !== orderRefundLookupSeqRef.current) return
        setOrderRefundDetail(detail)
        const captured = detail.payments.filter(p => p.status === 'captured')
        const saved = loadPendingFinanceOp('order_refund', detail.order.id)
        if (saved) {
          setOrderRefundRecovered(saved)
          setOrderRefundKey(saved.idempotency_key)
          const matchedTranche = saved.tranche_id
            ? captured.find(p => p.id === saved.tranche_id)
            : undefined
          if (matchedTranche) {
            setOrderRefundTrancheId(matchedTranche.id)
          } else if (captured.length > 0) {
            setOrderRefundTrancheId(captured[0].id)
          } else {
            setOrderRefundTrancheId('')
          }
          setOrderRefundAmount(saved.amount_major)
          setOrderRefundReason(saved.reason ?? '')
          setOrderRefundOfflineRef(saved.offline_reference ?? '')
          setOrderRefundProviderRefundId(saved.provider_refund_id ?? '')
        } else {
          setOrderRefundRecovered(null)
          setOrderRefundKey(generateIdempotencyKey('rf_ord'))
          setOrderRefundReason('')
          setOrderRefundOfflineRef('')
          setOrderRefundProviderRefundId('')
          if (captured.length > 0) {
            const orderRefundableCap = getOrderRefundableCents(detail)
            const preferredTranche =
              captured.find(
                p => getEffectiveTrancheRefundableCents(p, orderRefundableCap) > 0
              ) ?? captured[0]
            const effectiveRefundable = getEffectiveTrancheRefundableCents(
              preferredTranche,
              orderRefundableCap
            )
            setOrderRefundTrancheId(preferredTranche.id)
            setOrderRefundAmount(
              effectiveRefundable > 0 ? formatCentsToMajor(effectiveRefundable) : ''
            )
          } else {
            setOrderRefundTrancheId('')
            setOrderRefundAmount('')
          }
        }
      } catch (err) {
        if (seq !== orderRefundLookupSeqRef.current) return
        setOrderRefundDetail(null)
        toast.error(err instanceof Error ? err.message : '查询定制单失败')
      } finally {
        if (seq === orderRefundLookupSeqRef.current) {
          setOrderRefundLoading(false)
        }
      }
    },
    [orderRefundLookupId, resetOrderRefundForm]
  )

  const capturedOrderRefundTranches = orderRefundDetail
    ? orderRefundDetail.payments.filter(p => p.status === 'captured')
    : []
  const orderRefundableCeiling = orderRefundDetail
    ? getOrderRefundableCents(orderRefundDetail)
    : 0
  const selectedOrderRefundTranche =
    capturedOrderRefundTranches.find(p => p.id === orderRefundTrancheId) ?? null
  const selectedOrderRefundSummary = selectedOrderRefundTranche
    ? getTrancheRefundSummary(selectedOrderRefundTranche)
    : null
  const selectedEffectiveRefundableCents = selectedOrderRefundTranche
    ? getEffectiveTrancheRefundableCents(selectedOrderRefundTranche, orderRefundableCeiling)
    : 0
  const orderRefundDetailMatched = Boolean(
    orderRefundDetail && matchesOrderLookup(orderRefundDetail.order, orderRefundLookupId)
  )
  const parsedOrderRefundInputCents = orderRefundAmount.trim()
    ? parseMajorToCents(orderRefundAmount)
    : null
  const orderRefundExceedsRefundable = Boolean(
    !orderRefundRecovered &&
      selectedOrderRefundTranche &&
      parsedOrderRefundInputCents !== null &&
      parsedOrderRefundInputCents > selectedEffectiveRefundableCents
  )
  const orderRefundCanSubmit = Boolean(
    orderRefundDetailMatched &&
      selectedOrderRefundTranche &&
      (Boolean(orderRefundRecovered) || selectedEffectiveRefundableCents > 0)
  )

  const handleSelectOrderRefundTranche = (trancheId: string) => {
    if (orderRefundRecovered) return
    setOrderRefundTrancheId(trancheId)
    const tranche = capturedOrderRefundTranches.find(p => p.id === trancheId)
    if (tranche) {
      const effectiveRefundable = getEffectiveTrancheRefundableCents(
        tranche,
        orderRefundableCeiling
      )
      setOrderRefundAmount(
        effectiveRefundable > 0 ? formatCentsToMajor(effectiveRefundable) : ''
      )
    }
  }

  const handleDiscardRecoveredOrderRefund = () => {
    if (!orderRefundDetail) return
    clearPendingFinanceOp('order_refund', orderRefundDetail.order.id)
    setOrderRefundRecovered(null)
    setOrderRefundKey(generateIdempotencyKey('rf_ord'))
    toast.info('已放弃上次未明结果的防重键并生成全新防重键')
  }

  const handleSubmitOrderRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!orderRefundDetail || !matchesOrderLookup(orderRefundDetail.order, orderRefundLookupId)) {
      toast.error('请先点击「查询实收流水」确认目标定制单信息一致后再提交')
      return
    }
    const isRestored = Boolean(orderRefundRecovered)
    const effectiveTrancheId = orderRefundRecovered?.tranche_id || selectedOrderRefundTranche?.id || ''
    const effectiveTranche =
      capturedOrderRefundTranches.find(p => p.id === effectiveTrancheId) ?? selectedOrderRefundTranche
    if (!effectiveTranche) {
      toast.error('请选择要退回的实收流水')
      return
    }
    const effectiveAmountMajor = (
      orderRefundRecovered ? orderRefundRecovered.amount_major : orderRefundAmount
    ).trim()
    const effectiveReason = (
      orderRefundRecovered?.reason !== undefined ? orderRefundRecovered.reason : orderRefundReason
    ).trim()
    const effectiveOfflineRef = (
      orderRefundRecovered ? (orderRefundRecovered.offline_reference ?? '') : orderRefundOfflineRef
    ).trim()
    const effectiveProviderRefundId = orderRefundProviderRefundId.trim()
    const effectiveKey = (
      orderRefundRecovered ? orderRefundRecovered.idempotency_key : orderRefundKey
    ).trim()

    const trancheSummary = getTrancheRefundSummary(effectiveTranche)
    const effectiveRefundableCents = getEffectiveTrancheRefundableCents(
      effectiveTranche,
      getOrderRefundableCents(orderRefundDetail)
    )
    const maxAllowedCents = isRestored
      ? trancheSummary.amount_cents
      : effectiveRefundableCents
    if (!isRestored && maxAllowedCents <= 0) {
      toast.error('该笔实收流水本次实际可退上限为 $0.00，请核对订单级可退上限或在途退款后再操作')
      return
    }
    const amountCents = parseMajorToCents(effectiveAmountMajor, { maxCents: maxAllowedCents })
    if (amountCents === null || amountCents > maxAllowedCents) {
      toast.error(
        `退款金额必须为正数、不使用逗号作为小数点，且不超过${isRestored ? '实收流水金额' : '本次实际可退上限'} ${formatMoney(maxAllowedCents, effectiveTranche.currency_code)}`
      )
      return
    }
    if (!effectiveReason) {
      toast.error('请填写退款原因')
      return
    }
    if (!effectiveKey) {
      toast.error('请填写防重幂等键')
      return
    }

    const targetOrder = orderRefundDetail.order
    const basePendingRecord: PendingFinanceOpRecord = orderRefundRecovered ?? {
      op: 'order_refund',
      target_id: targetOrder.id,
      idempotency_key: effectiveKey,
      amount_major: effectiveAmountMajor,
      tranche_id: effectiveTranche.id,
      reason: effectiveReason,
      offline_reference: effectiveOfflineRef || undefined,
      provider_refund_id: effectiveProviderRefundId || undefined,
      summary: `定制单 ${targetOrder.order_no} 退款 ${formatMoney(amountCents, targetOrder.currency_code)}`,
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(
          '浏览器会话存储不可用，无法自动暂存防重键；如遇超时请手动记下当前防重幂等键再核对重试'
        )
      }
    }

    setOrderRefundBusy(true)
    try {
      const res = await customOrdersApi.refundOrder(targetOrder.id, {
        idempotency_key: effectiveKey,
        tranche_id: effectiveTranche.id,
        amount_cents: amountCents,
        reason: effectiveReason,
        ...(effectiveOfflineRef ? { offline_reference: effectiveOfflineRef } : {}),
        ...(effectiveProviderRefundId ? { provider_refund_id: effectiveProviderRefundId } : {}),
      })
      if (shouldKeepPendingIdempotencyKey(null, { receiptStatus: res.status })) {
        const pendingReceiptRecord: PendingFinanceOpRecord = {
          ...basePendingRecord,
          status: res.status,
          refund_id: res.id,
          refund_no: res.refund_no,
          provider_refund_id:
            res.provider_refund_id ??
            (effectiveProviderRefundId || basePendingRecord.provider_refund_id),
        }
        const persisted = savePendingFinanceOp(pendingReceiptRecord)
        if (!persisted) {
          toast.warning(
            '浏览器会话存储不可用，未能持久化在途退款防重键，请手动记录原防重幂等键与退款单号'
          )
        }
        setOrderRefundRecovered(pendingReceiptRecord)
        toast.warning(
          `退款单 ${res.refund_no} 在途处理中（pending），已保留原防重键；如超时请重开并填写 PayPal 商户退款号继续使用原防重键对账`
        )
      } else {
        clearPendingFinanceOp('order_refund', targetOrder.id)
        setOrderRefundRecovered(null)
        if (res.status === 'failed') {
          toast.error(
            `订单退款单 ${res.refund_no} 执行失败${res.failure_reason ? `：${res.failure_reason}` : ''}`
          )
        } else {
          toast.success(
            `订单退款单 ${res.refund_no} 已提交（当前状态：${getRefundStatusMeta(res.status).label}）`
          )
        }
      }
      setOrderRefundOpen(false)
      await Promise.all([loadRefunds(), loadOutbox()])
      onDataMutated?.()
    } catch (err) {
      if (shouldKeepPendingIdempotencyKey(err, { isRestored })) {
        if (!isRestored) {
          setOrderRefundRecovered(basePendingRecord)
        }
      } else {
        clearPendingFinanceOp('order_refund', targetOrder.id)
        setOrderRefundRecovered(null)
      }
      toast.error(err instanceof Error ? err.message : '发起订单退款失败')
    } finally {
      setOrderRefundBusy(false)
    }
  }

  // --- Handlers: Finance Record Payment (Offline / BNPL) ---
  const resetRecordPayForm = useCallback(() => {
    setRecordPayProvider('manual_recorded')
    setRecordPayMode('partial')
    setRecordPayAmount('')
    setRecordPayTxId('')
    setRecordPayNote('')
    setRecordPayInstallmentCount('')
    setRecordPayPlanRef('')
    setRecordPaySettledUpfront(true)
    setRecordPayRecovered(null)
    setRecordPayKey(generateIdempotencyKey('pay_fin'))
  }, [])

  const openRecordPayModal = () => {
    recordPayLookupSeqRef.current += 1
    setRecordPayOpen(true)
    setRecordPayLookupId('')
    setRecordPayDetail(null)
    setRecordPayLoading(false)
    resetRecordPayForm()
  }

  const handleRecordPayLookupIdChange = (nextVal: string) => {
    setRecordPayLookupId(nextVal)
    if (!recordPayDetail || !matchesOrderLookup(recordPayDetail.order, nextVal)) {
      recordPayLookupSeqRef.current += 1
      setRecordPayLoading(false)
      setRecordPayDetail(null)
      resetRecordPayForm()
    }
  }

  const handleLoadOrderForPayment = useCallback(
    async (overrideId?: string) => {
      const id = (overrideId ?? recordPayLookupId).trim()
      if (!id) {
        toast.error('请输入定制业务单号（CO_...）或内部主键（co_...）')
        return
      }
      const seq = ++recordPayLookupSeqRef.current
      setRecordPayLoading(true)
      setRecordPayDetail(null)
      resetRecordPayForm()
      try {
        const detail = await customOrdersApi.getOrderDetail(id)
        if (seq !== recordPayLookupSeqRef.current) return
        setRecordPayDetail(detail)
        const saved = loadPendingFinanceOp('record_payment', detail.order.id)
        if (saved) {
          setRecordPayRecovered(saved)
          setRecordPayKey(saved.idempotency_key)
          setRecordPayAmount(saved.amount_major)
          setRecordPayProvider(
            saved.provider && FINANCE_PAYMENT_PROVIDERS.some(p => p.value === saved.provider)
              ? saved.provider
              : 'manual_recorded'
          )
          setRecordPayMode(saved.payment_mode ?? 'partial')
          setRecordPayTxId(saved.provider_transaction_id ?? '')
          setRecordPayNote(saved.note ?? '')
          setRecordPayInstallmentCount(saved.installment_count ?? '')
          setRecordPayPlanRef(saved.plan_reference ?? '')
          setRecordPaySettledUpfront(
            typeof saved.settled_upfront === 'boolean' ? saved.settled_upfront : true
          )
        } else {
          setRecordPayRecovered(null)
          setRecordPayKey(generateIdempotencyKey('pay_fin'))
          setRecordPayProvider('manual_recorded')
          setRecordPayMode('partial')
          setRecordPayTxId('')
          setRecordPayNote('')
          setRecordPayInstallmentCount('')
          setRecordPayPlanRef('')
          setRecordPaySettledUpfront(true)
          const isClosedOrder =
            detail.order.status === 'shipped' ||
            detail.order.status === 'completed' ||
            detail.order.status === 'cancelled'
          if (!isClosedOrder && detail.progress.remaining_balance_cents > 0) {
            setRecordPayAmount(formatCentsToMajor(detail.progress.remaining_balance_cents))
          } else {
            setRecordPayAmount('')
          }
        }
      } catch (err) {
        if (seq !== recordPayLookupSeqRef.current) return
        setRecordPayDetail(null)
        toast.error(err instanceof Error ? err.message : '查询定制单失败')
      } finally {
        if (seq === recordPayLookupSeqRef.current) {
          setRecordPayLoading(false)
        }
      }
    },
    [recordPayLookupId, resetRecordPayForm]
  )

  useEffect(() => {
    if (!pendingShortcut) return
    if (pendingShortcut.nonce === lastConsumedShortcutNonceRef.current) return
    lastConsumedShortcutNonceRef.current = pendingShortcut.nonce
    const targetOrderNo = pendingShortcut.orderNo.trim()
    onConsumeShortcut?.(pendingShortcut.nonce)
    if (!targetOrderNo) return

    if (pendingShortcut.action === 'record_payment') {
      setOrderRefundOpen(false)
      recordPayLookupSeqRef.current += 1
      setRecordPayOpen(true)
      setRecordPayLookupId(targetOrderNo)
      setRecordPayDetail(null)
      resetRecordPayForm()
      void handleLoadOrderForPayment(targetOrderNo)
    } else if (pendingShortcut.action === 'order_refund') {
      setRecordPayOpen(false)
      orderRefundLookupSeqRef.current += 1
      setOrderRefundOpen(true)
      setOrderRefundLookupId(targetOrderNo)
      setOrderRefundDetail(null)
      resetOrderRefundForm()
      void handleLoadOrderForRefund(targetOrderNo)
    }
  }, [
    pendingShortcut,
    onConsumeShortcut,
    handleLoadOrderForPayment,
    handleLoadOrderForRefund,
    resetRecordPayForm,
    resetOrderRefundForm,
  ])

  const selectedProviderMeta = FINANCE_PAYMENT_PROVIDERS.find(p => p.value === recordPayProvider)
  const isBnplProvider = MANUAL_BNPL_PROVIDERS.includes(recordPayProvider)
  const recordPayDetailMatched = Boolean(
    recordPayDetail && matchesOrderLookup(recordPayDetail.order, recordPayLookupId)
  )
  const isIntentRefundRestored = Boolean(intentRefundRecovered)
  const isOrderRefundRestored = Boolean(orderRefundRecovered)
  const isRecordPayRestored = Boolean(recordPayRecovered)
  const recordPayIsClosedOrder = Boolean(
    recordPayDetail &&
      (recordPayDetail.order.status === 'shipped' ||
        recordPayDetail.order.status === 'completed' ||
        recordPayDetail.order.status === 'cancelled')
  )
  const recordPayHasBalance = Boolean(
    recordPayDetail && recordPayDetail.progress.remaining_balance_cents > 0
  )
  const recordPayBlockedForNewPayment = Boolean(
    recordPayDetailMatched &&
      !isRecordPayRestored &&
      (recordPayIsClosedOrder || !recordPayHasBalance)
  )
  const recordPayCanSubmit = Boolean(
    recordPayDetailMatched && !recordPayBlockedForNewPayment
  )

  const handleDiscardRecoveredRecordPay = () => {
    if (!recordPayDetail) return
    clearPendingFinanceOp('record_payment', recordPayDetail.order.id)
    setRecordPayRecovered(null)
    setRecordPayKey(generateIdempotencyKey('pay_fin'))
    toast.info('已放弃上次未明结果的防重键并生成全新防重键')
  }

  const handleSubmitRecordPayment = async (e: FormEvent) => {
    e.preventDefault()
    if (!recordPayDetail || !matchesOrderLookup(recordPayDetail.order, recordPayLookupId)) {
      toast.error('请先点击「查询剩余欠款」核对目标定制单及币种后再提交')
      return
    }
    const targetOrder = recordPayDetail.order
    const isRestored = Boolean(recordPayRecovered)
    if (!isRestored) {
      if (
        targetOrder.status === 'shipped' ||
        targetOrder.status === 'completed' ||
        targetOrder.status === 'cancelled'
      ) {
        toast.error(
          `当前定制单状态为「${getOrderStatusMeta(targetOrder).label}」，已处于关闭态，不可再新建财务录款`
        )
        return
      }
      if (recordPayDetail.progress.remaining_balance_cents <= 0) {
        toast.error('当前定制单已无剩余应付余额，不可再新建财务录款')
        return
      }
    }
    const effectiveProvider: PaymentProviderCode =
      recordPayRecovered?.provider &&
      FINANCE_PAYMENT_PROVIDERS.some(p => p.value === recordPayRecovered.provider)
        ? recordPayRecovered.provider
        : recordPayProvider
    const effectiveMode: PaymentMode = recordPayRecovered?.payment_mode ?? recordPayMode
    const effectiveAmountMajor = (
      recordPayRecovered ? recordPayRecovered.amount_major : recordPayAmount
    ).trim()
    const effectiveTxId = (
      recordPayRecovered ? (recordPayRecovered.provider_transaction_id ?? '') : recordPayTxId
    ).trim()
    const effectiveNote = (
      recordPayRecovered ? (recordPayRecovered.note ?? '') : recordPayNote
    ).trim()
    const effectiveInstallmentCountStr = (
      recordPayRecovered ? (recordPayRecovered.installment_count ?? '') : recordPayInstallmentCount
    ).trim()
    const effectivePlanRef = (
      recordPayRecovered ? (recordPayRecovered.plan_reference ?? '') : recordPayPlanRef
    ).trim()
    const effectiveSettledUpfront =
      typeof recordPayRecovered?.settled_upfront === 'boolean'
        ? recordPayRecovered.settled_upfront
        : recordPaySettledUpfront
    const effectiveKey = (
      recordPayRecovered ? recordPayRecovered.idempotency_key : recordPayKey
    ).trim()
    const effectiveProviderMeta = FINANCE_PAYMENT_PROVIDERS.find(
      p => p.value === effectiveProvider
    )
    const effectiveIsBnpl = MANUAL_BNPL_PROVIDERS.includes(effectiveProvider)

    const amountCents = parseMajorToCents(effectiveAmountMajor)
    if (amountCents === null) {
      toast.error('录款金额必须为正数且最多两位小数（不支持逗号作为小数点）')
      return
    }
    if (!effectiveKey) {
      toast.error('请填写防重幂等键')
      return
    }
    if (effectiveProviderMeta?.online && !effectiveTxId) {
      toast.error('BNPL / 线上分期录款必须填写外部交易流水号')
      return
    }
    if (!effectiveProviderMeta?.online && !effectiveTxId && !effectiveNote) {
      toast.error('线下录款须至少填写外部凭据号或财务备注')
      return
    }

    const installmentCountNum = effectiveInstallmentCountStr
      ? Number(effectiveInstallmentCountStr)
      : undefined
    if (
      installmentCountNum !== undefined &&
      (!Number.isSafeInteger(installmentCountNum) || installmentCountNum <= 0)
    ) {
      toast.error('分期期数须为正整数')
      return
    }

    const basePendingRecord: PendingFinanceOpRecord = recordPayRecovered ?? {
      op: 'record_payment',
      target_id: targetOrder.id,
      idempotency_key: effectiveKey,
      amount_major: effectiveAmountMajor,
      provider: effectiveProvider,
      payment_mode: effectiveMode,
      provider_transaction_id: effectiveTxId || undefined,
      note: effectiveNote || undefined,
      installment_count: effectiveInstallmentCountStr || undefined,
      plan_reference: effectivePlanRef || undefined,
      settled_upfront: effectiveSettledUpfront,
      summary: `定制单 ${targetOrder.order_no} 录款 ${formatMoney(amountCents, targetOrder.currency_code)}`,
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(
          '浏览器会话存储不可用，无法自动暂存防重键；如遇超时请手动记下当前防重幂等键再核对重试'
        )
      }
    }

    setRecordPayBusy(true)
    try {
      await customOrdersApi.recordPayment(targetOrder.id, {
        expected_version: targetOrder.version,
        amount_cents: amountCents,
        payment_mode: effectiveMode,
        payment_provider: effectiveProvider,
        ...(effectiveTxId ? { provider_transaction_id: effectiveTxId } : {}),
        idempotency_key: effectiveKey,
        ...(effectiveNote ? { note: effectiveNote } : {}),
        ...(effectiveIsBnpl || effectiveMode === 'installment'
          ? {
              installment_metadata: {
                bnpl_provider: effectiveProvider,
                ...(installmentCountNum ? { installment_count: installmentCountNum } : {}),
                merchant_settled_full_upfront: effectiveSettledUpfront,
                ...(effectivePlanRef ? { plan_reference: effectivePlanRef } : {}),
              },
            }
          : {}),
      })
      clearPendingFinanceOp('record_payment', targetOrder.id)
      setRecordPayRecovered(null)
      toast.success('财务录款已成功入账并刷新订单进度池')
      setRecordPayOpen(false)
      await loadOutbox()
      onDataMutated?.()
    } catch (err) {
      if (shouldKeepPendingIdempotencyKey(err, { isRestored })) {
        if (!isRestored) {
          setRecordPayRecovered(basePendingRecord)
        }
      } else {
        clearPendingFinanceOp('record_payment', targetOrder.id)
        setRecordPayRecovered(null)
      }
      toast.error(err instanceof Error ? err.message : '财务录款失败')
    } finally {
      setRecordPayBusy(false)
    }
  }

  // --- Handlers: Outbox Replay ---
  const handleRetryOutbox = async (event: CustomOutboxEventRecord) => {
    setRetryingEventId(event.id)
    try {
      await customOrdersApi.replayOutboxEvent(event.id)
      const channelLabel = getOutboxChannelMeta(event.delivery_channel).label
      toast.success(`事件 ${event.event_key}（${channelLabel}）已重新加入待投递队列`)
      await loadOutbox()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '单通道重推失败')
    } finally {
      setRetryingEventId(null)
    }
  }

  const unallocatedCount = intents.filter(i => i.status === 'unallocated_needs_refund').length

  return (
    <div className="flex flex-col gap-6">
      {/* =====================================================================
          Section 1: High-Priority Unallocated Exception Refund Queue
      ===================================================================== */}
      <Container className="p-0 overflow-hidden border-red-200/80">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base bg-red-50/40 px-5 py-4">
          <div className="flex items-start gap-2.5">
            <ExclamationCircleSolid className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                  高优先级 · 异常待退款队列（Payment Intents）
                </Heading>
                <Badge color="grey" size="2xsmall" className="tabular-nums">
                  共 {intentsCount} 条
                </Badge>
                {unallocatedCount > 0 && (
                  <Badge color="red" size="2xsmall">
                    {intentStatus === 'unallocated_needs_refund' ? intentsCount : unallocatedCount}{' '}
                    笔异常扣款待原路退回
                  </Badge>
                )}
              </div>
              <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                客户网关已扣款但因卡片取消/过期/余额变动未能拆账的异常捕获单，请核对后及时发起原路退款。
              </Text>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-52">
              <Select
                size="small"
                value={intentStatus}
                onValueChange={v => {
                  setIntentStatus(v as 'all' | PaymentIntentStatus)
                  setIntentsOffset(0)
                }}
              >
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="unallocated_needs_refund">仅异常待退款</Select.Item>
                  <Select.Item value="captured_pending_allocation">已扣款待拆账</Select.Item>
                  <Select.Item value="settled">已入账</Select.Item>
                  <Select.Item value="pending_gateway">网关处理中</Select.Item>
                  <Select.Item value="failed">失败</Select.Item>
                  <Select.Item value="cancelled">已取消 / 已退清</Select.Item>
                  <Select.Item value="expired">已过期</Select.Item>
                  <Select.Item value="all">全部状态</Select.Item>
                </Select.Content>
              </Select>
            </div>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={loadingIntents}
              onClick={() => void loadIntents()}
            >
              <ArrowPath />
              刷新
            </Button>
          </div>
        </div>

        {intentsError && (
          <div className="p-4">
            <Alert variant="error">{intentsError}</Alert>
          </div>
        )}

        {loadingIntents && intents.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            正在加载支付意图异常队列…
          </div>
        ) : intents.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            当前筛选条件下暂无异常待退款记录。
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>原意图号 / 外部交易号</Table.HeaderCell>
                    <Table.HeaderCell>状态</Table.HeaderCell>
                    <Table.HeaderCell>支付渠道</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">异常捕获金额</Table.HeaderCell>
                    <Table.HeaderCell>关联对象</Table.HeaderCell>
                    <Table.HeaderCell>失败原因 / 捕获时间</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">操作</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {intents.map(intent => {
                    const meta = getPaymentIntentStatusMeta(intent.status)
                    const needsRefund = intent.status === 'unallocated_needs_refund'
                    return (
                      <Table.Row key={intent.id}>
                        <Table.Cell>
                          <div className="font-mono text-xs font-semibold text-ui-fg-base">
                            {intent.intent_no}
                          </div>
                          <div className="font-mono text-[11px] text-ui-fg-muted">
                            {intent.provider_payment_id || intent.id}
                          </div>
                        </Table.Cell>
                        <Table.Cell>
                          <StatusBadge color={meta.color}>{meta.label}</StatusBadge>
                        </Table.Cell>
                        <Table.Cell className="text-xs text-ui-fg-base">
                          {getProviderLabel(intent.payment_provider)}
                        </Table.Cell>
                        <Table.Cell className="text-right font-semibold tabular-nums text-red-700">
                          {formatMoney(intent.amount_cents, intent.currency_code)}
                        </Table.Cell>
                        <Table.Cell className="text-xs">
                          {intent.custom_order_id ? (
                            <button
                              type="button"
                              className="font-mono text-ui-fg-interactive hover:underline"
                              onClick={() => onInspectOrder(intent.custom_order_id!)}
                            >
                              {intent.custom_order_id}
                            </button>
                          ) : intent.payment_card_id ? (
                            <span className="font-mono text-ui-fg-subtle">
                              卡片 {intent.payment_card_id}
                            </span>
                          ) : (
                            '—'
                          )}
                        </Table.Cell>
                        <Table.Cell className="max-w-[260px] text-xs">
                          <div className="text-ui-fg-base">
                            {intent.failure_code ? `[${intent.failure_code}] ` : ''}
                            {intent.failure_reason || '—'}
                          </div>
                          <div className="text-[11px] text-ui-fg-muted">
                            {formatDateTime(intent.captured_at || intent.created_at)}
                          </div>
                        </Table.Cell>
                        <Table.Cell className="text-right">
                          {needsRefund ? (
                            <Button
                              type="button"
                              size="small"
                              variant="danger"
                              onClick={() => openIntentRefundModal(intent)}
                            >
                              发起原路退款
                            </Button>
                          ) : (
                            <span className="text-xs text-ui-fg-muted">—</span>
                          )}
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            </div>
          </>
        )}

        {(intentsCount > INTENTS_LIMIT || intentsOffset > 0) && (
          <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
            <span className="tabular-nums">
              {intents.length > 0
                ? `第 ${intentsOffset + 1}–${Math.min(intentsOffset + intents.length, intentsCount)} 条，共 ${intentsCount} 条`
                : `当前页暂无记录，共 ${intentsCount} 条`}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={intentsOffset === 0 || loadingIntents}
                onClick={() => setIntentsOffset(prev => Math.max(0, prev - INTENTS_LIMIT))}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={intentsOffset + INTENTS_LIMIT >= intentsCount || loadingIntents}
                onClick={() => setIntentsOffset(prev => prev + INTENTS_LIMIT)}
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </Container>

      {/* =====================================================================
          Section 2: Refunds Management + Order Refund + Offline/BNPL Recording
      ===================================================================== */}
      <Container className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                退款流水管理 · 订单退款与财务录款
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                共 {refundsCount} 条
              </Badge>
            </div>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              管理员仅对满足后端核对条件的滞留待处理退款执行人工结案。
            </Text>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="small" variant="secondary" onClick={openRecordPayModal}>
              <Plus />
              财务录款（线下 / BNPL）
            </Button>
            <Button type="button" size="small" variant="primary" onClick={openOrderRefundModal}>
              <CurrencyDollar />
              发起订单退款
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base bg-ui-bg-subtle/60 px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['pending', '处理中（pending）'],
                ['succeeded', '退款成功（succeeded）'],
                ['failed', '失败 / 已结案（failed）'],
              ] as const
            ).map(([val, label]) => (
              <Button
                key={val}
                type="button"
                size="small"
                variant={refundStatus === val ? 'primary' : 'secondary'}
                onClick={() => {
                  setRefundStatus(val)
                  setRefundsOffset(0)
                }}
              >
                {label}
              </Button>
            ))}
          </div>

          <form
            className="flex items-center gap-2"
            onSubmit={e => {
              e.preventDefault()
              setRefundsOffset(0)
              setAppliedRefundOrder(refundOrderFilter.trim())
            }}
          >
            <Input
              size="small"
              placeholder="按定制单号或主键过滤（CO_... / co_...）"
              className="w-64"
              value={refundOrderFilter}
              onChange={e => setRefundOrderFilter(e.target.value)}
            />
            <Button type="submit" size="small" variant="secondary" disabled={loadingRefunds}>
              筛选
            </Button>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={loadingRefunds}
              onClick={() => void loadRefunds()}
            >
              <ArrowPath />
            </Button>
          </form>
        </div>

        {refundsError && (
          <div className="p-4">
            <Alert variant="error">{refundsError}</Alert>
          </div>
        )}

        {loadingRefunds && refunds.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">正在加载退款流水…</div>
        ) : refunds.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">暂无符合条件的退款记录。</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>退款单号 / 创建时间</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">退款金额</Table.HeaderCell>
                    <Table.HeaderCell>渠道 / 外部退款号</Table.HeaderCell>
                    <Table.HeaderCell>状态</Table.HeaderCell>
                    <Table.HeaderCell>关联订单 / 意图</Table.HeaderCell>
                    <Table.HeaderCell>原因与失败 / 结案说明</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">操作</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {refunds.map(refund => {
                    const meta = getRefundStatusMeta(refund.status)
                    const showAdminClose = context.actor.can_admin && refund.can_admin_close
                    return (
                      <Table.Row key={refund.id}>
                        <Table.Cell>
                          <div className="font-mono text-xs font-semibold text-ui-fg-base">
                            {refund.refund_no}
                          </div>
                          <div className="text-[11px] text-ui-fg-muted">
                            {formatDateTime(refund.created_at)}
                          </div>
                        </Table.Cell>
                        <Table.Cell className="text-right font-semibold tabular-nums text-ui-fg-base">
                          {formatMoney(refund.amount_cents, refund.currency_code)}
                        </Table.Cell>
                        <Table.Cell className="text-xs">
                          <div className="text-ui-fg-base">{getProviderLabel(refund.provider)}</div>
                          <div className="font-mono text-[11px] text-ui-fg-muted">
                            {refund.provider_refund_id || '暂无外部退款号'}
                          </div>
                        </Table.Cell>
                        <Table.Cell>
                          <StatusBadge color={meta.color}>{meta.label}</StatusBadge>
                        </Table.Cell>
                        <Table.Cell className="text-xs">
                          {refund.custom_order_id ? (
                            <button
                              type="button"
                              className="font-mono text-ui-fg-interactive hover:underline"
                              onClick={() => onInspectOrder(refund.custom_order_id!)}
                            >
                              {refund.custom_order_id}
                            </button>
                          ) : refund.payment_intent_id ? (
                            <span className="font-mono text-ui-fg-subtle">
                              意图 {refund.payment_intent_id}
                            </span>
                          ) : (
                            '—'
                          )}
                        </Table.Cell>
                        <Table.Cell className="max-w-[280px] text-xs">
                          <div className="text-ui-fg-base">{refund.reason}</div>
                          {refund.failure_reason && (
                            <div className="mt-0.5 text-red-700">
                              异常：{refund.failure_reason}
                            </div>
                          )}
                          {refund.closed_by && (
                            <div className="mt-0.5 text-ui-fg-muted">
                              人工结案：{refund.closed_by}（{refund.closure_reason || '—'}）
                            </div>
                          )}
                        </Table.Cell>
                        <Table.Cell className="text-right">
                          {showAdminClose ? (
                            <Button
                              type="button"
                              size="small"
                              variant="danger"
                              onClick={() => {
                                setClosingRefund(refund)
                                setCloseReason('')
                              }}
                            >
                              <ShieldCheck />
                              管理员人工结案
                            </Button>
                          ) : (
                            <span className="text-xs text-ui-fg-muted">—</span>
                          )}
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            </div>
          </>
        )}

        {(refundsCount > REFUNDS_LIMIT || refundsOffset > 0) && (
          <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
            <span>
              {refunds.length > 0
                ? `第 ${refundsOffset + 1}–${Math.min(refundsOffset + refunds.length, refundsCount)} 条，共 ${refundsCount} 条`
                : `当前页暂无记录，共 ${refundsCount} 条`}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={refundsOffset === 0 || loadingRefunds}
                onClick={() => setRefundsOffset(prev => Math.max(0, prev - REFUNDS_LIMIT))}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={refundsOffset + REFUNDS_LIMIT >= refundsCount || loadingRefunds}
                onClick={() => setRefundsOffset(prev => prev + REFUNDS_LIMIT)}
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </Container>

      {/* =====================================================================
          Section 3: Independent Outbox Event Delivery Monitor
      ===================================================================== */}
      <Container className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                独立 Outbox 领域事件投递监控
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                共 {outboxCount} 条
              </Badge>
            </div>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              按 Webhook、阿里云 RabbitMQ 与客户收款邮件三通道独立监控定制账本投递状态；管理员可对单条失败/死信记录执行单通道重推。
            </Text>
          </div>
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={loadingOutbox}
            onClick={() => void loadOutbox()}
          >
            <ArrowPath />
            刷新队列
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base bg-ui-bg-subtle/60 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-44">
              <Select
                size="small"
                value={outboxChannel}
                onValueChange={v => {
                  setOutboxChannel(v as 'all' | OutboxDeliveryChannel)
                  setOutboxOffset(0)
                }}
              >
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">全部投递通道</Select.Item>
                  <Select.Item value="webhook">Webhook</Select.Item>
                  <Select.Item value="amqp">阿里云 RabbitMQ</Select.Item>
                  <Select.Item value="customer_email">客户收款邮件</Select.Item>
                </Select.Content>
              </Select>
            </div>

            <div className="w-40">
              <Select
                size="small"
                value={outboxStatus}
                onValueChange={v => {
                  setOutboxStatus(v as 'all' | OutboxStatus)
                  setOutboxOffset(0)
                }}
              >
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">全部状态</Select.Item>
                  <Select.Item value="dead_letter">死信（dead_letter）</Select.Item>
                  <Select.Item value="pending">待投递（pending）</Select.Item>
                  <Select.Item value="processing">投递中（processing）</Select.Item>
                  <Select.Item value="delivered">已投递（delivered）</Select.Item>
                </Select.Content>
              </Select>
            </div>

            <div className="w-60">
              <Select
                size="small"
                value={outboxEventType}
                onValueChange={v => {
                  setOutboxEventType(v)
                  setOutboxOffset(0)
                }}
              >
                <Select.Trigger>
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">全部事件类型</Select.Item>
                  {OUTBOX_EVENT_TYPE_OPTIONS.filter(v => v !== 'all').map(type => (
                    <Select.Item key={type} value={type}>
                      {getEventTypeLabel(type)}（{type}）
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>
          </div>

          <form
            className="flex items-center gap-2"
            onSubmit={e => {
              e.preventDefault()
              setOutboxOffset(0)
              setAppliedOutboxAggregate(outboxAggregateInput.trim())
            }}
          >
            <Input
              size="small"
              className="w-56"
              placeholder="按聚合 ID 过滤（co_ / pi_）"
              value={outboxAggregateInput}
              onChange={e => setOutboxAggregateInput(e.target.value)}
            />
            <Button type="submit" size="small" variant="secondary" disabled={loadingOutbox}>
              筛选
            </Button>
          </form>
        </div>

        {outboxError && (
          <div className="p-4">
            <Alert variant="error">{outboxError}</Alert>
          </div>
        )}

        {loadingOutbox && events.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">正在加载 Outbox 事件…</div>
        ) : events.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">暂无符合条件的 Outbox 事件。</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>投递通道</Table.HeaderCell>
                    <Table.HeaderCell>事件键 / 创建时间</Table.HeaderCell>
                    <Table.HeaderCell>事件类型</Table.HeaderCell>
                    <Table.HeaderCell>聚合对象</Table.HeaderCell>
                    <Table.HeaderCell>状态</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">重试次数</Table.HeaderCell>
                    <Table.HeaderCell>最近脱敏错误 / 投递时间</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">操作</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {events.map(ev => {
                    const meta = getOutboxStatusMeta(ev.status)
                    const channelMeta = getOutboxChannelMeta(ev.delivery_channel)
                    const canRetry = isOutboxRetryable(ev, context.actor.can_admin)
                    return (
                      <Table.Row key={ev.id}>
                        <Table.Cell>
                          <Badge color={channelMeta.color} size="2xsmall">
                            {channelMeta.label}
                          </Badge>
                        </Table.Cell>
                        <Table.Cell>
                          <div className="max-w-[210px] truncate font-mono text-xs text-ui-fg-base">
                            {ev.event_key}
                          </div>
                          <div className="text-[11px] text-ui-fg-muted">
                            {formatDateTime(ev.created_at)}
                          </div>
                        </Table.Cell>
                        <Table.Cell>
                          <div className="text-xs font-medium text-ui-fg-base">
                            {getEventTypeLabel(ev.event_type)}
                          </div>
                          <div className="font-mono text-[11px] text-ui-fg-muted">
                            {ev.event_type}
                          </div>
                        </Table.Cell>
                        <Table.Cell className="text-xs">
                          <div className="text-[11px] text-ui-fg-muted">{ev.aggregate_type}</div>
                          {ev.aggregate_type === 'custom_order' ? (
                            <button
                              type="button"
                              className="font-mono text-ui-fg-interactive hover:underline"
                              onClick={() => onInspectOrder(ev.aggregate_id)}
                            >
                              {ev.aggregate_id}
                            </button>
                          ) : (
                            <span className="font-mono text-ui-fg-base">{ev.aggregate_id}</span>
                          )}
                        </Table.Cell>
                        <Table.Cell>
                          <StatusBadge color={meta.color}>{meta.label}</StatusBadge>
                        </Table.Cell>
                        <Table.Cell className="text-right font-mono text-xs tabular-nums text-ui-fg-base">
                          {ev.attempts} / {ev.max_attempts}
                        </Table.Cell>
                        <Table.Cell className="max-w-[220px] text-xs">
                          {ev.last_error ? (
                            <span className="font-mono text-red-700">{ev.last_error}</span>
                          ) : ev.delivered_at ? (
                            <span className="text-emerald-700">
                              已投递 {formatDateTime(ev.delivered_at)}
                            </span>
                          ) : (
                            <span className="text-ui-fg-muted">
                              下次重试：{formatDateTime(ev.next_retry_at)}
                            </span>
                          )}
                        </Table.Cell>
                        <Table.Cell className="text-right">
                          {canRetry ? (
                            <Button
                              type="button"
                              size="small"
                              variant="secondary"
                              isLoading={retryingEventId === ev.id}
                              onClick={() => void handleRetryOutbox(ev)}
                            >
                              手动重推
                            </Button>
                          ) : (
                            <span className="text-xs text-ui-fg-muted">—</span>
                          )}
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            </div>
          </>
        )}

        {(outboxCount > OUTBOX_LIMIT || outboxOffset > 0) && (
          <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
            <span className="tabular-nums">
              {events.length > 0
                ? `第 ${outboxOffset + 1}–${Math.min(outboxOffset + events.length, outboxCount)} 条，共 ${outboxCount} 条`
                : `当前页暂无记录，共 ${outboxCount} 条`}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={outboxOffset === 0 || loadingOutbox}
                onClick={() => setOutboxOffset(prev => Math.max(0, prev - OUTBOX_LIMIT))}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={outboxOffset + OUTBOX_LIMIT >= outboxCount || loadingOutbox}
                onClick={() => setOutboxOffset(prev => prev + OUTBOX_LIMIT)}
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </Container>

      {/* =====================================================================
          Modal 1: Refund Unallocated Payment Intent
      ===================================================================== */}
      <FocusModal
        open={Boolean(refundingIntent)}
        onOpenChange={open => {
          if (!open && !intentRefundBusy) setRefundingIntent(null)
        }}
      >
        <FocusModal.Content className="max-w-lg mx-auto my-auto h-fit">
          <FocusModal.Header>
            <FocusModal.Title>异常扣款原路退款</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6">
            {refundingIntent && (
              <form id="intent-refund-form" onSubmit={handleSubmitIntentRefund} className="space-y-4">
                <div className="rounded-md border border-red-200 bg-red-50/60 p-3.5 text-xs space-y-1">
                  <div className="font-mono font-semibold text-red-950">
                    意图号：{refundingIntent.intent_no}
                  </div>
                  <div className="text-red-900">
                    渠道：{getProviderLabel(refundingIntent.payment_provider)} · 捕获金额：
                    <strong className="tabular-nums">
                      {formatMoney(refundingIntent.amount_cents, refundingIntent.currency_code)}
                    </strong>
                  </div>
                  {refundingIntent.provider_payment_id && (
                    <div className="font-mono text-red-800">
                      外部捕获号：{refundingIntent.provider_payment_id}
                    </div>
                  )}
                </div>

                {intentRefundRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        {intentRefundRecovered.status === 'pending'
                          ? `原路退款单 ${intentRefundRecovered.refund_no ?? intentRefundRecovered.refund_id ?? ''} 当前仍在途（pending），已锁定原交易参数并复用原防重键；如超时请填写 PayPal 商户退款号继续使用原防重键对账（${intentRefundRecovered.summary} · ${formatDateTime(intentRefundRecovered.saved_at)}）。`
                          : `检测到上次同目标操作结果未明，已自动锁定原交易参数并复用原防重键以避免重复扣款/入账（${intentRefundRecovered.summary} · ${formatDateTime(intentRefundRecovered.saved_at)}）。如需对账可补充 PayPal 商户退款号后重试。`}
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={intentRefundBusy}
                          onClick={handleDiscardRecoveredIntentRefund}
                        >
                          放弃旧键、开启全新一笔
                        </Button>
                      </div>
                    </div>
                  </Alert>
                )}

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    本次原路退款金额（{formatCurrencyCode(refundingIntent.currency_code)}）*
                  </Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={isIntentRefundRestored}
                    className="tabular-nums"
                    value={intentRefundAmount}
                    onChange={e => setIntentRefundAmount(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" className="mb-1 block text-ui-fg-subtle">
                    PayPal 商户退款号（超时对账用，可选）
                  </Label>
                  <Input
                    placeholder="仅在 PayPal 退款超时且商户后台已确认退款时填写"
                    value={intentRefundProviderRefundId}
                    onChange={e => setIntentRefundProviderRefundId(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    防重幂等键 *
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      required
                      disabled={isIntentRefundRestored}
                      className="font-mono text-xs"
                      value={intentRefundKey}
                      onChange={e => setIntentRefundKey(e.target.value)}
                    />
                    {!isIntentRefundRestored && (
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        onClick={() => setIntentRefundKey(generateIdempotencyKey('rf_intent'))}
                      >
                        重新生成
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    退款原因 *
                  </Label>
                  <Textarea
                    rows={2}
                    required
                    disabled={isIntentRefundRestored}
                    value={intentRefundReason}
                    onChange={e => setIntentRefundReason(e.target.value)}
                  />
                </div>
              </form>
            )}
          </FocusModal.Body>
          <FocusModal.Footer>
            <Button
              type="button"
              variant="secondary"
              disabled={intentRefundBusy}
              onClick={() => setRefundingIntent(null)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="intent-refund-form"
              variant="danger"
              isLoading={intentRefundBusy}
            >
              确认发起原路退款
            </Button>
          </FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>

      {/* =====================================================================
          Modal 2: Admin Manual Close Pending Refund
      ===================================================================== */}
      <FocusModal
        open={Boolean(closingRefund)}
        onOpenChange={open => {
          if (!open && !closeBusy) setClosingRefund(null)
        }}
      >
        <FocusModal.Content className="max-w-lg mx-auto my-auto h-fit">
          <FocusModal.Header>
            <FocusModal.Title>管理员人工结案（滞留 Pending 退款）</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6">
            {closingRefund && (
              <form id="close-refund-form" onSubmit={handleConfirmCloseRefund} className="space-y-4">
                <Alert variant="warning">
                  请先在支付服务商商户后台人工核实该笔退款单{' '}
                  <strong className="font-mono">{closingRefund.refund_no}</strong>（
                  {formatMoney(closingRefund.amount_cents, closingRefund.currency_code)}）确未执行出款。结案后状态将置为{' '}
                  <code>failed</code> 并释放退款预留额度。
                </Alert>
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    商户后台核对依据 *
                  </Label>
                  <Textarea
                    rows={3}
                    required
                    placeholder="例：已在 PayPal / Oceanpayment 商户后台按原交易号核查，无对应退款流水，确认未出款"
                    value={closeReason}
                    onChange={e => setCloseReason(e.target.value)}
                  />
                </div>
              </form>
            )}
          </FocusModal.Body>
          <FocusModal.Footer>
            <Button
              type="button"
              variant="secondary"
              disabled={closeBusy}
              onClick={() => setClosingRefund(null)}
            >
              取消
            </Button>
            <Button type="submit" form="close-refund-form" variant="danger" isLoading={closeBusy}>
              确认人工结案
            </Button>
          </FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>

      {/* =====================================================================
          Modal 3: Initiate Order Refund
      ===================================================================== */}
      <FocusModal
        open={orderRefundOpen}
        onOpenChange={open => {
          if (!open && !orderRefundBusy) {
            orderRefundLookupSeqRef.current += 1
            setOrderRefundOpen(false)
          }
        }}
      >
        <FocusModal.Content className="max-w-xl mx-auto my-auto h-fit">
          <FocusModal.Header>
            <FocusModal.Title>发起定制单退款</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6 space-y-4 overflow-y-auto max-h-[75vh]">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label size="small" weight="plus" className="mb-1 block">
                  定制单号 / 内部主键 *
                </Label>
                <Input
                  placeholder="支持定制业务单号 CO_... 或内部主键 co_..."
                  value={orderRefundLookupId}
                  onChange={e => handleOrderRefundLookupIdChange(e.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                isLoading={orderRefundLoading}
                onClick={() => void handleLoadOrderForRefund()}
              >
                查询实收流水
              </Button>
            </div>

            {!orderRefundDetailMatched && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                支持输入定制业务单号（CO_...）或内部主键（co_...），点击「查询实收流水」核对实收记录、剩余可退金额及币种后方可提交退款。
              </Text>
            )}

            {orderRefundDetailMatched && orderRefundDetail && (
              <form id="order-refund-form" onSubmit={handleSubmitOrderRefund} className="space-y-4">
                {orderRefundRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        {orderRefundRecovered.status === 'pending'
                          ? `订单退款单 ${orderRefundRecovered.refund_no ?? orderRefundRecovered.refund_id ?? ''} 当前仍在途（pending），已锁定原交易参数并复用原防重键；如超时请填写 PayPal 商户退款号继续使用原防重键对账（${orderRefundRecovered.summary} · ${formatDateTime(orderRefundRecovered.saved_at)}）。`
                          : `检测到上次同目标操作结果未明，已自动锁定原交易参数并复用原防重键以避免重复扣款/入账（${orderRefundRecovered.summary} · ${formatDateTime(orderRefundRecovered.saved_at)}）。如需对账可补充 PayPal 商户退款号后重试。`}
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={orderRefundBusy}
                          onClick={handleDiscardRecoveredOrderRefund}
                        >
                          放弃旧键、开启全新一笔
                        </Button>
                      </div>
                    </div>
                  </Alert>
                )}

                <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-ui-fg-base">
                      {orderRefundDetail.order.order_no}
                    </span>
                    <span className="text-ui-fg-subtle">{orderRefundDetail.order.customer_email}</span>
                  </div>
                  <div className="tabular-nums text-ui-fg-subtle">
                    累计实收 {formatMoney(orderRefundDetail.order.paid_total_cents, orderRefundDetail.order.currency_code)}{' '}
                    · 已退 {formatMoney(orderRefundDetail.order.refunded_total_cents, orderRefundDetail.order.currency_code)}
                    {orderRefundDetail.order.status === 'cancelled'
                      ? ` · 取消核准可退额 ${formatMoney(orderRefundDetail.cancellation_preview.approved_refund_cents, orderRefundDetail.order.currency_code)}`
                      : ''}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border-base pt-1.5 tabular-nums">
                    <span className="font-medium text-ui-fg-base">
                      订单级剩余可退上限（已综合取消核准额与全部预留）
                    </span>
                    <strong
                      className={
                        orderRefundableCeiling > 0
                          ? 'font-semibold text-emerald-700'
                          : 'font-semibold text-red-700'
                      }
                    >
                      {formatMoney(orderRefundableCeiling, orderRefundDetail.order.currency_code)}
                    </strong>
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    选择对应实收流水 *
                  </Label>
                  {capturedOrderRefundTranches.length === 0 ? (
                    <Alert variant="warning">
                      该定制单暂无已捕获的实收流水，当前无法发起订单退款。
                    </Alert>
                  ) : (
                    <Select
                      value={orderRefundTrancheId}
                      disabled={isOrderRefundRestored}
                      onValueChange={handleSelectOrderRefundTranche}
                    >
                      <Select.Trigger>
                        <Select.Value placeholder="选择已捕获的实收流水" />
                      </Select.Trigger>
                      <Select.Content>
                        {capturedOrderRefundTranches.map(tranche => {
                          const summary = getTrancheRefundSummary(tranche)
                          const effectiveRefundable = getEffectiveTrancheRefundableCents(
                            tranche,
                            orderRefundableCeiling
                          )
                          return (
                            <Select.Item key={tranche.id} value={tranche.id}>
                              实收 {formatMoney(summary.amount_cents, tranche.currency_code)} · 单笔剩余{' '}
                              {formatMoney(summary.refundable_cents, tranche.currency_code)} · 本次可退{' '}
                              {formatMoney(effectiveRefundable, tranche.currency_code)} ·{' '}
                              {getProviderLabel(tranche.provider)} · {formatDateTime(tranche.paid_at)}
                            </Select.Item>
                          )
                        })}
                      </Select.Content>
                    </Select>
                  )}
                </div>

                {selectedOrderRefundTranche && selectedOrderRefundSummary && (
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 text-xs space-y-2">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 tabular-nums">
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">实收金额</div>
                        <div className="mt-0.5 font-semibold text-ui-fg-base">
                          {formatMoney(
                            selectedOrderRefundSummary.amount_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">已退</div>
                        <div className="mt-0.5 font-semibold text-ui-fg-base">
                          {formatMoney(
                            selectedOrderRefundSummary.refunded_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">在途</div>
                        <div
                          className={
                            selectedOrderRefundSummary.pending_refund_cents > 0
                              ? 'mt-0.5 font-semibold text-amber-700'
                              : 'mt-0.5 font-semibold text-ui-fg-muted'
                          }
                        >
                          {formatMoney(
                            selectedOrderRefundSummary.pending_refund_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">单笔剩余</div>
                        <div
                          className={
                            selectedOrderRefundSummary.refundable_cents > 0
                              ? 'mt-0.5 font-semibold text-ui-fg-base'
                              : 'mt-0.5 font-semibold text-ui-fg-muted'
                          }
                        >
                          {formatMoney(
                            selectedOrderRefundSummary.refundable_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">本次实际可退上限</div>
                        <div
                          className={
                            selectedEffectiveRefundableCents > 0
                              ? 'mt-0.5 font-semibold text-emerald-700'
                              : 'mt-0.5 font-semibold text-red-700'
                          }
                        >
                          {formatMoney(
                            selectedEffectiveRefundableCents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                    </div>
                    {!isOrderRefundRestored &&
                      selectedEffectiveRefundableCents < selectedOrderRefundSummary.refundable_cents && (
                        <div className="text-amber-800 tabular-nums">
                          注：该笔流水单笔剩余 {formatMoney(selectedOrderRefundSummary.refundable_cents, selectedOrderRefundTranche.currency_code)}，但受订单级剩余可退上限（{formatMoney(orderRefundableCeiling, orderRefundDetail.order.currency_code)}）约束，本次实际最多可退 {formatMoney(selectedEffectiveRefundableCents, selectedOrderRefundTranche.currency_code)}。
                        </div>
                      )}
                    {!isOrderRefundRestored && selectedEffectiveRefundableCents === 0 && (
                      <div className="text-red-700">
                        {orderRefundableCeiling === 0
                          ? '订单级剩余可退上限为 0（已达取消核准上限、已全额退清或被在途退款全额预留），当前不可发起新退款。'
                          : '该笔流水剩余可退金额为 0（已全额退回或存在在途退款占用），请切换其他流水或核对在途退款。'}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <Label size="small" weight="plus" className="block">
                        本次退款金额（{formatCurrencyCode(orderRefundDetail.order.currency_code)}）*
                      </Label>
                      {!isOrderRefundRestored &&
                        selectedOrderRefundTranche &&
                        selectedEffectiveRefundableCents > 0 && (
                          <button
                            type="button"
                            className="text-[11px] font-medium text-ui-fg-interactive hover:underline"
                            onClick={() =>
                              setOrderRefundAmount(
                                formatCentsToMajor(selectedEffectiveRefundableCents)
                              )
                            }
                          >
                            填入剩余可退
                          </button>
                        )}
                    </div>
                    <Input
                      type="text"
                      inputMode="decimal"
                      required
                      disabled={!selectedOrderRefundTranche || isOrderRefundRestored}
                      className="tabular-nums"
                      value={orderRefundAmount}
                      onChange={e => setOrderRefundAmount(e.target.value)}
                    />
                    {!isOrderRefundRestored && selectedOrderRefundSummary && selectedOrderRefundTranche && (
                      <Text
                        size="xsmall"
                        className={
                          orderRefundExceedsRefundable
                            ? 'mt-1 text-red-700 tabular-nums'
                            : 'mt-1 text-ui-fg-muted tabular-nums'
                        }
                      >
                        {orderRefundExceedsRefundable
                          ? `超出本次实际可退上限 ${formatMoney(selectedEffectiveRefundableCents, selectedOrderRefundTranche.currency_code)}`
                          : !orderRefundAmount.trim() && selectedEffectiveRefundableCents > 0
                            ? `本次实际可退上限 ${formatMoney(selectedEffectiveRefundableCents, selectedOrderRefundTranche.currency_code)}，可点击右上角快速填入`
                            : `本次实际可退上限 ${formatMoney(selectedEffectiveRefundableCents, selectedOrderRefundTranche.currency_code)}`}
                      </Text>
                    )}
                  </div>
                  <div>
                    <Label size="small" className="mb-1 block text-ui-fg-subtle">
                      线下 / 商户退款凭据号
                    </Label>
                    <Input
                      disabled={isOrderRefundRestored}
                      placeholder="线下收款必填；网关原路退留空"
                      value={orderRefundOfflineRef}
                      onChange={e => setOrderRefundOfflineRef(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <Label size="small" className="mb-1 block text-ui-fg-subtle">
                    PayPal 商户退款号（超时对账用，可选）
                  </Label>
                  <Input
                    placeholder="仅在 PayPal 退款超时且商户后台已确认退款时填写"
                    value={orderRefundProviderRefundId}
                    onChange={e => setOrderRefundProviderRefundId(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    防重幂等键 *
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      required
                      disabled={isOrderRefundRestored}
                      className="font-mono text-xs"
                      value={orderRefundKey}
                      onChange={e => setOrderRefundKey(e.target.value)}
                    />
                    {!isOrderRefundRestored && (
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        onClick={() => setOrderRefundKey(generateIdempotencyKey('rf_ord'))}
                      >
                        重新生成
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    退款原因 *
                  </Label>
                  <Textarea
                    rows={2}
                    required
                    disabled={isOrderRefundRestored}
                    placeholder="例：客户中途取消订单，按核准金额退回部分实付款"
                    value={orderRefundReason}
                    onChange={e => setOrderRefundReason(e.target.value)}
                  />
                </div>
              </form>
            )}
          </FocusModal.Body>
          <FocusModal.Footer>
            <Button
              type="button"
              variant="secondary"
              disabled={orderRefundBusy}
              onClick={() => setOrderRefundOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="order-refund-form"
              variant="primary"
              disabled={!orderRefundCanSubmit}
              isLoading={orderRefundBusy}
            >
              确认发起订单退款
            </Button>
          </FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>

      {/* =====================================================================
          Modal 4: Finance Record Payment (Offline / Klarna / Afterpay / Affirm)
      ===================================================================== */}
      <FocusModal
        open={recordPayOpen}
        onOpenChange={open => {
          if (!open && !recordPayBusy) {
            recordPayLookupSeqRef.current += 1
            setRecordPayOpen(false)
          }
        }}
      >
        <FocusModal.Content className="max-w-xl mx-auto my-auto h-fit">
          <FocusModal.Header>
            <FocusModal.Title>财务录款（线下 / Klarna / Afterpay / Affirm）</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6 space-y-4 overflow-y-auto max-h-[75vh]">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label size="small" weight="plus" className="mb-1 block">
                  定制单号 / 内部主键 *
                </Label>
                <Input
                  placeholder="支持定制业务单号 CO_... 或内部主键 co_..."
                  value={recordPayLookupId}
                  onChange={e => handleRecordPayLookupIdChange(e.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                isLoading={recordPayLoading}
                onClick={() => void handleLoadOrderForPayment()}
              >
                查询剩余欠款
              </Button>
            </div>

            {!recordPayDetailMatched && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                支持输入定制业务单号（CO_...）或内部主键（co_...），点击「查询剩余欠款」核对订单号、版本与币种后方可入账。
              </Text>
            )}

            {recordPayDetailMatched && recordPayDetail && (
              <>
                {recordPayRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        检测到上次同目标操作结果未明，已自动锁定原交易参数并复用原防重键以避免重复入账（
                        {recordPayRecovered.summary} · {formatDateTime(recordPayRecovered.saved_at)}）。如需修改参数请先核实原交易未入账后再点击下方放弃旧键。
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={recordPayBusy}
                          onClick={handleDiscardRecoveredRecordPay}
                        >
                          放弃旧键、开启全新一笔
                        </Button>
                      </div>
                    </div>
                  </Alert>
                )}

                <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-ui-fg-base">
                      {recordPayDetail.order.order_no} · {recordPayDetail.order.title}
                    </span>
                    <span className="text-ui-fg-subtle">
                      {formatCurrencyCode(recordPayDetail.order.currency_code)} · v
                      {recordPayDetail.order.version}
                    </span>
                  </div>
                  <div className="tabular-nums text-ui-fg-subtle">
                    剩余待付余额：
                    <strong className="text-ui-fg-base">
                      {formatMoney(
                        recordPayDetail.progress.remaining_balance_cents,
                        recordPayDetail.order.currency_code
                      )}
                    </strong>{' '}
                    · 已实付{' '}
                    {formatMoney(
                      recordPayDetail.progress.total_paid_cents,
                      recordPayDetail.order.currency_code
                    )}{' '}
                    · 状态：{getOrderStatusMeta(recordPayDetail.order).label}
                  </div>
                </div>

                {recordPayBlockedForNewPayment && (
                  <Alert variant="warning">
                    {recordPayIsClosedOrder
                      ? `该定制单当前处于「${getOrderStatusMeta(recordPayDetail.order).label}」关闭态，不可再新建财务录款。`
                      : '该定制单剩余待付余额为 $0.00，已无应付余额，不可再新建财务录款。'}
                  </Alert>
                )}
              </>
            )}

            <form id="record-pay-form" onSubmit={handleSubmitRecordPayment} className="space-y-4">
              <fieldset disabled={recordPayBlockedForNewPayment} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    收款渠道 *
                  </Label>
                  <Select
                    value={recordPayProvider}
                    disabled={isRecordPayRestored}
                    onValueChange={v => {
                      if (isRecordPayRestored) return
                      const next = v as PaymentProviderCode
                      setRecordPayProvider(next)
                      if (MANUAL_BNPL_PROVIDERS.includes(next)) {
                        setRecordPayMode('installment')
                      }
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      {FINANCE_PAYMENT_PROVIDERS.map(p => (
                        <Select.Item key={p.value} value={p.value}>
                          {p.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    付款模式
                  </Label>
                  <Select
                    value={recordPayMode}
                    disabled={isRecordPayRestored}
                    onValueChange={v => {
                      if (isRecordPayRestored) return
                      setRecordPayMode(v as PaymentMode)
                    }}
                  >
                    <Select.Trigger>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value="partial">分笔部分付</Select.Item>
                      <Select.Item value="full">一次全款</Select.Item>
                      <Select.Item value="installment">BNPL 分期</Select.Item>
                    </Select.Content>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    实收金额（
                    {recordPayDetailMatched && recordPayDetail
                      ? formatCurrencyCode(recordPayDetail.order.currency_code)
                      : '请先查单'}
                    ）*
                  </Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={!recordPayDetailMatched || isRecordPayRestored}
                    className="tabular-nums"
                    placeholder="500.00"
                    value={recordPayAmount}
                    onChange={e => setRecordPayAmount(e.target.value)}
                  />
                </div>
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    外部交易号 {selectedProviderMeta?.online ? '*' : '（可选）'}
                  </Label>
                  <Input
                    disabled={isRecordPayRestored}
                    placeholder={
                      selectedProviderMeta?.online
                        ? 'BNPL / 网关交易流水号（必填）'
                        : '银行回单号或 POS 凭证号'
                    }
                    value={recordPayTxId}
                    onChange={e => setRecordPayTxId(e.target.value)}
                  />
                </div>
              </div>

              {(isBnplProvider || recordPayMode === 'installment') && (
                <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3.5 space-y-3">
                  <Text size="xsmall" weight="plus" className="text-ui-fg-base">
                    BNPL 分期元数据（可选）
                  </Text>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <Label size="small" className="mb-1 block text-ui-fg-subtle">
                        分期期数
                      </Label>
                      <Input
                        type="number"
                        min={1}
                        disabled={isRecordPayRestored}
                        placeholder="如 4 或 12"
                        value={recordPayInstallmentCount}
                        onChange={e => setRecordPayInstallmentCount(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label size="small" className="mb-1 block text-ui-fg-subtle">
                        分期计划编号
                      </Label>
                      <Input
                        disabled={isRecordPayRestored}
                        placeholder="如 KLARNA-PLAN-9921"
                        value={recordPayPlanRef}
                        onChange={e => setRecordPayPlanRef(e.target.value)}
                      />
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-ui-fg-base">
                    <Checkbox
                      disabled={isRecordPayRestored}
                      checked={recordPaySettledUpfront}
                      onCheckedChange={c => setRecordPaySettledUpfront(c === true)}
                    />
                    平台已向商户一次性全额结算本笔分期款
                  </label>
                </div>
              )}

              <div>
                <Label size="small" weight="plus" className="mb-1 block">
                  防重幂等键 *
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    required
                    disabled={isRecordPayRestored}
                    className="font-mono text-xs"
                    value={recordPayKey}
                    onChange={e => setRecordPayKey(e.target.value)}
                  />
                  {!isRecordPayRestored && (
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      onClick={() => setRecordPayKey(generateIdempotencyKey('pay_fin'))}
                    >
                      重新生成
                    </Button>
                  )}
                </div>
              </div>

              <div>
                <Label size="small" className="mb-1 block text-ui-fg-subtle">
                  财务录款备注 {!selectedProviderMeta?.online ? '（无外部单号时必填）' : '（可选）'}
                </Label>
                <Textarea
                  rows={2}
                  disabled={isRecordPayRestored}
                  placeholder="记录到账银行账户、客户汇款人姓名或核对说明"
                  value={recordPayNote}
                  onChange={e => setRecordPayNote(e.target.value)}
                />
              </div>
              </fieldset>
            </form>
          </FocusModal.Body>
          <FocusModal.Footer>
            <Button
              type="button"
              variant="secondary"
              disabled={recordPayBusy}
              onClick={() => setRecordPayOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              form="record-pay-form"
              variant="primary"
              disabled={!recordPayCanSubmit}
              isLoading={recordPayBusy}
            >
              确认财务入账
            </Button>
          </FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>
    </div>
  )
}
