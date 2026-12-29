import {
  MAX_STAGE_MEDIA_PER_VERSION,
  ORDER_STAGE_MEDIA_BUCKETS,
  computeUnifiedOrderStageThresholds,
  orderMediaBuckets,
  evaluateOrderStageMediaAccess,
  evaluateUnifiedOrderStagePaymentGate,
  isDeliveryUnifiedOrderStage,
  manualRefundChannels,
  mapStudioStageToThresholdStageNo,
  orderStageMediaExtensions,
  orderStageMediaKey,
  orderStageMediaMaxBytes,
  orderStageMediaOrigin,
  orderStageMediaPrefix,
  remainingStageMediaSlots,
  studioStages,
  unifiedFulfillmentModes,
  unifiedOrderOrigins,
  unifiedOrderStatuses,
  type AdminOrderProductSearchResponse,
  type AdminUnifiedOrderCreateRequest,
  type AdminUnifiedOrderDetailResponse,
  type AdminUnifiedOrderListResponse,
  type AdminUnifiedOrderMilestonesRequest,
  type AdminUnifiedOrderPricingRequest,
  type AdminUnifiedOrderQuery,
  type AdminUnifiedOrderResponse,
  type ManualRefundRequest,
  type ManualRefundResponse,
  type OrderLineItem,
  type OrderPaymentLink,
  type OrderProduct,
  type OrderStageMediaAccess,
  type OrderStageMediaBucket,
  type OrderStageMediaCommitRequest,
  type OrderStageMediaGroup,
  type OrderStageMediaPresignRequest,
  type OrderStageMediaPresignResponse,
  type OrderStageMediaResponse,
  type OrderStageMediaVersion,
  type OrderStageMediaVersionRequest,
  type OrderStageMediaVersionResponse,
  type OrderStageMediaVersionVisibilityRequest,
  type OrderStageMediaVersionVisibilityResponse,
  type OrderStageMediaVisibilityRequest,
  type PaymentLinkClaimRequest,
  type PaymentLinkClaimResponse,
  type StudioStage,
  type UnifiedFulfillmentMode,
  type UnifiedOrder,
  type UnifiedOrderOrigin,
  type UnifiedOrderStageMedia,
  type UnifiedOrderStagePaymentGate,
  type UnifiedOrderStageThresholdPlan,
  type UnifiedOrderSummary,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from './api-client'
import type { AdminLocale } from './i18n'
import { resolveNavPermissions, type StaffGrantOrSession } from './permissions'

export {
  MAX_STAGE_MEDIA_PER_VERSION,
  ORDER_STAGE_MEDIA_BUCKETS,
  computeUnifiedOrderStageThresholds,
  orderMediaBuckets,
  evaluateOrderStageMediaAccess,
  evaluateUnifiedOrderStagePaymentGate,
  isDeliveryUnifiedOrderStage,
  manualRefundChannels,
  mapStudioStageToThresholdStageNo,
  orderStageMediaExtensions,
  orderStageMediaKey,
  orderStageMediaMaxBytes,
  orderStageMediaOrigin,
  orderStageMediaPrefix,
  remainingStageMediaSlots,
  studioStages,
  unifiedFulfillmentModes,
  unifiedOrderOrigins,
  unifiedOrderStatuses,
}

export type {
  AdminOrderProductSearchResponse,
  AdminUnifiedOrderCreateRequest,
  AdminUnifiedOrderDetailResponse,
  AdminUnifiedOrderListResponse,
  AdminUnifiedOrderMilestonesRequest,
  AdminUnifiedOrderPricingRequest,
  AdminUnifiedOrderQuery,
  AdminUnifiedOrderResponse,
  ManualRefundRequest,
  ManualRefundResponse,
  OrderLineItem,
  OrderPaymentLink,
  OrderProduct,
  OrderStageMediaAccess,
  OrderStageMediaBucket,
  OrderStageMediaCommitRequest,
  OrderStageMediaGroup,
  OrderStageMediaPresignRequest,
  OrderStageMediaPresignResponse,
  OrderStageMediaResponse,
  OrderStageMediaVersion,
  OrderStageMediaVersionRequest,
  OrderStageMediaVersionResponse,
  OrderStageMediaVisibilityRequest,
  PaymentLinkClaimRequest,
  PaymentLinkClaimResponse,
  StudioStage,
  UnifiedFulfillmentMode,
  UnifiedOrder,
  UnifiedOrderOrigin,
  UnifiedOrderStageMedia,
  UnifiedOrderStagePaymentGate,
  UnifiedOrderStageThresholdPlan,
  UnifiedOrderSummary,
}

export type ManualRefundChannel = (typeof manualRefundChannels)[number]
export type AdminOrderProductOption = AdminOrderProductSearchResponse['products'][number]

export type UnifiedOrderStatus = (typeof unifiedOrderStatuses)[number]

export const standardShippingStages = ['shipping', 'delivered'] as const
export type StandardShippingStage = (typeof standardShippingStages)[number]

export const standardOrderStatuses = [
  'draft',
  'active',
  'shipping',
  'shipped',
  'delivered',
  'completed',
  'cancelled',
] as const satisfies readonly UnifiedOrderStatus[]

export function isStandardOrder(
  order: Pick<UnifiedOrderSummary, 'fulfillment_mode'> | null | undefined
): boolean {
  return order?.fulfillment_mode === 'standard'
}

export function isBespokeOrder(
  order: Pick<UnifiedOrderSummary, 'fulfillment_mode'> | null | undefined
): boolean {
  return order?.fulfillment_mode === 'bespoke'
}

export function shouldShowPaymentProgressBar(mode: UnifiedFulfillmentMode): boolean {
  return mode === 'bespoke'
}

export function shouldShowStageMediaSection(mode: UnifiedFulfillmentMode): boolean {
  return orderMediaBuckets(mode).length > 0
}

export function getVisibleMilestonesForOrder(
  mode: UnifiedFulfillmentMode
): readonly StudioStage[] {
  return mode === 'standard' ? standardShippingStages : studioStages
}

export function getEditableStatusesForOrder(
  mode: UnifiedFulfillmentMode
): readonly UnifiedOrderStatus[] {
  return mode === 'standard' ? standardOrderStatuses : unifiedOrderStatuses
}

export interface LocalizedErrorMessage {
  zh: string
  en: string
}

export const MAX_PG_BIGINT_CENTS = 9223372036854775807n
const SIGNED_DECIMAL_RE = /^-?\d{1,19}$/
const UNSIGNED_DECIMAL_RE = /^\d{1,19}$/
const CUSTOMER_NO_RE = /^CUS\d+$/i
const HTTPS_URL_RE = /^https:\/\//i

export const UNIFIED_ORDER_ERROR_MESSAGES: Record<string, LocalizedErrorMessage> = {
  ORDER_VERSION_CONFLICT: {
    zh: '订单已被他人更新，当前页面数据已过期，请刷新最新订单后重新提交。',
    en: 'This order was updated elsewhere (version conflict). Refresh the latest order and retry.',
  },
  FULL_PAYMENT_REQUIRED: {
    zh: '订单尚未结清全款（含产品总价与运费），无法推进发货、签收、完结或登记运单，请先确认收款结清。',
    en: 'Full settlement (product total plus shipping) is required before shipping, delivery, completion, or tracking updates.',
  },
  STAGE_THRESHOLD_CONFIRMATION_REQUIRED: {
    zh: '当前实付金额未达到目标阶段的参考收款阈值，请在确认弹窗中核对差额后显式确认再继续推进。',
    en: 'Paid amount is below this stage payment threshold. Review the shortfall and confirm explicitly to proceed.',
  },
  CUSTOMER_NOT_ACTIVE: {
    zh: '所选客户主档非活跃状态（不存在、待核或已合并），请选择活跃的 CUS 客户主档。',
    en: 'Selected customer profile is not active. Please choose an active CUS profile.',
  },
  CUSTOMER_NOT_FOUND: {
    zh: '未找到对应的客户主档，请核对 CUS 客户编号是否正确。',
    en: 'Customer profile not found. Please verify the CUS customer number.',
  },
  ORDER_NOT_FOUND: {
    zh: '未找到对应的订单，可能已不存在或编号有误。',
    en: 'Order not found.',
  },
  ORDER_ACCESS_DENIED: {
    zh: '当前账号无权访问订单模块，请联系超级管理员开通「订单」或「定制订单」权限。',
    en: 'You do not have permission to access Orders.',
  },
  INVALID_ORDER_REQUEST: {
    zh: '提交的订单数据格式有误，请检查客户编号、金额、阶段时间与物流链接（需以 https:// 开头）后重试。',
    en: 'Invalid order payload. Check customer number, amounts, timestamps, and HTTPS tracking URL.',
  },
  ORDER_MASTER_UNAVAILABLE: {
    zh: '订单服务暂时不可用，请稍后重试。',
    en: 'Order service is temporarily unavailable. Please try again later.',
  },
  CLAIM_UNAVAILABLE: {
    zh: '当前账单或所选订单不满足关联条件（请确认同一客户、订单状态有效且认领金额未超过订单未付余额与可认领余额）。',
    en: 'This bill or selected order cannot be claimed (verify same customer, active status, and remaining balances).',
  },
  CLAIMS_DISABLED: {
    zh: '当前环境未开启账单认领功能，请联系管理员。',
    en: 'Payment link claims are not enabled in this environment.',
  },
  IDEMPOTENCY_CONFLICT: {
    zh: '本次请求编号已被用于其他参数，请刷新页面后重新提交。',
    en: 'This request key was already used with different parameters. Refresh and try again.',
  },
  ALLOCATION_CONFLICT: {
    zh: '该笔收款分摊已被他人更新，请刷新账单与订单后重试。',
    en: 'Payment allocation changed elsewhere. Refresh bill and orders and retry.',
  },
  PAYMENT_REVIEW_REQUIRED: {
    zh: '该笔收款需要人工复核，暂不可自动分摊。',
    en: 'This payment requires manual review before claiming.',
  },
  PRODUCT_REQUIRED: {
    zh: '标品订单必须选择已上架商品，请先搜索并选定商品。',
    en: 'Standard orders require a published product. Please select a product first.',
  },
  INVALID_PRODUCT: {
    zh: '所选商品或规格不可用（可能已下架或删除），请重新选择已上架商品。',
    en: 'Selected product or variant is unavailable. Please choose a published product.',
  },
  GENERIC_CUSTOM_PRODUCT_REQUIRED: {
    zh: '通用定制商品尚未初始化，请联系管理员处理后再试。',
    en: 'Generic custom product is not initialized. Please contact an administrator.',
  },
  REFUND_EXCEEDS_NET_PAID: {
    zh: '登记退款金额超过该订单当前净实付余额，请刷新订单核对后重试。',
    en: 'Refund amount exceeds the order current net paid balance. Refresh and check the balance.',
  },
  REFUND_EXCEEDS_SOURCE: {
    zh: '登记退款金额超过所选入账流水的剩余可退余额，请核对或改选自动分摊。',
    en: 'Refund amount exceeds the remaining refundable balance of the selected payment.',
  },
  REFUND_BALANCE_CONFLICT: {
    zh: '订单收款或退款余额已被他人更新，请刷新最新订单后再登记退款。',
    en: 'Order payment balance changed elsewhere. Refresh the order and retry.',
  },
  STAGE_NOT_REACHED: {
    zh: '当前阶段尚未解锁，无法添加素材或新建版本。',
    en: 'This stage is not unlocked yet.',
  },
  PREVIOUS_PRODUCTION_STEP_REQUIRED: {
    zh: '请先添加上一步生产环节的可见素材后再继续。',
    en: 'Please add visible media for the previous production step first.',
  },
  CURRENT_VERSION_EMPTY: {
    zh: '当前最新版本还没有可见素材，请先添加素材后再新建版本。',
    en: 'Add visible media to the latest version before creating a new version.',
  },
  STAGE_VERSION_NOT_FOUND: {
    zh: '目标版本不存在或已变动，请刷新订单详情后重试。',
    en: 'Target version was not found. Refresh the order and try again.',
  },
  STAGE_MEDIA_NOT_FOUND: {
    zh: '未找到对应素材记录，请刷新订单后重试。',
    en: 'Media item not found. Refresh and try again.',
  },
  UPLOAD_NOT_FOUND: {
    zh: '文件尚未上传完成，请重新上传。',
    en: 'Uploaded file was not found. Please upload again.',
  },
  INVALID_UPLOADED_MEDIA: {
    zh: '上传文件校验未通过，请重新选择图片或视频上传。',
    en: 'Uploaded file could not be verified. Please try again.',
  },
  UPLOAD_VERIFICATION_FAILED: {
    zh: '文件核验暂时不可用，请稍后重试。',
    en: 'File verification is temporarily unavailable. Please retry.',
  },
  MEDIA_ALREADY_REGISTERED: {
    zh: '该素材已保存，无需重复提交。',
    en: 'This media file has already been saved.',
  },
  VERSION_MEDIA_LIMIT_REACHED: {
    zh: '当前版本已达素材上限，可点击「新建版本」继续添加。',
    en: 'This version has reached the media limit. Create a new version to add more.',
  },
  INVALID_STAGE_MEDIA_REQUEST: {
    zh: '提交的素材信息无效，请检查文件格式与大小后重试。',
    en: 'Invalid media request. Check file type and size.',
  },
  IAM_LOGIN_REQUIRED: {
    zh: '登录会话已失效，请重新登录后重试。',
    en: 'Staff session expired. Please sign in again.',
  },
  PROGRESS_PAYMENT_DISABLED: {
    zh: '当前已关闭推进链接收款，仅支持发送纯进度确认通知，请刷新后重试。',
    en: 'Progress link payment collection is currently turned off. Only progress confirmation notices can be sent.',
  },
  TRANSITION_MANAGED_BY_FLOW: {
    zh: '当前暂不支持在此新建或修改定制订单，请前往原订单管理系统处理；查看与阶段素材管理不受影响。',
    en: 'Custom order edits and creation are currently managed in the external order system. Viewing and stage media management remain available here.',
  },
  UNAUTHORIZED: {
    zh: '登录会话已失效，请重新登录后重试。',
    en: 'Staff session expired. Please sign in again.',
  },
  NETWORK_ERROR: {
    zh: '网络连接异常，请检查网络后重试。',
    en: 'Network error. Please check your connection and try again.',
  },
}

export function getUnifiedOrderErrorMessage(
  code: string | undefined,
  locale: AdminLocale = 'zh-CN',
  fallback?: string
): string {
  if (code) {
    const mapped = UNIFIED_ORDER_ERROR_MESSAGES[code]
    if (mapped) {
      return locale === 'en' ? mapped.en : mapped.zh
    }
  }
  if (fallback && fallback.trim()) return fallback.trim()
  return locale === 'en' ? 'Operation failed. Please try again.' : '操作失败，请稍后重试。'
}

export function formatUnifiedOrderError(
  err: unknown,
  locale: AdminLocale = 'zh-CN',
  fallback?: string
): string {
  if (err instanceof AdminApiError) {
    const limit = err.data?.max_items_per_version
    if (err.code === 'VERSION_MEDIA_LIMIT_REACHED' && typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0) {
      return locale === 'en'
        ? `This version has reached the ${limit}-item limit. Create a new version to add more.`
        : `当前版本已达 ${limit} 个素材上限，可点击「新建版本」继续添加。`
    }
    if (err.code && UNIFIED_ORDER_ERROR_MESSAGES[err.code]) {
      return getUnifiedOrderErrorMessage(err.code, locale)
    }
    if (err.message) return err.message
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return getUnifiedOrderErrorMessage(undefined, locale, fallback)
}

export function isUnifiedOrderVersionConflict(err: unknown): boolean {
  return err instanceof AdminApiError && err.code === 'ORDER_VERSION_CONFLICT'
}

export function isFullPaymentRequiredError(err: unknown): boolean {
  return err instanceof AdminApiError && err.code === 'FULL_PAYMENT_REQUIRED'
}

export function canAccessUnifiedOrders(input: StaffGrantOrSession): boolean {
  if (!input) return false
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return false
    return resolveNavPermissions(input.grant).canAccessUnifiedOrders
  }
  return resolveNavPermissions(input).canAccessUnifiedOrders
}

export function canClaimPaymentLinks(input: StaffGrantOrSession): boolean {
  if (!input) return false
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return false
    return resolveNavPermissions(input.grant).canClaimPaymentLinks
  }
  return resolveNavPermissions(input).canClaimPaymentLinks
}

export function canRecordManualRefund(input: StaffGrantOrSession): boolean {
  if (!input) return false
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return false
    return resolveNavPermissions(input.grant).canRecordManualRefund
  }
  return resolveNavPermissions(input).canRecordManualRefund
}

/**
 * Safely parses a decimal integer string, safe integer number, or bigint into a BigInt.
 * Rejects floating-point numbers, unsafe integers, and strings outside signed 64-bit bounds.
 */
export function parseCentsBigInt(
  value: string | number | bigint | null | undefined
): bigint | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') {
    if (value > MAX_PG_BIGINT_CENTS || value < -MAX_PG_BIGINT_CENTS - 1n) return null
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null
    return BigInt(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!SIGNED_DECIMAL_RE.test(trimmed)) return null
    const parsed = BigInt(trimmed)
    if (parsed > MAX_PG_BIGINT_CENTS || parsed < -MAX_PG_BIGINT_CENTS - 1n) return null
    return parsed
  }
  return null
}

/**
 * Formats a BIGINT-safe minor-unit integer string/bigint/number into a currency string
 * without losing precision through floating-point arithmetic.
 */
export function formatBigIntUsd(
  cents: string | number | bigint | null | undefined,
  options?: {
    currencyCode?: string | null
    minorDigits?: number | null
    unpricedLabel?: string
    compactWhole?: boolean
  }
): string {
  const unpricedLabel = options?.unpricedLabel ?? '—'
  const parsed = parseCentsBigInt(cents)
  if (parsed === null) return unpricedLabel

  const digits =
    typeof options?.minorDigits === 'number' &&
    Number.isInteger(options.minorDigits) &&
    options.minorDigits >= 0 &&
    options.minorDigits <= 6
      ? options.minorDigits
      : 2

  const code = (options?.currencyCode || 'usd').trim().toLowerCase()
  const prefix = code === 'usd' ? '$' : `${code.toUpperCase()} `
  const negative = parsed < 0n
  const abs = negative ? -parsed : parsed

  if (digits === 0) {
    const grouped = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `${negative ? '-' : ''}${prefix}${grouped}`
  }

  const scale = 10n ** BigInt(digits)
  const whole = abs / scale
  const frac = abs % scale
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (options?.compactWhole && frac === 0n) {
    return `${negative ? '-' : ''}${prefix}${grouped}`
  }
  const fracStr = frac.toString().padStart(digits, '0')
  return `${negative ? '-' : ''}${prefix}${grouped}.${fracStr}`
}

/**
 * Converts a cents string/bigint/number into an exact decimal USD string for form inputs
 * (e.g. "10500" -> "105.00", null -> "").
 */
export function centsToUsdInputString(
  cents: string | number | bigint | null | undefined
): string {
  const parsed = parseCentsBigInt(cents)
  if (parsed === null) return ''
  const negative = parsed < 0n
  const abs = negative ? -parsed : parsed
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`
}

export type ParseUsdInputResult =
  | { ok: true; cents: string | null }
  | { ok: false; message: string }

/**
 * Strictly parses a user-entered USD dollar string into a non-negative decimal integer
 * cents string using pure BigInt string arithmetic (zero floating-point rounding).
 */
export function parseUsdInputToCentsString(
  raw: string,
  options?: { allowEmpty?: boolean; allowZero?: boolean; locale?: AdminLocale }
): ParseUsdInputResult {
  const locale = options?.locale ?? 'zh-CN'
  const allowEmpty = options?.allowEmpty ?? false
  const allowZero = options?.allowZero ?? true
  const cleaned = raw.trim().replace(/^\$\s*/, '').trim()

  if (!cleaned) {
    if (allowEmpty) return { ok: true, cents: null }
    return {
      ok: false,
      message: locale === 'en' ? 'Please enter an amount in USD.' : '请输入美元金额。',
    }
  }

  if (cleaned.startsWith('-')) {
    return {
      ok: false,
      message: locale === 'en' ? 'Amount cannot be negative.' : '金额不能为负数。',
    }
  }

  const ungrouped = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const grouped = ungrouped
    ? null
    : /^([1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const match = ungrouped ?? grouped
  if (!match) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? 'Enter a valid USD amount with at most 2 decimal places (e.g. 1280.00).'
          : '请输入有效的美元金额，最多保留两位小数（例如 1280.00）。',
    }
  }

  const wholeDigits = match[1].replace(/,/g, '')
  const fracDigits = (match[2] ?? '').padEnd(2, '0')
  const combinedStr = `${wholeDigits}${fracDigits}`.replace(/^0+(?=\d)/, '')
  if (!UNSIGNED_DECIMAL_RE.test(combinedStr)) {
    return {
      ok: false,
      message: locale === 'en' ? 'Amount exceeds maximum supported value.' : '金额超出支持上限。',
    }
  }
  const centsBig = BigInt(combinedStr)
  if (centsBig > MAX_PG_BIGINT_CENTS) {
    return {
      ok: false,
      message: locale === 'en' ? 'Amount exceeds maximum supported value.' : '金额超出支持上限。',
    }
  }
  if (!allowZero && centsBig === 0n) {
    return {
      ok: false,
      message: locale === 'en' ? 'Amount must be greater than $0.00.' : '金额必须大于 $0.00。',
    }
  }
  return { ok: true, cents: centsBig.toString() }
}

export function previewGrandTotalUsd(
  productTotalUsd: string,
  shippingFeeUsd: string,
  locale: AdminLocale = 'zh-CN'
): string | null {
  const productParsed = parseUsdInputToCentsString(productTotalUsd, {
    allowEmpty: true,
    allowZero: true,
    locale,
  })
  const shippingParsed = parseUsdInputToCentsString(shippingFeeUsd.trim() || '0', {
    allowEmpty: false,
    allowZero: true,
    locale,
  })
  if (
    !productParsed.ok ||
    productParsed.cents === null ||
    !shippingParsed.ok ||
    shippingParsed.cents === null
  ) {
    return null
  }
  const grand = BigInt(productParsed.cents) + BigInt(shippingParsed.cents)
  return formatBigIntUsd(grand, { currencyCode: 'usd', minorDigits: 2 })
}

/**
 * Matches backend `calculateProductPaidRatioBps` using exact BigInt half-up rounding
 * against `product_total_cents` only (never includes shipping in denominator).
 */
export function calculatePaidRatioBps(
  totalPaidCents: string | number | bigint,
  productTotalCents: string | number | bigint | null
): number | null {
  if (productTotalCents === null) return null
  const product = parseCentsBigInt(productTotalCents)
  const paid = parseCentsBigInt(totalPaidCents)
  if (product === null || paid === null || product <= 0n || paid < 0n) return null
  const ratio = (paid * 20000n + product) / (2n * product)
  if (ratio > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(ratio)
}

export function formatPaidRatioPercent(
  paidRatioBps: number | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  if (paidRatioBps === null || paidRatioBps === undefined || !Number.isFinite(paidRatioBps)) {
    return locale === 'en' ? 'Unpriced' : '未定价'
  }
  const pct = paidRatioBps / 100
  if (Number.isInteger(pct)) return `${pct}%`
  if (Math.abs(pct * 10 - Math.round(pct * 10)) < 1e-6) {
    return `${pct.toFixed(1)}%`
  }
  return `${pct.toFixed(2)}%`
}

export interface OrderPaymentProgressSummary {
  productTotalCents: bigint | null
  shippingFeeCents: bigint
  adjustmentCents: bigint
  grandTotalCents: bigint | null
  totalPaidCents: bigint
  paidRatioBps: number | null
  paidPercentLabel: string
  barWidthPercent: number
  remainingGrandCents: bigint | null
  isProductPaidFull: boolean
  isFullSettlementMet: boolean
  isProductPaidButShippingDue: boolean
  isOverpaid: boolean
  overpaidCents: bigint
  shippingShortfallCents: bigint
}

export type BespokeThresholdStageNo = 1 | 2 | 3 | 4

export interface BespokeStageReferenceItem {
  stageNo: BespokeThresholdStageNo
  key: 'sketch' | 'cad' | 'production' | 'shipping'
  labelZh: string
  labelEn: string
  thresholdCents: bigint
  /** Percentage relative to product_total_cents (stages 1–3) or null for stage 4 when shipping > 0. */
  productRatioBps: number | null
  ratioLabel: string
  /** 0..100 position along the progress bar (scaled against grand_total_cents). */
  barPositionPercent: number
  isMet: boolean
  shortfallCents: bigint
}

export interface BespokeStageReferenceTick {
  key: string
  barPositionPercent: number
  stages: BespokeStageReferenceItem[]
}

export interface BespokeStageReferencesSummary {
  policyMode: 'deposit_plus_ratio' | 'cumulative_ratio'
  productTotalCents: bigint
  shippingFeeCents: bigint
  grandTotalCents: bigint
  totalPaidCents: bigint
  /** 0..100 visual bar fill scaled against grandTotalCents so ticks and fill share one axis. */
  barFillPercent: number
  headlineLabel: string
  stages: readonly [
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
  ]
  /** Deduplicated vertical tick markers for non-shipping stages strictly inside (0, 100). */
  ticks: BespokeStageReferenceTick[]
}

function computeBarPercentBigInt(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator <= 0n) return 0
  if (numerator >= denominator) return 100
  const bps = (numerator * 10_000n + denominator / 2n) / denominator
  const pct = Number(bps) / 100
  return Math.max(0, Math.min(100, pct))
}

function formatCompactRatioPercent(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '100%'
  const pct = bps / 100
  if (Number.isInteger(pct)) return `${pct}%`
  return `${pct.toFixed(1)}%`
}

/**
 * Formats the primary bespoke payment progress headline:
 * - Unpriced / <= 0 product total: "待登记产品总价"
 * - Exact full settlement (paid === grandTotal): "已结清（100% 含运费）" or "已结清（100%）"
 * - True overpayment (paid > grandTotal): "已结清（超付 $X）"
 * - Partial payment: exact product-total percentage (e.g. "35%")
 */
export function formatBespokeProgressHeadline(
  progress: OrderPaymentProgressSummary,
  options?: { currencyCode?: string | null; minorDigits?: number | null; locale?: AdminLocale }
): string {
  const locale = options?.locale ?? 'zh-CN'
  if (progress.productTotalCents === null || progress.productTotalCents <= 0n) {
    return locale === 'en' ? 'Pending product total' : '待登记产品总价'
  }
  if (progress.grandTotalCents !== null) {
    if (progress.totalPaidCents === progress.grandTotalCents) {
      if (progress.shippingFeeCents > 0n) {
        return locale === 'en' ? 'Settled (100% incl. shipping)' : '已结清（100% 含运费）'
      }
      return locale === 'en' ? 'Settled (100%)' : '已结清（100%）'
    }
    if (progress.isOverpaid) {
      const overText = formatBigIntUsd(progress.overpaidCents, {
        currencyCode: options?.currencyCode ?? 'usd',
        minorDigits: options?.minorDigits ?? 2,
        compactWhole: true,
      })
      return locale === 'en' ? `Overpaid (+${overText})` : `已结清（超付 ${overText}）`
    }
  }
  return progress.paidPercentLabel
}

/**
 * Projects the shared `@d4u/contracts` single-source-of-truth 4-stage threshold plan
 * (`computeUnifiedOrderStageThresholds`) into Admin UI progress bar ticks and display labels.
 */
export function computeBespokeStageReferences(
  order: Pick<
    UnifiedOrderSummary,
    | 'currency_code'
    | 'minor_digits'
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'adjustment_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'paid_ratio_bps'
  > & {
    threshold_policy_code?: string | null
    threshold_policy_snapshot_json?: unknown
  },
  locale: AdminLocale = 'zh-CN'
): BespokeStageReferencesSummary | null {
  const plan = computeUnifiedOrderStageThresholds(order)
  if (!plan) return null

  const progress = computeOrderPaymentProgress(order, locale)
  const productTotal = parseCentsBigInt(plan.product_total_cents) ?? 0n
  const shippingFee = parseCentsBigInt(plan.shipping_fee_cents) ?? 0n
  const grandTotal = parseCentsBigInt(plan.grand_total_cents) ?? productTotal
  const totalPaid = parseCentsBigInt(plan.total_paid_cents) ?? 0n

  const stageLabels: Record<BespokeThresholdStageNo, { zh: string; en: string }> = {
    1: { zh: '平面设计', en: '2D Design' },
    2: { zh: '3D 设计', en: '3D Design' },
    3: { zh: '生产制作', en: 'Production' },
    4: { zh: '产品交付', en: 'Delivery' },
  }

  const mapped = plan.stages.map(entry => {
    const isFinal = entry.stage_no === 4
    const thresholdCents = parseCentsBigInt(entry.threshold_cents) ?? 0n
    const shortfallCents = parseCentsBigInt(entry.shortfall_cents) ?? 0n
    const productRatioBps = isFinal ? null : entry.threshold_ratio_bps
    const ratioLabel = isFinal
      ? shippingFee > 0n
        ? locale === 'en'
          ? '100% + Ship'
          : '100% 含运费'
        : '100%'
      : formatCompactRatioPercent(productRatioBps)
    const labels = stageLabels[entry.stage_no]
    return {
      stageNo: entry.stage_no,
      key: entry.stage,
      labelZh: labels.zh,
      labelEn: labels.en,
      thresholdCents,
      productRatioBps,
      ratioLabel,
      barPositionPercent: computeBarPercentBigInt(thresholdCents, grandTotal),
      isMet: entry.is_met,
      shortfallCents,
    } satisfies BespokeStageReferenceItem
  })

  const stages: readonly [
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
    BespokeStageReferenceItem,
  ] = [mapped[0], mapped[1], mapped[2], mapped[3]]

  // Deduplicate overlapping tick marks (e.g., when product_total <= $100 caps stages 1..3 identically)
  const ticks: BespokeStageReferenceTick[] = []
  for (const stage of stages.slice(0, 3)) {
    const clampedPos = Math.max(2, Math.min(98, stage.barPositionPercent))
    if (stage.barPositionPercent <= 0 || stage.barPositionPercent >= 100) {
      continue
    }
    const existing = ticks.find(t => Math.abs(t.barPositionPercent - clampedPos) < 1.5)
    if (existing) {
      existing.stages.push(stage)
    } else {
      ticks.push({
        key: stage.key,
        barPositionPercent: clampedPos,
        stages: [stage],
      })
    }
  }

  return {
    policyMode: plan.policy_mode,
    productTotalCents: productTotal,
    shippingFeeCents: shippingFee,
    grandTotalCents: grandTotal,
    totalPaidCents: totalPaid,
    barFillPercent: computeBarPercentBigInt(totalPaid, grandTotal),
    headlineLabel: formatBespokeProgressHeadline(progress, {
      currencyCode: order.currency_code,
      minorDigits: order.minor_digits,
      locale,
    }),
    stages,
    ticks,
  }
}

export type StageAdvancePopoverState =
  | 'met_intermediate'
  | 'under_threshold_intermediate'
  | 'blocked_delivery'
  | 'met_delivery'

export interface StageAdvancePopoverModel {
  state: StageAdvancePopoverState
  gate: UnifiedOrderStagePaymentGate
  targetStage: StudioStage
  targetStageLabel: string
  paidFormatted: string
  thresholdFormatted: string
  grandTotalFormatted: string
  shortfallFormatted: string
  paidRatioLabel: string
  thresholdRatioLabel: string
  canSubmit: boolean
  requiresUnderThresholdConfirm: boolean
  showLogisticsForm: boolean
  confirmButtonLabel: string
}

/**
 * Computes the anchored popover state and copy for advancing an order to `targetStage`,
 * delegating 100% of threshold and full-settlement evaluation to `@d4u/contracts`.
 */
export function buildStageAdvancePopoverModel(
  order: Pick<
    UnifiedOrder,
    | 'fulfillment_mode'
    | 'currency_code'
    | 'minor_digits'
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'adjustment_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'threshold_policy_code'
    | 'threshold_policy_snapshot_json'
  >,
  targetStage: StudioStage,
  locale: AdminLocale = 'zh-CN'
): StageAdvancePopoverModel {
  const gate = evaluateUnifiedOrderStagePaymentGate(order, targetStage)
  const moneyOpts = {
    currencyCode: order.currency_code,
    minorDigits: order.minor_digits,
    unpricedLabel: locale === 'en' ? 'Unpriced' : '未定价',
  }

  const state: StageAdvancePopoverState = gate.requires_full_payment
    ? gate.is_hard_blocked
      ? 'blocked_delivery'
      : 'met_delivery'
    : gate.is_met
      ? 'met_intermediate'
      : 'under_threshold_intermediate'

  const targetStageLabel = translateStudioStage(targetStage, locale)
  const paidFormatted = formatBigIntUsd(gate.paid_cents, moneyOpts)
  const thresholdFormatted = formatBigIntUsd(gate.threshold_cents, moneyOpts)
  const grandTotalFormatted = formatBigIntUsd(gate.grand_total_cents, moneyOpts)
  const shortfallFormatted = formatBigIntUsd(gate.shortfall_cents, moneyOpts)
  const paidRatioLabel =
    gate.paid_ratio_bps === null
      ? locale === 'en'
        ? '—'
        : '—'
      : formatCompactRatioPercent(gate.paid_ratio_bps)
  const thresholdRatioLabel = gate.requires_full_payment
    ? '100%'
    : gate.threshold_ratio_bps === null
      ? locale === 'en'
        ? '—'
        : '—'
      : formatCompactRatioPercent(gate.threshold_ratio_bps)

  const confirmButtonLabel =
    state === 'under_threshold_intermediate'
      ? locale === 'en'
        ? 'Confirm & Proceed Anyway'
        : '仍要确认进入下一步'
      : state === 'met_intermediate'
        ? locale === 'en'
          ? 'Confirm Advance'
          : '确认推进'
        : targetStage === 'shipping'
          ? locale === 'en'
            ? 'Confirm Delivery'
            : '确认交付'
          : locale === 'en'
            ? 'Confirm Delivered'
            : '确认已签收'

  return {
    state,
    gate,
    targetStage,
    targetStageLabel,
    paidFormatted,
    thresholdFormatted,
    grandTotalFormatted,
    shortfallFormatted,
    paidRatioLabel,
    thresholdRatioLabel,
    canSubmit: !gate.is_hard_blocked,
    requiresUnderThresholdConfirm: gate.can_confirm_under_threshold,
    showLogisticsForm: targetStage === 'shipping' && gate.is_met,
    confirmButtonLabel,
  }
}

export function computeOrderPaymentProgress(
  order: Pick<
    UnifiedOrderSummary,
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'adjustment_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'paid_ratio_bps'
  >,
  locale: AdminLocale = 'zh-CN'
): OrderPaymentProgressSummary {
  const productTotalCents = parseCentsBigInt(order.product_total_cents)
  const shippingFeeCents = parseCentsBigInt(order.shipping_fee_cents) ?? 0n
  const adjustmentCents = parseCentsBigInt(order.adjustment_cents) ?? 0n
  const grandTotalCents =
    parseCentsBigInt(order.grand_total_cents) ??
    (productTotalCents !== null ? productTotalCents + shippingFeeCents + adjustmentCents : null)
  const totalPaidCents = parseCentsBigInt(order.total_paid_cents) ?? 0n

  const paidRatioBps =
    typeof order.paid_ratio_bps === 'number' && Number.isFinite(order.paid_ratio_bps)
      ? order.paid_ratio_bps
      : calculatePaidRatioBps(totalPaidCents, productTotalCents)

  const paidPercentLabel = formatPaidRatioPercent(paidRatioBps, locale)
  const barWidthPercent =
    paidRatioBps === null ? 0 : Math.max(0, Math.min(100, Math.round(paidRatioBps / 100)))

  const remainingGrandCents =
    grandTotalCents === null
      ? null
      : grandTotalCents > totalPaidCents
        ? grandTotalCents - totalPaidCents
        : 0n

  const isProductPaidFull =
    productTotalCents !== null && productTotalCents > 0n && totalPaidCents >= productTotalCents
  const isFullSettlementMet = grandTotalCents !== null && totalPaidCents >= grandTotalCents
  const isProductPaidButShippingDue =
    isProductPaidFull && grandTotalCents !== null && totalPaidCents < grandTotalCents
  const isOverpaid = grandTotalCents !== null && totalPaidCents > grandTotalCents
  const overpaidCents =
    isOverpaid && grandTotalCents !== null ? totalPaidCents - grandTotalCents : 0n
  const shippingShortfallCents =
    isProductPaidButShippingDue && grandTotalCents !== null
      ? grandTotalCents - totalPaidCents
      : 0n

  return {
    productTotalCents,
    shippingFeeCents,
    adjustmentCents,
    grandTotalCents,
    totalPaidCents,
    paidRatioBps,
    paidPercentLabel,
    barWidthPercent,
    remainingGrandCents,
    isProductPaidFull,
    isFullSettlementMet,
    isProductPaidButShippingDue,
    isOverpaid,
    overpaidCents,
    shippingShortfallCents,
  }
}

export interface ThresholdPolicyOption {
  code: string
  labelZh: string
  labelEn: string
}

export const THRESHOLD_POLICY_OPTIONS: readonly ThresholdPolicyOption[] = [
  {
    code: '',
    labelZh: '不绑定水位模板（自由实付进度）',
    labelEn: 'None (Flexible payment pool)',
  },
  {
    code: 'policy_b_default',
    labelZh: '口径 B：定金叠加比例（默认）',
    labelEn: 'Policy B: Deposit + Ratio (Default)',
  },
  {
    code: 'policy_a_cumulative',
    labelZh: '口径 A：累计占比（含首付保底）',
    labelEn: 'Policy A: Cumulative Ratio',
  },
]

export function translateUnifiedOrderOrigin(
  origin: UnifiedOrderOrigin | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (origin) {
    case 'website_admin':
      return locale === 'en' ? 'Admin Created' : '运营台新建'
    case 'website_checkout':
      return locale === 'en' ? 'Website Checkout' : '官网下单'
    case 'crm_api':
      return locale === 'en' ? 'Advisor System' : '顾问系统创建'
    case 'legacy_flow':
      return locale === 'en' ? 'Legacy Flow' : '历史 Flow'
    case 'legacy_custom':
      return locale === 'en' ? 'Legacy Custom' : '旧定制单'
    default:
      return origin || '—'
  }
}

export function translateFulfillmentMode(
  mode: UnifiedFulfillmentMode | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (mode) {
    case 'bespoke':
      return locale === 'en' ? 'Bespoke' : '定制'
    case 'standard':
      return locale === 'en' ? 'Standard' : '标品'
    default:
      return mode || '—'
  }
}

export function translateUnifiedOrderStatus(
  status: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (status) {
    case 'draft':
      return locale === 'en' ? 'Draft' : '草稿'
    case 'active':
      return locale === 'en' ? 'Active' : '进行中'
    case 'ready':
      return locale === 'en' ? 'Ready' : '成品待发'
    case 'shipping':
      return locale === 'en' ? 'Shipping' : '发货中'
    case 'shipped':
      return locale === 'en' ? 'Shipped' : '已发货'
    case 'delivered':
      return locale === 'en' ? 'Delivered' : '已签收'
    case 'completed':
      return locale === 'en' ? 'Completed' : '已完成'
    case 'cancelled':
      return locale === 'en' ? 'Cancelled' : '已取消'
    default:
      return status || '—'
  }
}

export function translateStudioStage(
  stage: StudioStage | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (stage) {
    case 'sketch':
      return locale === 'en' ? '2D Design' : '平面设计'
    case 'cad':
      return locale === 'en' ? '3D Design' : '3D 设计'
    case 'production':
      return locale === 'en' ? 'Production' : '生产制作'
    case 'ready':
      return locale === 'en' ? 'Ready' : '成品待发'
    case 'shipping':
      return locale === 'en' ? 'Delivery' : '产品交付'
    case 'delivered':
      return locale === 'en' ? 'Delivered' : '已签收'
    default:
      return locale === 'en' ? 'Not Started' : '待启动'
  }
}

export type StageMediaGroupKey = 'sketch' | 'cad' | 'production' | 'finished'

export interface StageMediaGroup {
  key: StageMediaGroupKey
  labelZh: string
  labelEn: string
  items: UnifiedOrderStageMedia[]
}

export function groupStageMediaByFourStages(
  media: readonly UnifiedOrderStageMedia[]
): StageMediaGroup[] {
  const buckets: Record<StageMediaGroupKey, UnifiedOrderStageMedia[]> = {
    sketch: [],
    cad: [],
    production: [],
    finished: [],
  }

  for (const item of media) {
    if (item.gallery_kind === 'sketch') {
      buckets.sketch.push(item)
    } else if (item.gallery_kind === 'cad') {
      buckets.cad.push(item)
    } else if (
      item.gallery_kind === 'wax' ||
      item.gallery_kind === 'casting' ||
      item.gallery_kind === 'polish'
    ) {
      buckets.production.push(item)
    } else {
      buckets.finished.push(item)
    }
  }

  return [
    { key: 'sketch', labelZh: '平面设计', labelEn: '2D Design', items: buckets.sketch },
    { key: 'cad', labelZh: '3D 设计', labelEn: '3D Design', items: buckets.cad },
    { key: 'production', labelZh: '生产制作', labelEn: 'Production', items: buckets.production },
    {
      key: 'finished',
      labelZh: '成品实拍 / 补充素材',
      labelEn: 'Finished & Additional',
      items: buckets.finished,
    },
  ]
}

export function translateStageMediaBucket(
  bucket: OrderStageMediaBucket,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (bucket) {
    case 'sketch':
      return locale === 'en' ? '2D Design' : '平面设计'
    case 'cad':
      return locale === 'en' ? '3D Design' : '3D 设计'
    case 'wax':
      return locale === 'en' ? 'Wax Mold' : '蜡模'
    case 'casting':
      return locale === 'en' ? 'Silver Mold' : '银模'
    case 'finished':
      return locale === 'en' ? 'Finished Piece' : '成品'
  }
}

// Older responses can contain only the finished group or locks from a previous
// order state. Keep server history (including hidden files) wherever available.
export function resolveAdminStageMediaGroups(
  order: Pick<UnifiedOrder, 'fulfillment_mode' | 'current_stage' | 'status'> & {
    stage_media?: UnifiedOrderStageMedia[]
    stage_media_groups?: OrderStageMediaGroup[]
  }
): OrderStageMediaGroup[] {
  const groups = Array.isArray(order.stage_media_groups) ? order.stage_media_groups : []
  const byBucket = new Map(groups.map(group => [group.bucket, group]))
  const rawMedia = Array.isArray(order.stage_media) ? order.stage_media : []
  const fallback: OrderStageMediaResponse['media'][] = []
  for (const item of rawMedia) {
    const bucket = ORDER_STAGE_MEDIA_BUCKETS.find(key => key === item.gallery_kind)
    if (!bucket || byBucket.has(bucket)) continue
    fallback.push({
      ...item,
      gallery_kind: bucket,
      version_no:
        typeof item.version_no === 'number' && Number.isSafeInteger(item.version_no) && item.version_no > 0
          ? item.version_no
          : 1,
      stage_version_id: item.stage_version_id ?? null,
      is_visible: item.is_visible ?? true,
      uploaded_by: item.uploaded_by ?? null,
    })
  }
  const accessList = evaluateOrderStageMediaAccess(
    order,
    fallback,
    fallback.map(file => ({ stage_bucket: file.gallery_kind, version_no: file.version_no }))
  )
  return accessList.map(access => {
    const bucket = access.bucket
    const existing = byBucket.get(bucket)
    if (existing) {
      if (existing.unlocked && !existing.lock_reason_code && !existing.lock_reason_message) return existing
      const latest = existing.versions.find(v => v.version_no === existing.latest_version_no)
      return {
        ...existing,
        unlocked: access.unlocked,
        lock_reason_code: access.lock_reason_code,
        lock_reason_message: access.lock_reason_message,
        can_create_version: Boolean(latest?.media.some(file => file.is_visible)),
      }
    }
    const byVersion = new Map<number, OrderStageMediaResponse['media'][]>([[1, []]])
    for (const file of fallback) {
      if (file.gallery_kind !== bucket) continue
      const media = byVersion.get(file.version_no) ?? []
      media.push(file)
      byVersion.set(file.version_no, media)
    }
    return {
      ...access,
      versions: [...byVersion.entries()]
        .sort(([a], [b]) => b - a)
        .map(([version_no, media]) => ({
          id: media[0]?.stage_version_id ?? null,
          stage_bucket: bucket,
          version_no,
          revision_note: null,
          created_by: null,
          created_at: null,
          media,
        })),
    }
  })
}

export interface StageVersionCapacity {
  usedCount: number
  maxItems: number
  remainingSlots: number
  isFull: boolean
  countLabel: string
}

/**
 * Computes registered-item capacity for a single stage version (counting hidden items too).
 * Use the limit returned for the selected stage.
 */
export function computeStageVersionCapacity(
  registeredCount: number,
  maxItemsPerVersion?: number | null
): StageVersionCapacity {
  const maxItems =
    typeof maxItemsPerVersion === 'number' &&
    Number.isSafeInteger(maxItemsPerVersion) &&
    maxItemsPerVersion > 0
      ? maxItemsPerVersion
      : MAX_STAGE_MEDIA_PER_VERSION
  const usedCount =
    typeof registeredCount === 'number' && Number.isFinite(registeredCount) && registeredCount > 0
      ? Math.floor(registeredCount)
      : 0
  const remainingSlots = remainingStageMediaSlots(usedCount, maxItems)
  return {
    usedCount,
    maxItems,
    remainingSlots,
    isFull: remainingSlots === 0,
    countLabel: `${usedCount} / ${maxItems}`,
  }
}

export type StageVersionVisibilityState = 'empty' | 'all_visible' | 'all_hidden' | 'mixed'

export interface StageVersionVisibilitySummary {
  state: StageVersionVisibilityState
  totalCount: number
  visibleCount: number
  hiddenCount: number
  showShowAll: boolean
  showHideAll: boolean
}

export function resolveStageVersionVisibility(
  media: readonly Pick<OrderStageMediaResponse['media'], 'is_visible'>[]
): StageVersionVisibilitySummary {
  const totalCount = media.length
  if (totalCount === 0) {
    return {
      state: 'empty',
      totalCount: 0,
      visibleCount: 0,
      hiddenCount: 0,
      showShowAll: false,
      showHideAll: false,
    }
  }
  let visibleCount = 0
  for (const item of media) {
    if (item.is_visible) visibleCount += 1
  }
  const hiddenCount = totalCount - visibleCount
  if (hiddenCount === 0) {
    return {
      state: 'all_visible',
      totalCount,
      visibleCount,
      hiddenCount: 0,
      showShowAll: false,
      showHideAll: true,
    }
  }
  if (visibleCount === 0) {
    return {
      state: 'all_hidden',
      totalCount,
      visibleCount: 0,
      hiddenCount,
      showShowAll: true,
      showHideAll: false,
    }
  }
  return {
    state: 'mixed',
    totalCount,
    visibleCount,
    hiddenCount,
    showShowAll: true,
    showHideAll: true,
  }
}

export function isStageMediaConflictError(err: unknown): boolean {
  if (!(err instanceof AdminApiError)) return false
  return (
    err.status === 409 ||
    err.code === 'STAGE_NOT_REACHED' ||
    err.code === 'PREVIOUS_PRODUCTION_STEP_REQUIRED' ||
    err.code === 'CURRENT_VERSION_EMPTY' ||
    err.code === 'STAGE_VERSION_NOT_FOUND' ||
    err.code === 'UPLOAD_NOT_FOUND' ||
    err.code === 'INVALID_UPLOADED_MEDIA' ||
    err.code === 'MEDIA_ALREADY_REGISTERED' ||
    err.code === 'VERSION_MEDIA_LIMIT_REACHED'
  )
}

export function translateGalleryKind(kind: string, locale: AdminLocale = 'zh-CN'): string {
  switch (kind) {
    case 'sketch':
      return locale === 'en' ? '2D Design' : '平面设计'
    case 'cad':
      return locale === 'en' ? '3D Design' : '3D 设计'
    case 'wax':
      return locale === 'en' ? 'Wax' : '蜡模'
    case 'casting':
      return locale === 'en' ? 'Casting Video' : '起版/银版视频'
    case 'polish':
      return locale === 'en' ? 'Polish' : '抛光精修'
    case 'finished':
      return locale === 'en' ? 'Finished' : '成品实拍'
    case 'additional':
      return locale === 'en' ? 'Additional' : '补充素材'
    default:
      return kind
  }
}

export function buildCreateUnifiedOrderPayload(input: {
  customer_no: string
  title: string
  fulfillment_mode: UnifiedFulfillmentMode
  product_total_usd: string
  shipping_fee_usd: string
  product_id?: string | null
  variant_id?: string | null
  threshold_policy_code?: string
  locale?: AdminLocale
}): AdminUnifiedOrderCreateRequest {
  const locale = input.locale ?? 'zh-CN'
  const customer_no = input.customer_no.trim().toUpperCase()
  if (!CUSTOMER_NO_RE.test(customer_no)) {
    throw new Error(
      locale === 'en'
        ? 'Please select or enter a valid CUS customer number (e.g. CUS10001).'
        : '请选择或输入有效的 CUS 客户编号（例如 CUS10001）。'
    )
  }

  const title = input.title.trim()
  if (!title || title.length > 256) {
    throw new Error(
      locale === 'en'
        ? 'Product title is required (up to 256 characters).'
        : '请填写产品标题（最多 256 个字符）。'
    )
  }

  if (!unifiedFulfillmentModes.includes(input.fulfillment_mode)) {
    throw new Error(locale === 'en' ? 'Invalid fulfillment mode.' : '请选择有效的履约模式。')
  }

  const productId = (input.product_id ?? '').trim()
  const variantId = (input.variant_id ?? '').trim()

  if (input.fulfillment_mode === 'standard' && !productId) {
    throw new Error(
      locale === 'en'
        ? 'Standard orders require selecting a published product.'
        : '标品订单必须选择已上架商品。'
    )
  }

  if (variantId && !productId) {
    throw new Error(
      locale === 'en'
        ? 'Select a product before choosing a variant.'
        : '请先选择商品后再选择规格。'
    )
  }

  const productParsed = parseUsdInputToCentsString(input.product_total_usd, {
    allowEmpty: true,
    allowZero: true,
    locale,
  })
  if (!productParsed.ok) {
    throw new Error(
      locale === 'en'
        ? `Product total: ${productParsed.message}`
        : `产品总价：${productParsed.message}`
    )
  }

  const shippingParsed = parseUsdInputToCentsString(input.shipping_fee_usd.trim() || '0', {
    allowEmpty: false,
    allowZero: true,
    locale,
  })
  if (!shippingParsed.ok || shippingParsed.cents === null) {
    throw new Error(
      locale === 'en'
        ? `Shipping fee: ${!shippingParsed.ok ? shippingParsed.message : 'Required'}`
        : `运费：${!shippingParsed.ok ? shippingParsed.message : '不能为空'}`
    )
  }

  const payload: AdminUnifiedOrderCreateRequest = {
    customer_no,
    title,
    fulfillment_mode: input.fulfillment_mode,
    product_total_cents: productParsed.cents,
    shipping_fee_cents: shippingParsed.cents,
  }

  if (productId) {
    payload.product_id = productId
    if (variantId) {
      payload.variant_id = variantId
    }
  }

  const policyCode = input.threshold_policy_code?.trim()
  if (policyCode) {
    payload.threshold_policy_code = policyCode
  }

  return payload
}

export function buildUpdatePricingPayload(input: {
  version: number
  product_total_usd: string
  shipping_fee_usd: string
  current_product_total_cents: string | null
  current_shipping_fee_cents: string
  locale?: AdminLocale
}): AdminUnifiedOrderPricingRequest {
  const locale = input.locale ?? 'zh-CN'
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new Error(
      locale === 'en' ? 'Invalid order version. Refresh and retry.' : '订单版本号无效，请刷新后重试。'
    )
  }

  const productParsed = parseUsdInputToCentsString(input.product_total_usd, {
    allowEmpty: true,
    allowZero: true,
    locale,
  })
  if (!productParsed.ok) {
    throw new Error(
      locale === 'en'
        ? `Product total: ${productParsed.message}`
        : `产品总价：${productParsed.message}`
    )
  }

  const shippingParsed = parseUsdInputToCentsString(input.shipping_fee_usd.trim() || '0', {
    allowEmpty: false,
    allowZero: true,
    locale,
  })
  if (!shippingParsed.ok || shippingParsed.cents === null) {
    throw new Error(
      locale === 'en'
        ? `Shipping fee: ${!shippingParsed.ok ? shippingParsed.message : 'Required'}`
        : `运费：${!shippingParsed.ok ? shippingParsed.message : '不能为空'}`
    )
  }

  const payload: AdminUnifiedOrderPricingRequest = {
    version: input.version,
  }
  const normalizedCurrentProduct =
    input.current_product_total_cents === null ? null : String(input.current_product_total_cents)
  const normalizedCurrentShipping = String(input.current_shipping_fee_cents)

  if (productParsed.cents !== normalizedCurrentProduct) {
    payload.product_total_cents = productParsed.cents
  }
  if (shippingParsed.cents !== normalizedCurrentShipping) {
    payload.shipping_fee_cents = shippingParsed.cents
  }

  if (payload.product_total_cents === undefined && payload.shipping_fee_cents === undefined) {
    throw new Error(
      locale === 'en'
        ? 'No pricing changes detected.'
        : '产品总价与运费均未发生变化，无需提交。'
    )
  }

  return payload
}

export interface MilestoneFormValues {
  current_stage: StudioStage | ''
  status: UnifiedOrderStatus | ''
  sketch_at: string
  cad_at: string
  production_at: string
  ready_at: string
  shipping_at: string
  delivered_at: string
  shipping_carrier: string
  tracking_number: string
  tracking_url: string
}

export function isoToDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function buildUpdateMilestonesPayload(
  order: UnifiedOrder,
  form: MilestoneFormValues,
  locale: AdminLocale = 'zh-CN'
): AdminUnifiedOrderMilestonesRequest {
  if (!Number.isSafeInteger(order.version) || order.version < 1) {
    throw new Error(
      locale === 'en' ? 'Invalid order version. Refresh and retry.' : '订单版本号无效，请刷新后重试。'
    )
  }

  const payload: AdminUnifiedOrderMilestonesRequest = {
    version: order.version,
  }
  let changed = false

  const allowedStages = getVisibleMilestonesForOrder(order.fulfillment_mode)

  if (
    form.current_stage &&
    form.current_stage !== (order.current_stage ?? '') &&
    allowedStages.includes(form.current_stage)
  ) {
    payload.current_stage = form.current_stage
    changed = true
  }

  if (form.status && form.status !== order.status) {
    payload.status = form.status
    changed = true
  }

  const stageKeys = allowedStages.map(stage => `${stage}_at` as const)

  for (const key of stageKeys) {
    const nextRaw = form[key].trim()
    const origLocal = isoToDatetimeLocalValue(order[key])
    if (nextRaw && nextRaw !== origLocal) {
      const parsedMs = Date.parse(nextRaw)
      if (!Number.isFinite(parsedMs)) {
        throw new Error(
          locale === 'en' ? `Invalid timestamp for ${key}.` : '阶段时间格式无效，请重新选择。'
        )
      }
      payload[key] = new Date(parsedMs).toISOString()
      changed = true
    }
  }

  const carrier = form.shipping_carrier.trim()
  const origCarrier = (order.shipping_carrier ?? '').trim()
  if (carrier !== origCarrier) {
    if (carrier.length > 256) {
      throw new Error(locale === 'en' ? 'Carrier name too long.' : '承运商名称过长。')
    }
    payload.shipping_carrier = carrier || null
    changed = true
  }

  const trackingNo = form.tracking_number.trim()
  const origTrackingNo = (order.tracking_number ?? '').trim()
  if (trackingNo !== origTrackingNo) {
    if (trackingNo.length > 256) {
      throw new Error(locale === 'en' ? 'Tracking number too long.' : '运单号过长。')
    }
    payload.tracking_number = trackingNo || null
    changed = true
  }

  const trackingUrl = form.tracking_url.trim()
  const origTrackingUrl = (order.tracking_url ?? '').trim()
  if (trackingUrl !== origTrackingUrl) {
    if (trackingUrl) {
      if (trackingUrl.length > 2048 || !HTTPS_URL_RE.test(trackingUrl)) {
        throw new Error(
          locale === 'en'
            ? 'Tracking URL must start with https:// and be valid.'
            : '物流查询链接必须以 https:// 开头。'
        )
      }
      try {
        new URL(trackingUrl)
      } catch {
        throw new Error(
          locale === 'en' ? 'Tracking URL is not a valid URL.' : '物流查询链接格式无效。'
        )
      }
      payload.tracking_url = trackingUrl
    } else {
      payload.tracking_url = null
    }
    changed = true
  }

  if (!changed) {
    throw new Error(
      locale === 'en' ? 'No milestone or logistics changes to save.' : '阶段进度与物流信息未发生变更。'
    )
  }

  return payload
}

export function deriveStatusForStage(stage: StudioStage): UnifiedOrderStatus {
  switch (stage) {
    case 'sketch':
    case 'cad':
    case 'production':
      return 'active'
    case 'ready':
      return 'ready'
    case 'shipping':
      return 'shipped'
    case 'delivered':
      return 'delivered'
  }
}

export interface NextMilestoneAction {
  targetStage: StudioStage
  kind: 'direct' | 'open_logistics'
  labelZh: string
  labelEn: string
}

/**
 * Computes the single primary 1-click progression action for an order.
 * Returns null when the order is cancelled, delivered, or completed.
 */
export function getNextMilestoneAction(
  order: Pick<UnifiedOrderSummary, 'fulfillment_mode' | 'current_stage' | 'status'>
): NextMilestoneAction | null {
  if (
    order.status === 'cancelled' ||
    order.status === 'delivered' ||
    order.status === 'completed' ||
    order.current_stage === 'delivered'
  ) {
    return null
  }

  if (order.fulfillment_mode === 'standard') {
    if (
      order.current_stage === 'shipping' ||
      order.status === 'shipping' ||
      order.status === 'shipped'
    ) {
      return {
        targetStage: 'delivered',
        kind: 'direct',
        labelZh: '标记已签收',
        labelEn: 'Mark Delivered',
      }
    }
    return {
      targetStage: 'shipping',
      kind: 'open_logistics',
      labelZh: '填写物流并交付',
      labelEn: 'Ship & Deliver',
    }
  }

  // Bespoke 6-step progression
  switch (order.current_stage) {
    case null:
      return {
        targetStage: 'sketch',
        kind: 'direct',
        labelZh: '开始平面设计',
        labelEn: 'Start 2D Design',
      }
    case 'sketch':
      return {
        targetStage: 'cad',
        kind: 'direct',
        labelZh: '进入 3D 设计',
        labelEn: 'Move to 3D Design',
      }
    case 'cad':
      return {
        targetStage: 'production',
        kind: 'direct',
        labelZh: '进入生产制作',
        labelEn: 'Start Production',
      }
    case 'production':
      return {
        targetStage: 'ready',
        kind: 'direct',
        labelZh: '标记成品待发',
        labelEn: 'Mark Ready',
      }
    case 'ready':
      return {
        targetStage: 'shipping',
        kind: 'open_logistics',
        labelZh: '填写物流并交付',
        labelEn: 'Ship & Deliver',
      }
    case 'shipping':
      return {
        targetStage: 'delivered',
        kind: 'direct',
        labelZh: '标记已签收',
        labelEn: 'Mark Delivered',
      }
    default:
      return null
  }
}

export function buildAdvanceStagePayload(
  order: Pick<UnifiedOrderSummary, 'version' | 'fulfillment_mode'>,
  targetStage: StudioStage,
  now: Date = new Date(),
  locale: AdminLocale = 'zh-CN',
  options?: { confirmUnderThreshold?: boolean }
): AdminUnifiedOrderMilestonesRequest {
  if (!Number.isSafeInteger(order.version) || order.version < 1) {
    throw new Error(
      locale === 'en' ? 'Invalid order version. Refresh and retry.' : '订单版本号无效，请刷新后重试。'
    )
  }
  const allowed = getVisibleMilestonesForOrder(order.fulfillment_mode)
  if (!allowed.includes(targetStage)) {
    throw new Error(
      locale === 'en'
        ? 'This stage is not applicable to the current order type.'
        : '当前订单类型不支持切换至该阶段。'
    )
  }

  const tsKey = `${targetStage}_at` as const
  const payload: AdminUnifiedOrderMilestonesRequest = {
    version: order.version,
    current_stage: targetStage,
    status: deriveStatusForStage(targetStage),
    [tsKey]: now.toISOString(),
  }
  if (options?.confirmUnderThreshold === true) {
    payload.confirm_under_threshold = true
  }
  return payload
}

export interface LogisticsFormInput {
  shipping_carrier: string
  tracking_number: string
  tracking_url: string
  markAsShipped?: boolean
}

export function buildLogisticsUpdatePayload(
  order: Pick<
    UnifiedOrder,
    'version' | 'shipping_carrier' | 'tracking_number' | 'tracking_url'
  >,
  input: LogisticsFormInput,
  now: Date = new Date(),
  locale: AdminLocale = 'zh-CN'
): AdminUnifiedOrderMilestonesRequest {
  if (!Number.isSafeInteger(order.version) || order.version < 1) {
    throw new Error(
      locale === 'en' ? 'Invalid order version. Refresh and retry.' : '订单版本号无效，请刷新后重试。'
    )
  }

  const payload: AdminUnifiedOrderMilestonesRequest = {
    version: order.version,
  }
  let changed = false

  if (input.markAsShipped) {
    payload.current_stage = 'shipping'
    payload.status = 'shipped'
    payload.shipping_at = now.toISOString()
    changed = true
  }

  const carrier = input.shipping_carrier.trim()
  const origCarrier = (order.shipping_carrier ?? '').trim()
  if (carrier !== origCarrier) {
    if (carrier.length > 256) {
      throw new Error(locale === 'en' ? 'Carrier name too long.' : '承运商名称过长。')
    }
    payload.shipping_carrier = carrier || null
    changed = true
  }

  const trackingNo = input.tracking_number.trim()
  const origTrackingNo = (order.tracking_number ?? '').trim()
  if (trackingNo !== origTrackingNo) {
    if (trackingNo.length > 256) {
      throw new Error(locale === 'en' ? 'Tracking number too long.' : '运单号过长。')
    }
    payload.tracking_number = trackingNo || null
    changed = true
  }

  const trackingUrl = input.tracking_url.trim()
  const origTrackingUrl = (order.tracking_url ?? '').trim()
  if (trackingUrl !== origTrackingUrl) {
    if (trackingUrl) {
      if (trackingUrl.length > 2048 || !HTTPS_URL_RE.test(trackingUrl)) {
        throw new Error(
          locale === 'en'
            ? 'Tracking URL must start with https:// and be valid.'
            : '物流查询链接必须以 https:// 开头。'
        )
      }
      try {
        new URL(trackingUrl)
      } catch {
        throw new Error(
          locale === 'en' ? 'Tracking URL is not a valid URL.' : '物流查询链接格式无效。'
        )
      }
      payload.tracking_url = trackingUrl
    } else {
      payload.tracking_url = null
    }
    changed = true
  }

  if (!changed) {
    throw new Error(
      locale === 'en' ? 'No logistics changes to save.' : '物流信息未发生变更。'
    )
  }

  return payload
}

export function buildCancelOrderPayload(
  order: Pick<UnifiedOrderSummary, 'version'>,
  locale: AdminLocale = 'zh-CN'
): AdminUnifiedOrderMilestonesRequest {
  if (!Number.isSafeInteger(order.version) || order.version < 1) {
    throw new Error(
      locale === 'en' ? 'Invalid order version. Refresh and retry.' : '订单版本号无效，请刷新后重试。'
    )
  }
  return {
    version: order.version,
    status: 'cancelled',
  }
}

export function translatePaymentLinkGateway(
  family: OrderPaymentLink['gateway_family'] | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (family) {
    case 'ocean':
      return locale === 'en' ? 'Card / Ocean' : '银行卡 / Ocean'
    case 'paypal':
      return 'PayPal'
    case 'offline':
      return locale === 'en' ? 'Offline' : '线下转账'
    default:
      return family || '—'
  }
}

export function translatePaymentLinkEntryKind(
  kind: OrderPaymentLink['entry_kind'] | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (kind) {
    case 'capture':
      return locale === 'en' ? 'Captured' : '实收'
    case 'claim':
      return locale === 'en' ? 'Allocated' : '认领分摊'
    case 'refund':
      return locale === 'en' ? 'Refund' : '退款'
    default:
      return kind || '—'
  }
}

export interface OrderPaymentLinksSummary {
  grossCents: bigint
  refundedCents: bigint
  netCents: bigint
}

export function summarizeOrderPaymentLinks(
  links: readonly OrderPaymentLink[] | undefined | null
): OrderPaymentLinksSummary {
  let grossCents = 0n
  let refundedCents = 0n
  let netCents = 0n
  for (const link of links || []) {
    const delta = parseCentsBigInt(link.delta_cents) ?? 0n
    netCents += delta
    if (delta >= 0n) {
      grossCents += delta
    } else {
      refundedCents += -delta
    }
  }
  return { grossCents, refundedCents, netCents }
}

export function computeOrderUnpaidBalanceCents(
  order: Pick<
    UnifiedOrderSummary,
    'product_total_cents' | 'shipping_fee_cents' | 'adjustment_cents' | 'grand_total_cents' | 'total_paid_cents'
  >
): bigint | null {
  const grand =
    parseCentsBigInt(order.grand_total_cents) ??
    (() => {
      const prod = parseCentsBigInt(order.product_total_cents)
      if (prod === null) return null
      const ship = parseCentsBigInt(order.shipping_fee_cents) ?? 0n
      const adj = parseCentsBigInt(order.adjustment_cents) ?? 0n
      return prod + ship + adj
    })()
  if (grand === null) return null
  const paid = parseCentsBigInt(order.total_paid_cents) ?? 0n
  return grand > paid ? grand - paid : 0n
}

/**
 * Default allocation amount when selecting a single order: min(claimable_cents, order unpaid balance).
 */
export function computeDefaultClaimAmountCents(
  claimableCents: bigint,
  order: Pick<
    UnifiedOrderSummary,
    'product_total_cents' | 'shipping_fee_cents' | 'adjustment_cents' | 'grand_total_cents' | 'total_paid_cents'
  >
): bigint {
  if (claimableCents <= 0n) return 0n
  const unpaid = computeOrderUnpaidBalanceCents(order)
  if (unpaid === null) return claimableCents
  if (unpaid <= 0n) return 0n
  return unpaid < claimableCents ? unpaid : claimableCents
}

export interface ClaimDraftRow {
  order: Pick<
    UnifiedOrderSummary,
    | 'id'
    | 'order_no'
    | 'version'
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'adjustment_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
  >
  amountUsd: string
}

export type ValidateClaimDraftResult =
  | {
      ok: true
      payload: PaymentLinkClaimRequest
      totalClaimCents: bigint
      remainingAfterClaimCents: bigint
    }
  | {
      ok: false
      message: string
      totalClaimCents: bigint
    }

const DEFAULT_CLAIM_REASON_ZH = '运营台账单关联认领'
const DEFAULT_CLAIM_REASON_EN = 'Admin bill-to-order allocation'
const INVOICE_REF_RE = /^[1-9]\d{0,15}$/

export function validateAndBuildClaimPayload(input: {
  source: 'medusa_invoice'
  ref: string
  claimableCents: bigint
  rows: readonly ClaimDraftRow[]
  reason?: string
  locale?: AdminLocale
}): ValidateClaimDraftResult {
  const locale = input.locale ?? 'zh-CN'
  const ref = input.ref.trim()
  if (!INVOICE_REF_RE.test(ref)) {
    return {
      ok: false,
      message: locale === 'en' ? 'Invalid bill reference.' : '账单编号无效。',
      totalClaimCents: 0n,
    }
  }
  if (input.claimableCents <= 0n) {
    return {
      ok: false,
      message: locale === 'en' ? 'No claimable balance remaining.' : '当前账单已无可认领余额。',
      totalClaimCents: 0n,
    }
  }
  if (input.rows.length === 0) {
    return {
      ok: false,
      message: locale === 'en' ? 'Select at least one order.' : '请至少选择 1 笔订单。',
      totalClaimCents: 0n,
    }
  }
  if (input.rows.length > 100) {
    return {
      ok: false,
      message: locale === 'en' ? 'At most 100 orders can be claimed at once.' : '单次最多关联 100 笔订单。',
      totalClaimCents: 0n,
    }
  }

  const seen = new Set<string>()
  const items: PaymentLinkClaimRequest['items'] = []
  let totalClaimCents = 0n

  for (const row of input.rows) {
    if (seen.has(row.order.id)) {
      return {
        ok: false,
        message: locale === 'en' ? 'Duplicate order selected.' : `存在重复选择的订单 ${row.order.order_no}。`,
        totalClaimCents,
      }
    }
    seen.add(row.order.id)

    const parsed = parseUsdInputToCentsString(row.amountUsd, {
      allowEmpty: false,
      allowZero: false,
      locale,
    })
    if (!parsed.ok || parsed.cents === null) {
      return {
        ok: false,
        message:
          locale === 'en'
            ? `Order ${row.order.order_no}: ${!parsed.ok ? parsed.message : 'Enter an amount > $0.00.'}`
            : `订单 ${row.order.order_no}：${!parsed.ok ? parsed.message : '请填写大于 $0.00 的金额。'}`,
        totalClaimCents,
      }
    }

    const amountCents = BigInt(parsed.cents)
    const unpaid = computeOrderUnpaidBalanceCents(row.order)
    if (unpaid !== null && amountCents > unpaid) {
      return {
        ok: false,
        message:
          locale === 'en'
            ? `Order ${row.order.order_no} allocation exceeds its unpaid balance (${formatBigIntUsd(unpaid)}).`
            : `订单 ${row.order.order_no} 分摊金额超过该单未付余额（${formatBigIntUsd(unpaid)}）。`,
        totalClaimCents: totalClaimCents + amountCents,
      }
    }

    totalClaimCents += amountCents
    items.push({
      order_id: row.order.id,
      version: row.order.version,
      amount_cents: parsed.cents,
    })
  }

  if (totalClaimCents > input.claimableCents) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? `Total allocation (${formatBigIntUsd(totalClaimCents)}) exceeds claimable balance (${formatBigIntUsd(input.claimableCents)}).`
          : `本次分摊合计（${formatBigIntUsd(totalClaimCents)}）超出可认领余额（${formatBigIntUsd(input.claimableCents)}）。`,
      totalClaimCents,
    }
  }

  const trimmedReason = (input.reason ?? '').trim()
  if (trimmedReason.length > 256) {
    return {
      ok: false,
      message: locale === 'en' ? 'Note must be at most 256 characters.' : '备注不能超过 256 个字符。',
      totalClaimCents,
    }
  }

  const reason = trimmedReason || (locale === 'en' ? DEFAULT_CLAIM_REASON_EN : DEFAULT_CLAIM_REASON_ZH)

  return {
    ok: true,
    payload: {
      source: input.source,
      ref,
      items,
      reason,
    },
    totalClaimCents,
    remainingAfterClaimCents: input.claimableCents - totalClaimCents,
  }
}

export interface StableClaimIdempotencyState {
  fingerprint: string
  key: string
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function createClaimIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function resolveStableClaimIdempotencyKey(
  previous: StableClaimIdempotencyState | null,
  payload: PaymentLinkClaimRequest,
  uuidGenerator: () => string = createClaimIdempotencyKey
): StableClaimIdempotencyState {
  const fingerprint = JSON.stringify(payload)
  if (previous && previous.fingerprint === fingerprint && UUID_V4_RE.test(previous.key)) {
    return previous
  }
  return {
    fingerprint,
    key: uuidGenerator(),
  }
}

export function parseUnifiedOrdersMode(params: Pick<URLSearchParams, 'get'>) {
  const value = params.get('fulfillment_mode')
  return value === 'bespoke' || value === 'standard' ? value : 'all'
}

export function buildCustomerOrdersHref(customerNo: string, mode?: UnifiedFulfillmentMode): string {
  const code = customerNo.trim().toUpperCase()
  const params = new URLSearchParams({
    customer_profile_id: code,
    customer_code: code,
  })
  if (mode) params.set('fulfillment_mode', mode)
  return `/unified-orders?${params.toString()}`
}

export interface UnifiedOrdersCustomerFilter {
  customerProfileId: string | null
  customerCode: string | null
}

export function parseUnifiedOrdersCustomerFilter(
  params: Pick<URLSearchParams, 'get'>
): UnifiedOrdersCustomerFilter {
  const rawProfileId = (params.get('customer_profile_id') || '').trim().toUpperCase()
  const customerProfileId = CUSTOMER_NO_RE.test(rawProfileId) ? rawProfileId : null
  const rawCode = (params.get('customer_code') || '').trim().toUpperCase()
  const customerCode = customerProfileId
    ? CUSTOMER_NO_RE.test(rawCode)
      ? rawCode
      : customerProfileId
    : null
  return { customerProfileId, customerCode }
}

export function buildUnifiedOrdersClearCustomerUrl(
  params: Pick<URLSearchParams, 'entries'>
): string {
  const next = new URLSearchParams()
  for (const [k, v] of params.entries()) {
    if (k === 'customer_profile_id' || k === 'customer_code' || k === 'customer_no') {
      continue
    }
    next.append(k, v)
  }
  const qs = next.toString()
  return qs ? `/unified-orders?${qs}` : '/unified-orders'
}

export function translateManualRefundChannel(
  channel: ManualRefundChannel | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (channel) {
    case 'paypal_manual':
      return locale === 'en' ? 'PayPal Offline' : 'PayPal 线下'
    case 'oceanpayment_manual':
      return locale === 'en' ? 'Oceanpayment Offline' : 'Oceanpayment 线下'
    case 'bank_transfer':
      return locale === 'en' ? 'Bank Transfer' : '银行转账'
    case 'other':
      return locale === 'en' ? 'Other' : '其他'
    default:
      return channel || '—'
  }
}

export function getManualRefundableSourceLinks(
  links: readonly OrderPaymentLink[] | undefined | null
): OrderPaymentLink[] {
  return (links || []).filter(link => {
    const delta = parseCentsBigInt(link.delta_cents)
    return delta !== null && delta > 0n
  })
}

export interface StableManualRefundKeyState {
  fingerprint: string
  key: string
}

const MANUAL_REFUND_KEY_RE = /^[a-zA-Z0-9_.:-]{1,128}$/

export function createManualRefundIdempotencyKey(): string {
  return `mref_${createClaimIdempotencyKey()}`
}

export function resolveStableManualRefundIdempotencyKey(
  previous: StableManualRefundKeyState | null,
  payloadWithoutKey: Omit<ManualRefundRequest, 'idempotency_key'>,
  keyGenerator: () => string = createManualRefundIdempotencyKey
): StableManualRefundKeyState {
  const fingerprint = JSON.stringify(payloadWithoutKey)
  if (previous && previous.fingerprint === fingerprint && MANUAL_REFUND_KEY_RE.test(previous.key)) {
    return previous
  }
  return {
    fingerprint,
    key: keyGenerator(),
  }
}

export type ValidateManualRefundResult =
  | {
      ok: true
      payloadWithoutKey: Omit<ManualRefundRequest, 'idempotency_key'>
      amountCentsBigInt: bigint
    }
  | {
      ok: false
      message: string
    }

export function validateAndBuildManualRefundPayload(input: {
  amountUsd: string
  netPaidCents: string | bigint
  refundChannel: ManualRefundChannel
  reason: string
  externalRefundRef?: string
  sourcePaymentLinkId?: string | null
  sourceLinkDeltaCents?: string | bigint | null
  locale?: AdminLocale
}): ValidateManualRefundResult {
  const locale = input.locale ?? 'zh-CN'
  const netPaid = parseCentsBigInt(input.netPaidCents) ?? 0n
  if (netPaid <= 0n) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? 'This order has no net paid balance available to refund.'
          : '当前订单净实付为 $0.00，无可登记退款余额。',
    }
  }

  const parsedAmount = parseUsdInputToCentsString(input.amountUsd, {
    allowEmpty: false,
    allowZero: false,
    locale,
  })
  if (!parsedAmount.ok || parsedAmount.cents === null) {
    return {
      ok: false,
      message: !parsedAmount.ok
        ? parsedAmount.message
        : locale === 'en'
          ? 'Enter a refund amount greater than $0.00.'
          : '请输入大于 $0.00 的退款金额。',
    }
  }

  const amountBig = BigInt(parsedAmount.cents)
  if (amountBig > netPaid) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? `Refund amount (${formatBigIntUsd(amountBig)}) cannot exceed current net paid (${formatBigIntUsd(netPaid)}).`
          : `退款金额（${formatBigIntUsd(amountBig)}）不能超过订单当前净实付（${formatBigIntUsd(netPaid)}）。`,
    }
  }

  if (input.sourcePaymentLinkId && input.sourceLinkDeltaCents !== undefined && input.sourceLinkDeltaCents !== null) {
    const sourceDelta = parseCentsBigInt(input.sourceLinkDeltaCents)
    if (sourceDelta !== null && sourceDelta > 0n && amountBig > sourceDelta) {
      return {
        ok: false,
        message:
          locale === 'en'
            ? `Refund amount (${formatBigIntUsd(amountBig)}) exceeds selected payment amount (${formatBigIntUsd(sourceDelta)}).`
            : `退款金额（${formatBigIntUsd(amountBig)}）超过所选入账流水金额（${formatBigIntUsd(sourceDelta)}）。`,
      }
    }
  }

  if (!manualRefundChannels.includes(input.refundChannel)) {
    return {
      ok: false,
      message: locale === 'en' ? 'Select a valid refund channel.' : '请选择有效的退款渠道。',
    }
  }

  const reason = input.reason.trim()
  if (!reason) {
    return {
      ok: false,
      message: locale === 'en' ? 'Please enter a refund reason.' : '请填写退款原因。',
    }
  }
  if (reason.length > 2000) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? 'Refund reason must be at most 2,000 characters.'
          : '退款原因不能超过 2,000 个字符。',
    }
  }

  const externalRef = (input.externalRefundRef ?? '').trim()
  if (externalRef.length > 256) {
    return {
      ok: false,
      message:
        locale === 'en'
          ? 'Merchant refund reference must be at most 256 characters.'
          : '商户退款流水号不能超过 256 个字符。',
    }
  }

  const sourceId = (input.sourcePaymentLinkId ?? '').trim()
  const amountValue: number | string =
    amountBig <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amountBig) : amountBig.toString()

  const payloadWithoutKey: Omit<ManualRefundRequest, 'idempotency_key'> = {
    amount_cents: amountValue,
    refund_channel: input.refundChannel,
    reason,
    ...(externalRef ? { external_refund_ref: externalRef } : {}),
    ...(sourceId ? { source_payment_link_id: sourceId } : {}),
  }

  return {
    ok: true,
    payloadWithoutKey,
    amountCentsBigInt: amountBig,
  }
}

export function isManualRefundConflictError(err: unknown): boolean {
  if (!(err instanceof AdminApiError)) return false
  return (
    err.status === 409 ||
    err.code === 'REFUND_EXCEEDS_NET_PAID' ||
    err.code === 'REFUND_EXCEEDS_SOURCE' ||
    err.code === 'REFUND_BALANCE_CONFLICT' ||
    err.code === 'IDEMPOTENCY_CONFLICT'
  )
}

export const unifiedOrdersApi = {
  list(
    params: AdminUnifiedOrderQuery = {},
    signal?: AbortSignal
  ): Promise<AdminUnifiedOrderListResponse> {
    return adminApi.listUnifiedOrders(params, signal)
  },
  getDetail(id: string, signal?: AbortSignal): Promise<AdminUnifiedOrderDetailResponse> {
    return adminApi.getUnifiedOrderDetail(id, signal)
  },
  create(body: AdminUnifiedOrderCreateRequest): Promise<AdminUnifiedOrderResponse> {
    return adminApi.createUnifiedOrder(body)
  },
  updatePricing(
    id: string,
    body: AdminUnifiedOrderPricingRequest
  ): Promise<AdminUnifiedOrderResponse> {
    return adminApi.updateUnifiedOrderPricing(id, body)
  },
  updateMilestones(
    id: string,
    body: AdminUnifiedOrderMilestonesRequest
  ): Promise<AdminUnifiedOrderResponse> {
    return adminApi.updateUnifiedOrderMilestones(id, body)
  },
  claimPaymentLinks(
    body: PaymentLinkClaimRequest,
    idempotencyKey: string
  ): Promise<PaymentLinkClaimResponse> {
    return adminApi.claimUnifiedOrderPaymentLinks(body, idempotencyKey)
  },
  searchProducts(
    params: { q?: string; limit?: number } = {},
    signal?: AbortSignal
  ): Promise<AdminOrderProductSearchResponse> {
    return adminApi.searchUnifiedOrderProducts(params, signal)
  },
  recordManualRefund(
    id: string,
    body: ManualRefundRequest
  ): Promise<ManualRefundResponse> {
    return adminApi.recordUnifiedOrderManualRefund(id, body)
  },
  createStageMediaVersion(
    id: string,
    body: OrderStageMediaVersionRequest
  ): Promise<OrderStageMediaVersionResponse> {
    return adminApi.createUnifiedOrderStageMediaVersion(id, body)
  },
  presignStageMedia(
    id: string,
    body: OrderStageMediaPresignRequest,
    signal?: AbortSignal
  ): Promise<OrderStageMediaPresignResponse> {
    return adminApi.presignUnifiedOrderStageMediaUpload(id, body, signal)
  },
  commitStageMedia(
    id: string,
    body: OrderStageMediaCommitRequest,
    signal?: AbortSignal
  ): Promise<OrderStageMediaResponse> {
    return adminApi.commitUnifiedOrderStageMedia(id, body, signal)
  },
  deleteStageMedia(id: string, mediaId: string): Promise<OrderStageMediaResponse> {
    return adminApi.deleteUnifiedOrderStageMedia(id, mediaId)
  },
  updateStageMediaVisibility(
    id: string,
    mediaId: string,
    body: OrderStageMediaVisibilityRequest
  ): Promise<OrderStageMediaResponse> {
    return adminApi.updateUnifiedOrderStageMediaVisibility(id, mediaId, body)
  },
  updateStageMediaVersionVisibility(
    id: string,
    body: OrderStageMediaVersionVisibilityRequest
  ): Promise<OrderStageMediaVersionVisibilityResponse> {
    return adminApi.updateUnifiedOrderStageMediaVersionVisibility(id, body)
  },
}
