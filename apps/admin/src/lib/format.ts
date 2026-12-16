import type { FulfillmentStageNo } from './admin-types'

export const MAX_AMOUNT_CENTS = 100_000_000 // $1,000,000.00

export function formatMoney(
  cents: number | null | undefined,
  currencyCode = 'usd',
  options?: { compactWhole?: boolean }
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  const normalized = (currencyCode || 'usd').trim().toLowerCase()
  const rounded = Math.trunc(cents)
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const whole = Math.floor(abs / 100)
  const fracNum = abs % 100
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const prefix = normalized === 'usd' ? '$' : `${normalized.toUpperCase()} `
  if (options?.compactWhole && fracNum === 0) {
    return `${negative ? '-' : ''}${prefix}${grouped}`
  }
  const frac = String(fracNum).padStart(2, '0')
  return `${negative ? '-' : ''}${prefix}${grouped}.${frac}`
}

export function formatMajorMoney(amount: number | string | null | undefined, currencyCode = 'usd'): string {
  const numeric = typeof amount === 'number' ? amount : Number(amount)
  if (!Number.isFinite(numeric)) return '—'
  return formatMoney(Math.round(numeric * 100), currencyCode)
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
  const ts = Date.parse(iso)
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

export interface StageWatermarkInfo {
  stage: FulfillmentStageNo
  code: string
  ratioPercent: number
  thresholdCents: number
  shortfallCents: number
  met: boolean
  labelZh: string
  labelEn: string
  shortZh: string
  shortEn: string
  hintZh: string
  hintEn: string
}

export const STAGE_WATERMARK_DEFS: Array<{
  stage: FulfillmentStageNo
  code: string
  ratioPercent: number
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
    ratioPercent: 10,
    labelZh: '01 平面概念',
    labelEn: '01 2D Concept',
    shortZh: '草图',
    shortEn: '2D',
    hintZh: '首付 ≥ 10% 启动平面概念设计',
    hintEn: '≥ 10% deposit unlocks 2D concept',
  },
  {
    stage: 2,
    code: 'cad_3d',
    ratioPercent: 30,
    labelZh: '02 3D 设计',
    labelEn: '02 3D CAD',
    shortZh: '3D 设计',
    shortEn: '3D CAD',
    hintZh: '进度池 ≥ 30% + 平面确认后进入 3D',
    hintEn: '≥ 30% pool + 2D approved unlocks 3D',
  },
  {
    stage: 3,
    code: 'production',
    ratioPercent: 50,
    labelZh: '03 工厂生产',
    labelEn: '03 Production',
    shortZh: '工厂生产',
    shortEn: 'Production',
    hintZh: '进度池 ≥ 50% + 3D 确认后排产',
    hintEn: '≥ 50% pool + 3D approved unlocks production',
  },
  {
    stage: 4,
    code: 'shipping',
    ratioPercent: 100,
    labelZh: '04 正式发货',
    labelEn: '04 Shipping',
    shortZh: '发货',
    shortEn: 'Ship',
    hintZh: '100% 尾款结清 + 质检确认后发货',
    hintEn: '100% paid + QC approved unlocks shipment',
  },
]

export function evaluateStageWatermarks(
  paidCents: number,
  grandTotalCents: number
): StageWatermarkInfo[] {
  const safePaid = Math.max(0, Math.trunc(paidCents || 0))
  const safeTotal = Math.max(0, Math.trunc(grandTotalCents || 0))
  return STAGE_WATERMARK_DEFS.map(def => {
    const thresholdCents = Math.round((safeTotal * def.ratioPercent) / 100)
    const shortfallCents = Math.max(0, thresholdCents - safePaid)
    return {
      ...def,
      thresholdCents,
      shortfallCents,
      met: shortfallCents === 0 && (safeTotal > 0 ? safePaid >= thresholdCents : true),
    }
  })
}

export function computePaymentProgressPercent(paidCents: number, grandTotalCents: number): number {
  const safePaid = Math.max(0, Math.trunc(paidCents || 0))
  const safeTotal = Math.max(0, Math.trunc(grandTotalCents || 0))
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
