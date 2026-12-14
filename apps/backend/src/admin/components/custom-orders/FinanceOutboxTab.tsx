import { adminMessage, translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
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
import { ArrowPath, CurrencyDollar, ExclamationCircleSolid, Plus, ShieldCheck } from '@medusajs/icons'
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
  online: boolean
}> = [
  { value: 'manual_recorded', online: false },
  { value: 'bank_wire', online: false },
  { value: 'klarna', online: true },
  { value: 'afterpay', online: true },
  { value: 'affirm', online: true },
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
  const { t, locale } = useAdminI18n()
  // --- Section 1: Payment Intents (Unallocated Exception Queue) ---
  const [intentStatus, setIntentStatus] = useState<'all' | PaymentIntentStatus>('unallocated_needs_refund')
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
      setIntentsError(
        err instanceof Error
          ? err.message
          : translateAdmin('d4u.customOrders.finance.toasts.loadIntentsFailed')
      )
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
      setRefundsError(
        err instanceof Error
          ? err.message
          : translateAdmin('d4u.customOrders.finance.toasts.loadRefundsFailed')
      )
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
      setOutboxError(
        err instanceof Error
          ? err.message
          : translateAdmin('d4u.customOrders.finance.toasts.loadOutboxFailed')
      )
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
      setIntentRefundReason(
        saved.reason ??
          (intent.failure_reason || t('d4u.customOrders.finance.toasts.defaultIntentRefundReason'))
      )
      setIntentRefundProviderRefundId(saved.provider_refund_id ?? '')
      setIntentRefundKey(saved.idempotency_key)
    } else {
      setIntentRefundRecovered(null)
      setIntentRefundAmount(formatCentsToMajor(intent.amount_cents))
      setIntentRefundReason(
        intent.failure_reason || t('d4u.customOrders.finance.toasts.defaultIntentRefundReason')
      )
      setIntentRefundProviderRefundId('')
      setIntentRefundKey(generateIdempotencyKey('rf_intent'))
    }
  }

  const handleDiscardRecoveredIntentRefund = () => {
    if (!refundingIntent) return
    clearPendingFinanceOp('intent_refund', refundingIntent.id)
    setIntentRefundRecovered(null)
    setIntentRefundKey(generateIdempotencyKey('rf_intent'))
    toast.info(t('d4u.customOrders.finance.toasts.discardedKey'))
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
      intentRefundRecovered?.reason !== undefined ? intentRefundRecovered.reason : intentRefundReason
    ).trim()
    const effectiveProviderRefundId = intentRefundProviderRefundId.trim()

    const amountCents = parseMajorToCents(effectiveAmountMajor, {
      maxCents: targetIntent.amount_cents,
    })
    if (amountCents === null || amountCents > targetIntent.amount_cents) {
      toast.error(
        t('d4u.customOrders.finance.toasts.invalidIntentRefundAmount', {
          zero: formatMoney(0, targetIntent.currency_code),
          max: formatMoney(targetIntent.amount_cents, targetIntent.currency_code),
        })
      )
      return
    }
    if (!effectiveReason) {
      toast.error(t('d4u.customOrders.finance.toasts.refundReasonRequired'))
      return
    }
    if (!effectiveKey) {
      toast.error(t('d4u.customOrders.finance.toasts.idempotencyKeyRequired'))
      return
    }

    const basePendingRecord: PendingFinanceOpRecord = intentRefundRecovered ?? {
      op: 'intent_refund',
      target_id: targetIntent.id,
      idempotency_key: effectiveKey,
      amount_major: effectiveAmountMajor,
      reason: effectiveReason,
      provider_refund_id: effectiveProviderRefundId || undefined,
      summary: t('d4u.customOrders.finance.toasts.intentSummary', {
        no: targetIntent.intent_no,
        amount: formatMoney(amountCents, targetIntent.currency_code),
      }),
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(t('d4u.customOrders.finance.toasts.storageWarnSave'))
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
            res.provider_refund_id ?? (effectiveProviderRefundId || basePendingRecord.provider_refund_id),
        }
        const persisted = savePendingFinanceOp(pendingReceiptRecord)
        if (!persisted) {
          toast.warning(t('d4u.customOrders.finance.toasts.storageWarnPending'))
        }
        setIntentRefundRecovered(pendingReceiptRecord)
        toast.warning(t('d4u.customOrders.finance.toasts.refundPendingWarn', { refundNo: res.refund_no }))
      } else {
        clearPendingFinanceOp('intent_refund', targetIntent.id)
        setIntentRefundRecovered(null)
        if (res.status === 'failed') {
          toast.error(
            t('d4u.customOrders.finance.toasts.refundFailed', {
              refundNo: res.refund_no,
              reason: res.failure_reason ? `: ${res.failure_reason}` : '',
            })
          )
        } else {
          toast.success(
            t('d4u.customOrders.finance.toasts.refundSubmitted', {
              refundNo: res.refund_no,
              status: getRefundStatusMeta(res.status).label,
            })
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
      toast.error(
        err instanceof Error ? err.message : t('d4u.customOrders.finance.toasts.intentRefundFailed')
      )
    } finally {
      setIntentRefundBusy(false)
    }
  }

  // --- Handlers: Admin Close Pending Refund ---
  const handleConfirmCloseRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!closingRefund) return
    if (!closeReason.trim()) {
      toast.error(t('d4u.customOrders.finance.toasts.closeReasonRequired'))
      return
    }
    setCloseBusy(true)
    try {
      await customOrdersApi.closePendingRefund(closingRefund.id, {
        reason: closeReason.trim(),
      })
      toast.success(t('d4u.customOrders.finance.toasts.refundClosed', { refundNo: closingRefund.refund_no }))
      setClosingRefund(null)
      setCloseReason('')
      await loadRefunds()
      onDataMutated?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.finance.toasts.refundCloseFailed'))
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
        toast.error(translateAdmin('d4u.customOrders.finance.toasts.enterOrderLookup'))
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
          const matchedTranche = saved.tranche_id ? captured.find(p => p.id === saved.tranche_id) : undefined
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
              captured.find(p => getEffectiveTrancheRefundableCents(p, orderRefundableCap) > 0) ?? captured[0]
            const effectiveRefundable = getEffectiveTrancheRefundableCents(
              preferredTranche,
              orderRefundableCap
            )
            setOrderRefundTrancheId(preferredTranche.id)
            setOrderRefundAmount(effectiveRefundable > 0 ? formatCentsToMajor(effectiveRefundable) : '')
          } else {
            setOrderRefundTrancheId('')
            setOrderRefundAmount('')
          }
        }
      } catch (err) {
        if (seq !== orderRefundLookupSeqRef.current) return
        setOrderRefundDetail(null)
        toast.error(
          err instanceof Error
            ? err.message
            : translateAdmin('d4u.customOrders.finance.toasts.lookupOrderFailed')
        )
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
  const orderRefundableCeiling = orderRefundDetail ? getOrderRefundableCents(orderRefundDetail) : 0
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
  const parsedOrderRefundInputCents = orderRefundAmount.trim() ? parseMajorToCents(orderRefundAmount) : null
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
      const effectiveRefundable = getEffectiveTrancheRefundableCents(tranche, orderRefundableCeiling)
      setOrderRefundAmount(effectiveRefundable > 0 ? formatCentsToMajor(effectiveRefundable) : '')
    }
  }

  const handleDiscardRecoveredOrderRefund = () => {
    if (!orderRefundDetail) return
    clearPendingFinanceOp('order_refund', orderRefundDetail.order.id)
    setOrderRefundRecovered(null)
    setOrderRefundKey(generateIdempotencyKey('rf_ord'))
    toast.info(t('d4u.customOrders.finance.toasts.discardedKey'))
  }

  const handleSubmitOrderRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!orderRefundDetail || !matchesOrderLookup(orderRefundDetail.order, orderRefundLookupId)) {
      toast.error(t('d4u.customOrders.finance.toasts.lookupTranchesFirst'))
      return
    }
    const isRestored = Boolean(orderRefundRecovered)
    const effectiveTrancheId = orderRefundRecovered?.tranche_id || selectedOrderRefundTranche?.id || ''
    const effectiveTranche =
      capturedOrderRefundTranches.find(p => p.id === effectiveTrancheId) ?? selectedOrderRefundTranche
    if (!effectiveTranche) {
      toast.error(t('d4u.customOrders.finance.toasts.selectTranche'))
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
    const effectiveKey = (orderRefundRecovered ? orderRefundRecovered.idempotency_key : orderRefundKey).trim()

    const trancheSummary = getTrancheRefundSummary(effectiveTranche)
    const effectiveRefundableCents = getEffectiveTrancheRefundableCents(
      effectiveTranche,
      getOrderRefundableCents(orderRefundDetail)
    )
    const maxAllowedCents = isRestored ? trancheSummary.amount_cents : effectiveRefundableCents
    if (!isRestored && maxAllowedCents <= 0) {
      toast.error(t('d4u.customOrders.finance.toasts.trancheZeroCap'))
      return
    }
    const amountCents = parseMajorToCents(effectiveAmountMajor, { maxCents: maxAllowedCents })
    if (amountCents === null || amountCents > maxAllowedCents) {
      toast.error(
        t('d4u.customOrders.finance.toasts.invalidOrderRefundAmount', {
          capLabel: isRestored
            ? t('d4u.customOrders.finance.toasts.capLabelRestored')
            : t('d4u.customOrders.finance.toasts.capLabelEffective'),
          max: formatMoney(maxAllowedCents, effectiveTranche.currency_code),
        })
      )
      return
    }
    if (!effectiveReason) {
      toast.error(t('d4u.customOrders.finance.toasts.refundReasonRequired'))
      return
    }
    if (!effectiveKey) {
      toast.error(t('d4u.customOrders.finance.toasts.idempotencyKeyRequired'))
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
      summary: t('d4u.customOrders.finance.toasts.orderRefundSummary', {
        no: targetOrder.order_no,
        amount: formatMoney(amountCents, targetOrder.currency_code),
      }),
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(t('d4u.customOrders.finance.toasts.storageWarnSave'))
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
            res.provider_refund_id ?? (effectiveProviderRefundId || basePendingRecord.provider_refund_id),
        }
        const persisted = savePendingFinanceOp(pendingReceiptRecord)
        if (!persisted) {
          toast.warning(t('d4u.customOrders.finance.toasts.storageWarnPending'))
        }
        setOrderRefundRecovered(pendingReceiptRecord)
        toast.warning(t('d4u.customOrders.finance.toasts.refundPendingWarn', { refundNo: res.refund_no }))
      } else {
        clearPendingFinanceOp('order_refund', targetOrder.id)
        setOrderRefundRecovered(null)
        if (res.status === 'failed') {
          toast.error(
            t('d4u.customOrders.finance.toasts.refundFailed', {
              refundNo: res.refund_no,
              reason: res.failure_reason ? `: ${res.failure_reason}` : '',
            })
          )
        } else {
          toast.success(
            t('d4u.customOrders.finance.toasts.refundSubmitted', {
              refundNo: res.refund_no,
              status: getRefundStatusMeta(res.status).label,
            })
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
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.finance.toasts.orderRefundFailed'))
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
        toast.error(translateAdmin('d4u.customOrders.finance.toasts.enterOrderLookup'))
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
        toast.error(
          err instanceof Error
            ? err.message
            : translateAdmin('d4u.customOrders.finance.toasts.lookupOrderFailed')
        )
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
  const recordPayHasBalance = Boolean(recordPayDetail && recordPayDetail.progress.remaining_balance_cents > 0)
  const recordPayBlockedForNewPayment = Boolean(
    recordPayDetailMatched && !isRecordPayRestored && (recordPayIsClosedOrder || !recordPayHasBalance)
  )
  const recordPayCanSubmit = Boolean(recordPayDetailMatched && !recordPayBlockedForNewPayment)

  const handleDiscardRecoveredRecordPay = () => {
    if (!recordPayDetail) return
    clearPendingFinanceOp('record_payment', recordPayDetail.order.id)
    setRecordPayRecovered(null)
    setRecordPayKey(generateIdempotencyKey('pay_fin'))
    toast.info(t('d4u.customOrders.finance.toasts.discardedKey'))
  }

  const handleSubmitRecordPayment = async (e: FormEvent) => {
    e.preventDefault()
    if (!recordPayDetail || !matchesOrderLookup(recordPayDetail.order, recordPayLookupId)) {
      toast.error(t('d4u.customOrders.finance.toasts.lookupBalanceFirst'))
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
          t('d4u.customOrders.finance.toasts.orderClosedNoPay', {
            status: getOrderStatusMeta(targetOrder).label,
          })
        )
        return
      }
      if (recordPayDetail.progress.remaining_balance_cents <= 0) {
        toast.error(t('d4u.customOrders.finance.toasts.orderZeroBalanceNoPay'))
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
    const effectiveNote = (recordPayRecovered ? (recordPayRecovered.note ?? '') : recordPayNote).trim()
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
    const effectiveKey = (recordPayRecovered ? recordPayRecovered.idempotency_key : recordPayKey).trim()
    const effectiveProviderMeta = FINANCE_PAYMENT_PROVIDERS.find(p => p.value === effectiveProvider)
    const effectiveIsBnpl = MANUAL_BNPL_PROVIDERS.includes(effectiveProvider)

    const amountCents = parseMajorToCents(effectiveAmountMajor)
    if (amountCents === null) {
      toast.error(t('d4u.customOrders.finance.toasts.invalidRecordPayAmount'))
      return
    }
    if (!effectiveKey) {
      toast.error(t('d4u.customOrders.finance.toasts.idempotencyKeyRequired'))
      return
    }
    if (effectiveProviderMeta?.online && !effectiveTxId) {
      toast.error(t('d4u.customOrders.finance.toasts.onlineTxRequired'))
      return
    }
    if (!effectiveProviderMeta?.online && !effectiveTxId && !effectiveNote) {
      toast.error(t('d4u.customOrders.finance.toasts.offlineEvidenceRequired'))
      return
    }

    const installmentCountNum = effectiveInstallmentCountStr
      ? Number(effectiveInstallmentCountStr)
      : undefined
    if (
      installmentCountNum !== undefined &&
      (!Number.isSafeInteger(installmentCountNum) || installmentCountNum <= 0)
    ) {
      toast.error(t('d4u.customOrders.finance.toasts.invalidInstallmentCount'))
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
      summary: t('d4u.customOrders.finance.toasts.recordPaySummary', {
        no: targetOrder.order_no,
        amount: formatMoney(amountCents, targetOrder.currency_code),
      }),
      saved_at: new Date().toISOString(),
    }
    if (!isRestored) {
      const persisted = savePendingFinanceOp(basePendingRecord)
      if (!persisted) {
        toast.warning(t('d4u.customOrders.finance.toasts.storageWarnSave'))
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
      toast.success(t('d4u.customOrders.finance.toasts.recordPaySuccess'))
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
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.finance.toasts.recordPayFailed'))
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
      toast.success(
        t('d4u.customOrders.finance.toasts.outboxReplayed', { key: event.event_key, channel: channelLabel })
      )
      await loadOutbox()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('d4u.customOrders.finance.toasts.outboxReplayFailed')
      )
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
                  {t('d4u.customOrders.finance.intentsTitle')}
                </Heading>
                <Badge color="grey" size="2xsmall" className="tabular-nums">
                  {t('d4u.customOrders.finance.totalRows', { count: intentsCount })}
                </Badge>
                {unallocatedCount > 0 && (
                  <Badge color="red" size="2xsmall">
                    {t('d4u.customOrders.finance.unallocatedBadge', {
                      count: intentStatus === 'unallocated_needs_refund' ? intentsCount : unallocatedCount,
                    })}
                  </Badge>
                )}
              </div>
              <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                {t('d4u.customOrders.finance.intentsSubtitle')}
              </Text>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-52">
              <Select
                key={'intentStatus-' + locale}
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
                  <Select.Item value="unallocated_needs_refund">
                    {t('d4u.customOrders.finance.filterNeedsRefund')}
                  </Select.Item>
                  <Select.Item value="captured_pending_allocation">
                    {t('d4u.customOrders.finance.filterPendingAlloc')}
                  </Select.Item>
                  <Select.Item value="settled">{t('d4u.customOrders.finance.filterSettled')}</Select.Item>
                  <Select.Item value="pending_gateway">
                    {t('d4u.customOrders.finance.filterPendingGw')}
                  </Select.Item>
                  <Select.Item value="failed">{t('d4u.customOrders.finance.filterFailed')}</Select.Item>
                  <Select.Item value="cancelled">{t('d4u.customOrders.finance.filterCancelled')}</Select.Item>
                  <Select.Item value="expired">{t('d4u.customOrders.finance.filterExpired')}</Select.Item>
                  <Select.Item value="all">{t('d4u.customOrders.finance.filterAllStatus')}</Select.Item>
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
              {t('d4u.common.refresh')}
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
            {t('d4u.customOrders.finance.loadingIntents')}
          </div>
        ) : intents.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.finance.noIntents')}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colIntentNo')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colStatus')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colProvider')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colCapturedAmount')}
                    </Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colTarget')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colFailureTime')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colActions')}
                    </Table.HeaderCell>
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
                              {t('d4u.customOrders.finance.cardTarget', { id: intent.payment_card_id })}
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
                              {t('d4u.customOrders.finance.issueOriginalRefund')}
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
                ? t('d4u.customOrders.finance.pagination', {
                    start: intentsOffset + 1,
                    end: Math.min(intentsOffset + intents.length, intentsCount),
                    total: intentsCount,
                  })
                : t('d4u.customOrders.finance.paginationEmpty', { total: intentsCount })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={intentsOffset === 0 || loadingIntents}
                onClick={() => setIntentsOffset(prev => Math.max(0, prev - INTENTS_LIMIT))}
              >
                {t('d4u.common.previous')}
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={intentsOffset + INTENTS_LIMIT >= intentsCount || loadingIntents}
                onClick={() => setIntentsOffset(prev => prev + INTENTS_LIMIT)}
              >
                {t('d4u.common.next')}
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
                {t('d4u.customOrders.finance.refundsTitle')}
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                {t('d4u.customOrders.finance.totalRows', { count: refundsCount })}
              </Badge>
            </div>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              {t('d4u.customOrders.finance.refundsSubtitle')}
            </Text>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="small" variant="secondary" onClick={openRecordPayModal}>
              <Plus />
              {t('d4u.customOrders.finance.recordPayBtn')}
            </Button>
            <Button type="button" size="small" variant="primary" onClick={openOrderRefundModal}>
              <CurrencyDollar />
              {t('d4u.customOrders.finance.orderRefundBtn')}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base bg-ui-bg-subtle/60 px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', t('d4u.customOrders.finance.refundAll')],
                ['pending', t('d4u.customOrders.finance.refundPending')],
                ['succeeded', t('d4u.customOrders.finance.refundSucceeded')],
                ['failed', t('d4u.customOrders.finance.refundFailed')],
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
              placeholder={t('d4u.customOrders.finance.refundOrderPlaceholder')}
              className="w-64"
              value={refundOrderFilter}
              onChange={e => setRefundOrderFilter(e.target.value)}
            />
            <Button type="submit" size="small" variant="secondary" disabled={loadingRefunds}>
              {t('d4u.customOrders.finance.filterBtn')}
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
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.finance.loadingRefunds')}
          </div>
        ) : refunds.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.finance.noRefunds')}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colRefundNo')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colRefundAmount')}
                    </Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colRefundChannel')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colStatus')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colRefundTarget')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colRefundReason')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colActions')}
                    </Table.HeaderCell>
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
                            {refund.provider_refund_id || t('d4u.customOrders.finance.noExternalRefundId')}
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
                              {t('d4u.customOrders.finance.intentTarget', { id: refund.payment_intent_id })}
                            </span>
                          ) : (
                            '—'
                          )}
                        </Table.Cell>
                        <Table.Cell className="max-w-[280px] text-xs">
                          <div className="text-ui-fg-base">{refund.reason}</div>
                          {refund.failure_reason && (
                            <div className="mt-0.5 text-red-700">
                              {t('d4u.customOrders.finance.failurePrefix', { reason: refund.failure_reason })}
                            </div>
                          )}
                          {refund.closed_by && (
                            <div className="mt-0.5 text-ui-fg-muted">
                              {t('d4u.customOrders.finance.closedByPrefix', {
                                actor: refund.closed_by,
                                reason: refund.closure_reason || '—',
                              })}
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
                              {t('d4u.customOrders.finance.adminCloseBtn')}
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
                ? t('d4u.customOrders.finance.pagination', {
                    start: refundsOffset + 1,
                    end: Math.min(refundsOffset + refunds.length, refundsCount),
                    total: refundsCount,
                  })
                : t('d4u.customOrders.finance.paginationEmpty', { total: refundsCount })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={refundsOffset === 0 || loadingRefunds}
                onClick={() => setRefundsOffset(prev => Math.max(0, prev - REFUNDS_LIMIT))}
              >
                {t('d4u.common.previous')}
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={refundsOffset + REFUNDS_LIMIT >= refundsCount || loadingRefunds}
                onClick={() => setRefundsOffset(prev => prev + REFUNDS_LIMIT)}
              >
                {t('d4u.common.next')}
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
                {t('d4u.customOrders.finance.outboxTitle')}
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                {t('d4u.customOrders.finance.totalRows', { count: outboxCount })}
              </Badge>
            </div>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              {t('d4u.customOrders.finance.outboxSubtitle')}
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
            {t('d4u.customOrders.finance.refreshQueue')}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base bg-ui-bg-subtle/60 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-44">
              <Select
                key={'outboxChannel-' + locale}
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
                  <Select.Item value="all">{t('d4u.customOrders.finance.allChannels')}</Select.Item>
                  <Select.Item value="webhook">Webhook</Select.Item>
                  <Select.Item value="amqp">{getOutboxChannelMeta('amqp').label}</Select.Item>
                  <Select.Item value="customer_email">
                    {getOutboxChannelMeta('customer_email').label}
                  </Select.Item>
                </Select.Content>
              </Select>
            </div>

            <div className="w-40">
              <Select
                key={'outboxStatus-' + locale}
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
                  <Select.Item value="all">{t('d4u.customOrders.finance.filterAllStatus')}</Select.Item>
                  <Select.Item value="dead_letter">{getOutboxStatusMeta('dead_letter').label}</Select.Item>
                  <Select.Item value="pending">{getOutboxStatusMeta('pending').label}</Select.Item>
                  <Select.Item value="processing">{getOutboxStatusMeta('processing').label}</Select.Item>
                  <Select.Item value="delivered">{getOutboxStatusMeta('delivered').label}</Select.Item>
                </Select.Content>
              </Select>
            </div>

            <div className="w-60">
              <Select
                key={'outboxEventType-' + locale}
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
                  <Select.Item value="all">{t('d4u.customOrders.finance.allEventTypes')}</Select.Item>
                  {OUTBOX_EVENT_TYPE_OPTIONS.filter(v => v !== 'all').map(type => (
                    <Select.Item key={type} value={type}>
                      {getEventTypeLabel(type)} ({type})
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
              placeholder={t('d4u.customOrders.finance.outboxAggregatePlaceholder')}
              value={outboxAggregateInput}
              onChange={e => setOutboxAggregateInput(e.target.value)}
            />
            <Button type="submit" size="small" variant="secondary" disabled={loadingOutbox}>
              {t('d4u.customOrders.finance.filterBtn')}
            </Button>
          </form>
        </div>

        {outboxError && (
          <div className="p-4">
            <Alert variant="error">{outboxError}</Alert>
          </div>
        )}

        {loadingOutbox && events.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.finance.loadingOutbox')}
          </div>
        ) : events.length === 0 ? (
          <div className="p-8 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.finance.noOutbox')}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colChannel')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colEventKey')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colEventType')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colAggregate')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colStatus')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colAttempts')}
                    </Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.finance.colErrorTime')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">
                      {t('d4u.customOrders.finance.colActions')}
                    </Table.HeaderCell>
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
                          <div className="text-[11px] text-ui-fg-muted">{formatDateTime(ev.created_at)}</div>
                        </Table.Cell>
                        <Table.Cell>
                          <div className="text-xs font-medium text-ui-fg-base">
                            {getEventTypeLabel(ev.event_type)}
                          </div>
                          <div className="font-mono text-[11px] text-ui-fg-muted">{ev.event_type}</div>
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
                              {t('d4u.customOrders.finance.deliveredAt', {
                                date: formatDateTime(ev.delivered_at),
                              })}
                            </span>
                          ) : (
                            <span className="text-ui-fg-muted">
                              {t('d4u.customOrders.finance.nextRetry', {
                                date: formatDateTime(ev.next_retry_at),
                              })}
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
                              {t('d4u.customOrders.finance.manualReplay')}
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
                ? t('d4u.customOrders.finance.pagination', {
                    start: outboxOffset + 1,
                    end: Math.min(outboxOffset + events.length, outboxCount),
                    total: outboxCount,
                  })
                : t('d4u.customOrders.finance.paginationEmpty', { total: outboxCount })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={outboxOffset === 0 || loadingOutbox}
                onClick={() => setOutboxOffset(prev => Math.max(0, prev - OUTBOX_LIMIT))}
              >
                {t('d4u.common.previous')}
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={outboxOffset + OUTBOX_LIMIT >= outboxCount || loadingOutbox}
                onClick={() => setOutboxOffset(prev => prev + OUTBOX_LIMIT)}
              >
                {t('d4u.common.next')}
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
            <FocusModal.Title>{t('d4u.customOrders.finance.modalIntentTitle')}</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6">
            {refundingIntent && (
              <form id="intent-refund-form" onSubmit={handleSubmitIntentRefund} className="space-y-4">
                <div className="rounded-md border border-red-200 bg-red-50/60 p-3.5 text-xs space-y-1">
                  <div className="font-mono font-semibold text-red-950">
                    {t('d4u.customOrders.finance.intentNoLabel', { no: refundingIntent.intent_no })}
                  </div>
                  <div className="text-red-900">
                    {t('d4u.customOrders.finance.intentChannelCaptured', {
                      channel: getProviderLabel(refundingIntent.payment_provider),
                    })}
                    <strong className="tabular-nums">
                      {formatMoney(refundingIntent.amount_cents, refundingIntent.currency_code)}
                    </strong>
                  </div>
                  {refundingIntent.provider_payment_id && (
                    <div className="font-mono text-red-800">
                      {t('d4u.customOrders.finance.externalCaptureId', {
                        id: refundingIntent.provider_payment_id,
                      })}
                    </div>
                  )}
                </div>

                {intentRefundRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        {intentRefundRecovered.status === 'pending'
                          ? t('d4u.customOrders.finance.recoveredPendingBanner', {
                              ref: intentRefundRecovered.refund_no ?? intentRefundRecovered.refund_id ?? '',
                              summary: intentRefundRecovered.summary,
                              date: formatDateTime(intentRefundRecovered.saved_at),
                            })
                          : t('d4u.customOrders.finance.recoveredUnknownBanner', {
                              summary: intentRefundRecovered.summary,
                              date: formatDateTime(intentRefundRecovered.saved_at),
                            })}
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={intentRefundBusy}
                          onClick={handleDiscardRecoveredIntentRefund}
                        >
                          {t('d4u.customOrders.finance.discardOldKey')}
                        </Button>
                      </div>
                    </div>
                  </Alert>
                )}

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.intentRefundAmountLabel', {
                      currency: formatCurrencyCode(refundingIntent.currency_code),
                    })}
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
                    {t('d4u.customOrders.finance.paypalRefundIdLabel')}
                  </Label>
                  <Input
                    placeholder={t('d4u.customOrders.finance.paypalRefundIdPlaceholder')}
                    value={intentRefundProviderRefundId}
                    onChange={e => setIntentRefundProviderRefundId(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.idempotencyKeyLabel')}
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
                        {t('d4u.customOrders.finance.regenerateKey')}
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.refundReasonLabel')}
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
              {t('d4u.common.cancel')}
            </Button>
            <Button type="submit" form="intent-refund-form" variant="danger" isLoading={intentRefundBusy}>
              {t('d4u.customOrders.finance.confirmIntentRefund')}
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
            <FocusModal.Title>{t('d4u.customOrders.finance.modalCloseTitle')}</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6">
            {closingRefund && (
              <form id="close-refund-form" onSubmit={handleConfirmCloseRefund} className="space-y-4">
                <Alert variant="warning">
                  {adminMessage('d4u.customOrders.finance.closeWarning', {
                    refundNo: (
                      <strong key="refund" className="font-mono">
                        {closingRefund.refund_no}
                      </strong>
                    ),
                    amount: formatMoney(closingRefund.amount_cents, closingRefund.currency_code),
                    status: <code key="status">failed</code>,
                  })}
                </Alert>
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.closeReasonLabel')}
                  </Label>
                  <Textarea
                    rows={3}
                    required
                    placeholder={t('d4u.customOrders.finance.closeReasonPlaceholder')}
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
              {t('d4u.common.cancel')}
            </Button>
            <Button type="submit" form="close-refund-form" variant="danger" isLoading={closeBusy}>
              {t('d4u.customOrders.finance.confirmAdminClose')}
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
            <FocusModal.Title>{t('d4u.customOrders.finance.modalOrderRefundTitle')}</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6 space-y-4 overflow-y-auto max-h-[75vh]">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.finance.orderLookupLabel')}
                </Label>
                <Input
                  placeholder={t('d4u.customOrders.finance.orderLookupPlaceholder')}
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
                {t('d4u.customOrders.finance.lookupTranchesBtn')}
              </Button>
            </div>

            {!orderRefundDetailMatched && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t('d4u.customOrders.finance.orderRefundHint')}
              </Text>
            )}

            {orderRefundDetailMatched && orderRefundDetail && (
              <form id="order-refund-form" onSubmit={handleSubmitOrderRefund} className="space-y-4">
                {orderRefundRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        {orderRefundRecovered.status === 'pending'
                          ? t('d4u.customOrders.finance.recoveredPendingBanner', {
                              ref: orderRefundRecovered.refund_no ?? orderRefundRecovered.refund_id ?? '',
                              summary: orderRefundRecovered.summary,
                              date: formatDateTime(orderRefundRecovered.saved_at),
                            })
                          : t('d4u.customOrders.finance.recoveredUnknownBanner', {
                              summary: orderRefundRecovered.summary,
                              date: formatDateTime(orderRefundRecovered.saved_at),
                            })}
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={orderRefundBusy}
                          onClick={handleDiscardRecoveredOrderRefund}
                        >
                          {t('d4u.customOrders.finance.discardOldKey')}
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
                    {t('d4u.customOrders.finance.orderRefundStats', {
                      paid: formatMoney(
                        orderRefundDetail.order.paid_total_cents,
                        orderRefundDetail.order.currency_code
                      ),
                      refunded: formatMoney(
                        orderRefundDetail.order.refunded_total_cents,
                        orderRefundDetail.order.currency_code
                      ),
                      cancelCap:
                        orderRefundDetail.order.status === 'cancelled'
                          ? t('d4u.customOrders.finance.cancelCapSuffix', {
                              amount: formatMoney(
                                orderRefundDetail.cancellation_preview.approved_refund_cents,
                                orderRefundDetail.order.currency_code
                              ),
                            })
                          : '',
                    })}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border-base pt-1.5 tabular-nums">
                    <span className="font-medium text-ui-fg-base">
                      {t('d4u.customOrders.finance.orderCapLine')}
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
                    {t('d4u.customOrders.finance.selectTrancheLabel')}
                  </Label>
                  {capturedOrderRefundTranches.length === 0 ? (
                    <Alert variant="warning">{t('d4u.customOrders.finance.noCapturedTranches')}</Alert>
                  ) : (
                    <Select
                      key={'orderRefundTrancheId-' + locale}
                      value={orderRefundTrancheId}
                      disabled={isOrderRefundRestored}
                      onValueChange={handleSelectOrderRefundTranche}
                    >
                      <Select.Trigger>
                        <Select.Value placeholder={t('d4u.customOrders.finance.selectTranchePlaceholder')} />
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
                              {t('d4u.customOrders.finance.trancheOption', {
                                paid: formatMoney(summary.amount_cents, tranche.currency_code),
                                rem: formatMoney(summary.refundable_cents, tranche.currency_code),
                                cap: formatMoney(effectiveRefundable, tranche.currency_code),
                                provider: getProviderLabel(tranche.provider),
                                date: formatDateTime(tranche.paid_at),
                              })}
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
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.customOrders.finance.statPaid')}
                        </div>
                        <div className="mt-0.5 font-semibold text-ui-fg-base">
                          {formatMoney(
                            selectedOrderRefundSummary.amount_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.customOrders.finance.statRefunded')}
                        </div>
                        <div className="mt-0.5 font-semibold text-ui-fg-base">
                          {formatMoney(
                            selectedOrderRefundSummary.refunded_cents,
                            selectedOrderRefundTranche.currency_code
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.customOrders.finance.statPending')}
                        </div>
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
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.customOrders.finance.statTrancheRem')}
                        </div>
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
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.customOrders.finance.statEffectiveCap')}
                        </div>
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
                          {t('d4u.customOrders.finance.trancheCappedNote', {
                            trancheRem: formatMoney(
                              selectedOrderRefundSummary.refundable_cents,
                              selectedOrderRefundTranche.currency_code
                            ),
                            orderCap: formatMoney(
                              orderRefundableCeiling,
                              orderRefundDetail.order.currency_code
                            ),
                            effective: formatMoney(
                              selectedEffectiveRefundableCents,
                              selectedOrderRefundTranche.currency_code
                            ),
                          })}
                        </div>
                      )}
                    {!isOrderRefundRestored && selectedEffectiveRefundableCents === 0 && (
                      <div className="text-red-700">
                        {orderRefundableCeiling === 0
                          ? t('d4u.customOrders.finance.orderCapZeroNote')
                          : t('d4u.customOrders.finance.trancheCapZeroNote')}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <Label size="small" weight="plus" className="block">
                        {t('d4u.customOrders.finance.orderRefundAmountLabel', {
                          currency: formatCurrencyCode(orderRefundDetail.order.currency_code),
                        })}
                      </Label>
                      {!isOrderRefundRestored &&
                        selectedOrderRefundTranche &&
                        selectedEffectiveRefundableCents > 0 && (
                          <button
                            type="button"
                            className="text-[11px] font-medium text-ui-fg-interactive hover:underline"
                            onClick={() =>
                              setOrderRefundAmount(formatCentsToMajor(selectedEffectiveRefundableCents))
                            }
                          >
                            {t('d4u.customOrders.finance.fillMaxRefundable')}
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
                          ? t('d4u.customOrders.finance.exceedsEffectiveCap', {
                              amount: formatMoney(
                                selectedEffectiveRefundableCents,
                                selectedOrderRefundTranche.currency_code
                              ),
                            })
                          : !orderRefundAmount.trim() && selectedEffectiveRefundableCents > 0
                            ? t('d4u.customOrders.finance.effectiveCapQuickFill', {
                                amount: formatMoney(
                                  selectedEffectiveRefundableCents,
                                  selectedOrderRefundTranche.currency_code
                                ),
                              })
                            : t('d4u.customOrders.finance.effectiveCapHint', {
                                amount: formatMoney(
                                  selectedEffectiveRefundableCents,
                                  selectedOrderRefundTranche.currency_code
                                ),
                              })}
                      </Text>
                    )}
                  </div>
                  <div>
                    <Label size="small" className="mb-1 block text-ui-fg-subtle">
                      {t('d4u.customOrders.finance.offlineRefLabel')}
                    </Label>
                    <Input
                      disabled={isOrderRefundRestored}
                      placeholder={t('d4u.customOrders.finance.offlineRefPlaceholder')}
                      value={orderRefundOfflineRef}
                      onChange={e => setOrderRefundOfflineRef(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <Label size="small" className="mb-1 block text-ui-fg-subtle">
                    {t('d4u.customOrders.finance.paypalRefundIdLabel')}
                  </Label>
                  <Input
                    placeholder={t('d4u.customOrders.finance.paypalRefundIdPlaceholder')}
                    value={orderRefundProviderRefundId}
                    onChange={e => setOrderRefundProviderRefundId(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.idempotencyKeyLabel')}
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
                        {t('d4u.customOrders.finance.regenerateKey')}
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.refundReasonLabel')}
                  </Label>
                  <Textarea
                    rows={2}
                    required
                    disabled={isOrderRefundRestored}
                    placeholder={t('d4u.customOrders.finance.orderRefundReasonPlaceholder')}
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
              {t('d4u.common.cancel')}
            </Button>
            <Button
              type="submit"
              form="order-refund-form"
              variant="primary"
              disabled={!orderRefundCanSubmit}
              isLoading={orderRefundBusy}
            >
              {t('d4u.customOrders.finance.confirmOrderRefund')}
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
            <FocusModal.Title>{t('d4u.customOrders.finance.modalRecordPayTitle')}</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6 space-y-4 overflow-y-auto max-h-[75vh]">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.finance.orderLookupLabel')}
                </Label>
                <Input
                  placeholder={t('d4u.customOrders.finance.orderLookupPlaceholder')}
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
                {t('d4u.customOrders.finance.lookupBalanceBtn')}
              </Button>
            </div>

            {!recordPayDetailMatched && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                {t('d4u.customOrders.finance.recordPayHint')}
              </Text>
            )}

            {recordPayDetailMatched && recordPayDetail && (
              <>
                {recordPayRecovered && (
                  <Alert variant="warning">
                    <div className="space-y-2 text-xs">
                      <div>
                        {t('d4u.customOrders.finance.recordPayRecoveredBanner', {
                          summary: recordPayRecovered.summary,
                          date: formatDateTime(recordPayRecovered.saved_at),
                        })}
                      </div>
                      <div>
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          disabled={recordPayBusy}
                          onClick={handleDiscardRecoveredRecordPay}
                        >
                          {t('d4u.customOrders.finance.discardOldKey')}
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
                    {t('d4u.customOrders.finance.balanceSummary')}
                    <strong className="text-ui-fg-base">
                      {formatMoney(
                        recordPayDetail.progress.remaining_balance_cents,
                        recordPayDetail.order.currency_code
                      )}
                    </strong>
                    {t('d4u.customOrders.finance.paidSummary', {
                      paid: formatMoney(
                        recordPayDetail.progress.total_paid_cents,
                        recordPayDetail.order.currency_code
                      ),
                      status: getOrderStatusMeta(recordPayDetail.order).label,
                    })}
                  </div>
                </div>

                {recordPayBlockedForNewPayment && (
                  <Alert variant="warning">
                    {recordPayIsClosedOrder
                      ? t('d4u.customOrders.finance.closedOrderBlocked', {
                          status: getOrderStatusMeta(recordPayDetail.order).label,
                        })
                      : t('d4u.customOrders.finance.zeroBalanceBlocked')}
                  </Alert>
                )}
              </>
            )}

            <form id="record-pay-form" onSubmit={handleSubmitRecordPayment} className="space-y-4">
              <fieldset disabled={recordPayBlockedForNewPayment} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label size="small" weight="plus" className="mb-1 block">
                      {t('d4u.customOrders.finance.channelLabel')}
                    </Label>
                    <Select
                      key={'recordPayProvider-' + locale}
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
                            {p.value === 'manual_recorded'
                              ? t('d4u.customOrders.providers.manual_recorded_long')
                              : getProviderLabel(p.value)}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select>
                  </div>

                  <div>
                    <Label size="small" weight="plus" className="mb-1 block">
                      {t('d4u.customOrders.finance.paymentModeLabel')}
                    </Label>
                    <Select
                      key={'recordPayMode-' + locale}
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
                        <Select.Item value="partial">{t('d4u.customOrders.finance.modePartial')}</Select.Item>
                        <Select.Item value="full">{t('d4u.customOrders.finance.modeFull')}</Select.Item>
                        <Select.Item value="installment">
                          {t('d4u.customOrders.finance.modeInstallment')}
                        </Select.Item>
                      </Select.Content>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label size="small" weight="plus" className="mb-1 block">
                      {t('d4u.customOrders.finance.receivedAmountLabel', {
                        currency:
                          recordPayDetailMatched && recordPayDetail
                            ? formatCurrencyCode(recordPayDetail.order.currency_code)
                            : t('d4u.customOrders.finance.lookupFirst'),
                      })}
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
                      {t('d4u.customOrders.finance.externalTxLabel', {
                        suffix: selectedProviderMeta?.online
                          ? '*'
                          : t('d4u.customOrders.finance.optionalParen'),
                      })}
                    </Label>
                    <Input
                      disabled={isRecordPayRestored}
                      placeholder={
                        selectedProviderMeta?.online
                          ? t('d4u.customOrders.finance.externalTxPlaceholderOnline')
                          : t('d4u.customOrders.finance.externalTxPlaceholderOffline')
                      }
                      value={recordPayTxId}
                      onChange={e => setRecordPayTxId(e.target.value)}
                    />
                  </div>
                </div>

                {(isBnplProvider || recordPayMode === 'installment') && (
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3.5 space-y-3">
                    <Text size="xsmall" weight="plus" className="text-ui-fg-base">
                      {t('d4u.customOrders.finance.bnplMetaTitle')}
                    </Text>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Label size="small" className="mb-1 block text-ui-fg-subtle">
                          {t('d4u.customOrders.finance.installmentCountLabel')}
                        </Label>
                        <Input
                          type="number"
                          min={1}
                          disabled={isRecordPayRestored}
                          placeholder={t('d4u.customOrders.finance.installmentCountPlaceholder')}
                          value={recordPayInstallmentCount}
                          onChange={e => setRecordPayInstallmentCount(e.target.value)}
                        />
                      </div>
                      <div>
                        <Label size="small" className="mb-1 block text-ui-fg-subtle">
                          {t('d4u.customOrders.finance.planRefLabel')}
                        </Label>
                        <Input
                          disabled={isRecordPayRestored}
                          placeholder={t('d4u.customOrders.finance.planRefPlaceholder')}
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
                      {t('d4u.customOrders.finance.settledUpfrontLabel')}
                    </label>
                  </div>
                )}

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.finance.idempotencyKeyLabel')}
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
                        {t('d4u.customOrders.finance.regenerateKey')}
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <Label size="small" className="mb-1 block text-ui-fg-subtle">
                    {t('d4u.customOrders.finance.recordPayNoteLabel', {
                      hint: !selectedProviderMeta?.online
                        ? t('d4u.customOrders.finance.noteRequiredIfNoRef')
                        : t('d4u.customOrders.finance.optionalParen'),
                    })}
                  </Label>
                  <Textarea
                    rows={2}
                    disabled={isRecordPayRestored}
                    placeholder={t('d4u.customOrders.finance.recordPayNotePlaceholder')}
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
              {t('d4u.common.cancel')}
            </Button>
            <Button
              type="submit"
              form="record-pay-form"
              variant="primary"
              disabled={!recordPayCanSubmit}
              isLoading={recordPayBusy}
            >
              {t('d4u.customOrders.finance.confirmRecordPay')}
            </Button>
          </FocusModal.Footer>
        </FocusModal.Content>
      </FocusModal>
    </div>
  )
}
