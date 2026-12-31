'use client'

import * as React from 'react'
import { AlertTriangle, Gem, User } from 'lucide-react'
import type { PaymentBillDetail } from '@d4u/contracts'
import type { CustomOrderDetailResponse } from '@/lib/admin-types'
import type {
  NativeMedusaOrderDetail,
  OrderCenterDetailWithFinance,
} from '@/lib/phase4-orders-api'
import {
  DEFAULT_CUSTOM_PHYSICAL_SKU,
  formatMinorAmount,
  translateFulfillmentStatus,
  translateOrderStatus,
  translatePaymentStatus,
} from '@/lib/format'
import type { AdminLocale } from '@/lib/i18n'
import {
  displayOrUnfilled,
  getBillPaymentMethodLabel,
  getSafeReferenceImageUrl,
} from '@/lib/payment-bills-helpers'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { formatOrderSourceLabel, PaymentPoolBar } from './order-visuals'

function SafeReferenceThumb({
  url,
  alt,
  emptyLabel,
}: {
  url: string | null | undefined
  alt: string
  emptyLabel: string
}) {
  const safeUrl = React.useMemo(() => getSafeReferenceImageUrl(url), [url])
  const [failed, setFailed] = React.useState(false)

  React.useEffect(() => {
    setFailed(false)
  }, [safeUrl])

  if (!safeUrl || failed) {
    return (
      <div
        className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted text-muted-foreground"
        data-testid="order-self-serve-thumb-placeholder"
      >
        <Gem className="h-5 w-5 opacity-60" />
        <span className="mt-1 text-[10px]">{emptyLabel}</span>
      </div>
    )
  }

  return (
    <div className="h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={safeUrl}
        alt={alt}
        className="h-full w-full object-cover"
        onError={() => setFailed(true)}
        data-testid="order-self-serve-thumb-img"
      />
    </div>
  )
}

function readSpecString(
  spec: Record<string, unknown> | null | undefined,
  key: string
): string | null {
  if (!spec) return null
  const val = spec[key]
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

function sanitizeReferenceSku(sku: string | null | undefined): string | null {
  if (!sku || typeof sku !== 'string') return null
  const trimmed = sku.trim()
  if (!trimmed || trimmed.toUpperCase() === DEFAULT_CUSTOM_PHYSICAL_SKU) {
    return null
  }
  return trimmed
}

export type SupplementaryOrderLoadIssue = 'failed' | 'mismatch' | null

export function SelfServeOrderReadOnlyPanel({
  orderCenterDetail,
  depositBill,
  customDetail,
  nativeOrder,
  supplementaryLoadIssue = null,
  locale,
  t,
}: {
  orderCenterDetail: OrderCenterDetailWithFinance
  depositBill?: PaymentBillDetail | null
  customDetail?: CustomOrderDetailResponse | null
  nativeOrder?: NativeMedusaOrderDetail | null
  supplementaryLoadIssue?: SupplementaryOrderLoadIssue
  locale: AdminLocale
  t: (zh: string, en: string) => string
}) {
  const isSelfServe = orderCenterDetail.source === 'storefront_self_serve'
  const sourceBadgeLabel = isSelfServe
    ? t('高定自助定金', 'Self-Serve Deposit')
    : formatOrderSourceLabel(orderCenterDetail.source, t)

  const deposit = isSelfServe ? (depositBill?.self_serve_deposit ?? null) : null
  const specRaw = (customDetail?.order.spec_json ?? null) as Record<string, unknown> | null

  const refThumbUrl =
    deposit?.reference_product_thumbnail_url ??
    readSpecString(specRaw, 'thumbnail') ??
    customDetail?.order.spec_json?.reference_image_urls?.[0] ??
    nativeOrder?.items?.[0]?.thumbnail ??
    null
  const refTitle =
    deposit?.reference_product_title ??
    readSpecString(specRaw, 'product_title') ??
    customDetail?.order.title ??
    nativeOrder?.items?.[0]?.title ??
    null
  const refSku = sanitizeReferenceSku(
    deposit?.reference_product_sku ??
      readSpecString(specRaw, 'product_sku') ??
      nativeOrder?.items?.[0]?.variant_sku
  )

  const nativeCustomerName = [
    nativeOrder?.customer?.first_name,
    nativeOrder?.customer?.last_name,
  ]
    .filter(Boolean)
    .join(' ')
    .trim()
  const customerName = (isSelfServe ? depositBill?.customer_name : null) || nativeCustomerName || null
  const customerEmail =
    deposit?.customer_email ??
    (isSelfServe ? depositBill?.recipient_email : null) ??
    customDetail?.order.customer_email ??
    nativeOrder?.email ??
    nativeOrder?.customer?.email ??
    null
  const customerPhone =
    deposit?.customer_phone ?? nativeOrder?.shipping_address?.phone ?? null
  const preferredContact =
    deposit?.preferred_contact ?? readSpecString(specRaw, 'preferred_contact')
  const metalPreference =
    deposit?.metal_preference ??
    readSpecString(specRaw, 'metal_preference') ??
    customDetail?.order.spec_json?.metal_type ??
    null
  const sizeNote =
    deposit?.size_note ??
    readSpecString(specRaw, 'size_note') ??
    customDetail?.order.spec_json?.ring_size_or_dimension ??
    null
  const customizationNotes =
    deposit?.customization_notes ??
    (isSelfServe ? depositBill?.note : null) ??
    readSpecString(specRaw, 'notes') ??
    customDetail?.order.spec_json?.note ??
    null

  const unpricedLabel = t('待核对', 'Unpriced')
  const unavailableFieldLabel = t('资料暂时无法加载', 'Temporarily unavailable')
  const renderField = (val: string | null | undefined) => {
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
    if (supplementaryLoadIssue) return unavailableFieldLabel
    return displayOrUnfilled(val, locale)
  }

  return (
    <div className="space-y-4" data-testid="order-self-serve-readonly-panel">
      {/* P2-2: Explicit load failure / ownership mismatch banner (never silently mask errors as 未填写) */}
      {supplementaryLoadIssue && (
        <Alert variant="warning" data-testid="order-self-serve-load-warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>
            {supplementaryLoadIssue === 'mismatch'
              ? t('关联定制资料核验不一致', 'Linked Details Mismatch')
              : t('定制资料暂时无法加载', 'Customization Details Unavailable')}
          </AlertTitle>
          <AlertDescription className="text-xs">
            {supplementaryLoadIssue === 'mismatch'
              ? t(
                  '返回的参考款或客户定制资料与当前订单归属不匹配，已拦截展示，请刷新后重试。',
                  'Returned reference or customer brief details did not match this order and were hidden. Please refresh.'
                )
              : t(
                  '参考款与客户定制需求资料暂时无法加载，以下缺失项并非客户未填写，请稍后刷新重试。',
                  'Reference design and customization brief are temporarily unavailable. Missing fields below do not mean the customer left them blank.'
                )}
          </AlertDescription>
        </Alert>
      )}

      {/* Unified Ledger Financial Summary */}
      <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/30 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-muted-foreground">
              {t('订单账本汇总', 'Order Financial Summary')}
            </span>
            <Badge
              variant="outline"
              className="text-[11px] border-[#0B0B0B]/20 bg-white text-[#0B0B0B] dark:border-border dark:bg-background dark:text-foreground"
              data-testid="order-panel-source-badge"
            >
              {sourceBadgeLabel}
            </Badge>
            {orderCenterDetail.allowed_actions.length === 0 && (
              <Badge variant="muted" className="text-[11px]" data-testid="order-readonly-badge">
                {t('只读', 'Read-Only')}
              </Badge>
            )}
          </div>
          <Badge variant="outline">
            {translateOrderStatus(orderCenterDetail.order_status, locale)}
          </Badge>
        </div>

        {orderCenterDetail.amounts && orderCenterDetail.minor_digits !== null ? (
          <>
            <PaymentPoolBar
              netMinor={orderCenterDetail.amounts.net_minor}
              totalMinor={orderCenterDetail.amounts.total_minor}
              refundedMinor={orderCenterDetail.amounts.refunded_minor}
              currencyCode={orderCenterDetail.currency_code}
              minorDigits={orderCenterDetail.minor_digits}
              unpricedLabel={unpricedLabel}
              refundedLabelPrefix={t('已退', 'Refunded')}
            />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 text-[11px] tabular-nums text-muted-foreground border-t border-[#E5E2DC] dark:border-border">
              <div>
                <div>{t('预估总额', 'Order Total')}</div>
                <div className="text-foreground font-semibold mt-0.5">
                  {formatMinorAmount(
                    orderCenterDetail.amounts.total_minor,
                    orderCenterDetail.currency_code,
                    orderCenterDetail.minor_digits
                  )}
                </div>
              </div>
              <div>
                <div>{t('累计实收', 'Captured')}</div>
                <div className="text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
                  {formatMinorAmount(
                    orderCenterDetail.amounts.captured_minor,
                    orderCenterDetail.currency_code,
                    orderCenterDetail.minor_digits
                  )}
                </div>
              </div>
              <div>
                <div>{t('累计已退', 'Refunded')}</div>
                <div className="text-foreground font-semibold mt-0.5">
                  {formatMinorAmount(
                    orderCenterDetail.amounts.refunded_minor,
                    orderCenterDetail.currency_code,
                    orderCenterDetail.minor_digits
                  )}
                </div>
              </div>
              <div>
                <div>{t('净收金额', 'Net')}</div>
                <div className="text-foreground font-semibold mt-0.5">
                  {formatMinorAmount(
                    orderCenterDetail.amounts.net_minor,
                    orderCenterDetail.currency_code,
                    orderCenterDetail.minor_digits
                  )}
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="text-xs text-amber-700 dark:text-amber-400 font-medium">
            {t('该订单金额待核对', 'Order amounts pending review')}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <Badge variant="outline">
            {t('履约', 'Fulfillment')}:{' '}
            {translateFulfillmentStatus(orderCenterDetail.fulfillment_status, locale)}
          </Badge>
          <Badge variant="outline">
            {t('支付', 'Payment')}:{' '}
            {translatePaymentStatus(orderCenterDetail.payment_status, locale)}
          </Badge>
          {isSelfServe && depositBill && (
            <Badge variant="muted">
              {t('定金方式', 'Deposit Method')}: {getBillPaymentMethodLabel(depositBill, locale)}
            </Badge>
          )}
          {orderCenterDetail.risk_status === 'review' && (
            <Badge variant="warning">{t('风控复核', 'Risk Review')}</Badge>
          )}
        </div>
      </div>

      {/* Reference Design Card */}
      <div
        className="rounded-xl border border-[#E5E2DC] dark:border-border bg-background p-4 space-y-3"
        data-testid="order-self-serve-reference-card"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Gem className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{t('参考款信息', 'Reference Design')}</span>
        </div>
        <div className="flex items-start gap-3.5">
          <SafeReferenceThumb
            url={refThumbUrl}
            alt={displayOrUnfilled(refTitle, locale)}
            emptyLabel={t('暂无参考图', 'No image')}
          />
          <div className="min-w-0 flex-1 space-y-2 text-xs">
            <div>
              <div className="text-[11px] text-muted-foreground">
                {t('参考款标题', 'Reference Title')}
              </div>
              <div
                className="font-semibold text-foreground break-words mt-0.5"
                data-testid="order-self-serve-ref-title"
              >
                {renderField(refTitle)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">
                {t('参考款货号（SKU）', 'Reference SKU')}
              </div>
              <div
                className="font-mono text-foreground mt-0.5 break-all"
                data-testid="order-self-serve-ref-sku"
              >
                {renderField(refSku)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Customer & Customization Brief Card */}
      <div
        className="rounded-xl border border-[#E5E2DC] dark:border-border bg-background p-4 space-y-3.5"
        data-testid="order-self-serve-brief-card"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <User className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{t('客户与定制需求', 'Customer & Customization Brief')}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('客户姓名', 'Customer Name')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-words"
              data-testid="order-self-serve-customer-name"
            >
              {renderField(customerName)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('客户邮箱', 'Email')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-all"
              data-testid="order-self-serve-customer-email"
            >
              {renderField(customerEmail)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('联系电话', 'Phone')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-words tabular-nums"
              data-testid="order-self-serve-customer-phone"
            >
              {renderField(customerPhone)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('首选联系方式', 'Preferred Contact')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-words"
              data-testid="order-self-serve-preferred-contact"
            >
              {renderField(preferredContact)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('材质偏好', 'Metal Preference')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-words"
              data-testid="order-self-serve-metal-preference"
            >
              {renderField(metalPreference)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">
              {t('尺寸说明', 'Size Note')}
            </div>
            <div
              className="font-medium text-foreground mt-0.5 break-words"
              data-testid="order-self-serve-size-note"
            >
              {renderField(sizeNote)}
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-[#E5E2DC] dark:border-border text-xs">
          <div className="text-[11px] text-muted-foreground">
            {t('客户定制备注', 'Customization Notes')}
          </div>
          <div
            className="mt-1 rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/70 dark:bg-muted/30 p-3 whitespace-pre-wrap break-words text-foreground leading-relaxed"
            data-testid="order-self-serve-notes"
          >
            {renderField(customizationNotes)}
          </div>
        </div>
      </div>
    </div>
  )
}
