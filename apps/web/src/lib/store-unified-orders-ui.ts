import {
  ORDER_STAGE_MEDIA_BUCKETS,
  orderMediaBuckets,
  type OrderStageMediaBucket,
} from '../../../../packages/contracts/src/order-master.ts'
import { studioStages, type StudioMedia, type StudioStage } from '../../../../packages/contracts/src/studio-order.ts'
import {
  storeMediaStages,
  type StoreMediaStage,
  type StoreOrderPayment,
  type StorePendingPayment,
  type StoreStageMediaGroup,
  type StoreUnifiedOrderDetail,
  type StoreUnifiedOrderSummary,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
import { formatVariantTitleDisplay } from '../../../../packages/contracts/src/product-option-display.ts'
import { isSafeStorePaymentPath } from './account-api.ts'
import { toSafePreviewMediaUrl } from './preview-orders-path.ts'

const SAFE_STORE_PRODUCT_URL_RE = /^\/product\/[A-Za-z0-9._~%-]+$/

/**
 * Strictly validates and returns the backend-provided `product_public_url`.
 * NEVER synthesizes a URL from `product_handle` so unpublished/generic custom
 * products can never produce 404 dead links.
 */
export function getSafeStoreProductPublicUrl(
  order: Pick<StoreUnifiedOrderSummary, 'product_public_url' | 'is_generic_custom_product'>
): string | null {
  if (order.is_generic_custom_product === true) return null
  if (typeof order.product_public_url !== 'string') return null
  const trimmed = order.product_public_url.trim()
  return SAFE_STORE_PRODUCT_URL_RE.test(trimmed) ? trimmed : null
}

export function resolveUnifiedOrderCoverUrl(
  order: Pick<StoreUnifiedOrderSummary, 'preview_url' | 'product_thumbnail'>
): string | null {
  return order.preview_url || order.product_thumbnail || null
}

const SIGNED_DECIMAL_RE = /^-?\d{1,19}$/
const MAX_PG_BIGINT = 9223372036854775807n

export const UNIFIED_STAGE_LABELS: Readonly<Record<StudioStage, string>> = {
  sketch: 'Sketch',
  cad: '3D Design',
  production: 'Production',
  ready: 'Ready to Ship',
  shipping: 'Shipping',
  delivered: 'Delivered',
}

export const UNIFIED_MEDIA_STAGE_LABELS: Readonly<Record<StoreMediaStage, string>> = {
  sketch: 'Sketch',
  cad: '3D Design',
  production: 'Production',
  finished: 'Finished Piece',
}

export const UNIFIED_STAGE_MEDIA_BUCKET_LABELS: Readonly<
  Record<OrderStageMediaBucket | StoreMediaStage, string>
> = {
  sketch: 'Sketch',
  cad: '3D Design',
  wax: 'Wax Mold',
  casting: 'Silver Mold',
  production: 'Production',
  finished: 'Finished Piece',
}

export const UNIFIED_THRESHOLD_STAGE_LABELS: Readonly<Record<1 | 2 | 3 | 4, string>> = {
  1: 'Sketch',
  2: '3D Design',
  3: 'Production',
  4: 'Delivery',
}

export function parseMinorCentsBigInt(
  value: string | number | bigint | null | undefined
): bigint | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') {
    if (value > MAX_PG_BIGINT || value < -MAX_PG_BIGINT - 1n) return null
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null
    return BigInt(value)
  }
  const trimmed = value.trim()
  if (!SIGNED_DECIMAL_RE.test(trimmed)) return null
  const parsed = BigInt(trimmed)
  if (parsed > MAX_PG_BIGINT || parsed < -MAX_PG_BIGINT - 1n) return null
  return parsed
}

export function formatBigIntMinorMoney(
  cents: string | number | bigint | null | undefined,
  currencyCode = 'usd',
  minorDigits = 2,
  options?: { unpricedLabel?: string; compactWhole?: boolean }
): string {
  const unpriced = options?.unpricedLabel ?? 'Pending quote'
  const parsed = parseMinorCentsBigInt(cents)
  if (parsed === null) return unpriced

  const digits =
    Number.isInteger(minorDigits) && minorDigits >= 0 && minorDigits <= 6
      ? minorDigits
      : 2
  const code = (currencyCode || 'usd').trim().toLowerCase()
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

export function formatUnifiedOrderStatusBadge(status: string): {
  label: string
  variant: 'success' | 'dark' | 'warning' | 'danger' | 'neutral'
} {
  switch (status.trim().toLowerCase()) {
    case 'delivered':
    case 'completed':
      return { label: 'Delivered', variant: 'success' }
    case 'shipping':
    case 'shipped':
      return { label: 'Shipped', variant: 'dark' }
    case 'ready':
      return { label: 'Ready to Ship', variant: 'warning' }
    case 'active':
      return { label: 'In Progress', variant: 'neutral' }
    case 'cancelled':
    case 'canceled':
      return { label: 'Cancelled', variant: 'danger' }
    default:
      return { label: 'Processing', variant: 'neutral' }
  }
}

export function formatPaidRatioLabel(paidRatioBps: number | null): string {
  if (paidRatioBps === null || !Number.isFinite(paidRatioBps)) return 'Pending quote'
  const pct = paidRatioBps / 100
  if (Number.isInteger(pct)) return `${pct}%`
  return `${pct.toFixed(1)}%`
}

export interface UnifiedOrderPaymentSummary {
  productTotalText: string
  shippingFeeText: string
  grandTotalText: string
  /** Strictly sourced from authoritative `order.total_paid_cents` — NEVER summed with `payments[]`. */
  netPaidText: string
  balanceText: string
  isUnpriced: boolean
  isSettled: boolean
  hasShippingBalanceOnly: boolean
  hasShippingFee: boolean
  paymentStateLabel: string
  paymentStateVariant: 'success' | 'warning' | 'neutral'
}

export function summarizeUnifiedOrderPayments(
  order: Pick<
    StoreUnifiedOrderSummary,
    | 'currency_code'
    | 'minor_digits'
    | 'product_total_cents'
    | 'shipping_fee_cents'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'balance_cents'
    | 'payment_status'
  >
): UnifiedOrderPaymentSummary {
  const productTotal = parseMinorCentsBigInt(order.product_total_cents)
  const shippingFee = parseMinorCentsBigInt(order.shipping_fee_cents) ?? 0n
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const netPaid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n
  const balance = parseMinorCentsBigInt(order.balance_cents)

  const isUnpriced = grandTotal === null
  const isSettled =
    !isUnpriced &&
    (order.payment_status === 'paid_in_full' ||
      (order.payment_status === undefined && balance !== null && balance <= 0n))
  const hasShippingFee = shippingFee > 0n
  const hasShippingBalanceOnly =
    !isUnpriced &&
    !isSettled &&
    productTotal !== null &&
    productTotal > 0n &&
    netPaid >= productTotal &&
    hasShippingFee

  const paymentStateLabel = isUnpriced
    ? 'Quote in Review'
    : order.payment_status === 'paid_in_full' || isSettled
      ? 'Paid in Full'
      : order.payment_status === 'partially_paid' || (order.payment_status === undefined && netPaid > 0n)
        ? 'Partially Paid'
        : 'Unpaid'
  const paymentStateVariant: 'success' | 'warning' | 'neutral' = isUnpriced
    ? 'neutral'
    : isSettled
      ? 'success'
      : 'warning'

  return {
    productTotalText: formatBigIntMinorMoney(
      productTotal,
      order.currency_code,
      order.minor_digits
    ),
    shippingFeeText:
      shippingFee === 0n
        ? 'Complimentary'
        : formatBigIntMinorMoney(shippingFee, order.currency_code, order.minor_digits),
    grandTotalText: formatBigIntMinorMoney(
      grandTotal,
      order.currency_code,
      order.minor_digits
    ),
    netPaidText: formatBigIntMinorMoney(netPaid, order.currency_code, order.minor_digits),
    balanceText: isUnpriced
      ? 'Pending quote'
      : isSettled
        ? '$0.00'
        : formatBigIntMinorMoney(balance, order.currency_code, order.minor_digits),
    isUnpriced,
    isSettled,
    hasShippingBalanceOnly,
    hasShippingFee,
    paymentStateLabel,
    paymentStateVariant,
  }
}

export interface UnifiedOrderThresholdDisplayItem {
  stageNo: 1 | 2 | 3 | 4
  label: string
  thresholdText: string
  ratioLabel: string
  isMet: boolean
  shortfallText: string
}

export interface UnifiedOrderMilestoneStep {
  stage: StudioStage
  label: string
  timestamp: string | null
  state: 'completed' | 'current' | 'upcoming'
}

export interface UnifiedOrderStageMediaVersion {
  versionNo: number
  media: StudioMedia[]
}

export interface UnifiedOrderStageMediaGroup {
  stage: OrderStageMediaBucket | StoreMediaStage
  label: string
  /** Published versions sorted newest-first (descending versionNo). */
  versions: UnifiedOrderStageMediaVersion[]
  /** Media of the default (latest) version. */
  media: StudioMedia[]
}

export function resolveSelectedStageMediaVersion(
  group: UnifiedOrderStageMediaGroup,
  selectedVersionNo?: number | null
): UnifiedOrderStageMediaVersion {
  if (typeof selectedVersionNo === 'number') {
    const matched = group.versions.find((v) => v.versionNo === selectedVersionNo)
    if (matched) return matched
  }
  return group.versions[0]
}

export interface UnifiedOrderDisplayLineItem {
  title: string
  sku: string | null
  quantity: string
  thumbnail: string | null
  isGenericCustomProduct: boolean
}

export function formatStandardOrderPaymentLabel(
  order: Pick<
    StoreUnifiedOrderSummary,
    'grand_total_cents' | 'total_paid_cents' | 'balance_cents' | 'payment_status'
  >
): { label: string; variant: 'success' | 'warning' | 'neutral' } {
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const netPaid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n
  const balance = parseMinorCentsBigInt(order.balance_cents)

  if (grandTotal === null) {
    return { label: 'Pending', variant: 'neutral' }
  }
  const isPaid =
    order.payment_status === 'paid_in_full' ||
    (order.payment_status === undefined && balance !== null && balance <= 0n)
  if (isPaid) {
    return { label: 'Paid', variant: 'success' }
  }
  if (
    order.payment_status === 'partially_paid' ||
    (order.payment_status === undefined && netPaid > 0n)
  ) {
    return { label: 'Partially Paid', variant: 'warning' }
  }
  return { label: 'Unpaid', variant: 'warning' }
}

export function formatStandardOrderPriceSummary(
  order: Pick<
    StoreUnifiedOrderSummary,
    | 'currency_code'
    | 'minor_digits'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'balance_cents'
    | 'payment_status'
  >
): string {
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const payment = formatStandardOrderPaymentLabel(order)
  if (grandTotal === null) return payment.label
  const totalText = formatBigIntMinorMoney(
    grandTotal,
    order.currency_code,
    order.minor_digits
  )
  return `${totalText} · ${payment.label}`
}

export function formatBespokeProgressPercent(
  order: Pick<
    StoreUnifiedOrderSummary,
    'grand_total_cents' | 'total_paid_cents' | 'balance_cents' | 'paid_ratio_bps' | 'payment_status'
  >
): string {
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const netPaid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n
  const balance = parseMinorCentsBigInt(order.balance_cents)
  if (grandTotal === null) return 'Pending quote'
  const isSettled =
    order.payment_status === 'paid_in_full' ||
    (grandTotal > 0n && netPaid >= grandTotal) ||
    (balance !== null && balance <= 0n)
  if (isSettled) return '100%'
  return formatPaidRatioLabel(order.paid_ratio_bps)
}

export function formatBespokePaymentSummaryLine(
  order: Pick<
    StoreUnifiedOrderSummary,
    | 'currency_code'
    | 'minor_digits'
    | 'grand_total_cents'
    | 'total_paid_cents'
    | 'balance_cents'
    | 'payment_status'
  >
): string {
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const netPaid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n
  const balance = parseMinorCentsBigInt(order.balance_cents)

  if (grandTotal === null) return 'Pending quote'

  const grandTotalText = formatBigIntMinorMoney(
    grandTotal,
    order.currency_code,
    order.minor_digits
  )
  const netPaidText = formatBigIntMinorMoney(
    netPaid,
    order.currency_code,
    order.minor_digits
  )

  const isSettled =
    order.payment_status === 'paid_in_full' ||
    (grandTotal > 0n && netPaid >= grandTotal) ||
    (balance !== null && balance <= 0n)

  if (isSettled) {
    const settledAmountText = netPaid > grandTotal ? netPaidText : grandTotalText
    return `${settledAmountText} paid in full`
  }

  const remainingCents =
    balance !== null && balance >= 0n
      ? balance
      : grandTotal > netPaid
        ? grandTotal - netPaid
        : 0n
  const remainingText = formatBigIntMinorMoney(
    remainingCents,
    order.currency_code,
    order.minor_digits
  )
  return `${netPaidText} paid of ${grandTotalText} · ${remainingText} remaining`
}

export interface UnifiedOrderDetailDisplay {
  fulfillmentMode: 'standard' | 'bespoke'
  coverUrl: string | null
  /** Strictly backend-provided safe `/product/...` path or null (never synthesized from handle). */
  productPublicUrl: string | null
  isGenericCustomProduct: boolean
  displayItems: UnifiedOrderDisplayLineItem[]
  refundedTotalText: string | null
  refundPayments: StoreOrderPayment[]
  standardPaymentLabel: string
  standardPaymentVariant: 'success' | 'warning' | 'neutral'
  standardPriceSummary: string
  bespokeProgressPercentLabel: string | null
  bespokePaymentSummaryLine: string | null
  showBespokeProgress: boolean
  /** Always false on customer storefront: 4-stage reference thresholds are Admin-only. */
  showThresholds: boolean
  showMilestones: boolean
  showStageMedia: boolean
  paidProgressHeadline: string | null
  barFillPercent: number
  thresholds: UnifiedOrderThresholdDisplayItem[]
  milestones: UnifiedOrderMilestoneStep[]
  stageMediaGroups: UnifiedOrderStageMediaGroup[]
  paymentSummary: UnifiedOrderPaymentSummary
  /** Historical payment line items for transparency only (never summed with main-table total_paid_cents). */
  payments: StoreOrderPayment[]
  /** Empty in read-only staff preview or when no valid `/pay/...` path exists. */
  pendingPayments: StorePendingPayment[]
}

export function sanitizeUnifiedOrderForPreview(
  order: StoreUnifiedOrderDetail
): StoreUnifiedOrderDetail {
  const previewUrl = toSafePreviewMediaUrl(order.preview_url)
  const productThumbnail = toSafePreviewMediaUrl(order.product_thumbnail)
  const productPublicUrl = getSafeStoreProductPublicUrl(order)
  const lineItems = Array.isArray(order.line_items)
    ? order.line_items.map((item) => ({
        ...item,
        product_thumbnail: toSafePreviewMediaUrl(item.product_thumbnail),
      }))
    : order.line_items
  let stageMediaGroups: StoreStageMediaGroup[] | undefined
  if (Array.isArray(order.stage_media_groups)) {
    const byBucket = new Map<OrderStageMediaBucket, StoreStageMediaGroup['versions']>()
    for (const rawGroup of order.stage_media_groups) {
      if (!rawGroup || !(ORDER_STAGE_MEDIA_BUCKETS as readonly string[]).includes(rawGroup.bucket)) {
        continue
      }
      const versions: StoreStageMediaGroup['versions'] = []
      if (Array.isArray(rawGroup.versions)) {
        for (const rawVer of rawGroup.versions) {
          if (
            !rawVer ||
            typeof rawVer.version_no !== 'number' ||
            !Number.isSafeInteger(rawVer.version_no) ||
            rawVer.version_no < 1 ||
            !Array.isArray(rawVer.media)
          ) {
            continue
          }
          const safeMedia = rawVer.media
            .map((item) => {
              const safeUrl = toSafePreviewMediaUrl(item.url)
              if (!safeUrl || (item.type !== 'image' && item.type !== 'video')) return null
              return { type: item.type, url: safeUrl, version_no: rawVer.version_no }
            })
            .filter(
              (item): item is { type: 'image' | 'video'; url: string; version_no: number } =>
                item !== null
            )
          if (safeMedia.length > 0) {
            versions.push({ version_no: rawVer.version_no, media: safeMedia })
          }
        }
      }
      versions.sort((a, b) => b.version_no - a.version_no)
      byBucket.set(rawGroup.bucket, versions)
    }
    stageMediaGroups = ORDER_STAGE_MEDIA_BUCKETS.map((bucket) => ({
      bucket,
      versions: byBucket.get(bucket) ?? [],
    }))
  }
  if (order.fulfillment_mode === 'standard') {
    return {
      ...order,
      preview_url: previewUrl,
      product_thumbnail: productThumbnail,
      product_public_url: productPublicUrl,
      line_items: lineItems,
      pending_payments: [],
      stage_media_groups: stageMediaGroups?.filter(group => group.versions.length > 0),
    }
  }
  const stageMedia = {} as Record<StoreMediaStage, StudioMedia[]>
  for (const stage of storeMediaStages) {
    const items = Array.isArray(order.stage_media?.[stage]) ? order.stage_media[stage] : []
    stageMedia[stage] = items
      .map((item) => {
        const safeUrl = toSafePreviewMediaUrl(item.url)
        return safeUrl ? { type: item.type, url: safeUrl } : null
      })
      .filter((item): item is StudioMedia => item !== null)
  }
  return {
    ...order,
    preview_url: previewUrl,
    product_thumbnail: productThumbnail,
    product_public_url: productPublicUrl,
    line_items: lineItems,
    pending_payments: [],
    stage_media: stageMedia,
    ...(stageMediaGroups !== undefined ? { stage_media_groups: stageMediaGroups } : {}),
  }
}

function buildDisplayLineItems(
  order: StoreUnifiedOrderDetail
): UnifiedOrderDisplayLineItem[] {
  if (Array.isArray(order.line_items) && order.line_items.length > 0) {
    return order.line_items.map((item) => ({
      title: formatVariantTitleDisplay(item.product_title) || item.product_title,
      sku: item.sku ?? null,
      quantity: item.quantity,
      thumbnail: item.product_thumbnail ?? null,
      isGenericCustomProduct: item.is_generic_custom_product === true,
    }))
  }
  return (order.items || []).map((item) => ({
    title: formatVariantTitleDisplay(item.title) || item.title,
    sku: item.sku ?? null,
    quantity: item.quantity,
    thumbnail: null,
    isGenericCustomProduct: false,
  }))
}

function computeRefundedTotalText(
  order: Pick<StoreUnifiedOrderDetail, 'payments' | 'currency_code' | 'minor_digits'>
): string | null {
  let refunded = 0n
  for (const entry of order.payments || []) {
    if (entry.kind !== 'refunded') continue
    const amt = parseMinorCentsBigInt(entry.amount_cents)
    if (amt !== null && amt > 0n) refunded += amt
  }
  if (refunded <= 0n) return null
  return formatBigIntMinorMoney(refunded, order.currency_code, order.minor_digits)
}

export function projectUnifiedOrderDisplay(
  rawOrder: StoreUnifiedOrderDetail,
  options: { readOnlyPreview: boolean }
): UnifiedOrderDetailDisplay {
  const order = options.readOnlyPreview
    ? sanitizeUnifiedOrderForPreview(rawOrder)
    : rawOrder
  const paymentSummary = summarizeUnifiedOrderPayments(order)
  const pendingPayments = options.readOnlyPreview
    ? []
    : order.pending_payments.filter((item) => isSafeStorePaymentPath(item.payment_path))
  const coverUrl = resolveUnifiedOrderCoverUrl(order)
  const productPublicUrl = getSafeStoreProductPublicUrl(order)
  const isGenericCustomProduct = order.is_generic_custom_product === true
  const displayItems = buildDisplayLineItems(order)
  const refundedTotalText = computeRefundedTotalText(order)
  const refundPayments = (order.payments || []).filter((p) => p.kind === 'refunded')
  const standardPayment = formatStandardOrderPaymentLabel(order)
  const standardPriceSummary = formatStandardOrderPriceSummary(order)

  const stageMediaGroups: UnifiedOrderStageMediaGroup[] = []

  // Prefer versioned 5-bucket stage_media_groups when present; strip any non-public fields.
  if (Array.isArray(order.stage_media_groups)) {
    const byBucket = new Map<OrderStageMediaBucket, UnifiedOrderStageMediaVersion[]>()
    for (const rawGroup of order.stage_media_groups) {
      if (!rawGroup || !(ORDER_STAGE_MEDIA_BUCKETS as readonly string[]).includes(rawGroup.bucket)) {
        continue
      }
      const versions: UnifiedOrderStageMediaVersion[] = []
      if (Array.isArray(rawGroup.versions)) {
        for (const rawVer of rawGroup.versions) {
          if (
            !rawVer ||
            typeof rawVer.version_no !== 'number' ||
            !Number.isSafeInteger(rawVer.version_no) ||
            rawVer.version_no < 1 ||
            !Array.isArray(rawVer.media)
          ) {
            continue
          }
          const cleanMedia: StudioMedia[] = []
          for (const item of rawVer.media) {
            if (
              !item ||
              (item.type !== 'image' && item.type !== 'video') ||
              typeof item.url !== 'string' ||
              !item.url.trim()
            ) {
              continue
            }
            cleanMedia.push({ type: item.type, url: item.url })
          }
          if (cleanMedia.length > 0) {
            versions.push({ versionNo: rawVer.version_no, media: cleanMedia })
          }
        }
      }
      versions.sort((a, b) => b.versionNo - a.versionNo)
      if (versions.length > 0) {
        byBucket.set(rawGroup.bucket, versions)
      }
    }

    for (const bucket of orderMediaBuckets(order.fulfillment_mode)) {
      const versions = byBucket.get(bucket)
      if (versions && versions.length > 0) {
        stageMediaGroups.push({
          stage: bucket,
          label: UNIFIED_STAGE_MEDIA_BUCKET_LABELS[bucket],
          versions,
          media: versions[0].media,
        })
      }
    }
  }

  if (order.fulfillment_mode === 'standard') {
    return {
      fulfillmentMode: 'standard',
      coverUrl,
      productPublicUrl,
      isGenericCustomProduct,
      displayItems,
      refundedTotalText,
      refundPayments,
      standardPaymentLabel: standardPayment.label,
      standardPaymentVariant: standardPayment.variant,
      standardPriceSummary,
      bespokeProgressPercentLabel: null,
      bespokePaymentSummaryLine: null,
      showBespokeProgress: false,
      showThresholds: false,
      showMilestones: false,
      showStageMedia: stageMediaGroups.length > 0,
      paidProgressHeadline: null,
      barFillPercent: 0,
      thresholds: [],
      milestones: [],
      stageMediaGroups,
      paymentSummary,
      payments: order.payments,
      pendingPayments,
    }
  }

  // Bespoke projections (4-stage decimal reference thresholds are Admin-only and omitted on storefront)
  const grandTotal = parseMinorCentsBigInt(order.grand_total_cents)
  const netPaid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n

  const bespokeProgressPercentLabel = formatBespokeProgressPercent(order)
  const bespokePaymentSummaryLine = formatBespokePaymentSummaryLine(order)
  const paidProgressHeadline = bespokeProgressPercentLabel

  let barFillPercent = 0
  if (grandTotal !== null && grandTotal > 0n && netPaid > 0n) {
    if (netPaid >= grandTotal) {
      barFillPercent = 100
    } else {
      const bps = (netPaid * 10_000n + grandTotal / 2n) / grandTotal
      barFillPercent = Math.max(0, Math.min(100, Number(bps) / 100))
    }
  } else if (order.paid_ratio_bps !== null && order.paid_ratio_bps > 0) {
    barFillPercent = Math.max(0, Math.min(100, Math.round(order.paid_ratio_bps / 100)))
  }

  const currentIdx = order.current_stage
    ? studioStages.indexOf(order.current_stage)
    : -1
  const milestones: UnifiedOrderMilestoneStep[] = studioStages.map((stage, idx) => {
    const timestamp = order.milestones?.[stage] ?? null
    const state: UnifiedOrderMilestoneStep['state'] =
      currentIdx === idx
        ? 'current'
        : currentIdx > idx || (currentIdx === -1 && Boolean(timestamp))
          ? 'completed'
          : 'upcoming'
    return {
      stage,
      label: UNIFIED_STAGE_LABELS[stage],
      timestamp,
      state,
    }
  })

  // Fallback to legacy flat 4-stage stage_media when stage_media_groups is absent or empty.
  if (stageMediaGroups.length === 0) {
    for (const stage of storeMediaStages) {
      const rawList = Array.isArray(order.stage_media?.[stage]) ? order.stage_media[stage] : []
      const media: StudioMedia[] = rawList
        .filter(
          (item) =>
            Boolean(item) &&
            (item.type === 'image' || item.type === 'video') &&
            typeof item.url === 'string' &&
            Boolean(item.url.trim())
        )
        .map((item) => ({ type: item.type, url: item.url }))
      if (media.length > 0) {
        stageMediaGroups.push({
          stage,
          label: UNIFIED_MEDIA_STAGE_LABELS[stage],
          versions: [{ versionNo: 1, media }],
          media,
        })
      }
    }
  }

  return {
    fulfillmentMode: 'bespoke',
    coverUrl,
    productPublicUrl,
    isGenericCustomProduct,
    displayItems,
    refundedTotalText,
    refundPayments,
    standardPaymentLabel: standardPayment.label,
    standardPaymentVariant: standardPayment.variant,
    standardPriceSummary,
    bespokeProgressPercentLabel,
    bespokePaymentSummaryLine,
    showBespokeProgress: true,
    showThresholds: false,
    showMilestones: true,
    showStageMedia: stageMediaGroups.length > 0,
    paidProgressHeadline,
    barFillPercent,
    thresholds: [],
    milestones,
    stageMediaGroups,
    paymentSummary,
    payments: order.payments,
    pendingPayments,
  }
}

export interface UnifiedOverviewCurrencyTotal {
  currencyCode: string
  minorDigits: number
  netPaidCents: bigint
  balanceCents: bigint
}

/**
 * Aggregates per-currency totals across a list of unified order summaries using exact BigInt math,
 * never mixing currencies and never double-counting payment records.
 */
export function aggregateUnifiedOrderCurrencies(
  orders: readonly StoreUnifiedOrderSummary[]
): UnifiedOverviewCurrencyTotal[] {
  const byCurrency = new Map<string, UnifiedOverviewCurrencyTotal>()
  for (const order of orders) {
    const code = (order.currency_code || 'usd').trim().toUpperCase()
    const paid = parseMinorCentsBigInt(order.total_paid_cents) ?? 0n
    const balance = parseMinorCentsBigInt(order.balance_cents) ?? 0n
    const existing = byCurrency.get(code)
    if (existing) {
      existing.netPaidCents += paid
      existing.balanceCents += balance
    } else {
      byCurrency.set(code, {
        currencyCode: code,
        minorDigits: order.minor_digits,
        netPaidCents: paid,
        balanceCents: balance,
      })
    }
  }
  return [...byCurrency.values()]
}
