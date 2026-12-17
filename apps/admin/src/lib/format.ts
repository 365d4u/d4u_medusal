import type { FulfillmentStageNo } from './admin-types'

export const MAX_AMOUNT_CENTS = 100_000_000 // $1,000,000.00
export const DEFAULT_CUSTOM_PHYSICAL_SKU = 'CUSTOM-JEWELRY-GENERIC'

export function formatMinorAmount(
  minor: number | null | undefined,
  currencyCode: string | null | undefined = 'usd',
  minorDigits: number | null | undefined = 2,
  options?: { compactWhole?: boolean; unpricedLabel?: string }
): string {
  const fallback = options?.unpricedLabel ?? '—'
  if (
    minor === null ||
    minor === undefined ||
    !Number.isSafeInteger(minor) ||
    minorDigits === null ||
    minorDigits === undefined ||
    !Number.isSafeInteger(minorDigits) ||
    minorDigits < 0 ||
    minorDigits > 6
  ) {
    return fallback
  }
  const normalized = (currencyCode || 'usd').trim().toLowerCase()
  const negative = minor < 0
  const abs = Math.abs(minor)
  const prefix = normalized === 'usd' ? '$' : `${normalized.toUpperCase()} `

  if (minorDigits === 0) {
    const grouped = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `${negative ? '-' : ''}${prefix}${grouped}`
  }

  const scale = 10 ** minorDigits
  const whole = Math.floor(abs / scale)
  const fracNum = abs % scale
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (options?.compactWhole && fracNum === 0) {
    return `${negative ? '-' : ''}${prefix}${grouped}`
  }
  const frac = String(fracNum).padStart(minorDigits, '0')
  return `${negative ? '-' : ''}${prefix}${grouped}.${frac}`
}

export function formatMoney(
  cents: number | null | undefined,
  currencyCode: string | null | undefined = 'usd',
  options?: { compactWhole?: boolean; unpricedLabel?: string }
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) {
    return options?.unpricedLabel ?? '—'
  }
  return formatMinorAmount(Math.trunc(cents), currencyCode, 2, options)
}

export function formatMajorMoney(
  amount: number | string | null | undefined,
  currencyCode = 'usd',
  unpricedLabel = '—'
): string {
  if (amount === null || amount === undefined || amount === '') return unpricedLabel
  const numeric = typeof amount === 'number' ? amount : Number(amount)
  if (!Number.isFinite(numeric)) return unpricedLabel
  return formatMoney(Math.round(numeric * 100), currencyCode, { unpricedLabel })
}

export interface CurrencyCentsBucket {
  currencyCode: string
  totalCents: number
  count: number
}

/**
 * Aggregates card amounts strictly separated by currency_code (never sums USD + EUR together).
 */
export function groupCentsByCurrency(
  items: ReadonlyArray<{ currency_code?: string | null; total_amount_cents?: number | null }>
): CurrencyCentsBucket[] {
  const map = new Map<string, CurrencyCentsBucket>()
  for (const item of items) {
    const code = (item.currency_code || 'usd').trim().toLowerCase()
    const cents =
      typeof item.total_amount_cents === 'number' && Number.isFinite(item.total_amount_cents)
        ? Math.trunc(item.total_amount_cents)
        : 0
    const existing = map.get(code)
    if (existing) {
      existing.totalCents += cents
      existing.count += 1
    } else {
      map.set(code, { currencyCode: code, totalCents: cents, count: 1 })
    }
  }
  return Array.from(map.values()).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode))
}

export function formatCurrencyBucketsSummary(buckets: readonly CurrencyCentsBucket[]): string {
  if (buckets.length === 0) return '—'
  return buckets.map(b => formatMoney(b.totalCents, b.currencyCode)).join(' + ')
}

export function parseMajorToCents(
  raw: string,
  options: { allowZero?: boolean; maxCents?: number } = {}
): number | null {
  const { allowZero = false, maxCents = MAX_AMOUNT_CENTS } = options
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^\$\s*/, '').trim()
  if (!cleaned) return null
  const ungroupedMatch = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const groupedMatch = ungroupedMatch
    ? null
    : /^([1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const match = ungroupedMatch ?? groupedMatch
  if (!match) return null
  const whole = match[1].replace(/,/g, '')
  const frac = (match[2] ?? '').padEnd(2, '0')
  if (whole.length > 15) return null
  const cents = Number(whole) * 100 + Number(frac)
  if (!Number.isSafeInteger(cents)) return null
  if (allowZero ? cents < 0 : cents <= 0) return null
  if (cents > maxCents) return null
  return cents
}

export function formatCentsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return ''
  const abs = Math.max(0, Math.trunc(cents))
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${whole}.${frac}`
}

export function formatDateTime(
  iso: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!iso) return '—'
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(iso.trim())
    ? `${iso.trim().replace(' ', 'T')}Z`
    : iso
  const ts = Date.parse(normalized)
  if (!Number.isFinite(ts)) return iso
  return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts))
}

/**
 * Pure display metadata for the 4 custom fulfillment stages.
 * Thresholds MUST ALWAYS come from backend `progress.stages[].unlock_threshold_cents`
 * or `custom.stages[].threshold_minor` — NEVER computed by client-side percentages.
 */
export const STAGE_DISPLAY_META: Array<{
  stage: FulfillmentStageNo
  code: string
  labelZh: string
  labelEn: string
  shortZh: string
  shortEn: string
  hintZh: string
  hintEn: string
}> = [
  {
    stage: 1,
    code: 'concept_2d',
    labelZh: '01 平面概念',
    labelEn: '01 2D Concept',
    shortZh: '草图',
    shortEn: '2D',
    hintZh: '依订单政策水位线启动平面概念',
    hintEn: 'Unlocked per server policy threshold',
  },
  {
    stage: 2,
    code: 'cad_3d',
    labelZh: '02 3D 设计',
    labelEn: '02 3D CAD',
    shortZh: '3D 设计',
    shortEn: '3D CAD',
    hintZh: '需前序草图确认且满足后端水位线',
    hintEn: 'Requires 2D approval & server threshold',
  },
  {
    stage: 3,
    code: 'production',
    labelZh: '03 工厂生产',
    labelEn: '03 Production',
    shortZh: '工厂生产',
    shortEn: 'Production',
    hintZh: '需前序 3D 确认且满足后端水位线',
    hintEn: 'Requires 3D approval & server threshold',
  },
  {
    stage: 4,
    code: 'shipping',
    labelZh: '04 正式发货',
    labelEn: '04 Shipping',
    shortZh: '发货',
    shortEn: 'Ship',
    hintZh: '依服务端发货门槛与全款结清校验',
    hintEn: 'Gated by server final payment & ship checks',
  },
]

export function getStageDisplayLabel(stageNo: number, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const found = STAGE_DISPLAY_META.find(s => s.stage === stageNo)
  if (!found) return locale === 'en' ? `Stage 0${stageNo}` : `阶段 0${stageNo}`
  return locale === 'en' ? found.labelEn : found.labelZh
}

export function translateBlockingReason(reason: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const zh: Record<string, string> = {
    PREVIOUS_STAGE_ARTIFACT_UNAPPROVED: '前序阶段交付物尚未确认定稿',
    INSUFFICIENT_PAYMENT: '净收款未达到该阶段水位线',
    NOT_NEXT_STAGE: '必须按阶段顺序推进',
    FINAL_PAYMENT_REQUIRED_BEFORE_SHIP: '发货前必须全额结清尾款',
    ADDRESS_UNVERIFIED: '收货地址尚未核验',
    ORDER_NOT_READY_TO_SHIP: '订单尚未达到可发货条件',
  }
  const en: Record<string, string> = {
    PREVIOUS_STAGE_ARTIFACT_UNAPPROVED: 'Previous stage deliverable not yet approved',
    INSUFFICIENT_PAYMENT: 'Net payment pool below stage threshold',
    NOT_NEXT_STAGE: 'Must advance sequentially',
    FINAL_PAYMENT_REQUIRED_BEFORE_SHIP: 'Final payment required before shipment',
    ADDRESS_UNVERIFIED: 'Shipping address not verified',
    ORDER_NOT_READY_TO_SHIP: 'Order not ready to ship',
  }
  return (locale === 'en' ? en[reason] : zh[reason]) ?? reason
}

export function translateOrderStatus(status: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    draft: '草稿',
    pending: '待处理',
    active: '进行中',
    requires_action: '需人工处理',
    shipped: '已发货',
    completed: '已完成',
    archived: '已归档',
    cancelled: '已取消',
    canceled: '已取消',
    review: '待复核',
  }
  const en: Record<string, string> = {
    draft: 'Draft',
    pending: 'Pending',
    active: 'Active',
    requires_action: 'Requires Action',
    shipped: 'Shipped',
    completed: 'Completed',
    archived: 'Archived',
    cancelled: 'Cancelled',
    canceled: 'Cancelled',
    review: 'Review',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translatePaymentStatus(status: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const zh: Record<string, string> = {
    unpaid: '未支付',
    partial: '部分收款',
    settled: '已结清',
    overpaid: '超额收款',
    review: '支付待复核',
    paid: '已支付',
  }
  const en: Record<string, string> = {
    unpaid: 'Unpaid',
    partial: 'Partial',
    settled: 'Settled',
    overpaid: 'Overpaid',
    review: 'Review',
    paid: 'Paid',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function translateFulfillmentStatus(
  status: string,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const zh: Record<string, string> = {
    unfulfilled: '待发货',
    partially_fulfilled: '部分配货',
    fulfilled: '已配货',
    partially_shipped: '部分发货',
    shipped: '已发货',
    partially_delivered: '部分送达',
    delivered: '已送达',
    design: '设计阶段',
    production: '工厂生产',
    ready_to_ship: '待发货',
    manual: '人工履约',
    review: '履约待复核',
  }
  const en: Record<string, string> = {
    unfulfilled: 'Unfulfilled',
    partially_fulfilled: 'Partially Fulfilled',
    fulfilled: 'Fulfilled',
    partially_shipped: 'Partially Shipped',
    shipped: 'Shipped',
    partially_delivered: 'Partially Delivered',
    delivered: 'Delivered',
    design: 'Design',
    production: 'Production',
    ready_to_ship: 'Ready to Ship',
    manual: 'Manual',
    review: 'Review',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function translateRefundStatus(status: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const zh: Record<string, string> = {
    pending: '处理中',
    succeeded: '已成功',
    failed: '已失败',
  }
  const en: Record<string, string> = {
    pending: 'Pending',
    succeeded: 'Succeeded',
    failed: 'Failed',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function translateOutboxStatus(status: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const zh: Record<string, string> = {
    pending: '待投递',
    processing: '投递中',
    delivered: '已送达',
    dead_letter: '推送异常',
    suppressed: '已抑制',
  }
  const en: Record<string, string> = {
    pending: 'Pending',
    processing: 'Processing',
    delivered: 'Delivered',
    dead_letter: 'Delivery Error',
    suppressed: 'Suppressed',
  }
  return (locale === 'en' ? en[status] : zh[status]) ?? status
}

export function translateAnomalyStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return locale === 'en' ? 'Manual Review' : '待人工核对'
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    unallocated_extra_capture: '重复捕获未分配',
    manual_resolution_required: '需人工核销处置',
    pending_reconciliation: '待渠道对账',
    in_progress: '退款处理中',
    captured_order_pending: '已收款待成单',
    pending: '待恢复处理',
    retrying: '自动重试中',
    resolved: '已修复',
    succeeded: '已恢复',
    failed: '恢复失败',
    ignored: '已忽略',
    needs_review: '待人工核对',
  }
  const en: Record<string, string> = {
    unallocated_extra_capture: 'Unallocated Extra Capture',
    manual_resolution_required: 'Manual Resolution Required',
    pending_reconciliation: 'Pending Reconciliation',
    in_progress: 'In Progress',
    captured_order_pending: 'Captured Order Pending',
    pending: 'Pending Recovery',
    retrying: 'Retrying',
    resolved: 'Resolved',
    succeeded: 'Succeeded',
    failed: 'Failed',
    ignored: 'Ignored',
    needs_review: 'Needs Review',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translateAnomalyKind(
  kind: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!kind) return '—'
  const key = kind.toLowerCase()
  const zh: Record<string, string> = {
    capture: '网关扣款',
    checkout: '结账恢复',
    refund: '退款异常',
    webhook: '回调异常',
  }
  const en: Record<string, string> = {
    capture: 'Capture',
    checkout: 'Checkout',
    refund: 'Refund',
    webhook: 'Webhook',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? kind
}

export function translateLegacyStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return '—'
  const key = status.toLowerCase().replace(/^wc-/, '')
  const zh: Record<string, string> = {
    completed: '已完成',
    processing: '处理中',
    pending: '待支付',
    'on-hold': '暂挂',
    cancelled: '已取消',
    canceled: '已取消',
    refunded: '已退款',
    failed: '失败',
    paid: '已支付',
    unpaid: '未支付',
    open: '待支付',
    draft: '草稿',
    void: '已作废',
    partially_paid: '部分支付',
  }
  const en: Record<string, string> = {
    completed: 'Completed',
    processing: 'Processing',
    pending: 'Pending',
    'on-hold': 'On Hold',
    cancelled: 'Cancelled',
    canceled: 'Cancelled',
    refunded: 'Refunded',
    failed: 'Failed',
    paid: 'Paid',
    unpaid: 'Unpaid',
    open: 'Open',
    draft: 'Draft',
    void: 'Void',
    partially_paid: 'Partially Paid',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translateArtifactKind(
  kind: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!kind) return '—'
  const key = kind.toLowerCase()
  const zh: Record<string, string> = {
    concept_sketch: '平面概念草图',
    cad_3d_render: '3D 建模渲染图',
    factory_qc: '出厂质检实拍',
    wax_mold: '蜡模实拍',
    finished_photo: '成品实拍',
    shipment_proof: '发货凭证',
    customer_reference: '客户参考图',
    other: '其他交付物',
  }
  const en: Record<string, string> = {
    concept_sketch: 'Concept Sketch',
    cad_3d_render: '3D CAD Render',
    factory_qc: 'Factory QC',
    wax_mold: 'Wax Mold',
    finished_photo: 'Finished Photo',
    shipment_proof: 'Shipment Proof',
    customer_reference: 'Customer Reference',
    other: 'Other Deliverable',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? kind
}

export function translatePaymentTrancheStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return '—'
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    captured: '已入账',
    succeeded: '已入账',
    paid: '已支付',
    authorized: '已授权',
    pending: '处理中',
    refunded: '已全额退款',
    partially_refunded: '部分退款',
    failed: '失败',
    cancelled: '已取消',
    canceled: '已取消',
    voided: '已作废',
  }
  const en: Record<string, string> = {
    captured: 'Captured',
    succeeded: 'Succeeded',
    paid: 'Paid',
    authorized: 'Authorized',
    pending: 'Pending',
    refunded: 'Refunded',
    partially_refunded: 'Partially Refunded',
    failed: 'Failed',
    cancelled: 'Cancelled',
    canceled: 'Cancelled',
    voided: 'Voided',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translateProductStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return '—'
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    published: '已上架',
    draft: '草稿',
    proposed: '待审核',
    rejected: '已驳回',
  }
  const en: Record<string, string> = {
    published: 'Published',
    draft: 'Draft',
    proposed: 'Proposed',
    rejected: 'Rejected',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translateReviewStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return '—'
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    pending: '待审核',
    approved: '已通过',
    spam: '已隐藏',
    trash: '已删除',
  }
  const en: Record<string, string> = {
    pending: 'Pending',
    approved: 'Approved',
    spam: 'Hidden',
    trash: 'Trashed',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translatePaymentCardStatus(
  status: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (!status) return '—'
  const key = status.toLowerCase()
  const zh: Record<string, string> = {
    open: '待支付',
    processing: '支付处理中',
    paid: '已支付',
    expired: '已过期',
    cancelled: '已作废',
    canceled: '已作废',
  }
  const en: Record<string, string> = {
    open: 'Open',
    processing: 'Processing',
    paid: 'Paid',
    expired: 'Expired',
    cancelled: 'Cancelled',
    canceled: 'Cancelled',
  }
  return (locale === 'en' ? en[key] : zh[key]) ?? status
}

export function translateCustomerAccountType(
  hasAccount: boolean | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (hasAccount) {
    return locale === 'en' ? 'Registered' : '注册会员'
  }
  return locale === 'en' ? 'Guest' : '访客'
}

export function computeNetPaidCents(paidTotalCents: number, refundedTotalCents = 0): number {
  const paid = Math.max(0, Math.trunc(paidTotalCents || 0))
  const refunded = Math.max(0, Math.trunc(refundedTotalCents || 0))
  return Math.max(0, paid - refunded)
}

export function computePaymentProgressPercent(
  netPaidMinor: number | null | undefined,
  grandTotalMinor: number | null | undefined
): number | null {
  if (
    netPaidMinor === null ||
    netPaidMinor === undefined ||
    grandTotalMinor === null ||
    grandTotalMinor === undefined ||
    !Number.isFinite(netPaidMinor) ||
    !Number.isFinite(grandTotalMinor)
  ) {
    return null
  }
  const safePaid = Math.max(0, Math.trunc(netPaidMinor))
  const safeTotal = Math.max(0, Math.trunc(grandTotalMinor))
  if (safeTotal <= 0) return safePaid > 0 ? 100 : 0
  return Math.min(100, Math.round((safePaid / safeTotal) * 100))
}

export function generateIdempotencyKey(prefix: string): string {
  const clean = prefix.replace(/[^a-z0-9_-]/gi, '').slice(0, 18) || 'op'
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${clean}_${globalThis.crypto.randomUUID()}`
  }
  return `${clean}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}
