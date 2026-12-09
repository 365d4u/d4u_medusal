import { useCallback, useEffect, useState, type FormEvent } from 'react'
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
  customOrdersApi,
  formatCentsToMajor,
  formatDateTime,
  formatMoney,
  generateIdempotencyKey,
  getEventTypeLabel,
  getOutboxStatusMeta,
  getPaymentIntentStatusMeta,
  getProviderLabel,
  getRefundStatusMeta,
  isOutboxRetryable,
  parseMajorToCents,
  type CustomOrderDetailResponse,
  type CustomOutboxEventRecord,
  type CustomPaymentIntentRecord,
  type CustomRefundRecord,
  type OutboxStatus,
  type PaymentIntentStatus,
  type PaymentMode,
  type PaymentProviderCode,
  type RefundStatus,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'

interface FinanceOutboxTabProps {
  context: WorkbenchContext
  onInspectOrder: (orderId: string) => void
  onDataMutated?: () => void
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
  { value: 'bank_wire', label: '银行电汇（bank_wire）', online: false },
  { value: 'klarna', label: 'Klarna 分期（klarna）', online: true },
  { value: 'afterpay', label: 'Afterpay 分期（afterpay）', online: true },
  { value: 'affirm', label: 'Affirm 分期（affirm）', online: true },
  { value: 'paypal_pay_in_4', label: 'PayPal Pay in 4（paypal_pay_in_4）', online: true },
]

const OUTBOX_EVENT_TYPE_OPTIONS = [
  'all',
  'custom_order.promoted',
  'custom_order.payment_recorded',
  'custom_order.fully_paid',
  'custom_order.stage_unlocked',
  'custom_order.quote_revised',
  'custom_order.cancelled',
  'custom_order.refund_recorded',
  'custom_payment_intent.unallocated_needs_refund',
  'custom_payment_intent.refund_recorded',
] as const

export function FinanceOutboxTab({
  context,
  onInspectOrder,
  onDataMutated,
}: FinanceOutboxTabProps) {
  // --- Section 1: Payment Intents (Unallocated Exception Queue) ---
  const [intentStatus, setIntentStatus] = useState<'all' | PaymentIntentStatus>(
    'unallocated_needs_refund'
  )
  const [intentsOffset, setIntentsOffset] = useState(0)
  const [intents, setIntents] = useState<CustomPaymentIntentRecord[]>([])
  const [loadingIntents, setLoadingIntents] = useState(false)
  const [intentsError, setIntentsError] = useState<string | null>(null)

  // Intent refund modal
  const [refundingIntent, setRefundingIntent] = useState<CustomPaymentIntentRecord | null>(null)
  const [intentRefundAmount, setIntentRefundAmount] = useState('')
  const [intentRefundReason, setIntentRefundReason] = useState('')
  const [intentRefundKey, setIntentRefundKey] = useState('')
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
  const [orderRefundKey, setOrderRefundKey] = useState('')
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
  const [recordPayBusy, setRecordPayBusy] = useState(false)

  // --- Section 3: Outbox Events ---
  const [outboxStatus, setOutboxStatus] = useState<'all' | OutboxStatus>('all')
  const [outboxEventType, setOutboxEventType] = useState<string>('all')
  const [outboxAggregateInput, setOutboxAggregateInput] = useState('')
  const [appliedOutboxAggregate, setAppliedOutboxAggregate] = useState('')
  const [outboxOffset, setOutboxOffset] = useState(0)
  const [events, setEvents] = useState<CustomOutboxEventRecord[]>([])
  const [loadingOutbox, setLoadingOutbox] = useState(false)
  const [outboxError, setOutboxError] = useState<string | null>(null)
  const [retryingEventId, setRetryingEventId] = useState<string | null>(null)

  const loadIntents = useCallback(async () => {
    setLoadingIntents(true)
    setIntentsError(null)
    try {
      const res = await customOrdersApi.listPaymentIntents({
        status: intentStatus === 'all' ? undefined : intentStatus,
        limit: INTENTS_LIMIT,
        offset: intentsOffset,
      })
      setIntents(res.payment_intents)
    } catch (err) {
      setIntentsError(err instanceof Error ? err.message : '加载异常支付意图失败')
    } finally {
      setLoadingIntents(false)
    }
  }, [intentStatus, intentsOffset])

  const loadRefunds = useCallback(async () => {
    setLoadingRefunds(true)
    setRefundsError(null)
    try {
      const res = await customOrdersApi.listRefunds({
        status: refundStatus === 'all' ? undefined : refundStatus,
        custom_order_id: appliedRefundOrder || undefined,
        limit: REFUNDS_LIMIT,
        offset: refundsOffset,
      })
      setRefunds(res.refunds)
      setRefundsCount(res.count)
    } catch (err) {
      setRefundsError(err instanceof Error ? err.message : '加载退款流水失败')
    } finally {
      setLoadingRefunds(false)
    }
  }, [refundStatus, appliedRefundOrder, refundsOffset])

  const loadOutbox = useCallback(async () => {
    setLoadingOutbox(true)
    setOutboxError(null)
    try {
      const res = await customOrdersApi.listOutboxEvents({
        status: outboxStatus === 'all' ? undefined : outboxStatus,
        event_type: outboxEventType === 'all' ? undefined : outboxEventType,
        aggregate_id: appliedOutboxAggregate || undefined,
        limit: OUTBOX_LIMIT,
        offset: outboxOffset,
      })
      setEvents(res.events)
    } catch (err) {
      setOutboxError(err instanceof Error ? err.message : '加载 Outbox 事件失败')
    } finally {
      setLoadingOutbox(false)
    }
  }, [outboxStatus, outboxEventType, appliedOutboxAggregate, outboxOffset])

  useEffect(() => {
    void loadIntents()
  }, [loadIntents])

  useEffect(() => {
    void loadRefunds()
  }, [loadRefunds])

  useEffect(() => {
    void loadOutbox()
  }, [loadOutbox])

  // --- Handlers: Unallocated Intent Refund ---
  const openIntentRefundModal = (intent: CustomPaymentIntentRecord) => {
    setRefundingIntent(intent)
    setIntentRefundAmount(formatCentsToMajor(intent.amount_cents))
    setIntentRefundReason(intent.failure_reason || '异常未拆账扣款原路退回')
    setIntentRefundKey(generateIdempotencyKey('rf_intent'))
  }

  const handleSubmitIntentRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!refundingIntent) return
    const amountCents = parseMajorToCents(intentRefundAmount)
    if (amountCents === null || amountCents > refundingIntent.amount_cents) {
      toast.error(
        `退款金额必须大于 $0.00 且不超过捕获金额 ${formatMoney(refundingIntent.amount_cents, refundingIntent.currency_code)}`
      )
      return
    }
    if (!intentRefundReason.trim()) {
      toast.error('请填写退款原因')
      return
    }
    if (!intentRefundKey.trim()) {
      toast.error('请填写幂等键（idempotency_key）')
      return
    }

    setIntentRefundBusy(true)
    try {
      const res = await customOrdersApi.refundPaymentIntent(refundingIntent.id, {
        idempotency_key: intentRefundKey.trim(),
        amount_cents: amountCents,
        reason: intentRefundReason.trim(),
      })
      toast.success(
        `原路退款单 ${res.refund_no} 已提交（当前状态：${getRefundStatusMeta(res.status).label}）`
      )
      setRefundingIntent(null)
      await Promise.all([loadIntents(), loadRefunds(), loadOutbox()])
      onDataMutated?.()
    } catch (err) {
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
  const openOrderRefundModal = () => {
    setOrderRefundOpen(true)
    setOrderRefundLookupId('')
    setOrderRefundDetail(null)
    setOrderRefundTrancheId('')
    setOrderRefundAmount('')
    setOrderRefundReason('')
    setOrderRefundOfflineRef('')
    setOrderRefundKey(generateIdempotencyKey('rf_ord'))
  }

  const handleLoadOrderForRefund = async () => {
    const id = orderRefundLookupId.trim()
    if (!id) {
      toast.error('请输入定制单 ID（如 co_...）')
      return
    }
    setOrderRefundLoading(true)
    try {
      const detail = await customOrdersApi.getOrderDetail(id)
      setOrderRefundDetail(detail)
      const captured = detail.payments.filter(p => p.status === 'captured')
      if (captured.length > 0) {
        setOrderRefundTrancheId(captured[0].id)
        setOrderRefundAmount(formatCentsToMajor(captured[0].amount_cents))
      } else {
        setOrderRefundTrancheId('')
        setOrderRefundAmount('')
      }
    } catch (err) {
      setOrderRefundDetail(null)
      toast.error(err instanceof Error ? err.message : '查询定制单失败')
    } finally {
      setOrderRefundLoading(false)
    }
  }

  const handleSubmitOrderRefund = async (e: FormEvent) => {
    e.preventDefault()
    if (!orderRefundDetail) {
      toast.error('请先输入定制单 ID 并点击查询实收流水')
      return
    }
    if (!orderRefundTrancheId) {
      toast.error('请选择要退回的实收流水（tranche_id）')
      return
    }
    const amountCents = parseMajorToCents(orderRefundAmount)
    if (amountCents === null) {
      toast.error('退款金额必须为正数且最多两位小数')
      return
    }
    if (!orderRefundReason.trim()) {
      toast.error('请填写退款原因')
      return
    }
    if (!orderRefundKey.trim()) {
      toast.error('请填写幂等键')
      return
    }

    setOrderRefundBusy(true)
    try {
      const res = await customOrdersApi.refundOrder(orderRefundDetail.order.id, {
        idempotency_key: orderRefundKey.trim(),
        tranche_id: orderRefundTrancheId,
        amount_cents: amountCents,
        reason: orderRefundReason.trim(),
        ...(orderRefundOfflineRef.trim()
          ? { offline_reference: orderRefundOfflineRef.trim() }
          : {}),
      })
      toast.success(
        `订单退款单 ${res.refund_no} 已提交（当前状态：${getRefundStatusMeta(res.status).label}）`
      )
      setOrderRefundOpen(false)
      await Promise.all([loadRefunds(), loadOutbox()])
      onDataMutated?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起订单退款失败')
    } finally {
      setOrderRefundBusy(false)
    }
  }

  // --- Handlers: Finance Record Payment (Offline / BNPL) ---
  const openRecordPayModal = () => {
    setRecordPayOpen(true)
    setRecordPayLookupId('')
    setRecordPayDetail(null)
    setRecordPayProvider('manual_recorded')
    setRecordPayMode('partial')
    setRecordPayAmount('')
    setRecordPayTxId('')
    setRecordPayNote('')
    setRecordPayInstallmentCount('')
    setRecordPayPlanRef('')
    setRecordPaySettledUpfront(true)
    setRecordPayKey(generateIdempotencyKey('pay_fin'))
  }

  const handleLoadOrderForPayment = async () => {
    const id = recordPayLookupId.trim()
    if (!id) {
      toast.error('请输入定制单 ID（如 co_...）')
      return
    }
    setRecordPayLoading(true)
    try {
      const detail = await customOrdersApi.getOrderDetail(id)
      setRecordPayDetail(detail)
      if (detail.progress.remaining_balance_cents > 0) {
        setRecordPayAmount(formatCentsToMajor(detail.progress.remaining_balance_cents))
      }
    } catch (err) {
      setRecordPayDetail(null)
      toast.error(err instanceof Error ? err.message : '查询定制单失败')
    } finally {
      setRecordPayLoading(false)
    }
  }

  const selectedProviderMeta = FINANCE_PAYMENT_PROVIDERS.find(p => p.value === recordPayProvider)
  const isBnplProvider = ['klarna', 'afterpay', 'affirm', 'paypal_pay_in_4'].includes(
    recordPayProvider
  )

  const handleSubmitRecordPayment = async (e: FormEvent) => {
    e.preventDefault()
    const targetOrderId = recordPayDetail?.order.id ?? recordPayLookupId.trim()
    if (!targetOrderId) {
      toast.error('请填写定制单 ID')
      return
    }
    const amountCents = parseMajorToCents(recordPayAmount)
    if (amountCents === null) {
      toast.error('录款金额必须为正数且最多两位小数')
      return
    }
    if (!recordPayKey.trim()) {
      toast.error('请填写幂等键（idempotency_key）')
      return
    }
    if (selectedProviderMeta?.online && !recordPayTxId.trim()) {
      toast.error('BNPL / 线上分期录款必须填写外部交易流水号（provider_transaction_id）')
      return
    }
    if (!selectedProviderMeta?.online && !recordPayTxId.trim() && !recordPayNote.trim()) {
      toast.error('线下录款须至少填写外部凭据号或财务备注')
      return
    }

    const installmentCountNum = recordPayInstallmentCount.trim()
      ? Number(recordPayInstallmentCount.trim())
      : undefined
    if (
      installmentCountNum !== undefined &&
      (!Number.isInteger(installmentCountNum) || installmentCountNum <= 0)
    ) {
      toast.error('分期期数须为正整数')
      return
    }

    setRecordPayBusy(true)
    try {
      await customOrdersApi.recordPayment(targetOrderId, {
        ...(recordPayDetail ? { expected_version: recordPayDetail.order.version } : {}),
        amount_cents: amountCents,
        payment_mode: recordPayMode,
        payment_provider: recordPayProvider,
        ...(recordPayTxId.trim() ? { provider_transaction_id: recordPayTxId.trim() } : {}),
        idempotency_key: recordPayKey.trim(),
        ...(recordPayNote.trim() ? { note: recordPayNote.trim() } : {}),
        ...(isBnplProvider || recordPayMode === 'installment'
          ? {
              installment_metadata: {
                bnpl_provider: recordPayProvider,
                ...(installmentCountNum ? { installment_count: installmentCountNum } : {}),
                merchant_settled_full_upfront: recordPaySettledUpfront,
                ...(recordPayPlanRef.trim() ? { plan_reference: recordPayPlanRef.trim() } : {}),
              },
            }
          : {}),
      })
      toast.success('财务录款已成功入账并刷新订单进度池')
      setRecordPayOpen(false)
      await loadOutbox()
      onDataMutated?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '财务录款失败')
    } finally {
      setRecordPayBusy(false)
    }
  }

  // --- Handlers: Outbox Retry ---
  const handleRetryOutbox = async (event: CustomOutboxEventRecord) => {
    setRetryingEventId(event.id)
    try {
      await customOrdersApi.retryOutboxEvent(event.id)
      toast.success(`事件 ${event.event_key} 已重新加入待投递队列`)
      await loadOutbox()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '手动重推失败')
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
                {unallocatedCount > 0 && (
                  <Badge color="red" size="2xsmall">
                    {unallocatedCount} 笔异常扣款待原路退回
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
                  <Select.Item value="unallocated_needs_refund">
                    仅异常待退款（unallocated_needs_refund）
                  </Select.Item>
                  <Select.Item value="captured_pending_allocation">
                    已扣款待拆账（captured_pending_allocation）
                  </Select.Item>
                  <Select.Item value="settled">已入账（settled）</Select.Item>
                  <Select.Item value="pending_gateway">网关处理中（pending_gateway）</Select.Item>
                  <Select.Item value="failed">失败（failed）</Select.Item>
                  <Select.Item value="cancelled">已取消/已退清（cancelled）</Select.Item>
                  <Select.Item value="expired">已过期（expired）</Select.Item>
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

            {(intentsOffset > 0 || intents.length === INTENTS_LIMIT) && (
              <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
                <span>
                  当前展示第 {intentsOffset + 1}–{intentsOffset + intents.length} 条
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
                    disabled={intents.length < INTENTS_LIMIT || loadingIntents}
                    onClick={() => setIntentsOffset(prev => prev + INTENTS_LIMIT)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Container>

      {/* =====================================================================
          Section 2: Refunds Management + Order Refund + Offline/BNPL Recording
      ===================================================================== */}
      <Container className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
          <div>
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              退款流水管理 · 订单退款与财务录款
            </Heading>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              管理员仅对满足后端核对条件（can_admin_close）的滞留 pending 退款执行人工结案。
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
              placeholder="按定制单 ID 过滤（co_...）"
              className="w-56"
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

            {refundsCount > REFUNDS_LIMIT && (
              <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
                <span>
                  第 {refundsOffset + 1}–{Math.min(refundsOffset + refunds.length, refundsCount)}{' '}
                  条，共 {refundsCount} 条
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
          </>
        )}
      </Container>

      {/* =====================================================================
          Section 3: Independent Outbox Event Delivery Monitor
      ===================================================================== */}
      <Container className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
          <div>
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              独立 Outbox 领域事件投递监控
            </Heading>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              监控定制账本及异常支付意图向外发出的 Webhook 投递状态；管理员可对失败/死信事件触发手动重推。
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
              placeholder="按聚合 ID 过滤（co_ / ci_）"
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
                    const canRetry = isOutboxRetryable(ev, context.actor.can_admin)
                    return (
                      <Table.Row key={ev.id}>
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

            {(outboxOffset > 0 || events.length === OUTBOX_LIMIT) && (
              <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
                <span>
                  当前展示第 {outboxOffset + 1}–{outboxOffset + events.length} 条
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
                    disabled={events.length < OUTBOX_LIMIT || loadingOutbox}
                    onClick={() => setOutboxOffset(prev => prev + OUTBOX_LIMIT)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </>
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

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    本次原路退款金额（USD）*
                  </Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    required
                    className="tabular-nums"
                    value={intentRefundAmount}
                    onChange={e => setIntentRefundAmount(e.target.value)}
                  />
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    幂等键（idempotency_key）*
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      required
                      className="font-mono text-xs"
                      value={intentRefundKey}
                      onChange={e => setIntentRefundKey(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      onClick={() => setIntentRefundKey(generateIdempotencyKey('rf_intent'))}
                    >
                      重新生成
                    </Button>
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    退款原因 *
                  </Label>
                  <Textarea
                    rows={2}
                    required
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
                    商户后台核对依据（reason）*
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
          if (!open && !orderRefundBusy) setOrderRefundOpen(false)
        }}
      >
        <FocusModal.Content className="max-w-xl mx-auto my-auto h-fit">
          <FocusModal.Header>
            <FocusModal.Title>发起定制单退款</FocusModal.Title>
          </FocusModal.Header>
          <FocusModal.Body className="p-6 space-y-4">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label size="small" weight="plus" className="mb-1 block">
                  定制单 ID（custom_order_id）*
                </Label>
                <Input
                  placeholder="输入定制单 ID（如 co_...）"
                  value={orderRefundLookupId}
                  onChange={e => setOrderRefundLookupId(e.target.value)}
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

            {orderRefundDetail && (
              <form id="order-refund-form" onSubmit={handleSubmitOrderRefund} className="space-y-4">
                <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 text-xs space-y-1">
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
                      ? ` · 取消核准可退上限 ${formatMoney(orderRefundDetail.cancellation_preview.approved_refund_cents, orderRefundDetail.order.currency_code)}`
                      : ''}
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    选择对应实收流水（tranche_id）*
                  </Label>
                  <Select value={orderRefundTrancheId} onValueChange={setOrderRefundTrancheId}>
                    <Select.Trigger>
                      <Select.Value placeholder="选择已捕获的实收流水" />
                    </Select.Trigger>
                    <Select.Content>
                      {orderRefundDetail.payments
                        .filter(p => p.status === 'captured')
                        .map(tranche => (
                          <Select.Item key={tranche.id} value={tranche.id}>
                            {formatMoney(tranche.amount_cents, tranche.currency_code)} ·{' '}
                            {getProviderLabel(tranche.provider)} · {formatDateTime(tranche.paid_at)}
                          </Select.Item>
                        ))}
                    </Select.Content>
                  </Select>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label size="small" weight="plus" className="mb-1 block">
                      本次退款金额（USD）*
                    </Label>
                    <Input
                      type="text"
                      inputMode="decimal"
                      required
                      className="tabular-nums"
                      value={orderRefundAmount}
                      onChange={e => setOrderRefundAmount(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label size="small" className="mb-1 block text-ui-fg-subtle">
                      线下/商户退款凭据号（offline_reference）
                    </Label>
                    <Input
                      placeholder="线下收款必填；网关原路退留空"
                      value={orderRefundOfflineRef}
                      onChange={e => setOrderRefundOfflineRef(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    幂等键（idempotency_key）*
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      required
                      className="font-mono text-xs"
                      value={orderRefundKey}
                      onChange={e => setOrderRefundKey(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      onClick={() => setOrderRefundKey(generateIdempotencyKey('rf_ord'))}
                    >
                      重新生成
                    </Button>
                  </div>
                </div>

                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    退款原因 *
                  </Label>
                  <Textarea
                    rows={2}
                    required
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
              disabled={!orderRefundDetail}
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
          if (!open && !recordPayBusy) setRecordPayOpen(false)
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
                  定制单 ID（custom_order_id）*
                </Label>
                <Input
                  placeholder="输入定制单 ID（如 co_...）"
                  value={recordPayLookupId}
                  onChange={e => setRecordPayLookupId(e.target.value)}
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

            {recordPayDetail && (
              <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-ui-fg-base">
                    {recordPayDetail.order.order_no} · {recordPayDetail.order.title}
                  </span>
                  <span className="text-ui-fg-subtle">v{recordPayDetail.order.version}</span>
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
                  )}
                </div>
              </div>
            )}

            <form id="record-pay-form" onSubmit={handleSubmitRecordPayment} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    收款渠道 *
                  </Label>
                  <Select
                    value={recordPayProvider}
                    onValueChange={v => {
                      const next = v as PaymentProviderCode
                      setRecordPayProvider(next)
                      if (['klarna', 'afterpay', 'affirm', 'paypal_pay_in_4'].includes(next)) {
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
                    onValueChange={v => setRecordPayMode(v as PaymentMode)}
                  >
                    <Select.Trigger>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value="partial">分笔部分付（partial）</Select.Item>
                      <Select.Item value="full">一次全款（full）</Select.Item>
                      <Select.Item value="installment">BNPL 分期（installment）</Select.Item>
                    </Select.Content>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label size="small" weight="plus" className="mb-1 block">
                    实收金额（USD）*
                  </Label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    required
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
                        placeholder="如 KLARNA-PLAN-9921"
                        value={recordPayPlanRef}
                        onChange={e => setRecordPayPlanRef(e.target.value)}
                      />
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-ui-fg-base">
                    <Checkbox
                      checked={recordPaySettledUpfront}
                      onCheckedChange={c => setRecordPaySettledUpfront(c === true)}
                    />
                    平台已向商户一次性全额结算本笔分期款
                  </label>
                </div>
              )}

              <div>
                <Label size="small" weight="plus" className="mb-1 block">
                  幂等键（idempotency_key）*
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    required
                    className="font-mono text-xs"
                    value={recordPayKey}
                    onChange={e => setRecordPayKey(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    onClick={() => setRecordPayKey(generateIdempotencyKey('pay_fin'))}
                  >
                    重新生成
                  </Button>
                </div>
              </div>

              <div>
                <Label size="small" className="mb-1 block text-ui-fg-subtle">
                  财务录款备注 {!selectedProviderMeta?.online ? '（无外部单号时必填）' : '（可选）'}
                </Label>
                <Textarea
                  rows={2}
                  placeholder="记录到账银行账户、客户汇款人姓名或核对说明"
                  value={recordPayNote}
                  onChange={e => setRecordPayNote(e.target.value)}
                />
              </div>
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
