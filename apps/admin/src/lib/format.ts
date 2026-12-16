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

export function parseMajorToCents(
  raw: string,
  options: { allowZero?: boolean; maxCents?: number } = {}
): number | null {
  const { allowZero = false, maxCents = MAX_AMOUNT_CENTS } = options
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^\$\s*/, '').replace(/,/g, '').trim()
  if (!cleaned) return null
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  if (!match) return null
  const whole = match[1]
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

export function formatDateTime(iso: string | null | undefined, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  if (!iso) return '—'
  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(iso.trim())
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
