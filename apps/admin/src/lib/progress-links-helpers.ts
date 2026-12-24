import {
  defaultProgressMilestoneLabels,
  orderProgressFocusStages,
  progressMilestoneLabels,
  type AdminOrderProgressCreateRequest,
  type AdminOrderProgressCreateResponse,
  type AdminOrderProgressLinkInputItem,
  type AdminOrderProgressListResponse,
  type AdminOrderProgressQueueItem,
  type AdminOrderProgressSearchResponse,
  type AdminProgressOrder,
  type AdminProgressOrderDetail,
  type LatestProgressStatus,
  type OrderProgressFocusStage,
  type OrderProgressNotifyBucket,
  type OrderProgressQueueStatus,
  type OrderProgressStatus,
  type OrderProgressThresholdStatus,
  type ProgressMilestoneLabel,
  type StudioStage,
} from '../../../../packages/contracts/src/studio-order.ts'
import {
  computeUnifiedOrderStageThresholds,
  type OrderStageMediaGroup,
  type UnifiedOrder,
  type UnifiedOrderStageMedia,
} from '../../../../packages/contracts/src/order-master.ts'
import type { AdminCustomerProfileSummary } from '../../../../packages/contracts/src/customer-master.ts'
import { formatMoney, MAX_AMOUNT_CENTS, parseMajorToCents } from './format.ts'

export const PROGRESS_LINK_MAX_ITEMS = 20
export const PROGRESS_LINK_DEFAULT_TTL_DAYS = 90
export const PROGRESS_LINK_MIN_TTL_DAYS = 1
export const PROGRESS_LINK_MAX_TTL_DAYS = 365

export const NOTIFY_BUCKET_META: Readonly<
  Record<OrderProgressNotifyBucket, { zh: string; en: string }>
> = Object.freeze({
  sketch: { zh: '平面稿', en: '2D Design' },
  cad: { zh: '3D 稿', en: '3D Design' },
  wax: { zh: '蜡模', en: 'Wax Mold' },
  casting: { zh: '银模', en: 'Silver Mold' },
  finished: { zh: '成品', en: 'Finished Piece' },
})

export const NOTIFY_BUCKET_FILTER_OPTIONS: readonly {
  value: OrderProgressNotifyBucket | 'all'
  labelZh: string
  labelEn: string
}[] = [
  { value: 'all', labelZh: '全部', labelEn: 'All' },
  { value: 'sketch', labelZh: '平面稿', labelEn: '2D Design' },
  { value: 'cad', labelZh: '3D 稿', labelEn: '3D Design' },
  { value: 'wax', labelZh: '蜡模', labelEn: 'Wax Mold' },
  { value: 'casting', labelZh: '银模', labelEn: 'Silver Mold' },
  { value: 'finished', labelZh: '成品', labelEn: 'Finished Piece' },
] as const

export const FOCUS_STAGE_OPTIONS: readonly {
  value: OrderProgressFocusStage | 'none'
  labelZh: string
  labelEn: string
}[] = [
  { value: 'sketch', labelZh: '平面稿', labelEn: '2D Design' },
  { value: 'cad', labelZh: '3D 稿', labelEn: '3D Design' },
  { value: 'wax', labelZh: '蜡模', labelEn: 'Wax Mold' },
  { value: 'casting', labelZh: '银模', labelEn: 'Silver Mold' },
  { value: 'finished', labelZh: '成品', labelEn: 'Finished Piece' },
  { value: 'none', labelZh: '不置顶', labelEn: 'Auto' },
] as const

/**
 * Concise 4-option milestone label menu aligned 1:1 with `defaultProgressMilestoneLabels`.
 * Historical labels remain readable via `translateMilestoneLabel`.
 */
export const MILESTONE_LABEL_OPTIONS: readonly {
  value: ProgressMilestoneLabel
  labelZh: string
  labelEn: string
}[] = [
  { value: '3D Design Payment', labelZh: '3D 设计款', labelEn: '3D Design Payment' },
  { value: 'Production Deposit', labelZh: '生产定金', labelEn: 'Production Deposit' },
  { value: 'Progress Payment', labelZh: '进度款', labelEn: 'Progress Payment' },
  { value: 'Final Balance', labelZh: '尾款', labelEn: 'Final Balance' },
] as const

const ALL_MILESTONE_LABELS_ZH: Readonly<Record<ProgressMilestoneLabel, string>> = Object.freeze({
  'Sketch Fee': '平面图费',
  'Design Fee': '设计费',
  '2D Design Fee': '2D 设计费',
  '3D Design Fee': '3D 设计费',
  'CAD Fee': 'CAD 建模费',
  'Wax Model Fee': '蜡模费',
  'Casting Fee': '铸造费',
  Deposit: '定金',
  'Production Deposit': '生产定金',
  'Production Payment': '生产款',
  Installment: '分期款',
  'Final Balance': '尾款',
  '3D Design Payment': '3D 设计款',
  'Progress Payment': '进度款',
})

export function translateMilestoneLabel(
  label: ProgressMilestoneLabel | null | undefined
): { zh: string; en: string } | null {
  if (!label) return null
  const zh = ALL_MILESTONE_LABELS_ZH[label]
  if (!zh) return { zh: label, en: label }
  return { zh, en: label }
}

export function resolveDefaultMilestoneLabel(
  bucket: OrderProgressNotifyBucket | null | undefined
): ProgressMilestoneLabel {
  if (bucket && bucket in defaultProgressMilestoneLabels) {
    return defaultProgressMilestoneLabels[bucket]
  }
  return 'Progress Payment'
}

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

export function translateNotifyBucket(
  bucket: OrderProgressNotifyBucket
): { zh: string; en: string } {
  return NOTIFY_BUCKET_META[bucket] ?? { zh: bucket, en: bucket }
}

export function formatNotifyBucketBadge(
  bucket: OrderProgressNotifyBucket,
  versionNo: number | null | undefined,
  locale: 'zh' | 'en' = 'zh'
): string {
  const meta = translateNotifyBucket(bucket)
  const label = locale === 'en' ? meta.en : meta.zh
  if (typeof versionNo === 'number' && Number.isFinite(versionNo) && versionNo > 0) {
    return `${label} · v${versionNo}`
  }
  return label
}

export function translateTriggerSource(
  source: string | null | undefined
): { zh: string; en: string } {
  switch (source) {
    case 'stage_media_commit':
      return { zh: '新素材', en: 'New Media' }
    case 'new_version':
      return { zh: '新版本', en: 'New Version' }
    case 'backfill':
      return { zh: '存量清洗', en: 'Backfill' }
    case 'manual':
      return { zh: '手动发起', en: 'Manual' }
    default:
      return { zh: '更新', en: 'Update' }
  }
}

export function translateQueueStatus(status: OrderProgressQueueStatus): {
  zh: string
  en: string
  variant: 'warning' | 'info' | 'success' | 'muted'
} {
  switch (status) {
    case 'pending':
      return { zh: '待通知', en: 'Pending Notice', variant: 'warning' }
    case 'notified':
      return { zh: '已通知待确认', en: 'Notified', variant: 'info' }
    case 'confirmed':
      return { zh: '客户已确认', en: 'Confirmed', variant: 'success' }
    case 'dismissed':
      return { zh: '已忽略', en: 'Dismissed', variant: 'muted' }
  }
}

export function translateThresholdStatus(
  status: OrderProgressThresholdStatus
): { zh: string; en: string } {
  switch (status) {
    case 'below_threshold':
      return { zh: '待补门槛', en: 'Below Threshold' }
    case 'met_threshold':
      return { zh: '门槛已达标', en: 'Threshold Met' }
    case 'unpriced':
      return { zh: '未定价', en: 'Unpriced' }
    case 'production_update':
      return { zh: '工艺进度确认', en: 'Production Update' }
  }
}

export interface ProgressLinkOrderDraft {
  order_id: string
  order_no: string
  notify_bucket?: OrderProgressNotifyBucket | null
  milestone_label: ProgressMilestoneLabel | null
  amount_input: string
  suggested_amount_input?: string
  remaining_cents?: string | null
  is_unpriced?: boolean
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
 * Picks the latest crafting bucket (including `finished`) that has uploaded visible media.
 */
export function inferDefaultFocusStage(
  mediaCounts: Partial<Record<OrderProgressFocusStage, number>>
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

export function isOrderCollectionLocked(
  canCollect: boolean,
  grandTotalCents: string | null | undefined
): boolean {
  return !canCollect || grandTotalCents === null || grandTotalCents === undefined
}

export function isOrderEligibleForQuickProgressLink(
  order: Pick<
    UnifiedOrder,
    'fulfillment_mode' | 'status' | 'current_stage' | 'is_test' | 'customer_no'
  >
): boolean {
  if (order.fulfillment_mode !== 'bespoke') return false
  if (order.is_test) return false
  if (!order.customer_no || !order.customer_no.trim()) return false
  const st = (order.status || '').trim().toLowerCase()
  if (st === 'cancelled' || st === 'canceled' || st === 'delivered' || st === 'completed') {
    return false
  }
  if (order.current_stage === 'delivered') return false
  return true
}

export interface QuickOrderProgressPreset {
  draft: ProgressLinkOrderDraft
  activeBucket: OrderProgressNotifyBucket | null
  visibleMediaCount: number
  suggestedAmountCents: string
  remainingCents: string | null
}

function mapStageToFallbackBucket(
  stage: StudioStage | null | undefined
): OrderProgressNotifyBucket | null {
  switch (stage) {
    case 'sketch':
      return 'sketch'
    case 'cad':
      return 'cad'
    case 'production':
      return 'wax'
    case 'ready':
    case 'shipping':
      return 'finished'
    default:
      return null
  }
}

/**
 * Computes the in-place quick-create preset for a bespoke order detail drawer
 * using Caliber B thresholds (matching backend `progress-queue-read.ts`).
 */
export function computeQuickProgressPresetFromOrder(
  order: Pick<
    UnifiedOrder,
    | 'id'
    | 'order_no'
    | 'currency_code'
    | 'minor_digits'
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'adjustment_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'current_stage'
  > & {
    stage_media?: readonly Pick<UnifiedOrderStageMedia, 'gallery_kind' | 'is_visible'>[]
    stage_media_groups?: readonly OrderStageMediaGroup[]
    latest_progress_status?: LatestProgressStatus | null
  },
  canCollect: boolean
): QuickOrderProgressPreset {
  const counts: Record<OrderProgressFocusStage, number> = {
    sketch: 0,
    cad: 0,
    wax: 0,
    casting: 0,
    finished: 0,
  }
  let visibleMediaCount = 0

  if (Array.isArray(order.stage_media) && order.stage_media.length > 0) {
    for (const m of order.stage_media) {
      if (!m.is_visible) continue
      if (m.gallery_kind in counts) {
        counts[m.gallery_kind as OrderProgressFocusStage] += 1
        visibleMediaCount += 1
      }
    }
  } else if (Array.isArray(order.stage_media_groups)) {
    for (const group of order.stage_media_groups) {
      if (!(group.stage_bucket in counts)) continue
      const bucket = group.stage_bucket as OrderProgressFocusStage
      for (const version of group.versions) {
        for (const item of version.items) {
          if (item.is_visible) {
            counts[bucket] += 1
            visibleMediaCount += 1
          }
        }
      }
    }
  }

  const activeBucket: OrderProgressNotifyBucket | null =
    inferDefaultFocusStage(counts) ??
    order.latest_progress_status?.notify_bucket ??
    mapStageToFallbackBucket(order.current_stage)

  const isUnpriced = order.grand_total_cents === null
  let remainingBig: bigint | null = null
  if (!isUnpriced && order.grand_total_cents !== null) {
    try {
      const grand = BigInt(order.grand_total_cents)
      const paid = BigInt(order.total_paid_cents || '0')
      remainingBig = grand > paid ? grand - paid : 0n
    } catch {
      remainingBig = null
    }
  }
  const remainingCents = remainingBig !== null ? remainingBig.toString() : null

  let suggestedBig = 0n
  if (
    canCollect &&
    remainingBig !== null &&
    order.currency_code === 'usd' &&
    order.minor_digits === 2 &&
    activeBucket !== null &&
    activeBucket !== 'wax' &&
    activeBucket !== 'casting'
  ) {
    // Always use Policy B for suggested amounts (same as queue backend)
    const plan = computeUnifiedOrderStageThresholds({
      product_total_cents: order.product_total_cents,
      shipping_fee_cents: order.shipping_fee_cents,
      adjustment_cents: order.adjustment_cents,
      grand_total_cents: order.grand_total_cents,
      total_paid_cents: order.total_paid_cents,
      threshold_policy_code: null,
      threshold_policy_snapshot_json: null,
    })
    const targetRaw =
      activeBucket === 'finished'
        ? order.grand_total_cents
        : plan?.stages[activeBucket === 'sketch' ? 1 : 2]?.threshold_cents ?? null
    if (targetRaw !== null) {
      try {
        const due = BigInt(targetRaw) - BigInt(order.total_paid_cents || '0')
        suggestedBig = due < 0n ? 0n : due > remainingBig ? remainingBig : due
      } catch {
        suggestedBig = 0n
      }
    }
  }

  const suggestedAmountCents = suggestedBig.toString()
  const suggestedInput = isOrderCollectionLocked(canCollect, order.grand_total_cents)
    ? '0'
    : centsStringToUsdInput(suggestedAmountCents)

  return {
    activeBucket,
    visibleMediaCount,
    suggestedAmountCents,
    remainingCents,
    draft: {
      order_id: order.id,
      order_no: order.order_no,
      notify_bucket: activeBucket,
      milestone_label: resolveDefaultMilestoneLabel(activeBucket),
      amount_input: suggestedInput,
      suggested_amount_input: suggestedInput,
      remaining_cents: remainingCents,
      is_unpriced: isUnpriced,
    },
  }
}

export function createDraftFromQueueItem(
  item: Pick<
    AdminOrderProgressQueueItem,
    | 'order_id'
    | 'order_no'
    | 'notify_bucket'
    | 'grand_total_cents'
    | 'remaining_cents'
    | 'suggested_amount_cents'
  >,
  canCollect: boolean
): ProgressLinkOrderDraft {
  const isUnpriced = item.grand_total_cents === null
  const locked = isOrderCollectionLocked(canCollect, item.grand_total_cents)
  const suggested = locked ? '0' : centsStringToUsdInput(item.suggested_amount_cents)
  return {
    order_id: item.order_id,
    order_no: item.order_no,
    notify_bucket: item.notify_bucket,
    milestone_label: resolveDefaultMilestoneLabel(item.notify_bucket),
    amount_input: suggested,
    suggested_amount_input: suggested,
    remaining_cents: item.remaining_cents ?? null,
    is_unpriced: isUnpriced,
  }
}

export function createInitialOrderDraft(
  order: Pick<
    AdminProgressOrderDetail,
    | 'order_id'
    | 'order_no'
    | 'media_counts'
    | 'grand_total_cents'
    | 'remaining_cents'
    | 'suggested_payment_cents'
  >,
  canCollect: boolean
): ProgressLinkOrderDraft {
  const inferredBucket = inferDefaultFocusStage(order.media_counts)
  const isUnpriced = order.grand_total_cents === null
  const locked = isOrderCollectionLocked(canCollect, order.grand_total_cents)
  const suggested = locked ? '0' : centsStringToUsdInput(order.suggested_payment_cents)
  return {
    order_id: order.order_id,
    order_no: order.order_no,
    notify_bucket: inferredBucket,
    milestone_label: resolveDefaultMilestoneLabel(inferredBucket),
    amount_input: suggested,
    suggested_amount_input: suggested,
    remaining_cents: order.remaining_cents ?? null,
    is_unpriced: isUnpriced,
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

/**
 * Checks if a search query matches an exact order number or order ID across
 * customer search results, returning the matched customer_no and order_id so
 * the manual launch flow can auto-select that order.
 */
export function findExactMatchedOrderFromSearch(
  query: string,
  customers: readonly AdminOrderProgressSearchResponse['customers'][number][]
): { customer_no: string; order_id: string } | null {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return null

  for (const cust of customers) {
    for (const order of cust.orders) {
      const orderNo = (order.order_no || '').trim().toLowerCase()
      const legacyNo = (order.legacy_order_no || '').trim().toLowerCase()
      const orderId = (order.order_id || '').trim().toLowerCase()
      if (orderNo === normalized || legacyNo === normalized || orderId === normalized) {
        return { customer_no: cust.customer_no, order_id: order.order_id }
      }
    }
  }
  return null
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
    if (!canCollect || draft.is_unpriced) {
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
  canCollect: boolean
  ttlDays?: number
  createShortLink?: boolean
}): BuildProgressLinkPayloadResult {
  const {
    drafts,
    canCollect,
    ttlDays = PROGRESS_LINK_DEFAULT_TTL_DAYS,
    createShortLink = true,
  } = params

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

  if (
    !Number.isSafeInteger(ttlDays) ||
    ttlDays < PROGRESS_LINK_MIN_TTL_DAYS ||
    ttlDays > PROGRESS_LINK_MAX_TTL_DAYS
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

    const lockedZero = !canCollect || draft.is_unpriced === true
    const rawCents = parseProgressAmountCents(draft.amount_input)

    if (!lockedZero && rawCents === null) {
      return {
        ok: false,
        errorZh: `订单 ${draft.order_no || draft.order_id} 的金额格式无效`,
        errorEn: `Invalid USD amount for order ${draft.order_no || draft.order_id}.`,
      }
    }

    const cents = lockedZero ? 0 : (rawCents ?? 0)

    if (canCollect && !draft.is_unpriced && checkDraftExceedsRemaining(cents, draft.remaining_cents)) {
      return {
        ok: false,
        errorZh: `订单 ${draft.order_no || draft.order_id} 的本次收款金额超过了剩余待付金额`,
        errorEn: `Amount for order ${draft.order_no || draft.order_id} exceeds the remaining balance.`,
      }
    }

    if (cents > 0) {
      const resolvedLabel =
        draft.milestone_label ?? resolveDefaultMilestoneLabel(draft.notify_bucket)
      if (!(progressMilestoneLabels as readonly string[]).includes(resolvedLabel)) {
        return {
          ok: false,
          errorZh: '请选择有效的款项说明',
          errorEn: 'Select a valid milestone label.',
        }
      }
      totalAmountCents += cents
      // Omit focus_stage so backend automatically highlights the latest visible stage media.
      items.push({
        order_id: draft.order_id,
        amount_cents: cents,
        milestone_label: resolvedLabel,
      })
    } else {
      // For $0 confirmation, omit milestone_label and focus_stage.
      items.push({
        order_id: draft.order_id,
        amount_cents: 0,
      })
    }
  }

  return {
    ok: true,
    totalAmountCents,
    payload: {
      items,
      ttl_days: ttlDays,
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
 * Generates a concise, polite, platform-neutral English customer message for copy-paste.
 * Contains zero PII, zero technical jargon, and never assumes a specific channel (SMS/email/chat).
 */
export function buildCustomerProgressMessage(params: {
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
      ? `Please view your studio previews and confirm or complete payment (${formatMoney(params.totalAmountCents, 'usd')}) here: ${cleanUrl}`
      : `Please view your studio previews and confirm your design here: ${cleanUrl}`

  return `Hi from 365D4U! ${orderIntro} ${actionLine}`
}

export type IssuedProgressLinkRow = AdminOrderProgressListResponse['links'][number]

/**
 * Builds a follow-up English message for an active issued link using ONLY unsettled
 * items (`pending` or `confirmed_unpaid`), preventing item-count / amount mismatch
 * after partial payments or confirmations.
 * Returns `null` if the link has no shareable URL or all items are already settled.
 */
export function buildIssuedLinkFollowUpMessage(
  link: Pick<IssuedProgressLinkRow, 'status' | 'short_url' | 'items'>
): string | null {
  if (link.status !== 'active') return null
  const shareUrl = typeof link.short_url === 'string' ? link.short_url.trim() : ''
  if (!shareUrl) return null

  const unsettledItems = link.items.filter(
    (item) => item.status === 'pending' || item.status === 'confirmed_unpaid'
  )
  if (unsettledItems.length === 0) return null

  const unsettledAmountCents = unsettledItems.reduce(
    (sum, item) => sum + (item.amount_cents ?? item.next_amount_cents),
    0
  )
  const unsettledOrderNumbers = unsettledItems
    .map((item) => item.order_no)
    .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)

  return buildCustomerProgressMessage({
    url: shareUrl,
    itemCount: unsettledItems.length,
    totalAmountCents: unsettledAmountCents,
    orderNumbers: unsettledOrderNumbers,
  })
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
