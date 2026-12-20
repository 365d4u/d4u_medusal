import type {
  CustomOrderRecord,
  FulfillmentStageNo,
  OrderCenterSummary,
} from './admin-types'

export interface UnifiedOrderRow {
  id: string
  /** Authoritative customization primary key (`co_*`), strictly separate from native Medusa `id`. */
  customOrderId: string | null
  orderNo: string
  kind: 'custom' | 'standard' | 'invoice'
  source: string
  customerEmail: string | null
  repLabel: string | null
  productTitle: string | null
  productSubtitle: string | null
  currencyCode: string
  minorDigits: number | null
  totalMinor: number | null
  capturedMinor: number | null
  refundedMinor: number | null
  netMinor: number | null
  dueMinor: number | null
  orderStatus: string
  paymentStatus: string
  refundStatus: string
  fulfillmentStatus: string
  riskStatus: string
  stage: FulfillmentStageNo | null
  stageStarted: boolean
  needsPayment: boolean
  readyToShip: boolean
  createdAt: string
  customRecord?: CustomOrderRecord
  orderCenterRecord?: OrderCenterSummary
}

export function resolveOrderRiskBadge(
  row: Pick<UnifiedOrderRow, 'riskStatus'>,
  t: (zh: string, en: string) => string
): { tone: 'amber' | 'zinc'; label: string; isReview: boolean } {
  if (row.riskStatus === 'review') {
    return { tone: 'amber', label: t('需复核', 'Review'), isReview: true }
  }
  return { tone: 'zinc', label: t('正常', 'Clear'), isReview: false }
}

export function resolveOrderPaymentBadge(
  row: Pick<UnifiedOrderRow, 'orderStatus' | 'paymentStatus' | 'totalMinor' | 'netMinor'>,
  t: (zh: string, en: string) => string
): { tone: 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'; label: string } {
  if (row.orderStatus === 'cancelled') {
    return { tone: 'red', label: t('已取消', 'Cancelled') }
  }
  if (row.totalMinor === null || row.netMinor === null) {
    return { tone: 'amber', label: t('金额待核对', 'Unpriced') }
  }
  switch (row.paymentStatus) {
    case 'settled':
      return { tone: 'emerald', label: t('已结清', 'Settled') }
    case 'overpaid':
      return { tone: 'blue', label: t('超额收款', 'Overpaid') }
    case 'partial':
      return { tone: 'amber', label: t('部分收款', 'Partial') }
    case 'review':
      return { tone: 'amber', label: t('支付待复核', 'Payment Review') }
    case 'unpaid':
    default:
      return { tone: 'amber', label: t('待支付', 'Unpaid') }
  }
}

export function resolveUnifiedOrderBadge(
  row: UnifiedOrderRow,
  t: (zh: string, en: string) => string,
  options?: { paymentCardsWorkbenchEnabled?: boolean }
): { tone: 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'; label: string; actionLabel: string } {
  const isSelfServeCustom = row.kind === 'custom' && row.source === 'storefront_self_serve'
  const workbenchDisabled = options?.paymentCardsWorkbenchEnabled === false
  const isReadOnlyCustom =
    row.kind === 'custom' &&
    (isSelfServeCustom ||
      workbenchDisabled ||
      (row.orderCenterRecord?.allowed_actions !== undefined &&
        row.orderCenterRecord.allowed_actions.length === 0))

  const finalize = (result: {
    tone: 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'
    label: string
    actionLabel: string
  }) => (isReadOnlyCustom ? { ...result, actionLabel: t('查看详情', 'View') } : result)

  // Always honor order_status terminal states first
  if (row.orderStatus === 'cancelled') {
    return finalize({ tone: 'red', label: t('已取消', 'Cancelled'), actionLabel: t('查看详情', 'View') })
  }
  // Settled manual invoices with clear risk_status must never display "Needs Review"
  if (row.kind === 'invoice' && row.paymentStatus === 'settled' && row.riskStatus === 'clear') {
    return finalize({ tone: 'emerald', label: t('账单已结清', 'Bill Settled'), actionLabel: t('查看详情', 'View') })
  }
  if (row.orderStatus === 'review' || row.riskStatus === 'review' || row.paymentStatus === 'review') {
    return finalize({ tone: 'amber', label: t('待人工复核', 'Needs Review'), actionLabel: t('核查详情', 'Inspect') })
  }
  if (row.orderStatus === 'completed' || row.fulfillmentStatus === 'delivered') {
    return finalize({ tone: 'emerald', label: t('已完成', 'Completed'), actionLabel: t('查看详情', 'View') })
  }
  if (row.orderStatus === 'shipped' || row.fulfillmentStatus === 'shipped') {
    return finalize({ tone: 'emerald', label: t('已发货', 'Shipped'), actionLabel: t('查看物流', 'Tracking') })
  }

  // Unpriced / unknown amounts must NEVER be treated as paid
  if (row.totalMinor === null || row.netMinor === null) {
    return finalize({
      tone: 'amber',
      label: t('金额待核对', 'Amount Unpriced'),
      actionLabel: t('核查详情', 'Inspect'),
    })
  }

  if (row.kind === 'invoice') {
    return {
      tone: row.paymentStatus === 'settled' ? 'emerald' : 'amber',
      label: row.paymentStatus === 'settled' ? t('账单已结清', 'Bill Settled') : t('账单待付', 'Bill Unpaid'),
      actionLabel: t('查看详情', 'View'),
    }
  }

  if (row.kind === 'standard') {
    if (row.readyToShip) {
      return {
        tone: 'emerald',
        label: t('已付待发货', 'Paid · Ready'),
        actionLabel: t('查看订单', 'View Order'),
      }
    }
    if (row.paymentStatus === 'settled') {
      return {
        tone: 'blue',
        label: t('已结清 · 履约中', 'Settled · Fulfilling'),
        actionLabel: t('查看订单', 'View Order'),
      }
    }
    return {
      tone: 'amber',
      label: row.paymentStatus === 'partial' ? t('部分支付', 'Partial Paid') : t('待支付', 'Unpaid'),
      actionLabel: t('查看订单', 'View Order'),
    }
  }

  // Custom orders
  if (isSelfServeCustom) {
    return {
      tone: row.paymentStatus === 'settled' ? 'emerald' : 'blue',
      label:
        row.paymentStatus === 'settled'
          ? t('高定自助 · 已结清', 'Self-Serve · Settled')
          : t('高定自助定金', 'Self-Serve Deposit'),
      actionLabel: t('查看详情', 'View'),
    }
  }
  if (row.orderStatus === 'draft') {
    return finalize({
      tone: 'zinc',
      label: t('定制草稿 · 待付首付', 'Draft · Awaiting Deposit'),
      actionLabel: t('发收款卡', 'Send Card'),
    })
  }
  if (!row.stageStarted) {
    return finalize({
      tone: 'zinc',
      label: t('已激活 · 待启动阶段', 'Active · Stage Pending'),
      actionLabel: t('查看履约', 'Fulfill'),
    })
  }
  if (row.stage === 1) {
    return finalize({
      tone: 'amber',
      label: t('平面概念进行中', '2D Concept'),
      actionLabel: t('查看履约', 'Fulfill'),
    })
  }
  if (row.stage === 2) {
    return finalize({
      tone: 'amber',
      label: t('待客户确认 3D', 'Awaiting 3D Approval'),
      actionLabel: t('查看履约', 'Fulfill'),
    })
  }
  if (row.stage === 3) {
    return finalize({
      tone: 'blue',
      label: t('工厂生产中', 'In Production'),
      actionLabel: row.needsPayment ? t('发尾款卡', 'Balance Card') : t('查看履约', 'Fulfill'),
    })
  }
  if (row.stage === 4) {
    if (row.needsPayment) {
      return finalize({
        tone: 'amber',
        label: t('待结清尾款', 'Balance Due'),
        actionLabel: t('发尾款卡', 'Balance Card'),
      })
    }
    return finalize({
      tone: 'emerald',
      label: t('尾款结清 · 待发货', 'Paid · Ready to Ship'),
      actionLabel: t('安排发货', 'Ship Order'),
    })
  }
  return finalize({
    tone: 'blue',
    label: t('履约进行中', 'In Progress'),
    actionLabel: t('查看履约', 'Fulfill'),
  })
}
