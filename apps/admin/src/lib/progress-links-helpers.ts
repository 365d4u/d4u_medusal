import {
  orderProgressFocusStages,
  progressMilestoneLabels,
  type AdminOrderProgressCreateRequest,
  type AdminOrderProgressCreateResponse,
  type AdminOrderProgressLinkInputItem,
  type AdminOrderProgressSearchResponse,
  type AdminProgressOrder,
  type AdminProgressOrderDetail,
  type OrderProgressFocusStage,
  type OrderProgressStatus,
  type ProgressMilestoneLabel,
  type StudioStage,
} from '../../../../packages/contracts/src/studio-order.ts'
import type { AdminCustomerProfileSummary } from '../../../../packages/contracts/src/customer-master.ts'
import { formatMoney, MAX_AMOUNT_CENTS, parseMajorToCents } from './format.ts'

export const PROGRESS_LINK_MAX_ITEMS = 20
export const PROGRESS_LINK_DEFAULT_TTL_DAYS = 90
export const PROGRESS_LINK_MIN_TTL_DAYS = 1
export const PROGRESS_LINK_MAX_TTL_DAYS = 365

export const FOCUS_STAGE_OPTIONS: readonly {
  value: OrderProgressFocusStage | 'none'
  labelZh: string
  labelEn: string
}[] = [
  { value: 'sketch', labelZh: '平面图', labelEn: '2D Design' },
  { value: 'cad', labelZh: '3D 建模', labelEn: '3D Design' },
  { value: 'wax', labelZh: '蜡模', labelEn: 'Wax Mold' },
  { value: 'casting', labelZh: '银模 / 铸造', labelEn: 'Silver Mold' },
  { value: 'none', labelZh: '不置顶', labelEn: 'No Highlight' },
] as const

export const MILESTONE_LABEL_OPTIONS: readonly {
  value: ProgressMilestoneLabel
  labelZh: string
}[] = [
  { value: 'Sketch Fee', labelZh: '平面图费' },
  { value: 'Design Fee', labelZh: '设计费' },
  { value: '2D Design Fee', labelZh: '2D 设计费' },
  { value: '3D Design Fee', labelZh: '3D 设计费' },
  { value: 'CAD Fee', labelZh: 'CAD 建模费' },
  { value: 'Wax Model Fee', labelZh: '蜡模费' },
  { value: 'Casting Fee', labelZh: '铸造费' },
  { value: 'Deposit', labelZh: '定金' },
  { value: 'Production Deposit', labelZh: '生产定金' },
  { value: 'Production Payment', labelZh: '生产款' },
  { value: 'Installment', labelZh: '分期款' },
  { value: 'Final Balance', labelZh: '尾款' },
] as const

export const STAGE_LABELS_BILINGUAL: Readonly<
  Record<StudioStage, { zh: string; en: string }>
> = Object.freeze({
  sketch: { zh: '平面设计', en: 'Sketch' },
  cad: { zh: '3D 建模', en: '3D Design' },
  production: { zh: '生产制作', en: 'Production' },
  ready: { zh: '待发货', en: 'Ready to Ship' },
  shipping: { zh: '运输中', en: 'Shipping' },
  delivered: { zh: '已签收', en: 'Delivered' },
})

export interface ProgressLinkOrderDraft {
  order_id: string
  order_no: string
  focus_stage: OrderProgressFocusStage | null
  milestone_label: ProgressMilestoneLabel | null
  amount_input: string
  remaining_cents?: string | null
}

export interface ProgressCustomerCandidate {
  customer_no: string
  display_name: string | null
  customer_email: string | null
  crm_id: string | null
  can_collect: boolean | null
  order_count: number | null
}

/**
 * Picks the latest crafting stage that has uploaded visible media as a convenient
 * default highlight when CS checks an order.
 */
export function inferDefaultFocusStage(
  mediaCounts: AdminProgressOrder['media_counts']
): OrderProgressFocusStage | null {
  for (let i = orderProgressFocusStages.length - 1; i >= 0; i -= 1) {
    const stage = orderProgressFocusStages[i]
    if ((mediaCounts[stage] ?? 0) > 0) {
      return stage
    }
  }
  return null
}

/**
 * Converts an integer decimal cents string (e.g. "30000", "12550") into a USD
 * input value (e.g. "300", "125.50") without floating-point drift.
 */
export function centsStringToUsdInput(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '0'
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return '0'
  const value = BigInt(trimmed)
  if (value <= 0n) return '0'
  const dollars = value / 100n
  const cents = value % 100n
  if (cents === 0n) return dollars.toString()
  return `${dollars.toString()}.${cents.toString().padStart(2, '0')}`
}

export function createInitialOrderDraft(
  order: Pick<
    AdminProgressOrderDetail,
    'order_id' | 'order_no' | 'media_counts' | 'remaining_cents' | 'suggested_payment_cents'
  >,
  canCollect: boolean
): ProgressLinkOrderDraft {
  return {
    order_id: order.order_id,
    order_no: order.order_no,
    focus_stage: inferDefaultFocusStage(order.media_counts),
    milestone_label: null,
    amount_input: canCollect ? centsStringToUsdInput(order.suggested_payment_cents) : '0',
    remaining_cents: order.remaining_cents ?? null,
  }
}

export function parseProgressAmountCents(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return 0
  return parseMajorToCents(trimmed, {
    allowZero: true,
    maxCents: MAX_AMOUNT_CENTS,
  })
}

export function checkDraftExceedsRemaining(
  amountCents: number | null,
  remainingCents: string | null | undefined
): boolean {
  if (amountCents === null || amountCents <= 0) return false
  if (typeof remainingCents !== 'string') return false
  const trimmed = remainingCents.trim()
  if (!/^-?\d+$/.test(trimmed)) return false
  const remaining = BigInt(trimmed)
  return BigInt(amountCents) > (remaining > 0n ? remaining : 0n)
}

export function mergeProgressCustomerCandidates(
  progressCustomers: readonly AdminOrderProgressSearchResponse['customers'][number][],
  profileMatches: readonly Pick<
    AdminCustomerProfileSummary,
    'customer_no' | 'display_name' | 'primary_email' | 'crm_id'
  >[]
): ProgressCustomerCandidate[] {
  const byNo = new Map<string, ProgressCustomerCandidate>()

  for (const cust of progressCustomers) {
    const no = (cust.customer_no || '').trim().toUpperCase()
    if (!no) continue
    byNo.set(no, {
      customer_no: no,
      display_name: null,
      customer_email: cust.customer_email ?? null,
      crm_id: cust.crm_id ?? null,
      can_collect: cust.can_collect,
      order_count: cust.orders.length,
    })
  }

  for (const profile of profileMatches) {
    const no = (profile.customer_no || '').trim().toUpperCase()
    if (!no) continue
    const existing = byNo.get(no)
    if (existing) {
      existing.display_name = existing.display_name || profile.display_name || null
      existing.customer_email = existing.customer_email || profile.primary_email || null
      existing.crm_id = existing.crm_id || profile.crm_id || null
    } else {
      byNo.set(no, {
        customer_no: no,
        display_name: profile.display_name || null,
        customer_email: profile.primary_email || null,
        crm_id: profile.crm_id || null,
        can_collect: profile.primary_email ? true : null,
        order_count: null,
      })
    }
  }

  return Array.from(byNo.values())
}

export interface ProgressDraftSummary {
  selectedCount: number
  paidItemsCount: number
  zeroItemsCount: number
  totalAmountCents: number
  hasInvalidAmount: boolean
  overRemainingCount: number
}

export function summarizeProgressDraft(
  drafts: readonly ProgressLinkOrderDraft[],
  canCollect: boolean
): ProgressDraftSummary {
  let paidItemsCount = 0
  let zeroItemsCount = 0
  let totalAmountCents = 0
  let hasInvalidAmount = false
  let overRemainingCount = 0

  for (const draft of drafts) {
    if (!canCollect) {
      zeroItemsCount += 1
      continue
    }
    const cents = parseProgressAmountCents(draft.amount_input)
    if (cents === null) {
      hasInvalidAmount = true
      continue
    }
    if (checkDraftExceedsRemaining(cents, draft.remaining_cents)) {
      overRemainingCount += 1
    }
    totalAmountCents += cents
    if (cents > 0) paidItemsCount += 1
    else zeroItemsCount += 1
  }

  return {
    selectedCount: drafts.length,
    paidItemsCount,
    zeroItemsCount,
    totalAmountCents,
    hasInvalidAmount,
    overRemainingCount,
  }
}

export type BuildProgressLinkPayloadResult =
  | { ok: true; payload: AdminOrderProgressCreateRequest; totalAmountCents: number }
  | { ok: false; errorZh: string; errorEn: string }

export function buildProgressLinkCreatePayload(params: {
  drafts: readonly ProgressLinkOrderDraft[]
  ttlDaysInput: string
  canCollect: boolean
  createShortLink?: boolean
}): BuildProgressLinkPayloadResult {
  const { drafts, ttlDaysInput, canCollect, createShortLink = true } = params

  if (drafts.length === 0) {
    return {
      ok: false,
      errorZh: '请至少勾选 1 个订单',
      errorEn: 'Select at least 1 order.',
    }
  }
  if (drafts.length > PROGRESS_LINK_MAX_ITEMS) {
    return {
      ok: false,
      errorZh: `单次最多勾选 ${PROGRESS_LINK_MAX_ITEMS} 个订单`,
      errorEn: `Select at most ${PROGRESS_LINK_MAX_ITEMS} orders.`,
    }
  }

  const ttlParsed = Number.parseInt(ttlDaysInput.trim(), 10)
  if (
    !/^\d+$/.test(ttlDaysInput.trim()) ||
    !Number.isSafeInteger(ttlParsed) ||
    ttlParsed < PROGRESS_LINK_MIN_TTL_DAYS ||
    ttlParsed > PROGRESS_LINK_MAX_TTL_DAYS
  ) {
    return {
      ok: false,
      errorZh: `有效期需为 ${PROGRESS_LINK_MIN_TTL_DAYS} 至 ${PROGRESS_LINK_MAX_TTL_DAYS} 天的整数`,
      errorEn: `Expiry must be between ${PROGRESS_LINK_MIN_TTL_DAYS} and ${PROGRESS_LINK_MAX_TTL_DAYS} days.`,
    }
  }

  const seenOrderIds = new Set<string>()
  const items: AdminOrderProgressLinkInputItem[] = []
  let totalAmountCents = 0

  for (const draft of drafts) {
    if (seenOrderIds.has(draft.order_id)) {
      return {
        ok: false,
        errorZh: '存在重复勾选的订单',
        errorEn: 'Duplicate order selected.',
      }
    }
    seenOrderIds.add(draft.order_id)

    const cents = canCollect ? parseProgressAmountCents(draft.amount_input) : 0
    if (cents === null) {
      return {
        ok: false,
        errorZh: `订单 ${draft.order_no || draft.order_id} 的金额格式无效`,
        errorEn: `Invalid USD amount for order ${draft.order_no || draft.order_id}.`,
      }
    }
    if (!canCollect && cents > 0) {
      return {
        ok: false,
        errorZh: '该客户暂无可用收款邮箱，仅可发送 $0 纯确认通知',
        errorEn: 'Customer has no verified billing email. Only $0 confirmations are allowed.',
      }
    }
    if (canCollect && checkDraftExceedsRemaining(cents, draft.remaining_cents)) {
      return {
        ok: false,
        errorZh: `订单 ${draft.order_no || draft.order_id} 的本次收款金额超过了剩余待付金额`,
        errorEn: `Amount for order ${draft.order_no || draft.order_id} exceeds the remaining balance.`,
      }
    }
    if (
      draft.milestone_label !== null &&
      !(progressMilestoneLabels as readonly string[]).includes(draft.milestone_label)
    ) {
      return {
        ok: false,
        errorZh: '请选择有效的阶段款名称',
        errorEn: 'Select a valid milestone label.',
      }
    }
    if (
      draft.focus_stage !== null &&
      !(orderProgressFocusStages as readonly string[]).includes(draft.focus_stage)
    ) {
      return {
        ok: false,
        errorZh: '请选择有效的置顶阶段',
        errorEn: 'Select a valid focus stage.',
      }
    }

    totalAmountCents += cents
    items.push({
      order_id: draft.order_id,
      amount_cents: cents,
      focus_stage: draft.focus_stage,
      milestone_label: draft.milestone_label,
    })
  }

  return {
    ok: true,
    totalAmountCents,
    payload: {
      items,
      ttl_days: ttlParsed,
      currency_code: 'usd',
      create_short_link: createShortLink,
    },
  }
}

export function resolvePreferredShareUrl(
  link: Pick<AdminOrderProgressCreateResponse, 'short_url' | 'track_url'>
): string {
  const shortUrl = typeof link.short_url === 'string' ? link.short_url.trim() : ''
  if (shortUrl) return shortUrl
  return link.track_url.trim()
}

/**
 * Generates a concise, privacy-safe English SMS template for CS copy-paste.
 * Contains zero PII and zero technical terms.
 */
export function buildEnglishSmsTemplate(params: {
  url: string
  itemCount: number
  totalAmountCents: number
  orderNumbers: readonly string[]
}): string {
  const cleanUrl = params.url.trim()
  const cleanOrders = params.orderNumbers
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
  const count = Math.max(1, params.itemCount)

  const orderIntro =
    count === 1
      ? cleanOrders[0]
        ? `Your custom jewelry progress update for Order ${cleanOrders[0]} is ready to review.`
        : 'Your custom jewelry progress update is ready to review.'
      : cleanOrders.length > 0 && cleanOrders.length <= 4
        ? `Your progress updates for ${count} custom jewelry pieces (${cleanOrders.join(', ')}) are ready to review.`
        : `Your progress updates for ${count} custom jewelry pieces are ready to review.`

  const actionLine =
    params.totalAmountCents > 0
      ? `View photos and approve/pay (${formatMoney(params.totalAmountCents, 'usd')}) here: ${cleanUrl}`
      : `View photos and confirm your design here: ${cleanUrl}`

  return `Hi from 365D4U! ${orderIntro} ${actionLine}`
}

export function translateProgressLinkStatus(
  status: 'active' | 'revoked' | 'expired'
): { zh: string; en: string; variant: 'success' | 'muted' | 'destructive' } {
  switch (status) {
    case 'active':
      return { zh: '生效中', en: 'Active', variant: 'success' }
    case 'revoked':
      return { zh: '已停用', en: 'Revoked', variant: 'destructive' }
    case 'expired':
      return { zh: '已过期', en: 'Expired', variant: 'muted' }
  }
}

export function translateProgressItemStatus(
  status: OrderProgressStatus
): { zh: string; en: string; className: string } {
  switch (status) {
    case 'pending':
      return {
        zh: '待确认',
        en: 'Pending',
        className: 'border-zinc-300 bg-zinc-50 text-zinc-700',
      }
    case 'confirmed_unpaid':
      return {
        zh: '已确认待付',
        en: 'Confirmed · Unpaid',
        className: 'border-amber-300 bg-amber-50 text-amber-800',
      }
    case 'confirmed_no_payment':
      return {
        zh: '已确认 ($0)',
        en: 'Approved ($0)',
        className: 'border-emerald-300 bg-emerald-50 text-emerald-800',
      }
    case 'paid':
      return {
        zh: '已付款',
        en: 'Paid',
        className: 'border-emerald-400 bg-emerald-100 text-emerald-900',
      }
  }
}

export function isSafePreviewThumbnailUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('https://img.3654u.top/')) return null
  if (/@|%40|%25|\s/i.test(trimmed)) return null
  return trimmed
}
