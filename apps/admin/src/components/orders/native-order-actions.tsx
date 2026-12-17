'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  PackageCheck,
  RotateCcw,
  Truck,
} from 'lucide-react'
import {
  buildStableRefundAttemptSignature,
  canPerformNativeStandardWrite,
  classifyFulfillmentState,
  COMMON_SHIPPING_CARRIERS,
  evaluateNativeOrderCancelEligibility,
  extractRefundablePayments,
  formatMinorToInput,
  formatPhase4OrderError,
  NativeOrderPartialFulfillError,
  phase4OrdersApi,
  validateNativeRefundInput,
  validateShipmentInput,
  type NativeMedusaOrderDetail,
  type RefundableNativePayment,
} from '@/lib/phase4-orders-api'
import type { OrderCenterDetail } from '@/lib/admin-types'
import { formatDateTime, formatMinorAmount, generateIdempotencyKey } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from './order-visuals'

interface NativeOrderActionsProps {
  orderKind: 'standard' | 'custom' | 'invoice'
  orderNo: string
  nativeOrder: NativeMedusaOrderDetail
  orderCenterDetail: OrderCenterDetail
  onOrderMutated: (updatedNativeOrder?: NativeMedusaOrderDetail) => Promise<void> | void
}

export function NativeOrderActions({
  orderKind,
  orderNo,
  nativeOrder,
  orderCenterDetail,
  onOrderMutated,
}: NativeOrderActionsProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Hard guard: NEVER expose native standard fulfillment/refund/cancel on custom or legacy invoice orders
  const isStandardOrder = orderKind === 'standard'
  const canWrite = canPerformNativeStandardWrite(orderKind, permissions.isSuperAdmin)

  const fulfillmentState = React.useMemo(
    () => classifyFulfillmentState(nativeOrder, orderCenterDetail),
    [nativeOrder, orderCenterDetail]
  )

  const cancelEligibility = React.useMemo(
    () => evaluateNativeOrderCancelEligibility(nativeOrder, orderCenterDetail, locale),
    [nativeOrder, orderCenterDetail, locale]
  )

  const payments = React.useMemo(
    () => extractRefundablePayments(nativeOrder, orderCenterDetail.minor_digits, locale),
    [nativeOrder, orderCenterDetail.minor_digits, locale]
  )

  const refundablePayments = React.useMemo(
    () => payments.filter(p => p.refundableMinor > 0),
    [payments]
  )

  // Shipment form state
  const [selectedFulfillmentId, setSelectedFulfillmentId] = React.useState<string>('')
  const [carrier, setCarrier] = React.useState<string>('DHL')
  const [trackingNumber, setTrackingNumber] = React.useState('')
  const [trackingUrl, setTrackingUrl] = React.useState('')
  const [noNotification, setNoNotification] = React.useState(false)
  const [shipError, setShipError] = React.useState<string | null>(null)
  const [shipSubmitting, setShipSubmitting] = React.useState(false)

  // Cancel dialog state
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false)
  const [cancelError, setCancelError] = React.useState<string | null>(null)
  const [cancelSubmitting, setCancelSubmitting] = React.useState(false)

  // Refund dialog state
  const [refundDialogOpen, setRefundDialogOpen] = React.useState(false)
  const [refundPaymentId, setRefundPaymentId] = React.useState<string>('')
  const [refundAmountInput, setRefundAmountInput] = React.useState<string>('')
  const [refundNote, setRefundNote] = React.useState<string>('')
  const [refundError, setRefundError] = React.useState<string | null>(null)
  const [refundSubmitting, setRefundSubmitting] = React.useState(false)

  // Concurrency mutex locks (prevent double-click duplicate fulfillments / cancels / refunds)
  const shipLockRef = React.useRef(false)
  const cancelLockRef = React.useRef(false)
  const refundLockRef = React.useRef(false)

  // Stable idempotency key per refund attempt (preserved across retries of same parameters)
  const refundIdempRef = React.useRef<{ signature: string; key: string } | null>(null)

  // Reset form state when switching to a different order
  React.useEffect(() => {
    setCarrier('DHL')
    setTrackingNumber('')
    setTrackingUrl('')
    setNoNotification(false)
    setShipError(null)
    setCancelDialogOpen(false)
    setCancelError(null)
    setRefundDialogOpen(false)
    setRefundError(null)
    setRefundNote('')
    refundIdempRef.current = null
  }, [nativeOrder.id])

  // Sync default unshipped fulfillment selection
  React.useEffect(() => {
    const firstUnshipped = fulfillmentState.unshippedFulfillments[0]?.id ?? ''
    setSelectedFulfillmentId(prev =>
      prev && fulfillmentState.unshippedFulfillments.some(f => f.id === prev)
        ? prev
        : firstUnshipped
    )
  }, [fulfillmentState.unshippedFulfillments])

  // Keep selected refund payment valid
  const selectedRefundPayment: RefundableNativePayment | null = React.useMemo(() => {
    if (refundablePayments.length === 0) return null
    return refundablePayments.find(p => p.id === refundPaymentId) ?? refundablePayments[0]
  }, [refundablePayments, refundPaymentId])

  const openRefundDialog = (preferredPaymentId?: string) => {
    const target =
      (preferredPaymentId && refundablePayments.find(p => p.id === preferredPaymentId)) ||
      refundablePayments[0] ||
      null
    if (!target) return
    setRefundPaymentId(target.id)
    setRefundAmountInput(formatMinorToInput(target.refundableMinor, target.minorDigits))
    setRefundNote('')
    setRefundError(null)
    refundIdempRef.current = null
    setRefundDialogOpen(true)
  }

  const handleSelectRefundPayment = (nextId: string) => {
    setRefundPaymentId(nextId)
    const found = refundablePayments.find(p => p.id === nextId)
    if (found) {
      setRefundAmountInput(formatMinorToInput(found.refundableMinor, found.minorDigits))
    }
    setRefundError(null)
    refundIdempRef.current = null
  }

  const handleFulfillAndShip = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || shipLockRef.current) return

    const validation = validateShipmentInput({
      carrier,
      trackingNumber,
      trackingUrl,
      locale,
    })
    if (!validation.ok) {
      setShipError(validation.error)
      return
    }

    const existingFulfillment =
      fulfillmentState.mode === 'ship_existing'
        ? fulfillmentState.unshippedFulfillments.find(f => f.id === selectedFulfillmentId) ??
          fulfillmentState.unshippedFulfillments[0] ??
          null
        : null

    shipLockRef.current = true
    setShipSubmitting(true)
    setShipError(null)
    try {
      const result = await phase4OrdersApi.fulfillAndShipNativeOrder({
        order: nativeOrder,
        existingFulfillment,
        carrier: validation.carrier,
        trackingNumber: validation.trackingNumber,
        trackingUrl: validation.trackingUrl,
        noNotification,
      })
      setTrackingNumber('')
      setTrackingUrl('')
      toast.success(
        result.createdNewFulfillment
          ? t('已创建发货单并标记已发货', 'Fulfillment created and marked shipped')
          : t('已补填单号并标记已发货', 'Tracking saved and marked shipped')
      )
      await onOrderMutated(result.order)
    } catch (err) {
      if (err instanceof NativeOrderPartialFulfillError) {
        // Step 1 succeeded, step 2 failed: refresh immediately so retry targets existing fulfillment
        setShipError(
          t(
            `发货单 ${err.createdFulfillmentId} 已创建，但标记发货失败：${formatPhase4OrderError(err, locale)}`,
            `Fulfillment ${err.createdFulfillmentId} was created, but marking shipped failed: ${formatPhase4OrderError(err, locale)}`
          )
        )
        await onOrderMutated(err.updatedOrder)
      } else {
        setShipError(formatPhase4OrderError(err, locale))
      }
    } finally {
      shipLockRef.current = false
      setShipSubmitting(false)
    }
  }

  const handleConfirmCancel = async () => {
    if (!canWrite || !cancelEligibility.allowed || cancelLockRef.current) return
    cancelLockRef.current = true
    setCancelSubmitting(true)
    setCancelError(null)
    try {
      const updated = await phase4OrdersApi.cancelNativeOrder(nativeOrder.id)
      setCancelDialogOpen(false)
      toast.success(t('订单已取消', 'Order cancelled'))
      await onOrderMutated(updated)
    } catch (err) {
      setCancelError(formatPhase4OrderError(err, locale))
    } finally {
      cancelLockRef.current = false
      setCancelSubmitting(false)
    }
  }

  const handleConfirmRefund = async () => {
    if (!canWrite || refundLockRef.current) return
    const validation = validateNativeRefundInput({
      payment: selectedRefundPayment,
      rawAmount: refundAmountInput,
      note: refundNote,
      locale,
    })
    if (!validation.ok || !selectedRefundPayment) {
      setRefundError(validation.ok ? t('请选择支付单', 'Select a payment') : validation.error)
      return
    }

    const signature = buildStableRefundAttemptSignature(
      selectedRefundPayment.id,
      validation.amountMinor,
      validation.note
    )
    if (!refundIdempRef.current || refundIdempRef.current.signature !== signature) {
      refundIdempRef.current = {
        signature,
        key: generateIdempotencyKey('natref'),
      }
    }
    const idempotencyKey = refundIdempRef.current.key

    refundLockRef.current = true
    setRefundSubmitting(true)
    setRefundError(null)
    try {
      await phase4OrdersApi.refundNativePayment(selectedRefundPayment.id, {
        amount: validation.amountMajor,
        note: validation.note || undefined,
        idempotency_key: idempotencyKey,
      })
      refundIdempRef.current = null
      setRefundDialogOpen(false)
      toast.success(
        t(
          `已原路退回 ${formatMinorAmount(validation.amountMinor, selectedRefundPayment.currencyCode, selectedRefundPayment.minorDigits)}`,
          `Refunded ${formatMinorAmount(validation.amountMinor, selectedRefundPayment.currencyCode, selectedRefundPayment.minorDigits)}`
        )
      )
      await onOrderMutated()
    } catch (err) {
      setRefundError(formatPhase4OrderError(err, locale))
    } finally {
      refundLockRef.current = false
      setRefundSubmitting(false)
    }
  }

  if (!isStandardOrder) return null

  const refundPreviewValidation = validateNativeRefundInput({
    payment: selectedRefundPayment,
    rawAmount: refundAmountInput,
    note: refundNote,
    locale,
  })

  return (
    <div className="space-y-4" data-testid="native-order-actions">
      <Separator />

      {/* Compact read-only notice for non-superadmin staff */}
      {!canWrite && (
        <div
          className="rounded-lg border border-border bg-[#fafafa] px-3 py-2 text-xs text-muted-foreground flex items-center gap-2"
          data-testid="native-actions-readonly-notice"
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span>
            {t(
              '当前账号为只读权限，现货订单发货、取消与退款仅限超级管理员操作。',
              'Read-only access: standard order fulfillment, cancellation, and refunds require Super Admin.'
            )}
          </span>
        </div>
      )}

      {/* 1. Fulfillment & Shipment Tracking Section */}
      <div className="space-y-2.5" data-testid="native-fulfillment-section">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Truck className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('发货与物流单号', 'Fulfillment & Tracking')}</span>
          </h4>
          {fulfillmentState.mode === 'all_shipped' && (
            <StatusDotPill tone="emerald" label={t('已全部发货', 'All Shipped')} />
          )}
          {fulfillmentState.mode === 'ship_existing' && (
            <StatusDotPill tone="amber" label={t('已配货待发', 'Packed · Unshipped')} />
          )}
          {fulfillmentState.mode === 'create_and_ship' && (
            <StatusDotPill tone="blue" label={t('待发货', 'Ready to Ship')} />
          )}
          {fulfillmentState.mode === 'canceled' && (
            <StatusDotPill tone="red" label={t('已取消', 'Cancelled')} />
          )}
        </div>

        {/* Existing Shipped / Tracking Records */}
        {fulfillmentState.trackingRecords.length > 0 && (
          <div
            className="rounded-lg border border-border bg-white divide-y divide-border text-xs"
            data-testid="native-tracking-list"
          >
            {fulfillmentState.trackingRecords.map((rec, idx) => (
              <div
                key={`${rec.fulfillmentId}-${rec.trackingNumber || idx}`}
                className="px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    {rec.carrier && (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {rec.carrier}
                      </Badge>
                    )}
                    <span className="font-mono font-medium text-foreground break-all">
                      {rec.trackingNumber || t('已标记发货（无单号）', 'Shipped (No Tracking No.)')}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {rec.deliveredAt
                      ? `${t('已送达', 'Delivered')}: ${formatDateTime(rec.deliveredAt, locale)}`
                      : rec.shippedAt
                        ? `${t('发货时间', 'Shipped')}: ${formatDateTime(rec.shippedAt, locale)}`
                        : t('已配货', 'Packed')}
                  </div>
                </div>
                {rec.trackingUrl && (
                  <Button variant="outline" size="sm" className="h-7 px-2 text-[11px] shrink-0" asChild>
                    <a href={rec.trackingUrl} target="_blank" rel="noreferrer">
                      <span>{t('查询物流', 'Track')}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Existing Unshipped Fulfillments summary */}
        {fulfillmentState.unshippedFulfillments.length > 0 && (
          <div
            className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs space-y-1"
            data-testid="native-unshipped-fulfillments"
          >
            <div className="flex items-center justify-between gap-2 font-medium text-amber-950">
              <span className="flex items-center gap-1.5">
                <PackageCheck className="h-3.5 w-3.5 text-amber-700" />
                {t(
                  `已有 ${fulfillmentState.unshippedFulfillments.length} 笔待发配货单`,
                  `${fulfillmentState.unshippedFulfillments.length} packed fulfillment(s) awaiting shipment`
                )}
              </span>
            </div>
            <div className="text-[11px] text-amber-900 font-mono">
              {fulfillmentState.unshippedFulfillments.map(f => f.id).join(', ')}
            </div>
          </div>
        )}

        {/* Ship Form (Super Admin only, when ship_existing or create_and_ship) */}
        {canWrite &&
          (fulfillmentState.mode === 'create_and_ship' ||
            fulfillmentState.mode === 'ship_existing') && (
            <form
              onSubmit={handleFulfillAndShip}
              className="rounded-xl border border-border bg-[#fafafa] p-3.5 space-y-3"
              data-testid="native-ship-form"
            >
              {fulfillmentState.mode === 'ship_existing' &&
                fulfillmentState.unshippedFulfillments.length > 1 && (
                  <div className="space-y-1">
                    <Label htmlFor="native-fulfillment-select" className="text-xs">
                      {t('目标发货单', 'Target Fulfillment')}
                    </Label>
                    <Select
                      value={selectedFulfillmentId}
                      onValueChange={setSelectedFulfillmentId}
                      disabled={shipSubmitting}
                    >
                      <SelectTrigger
                        id="native-fulfillment-select"
                        className="h-8 bg-white text-xs font-mono"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {fulfillmentState.unshippedFulfillments.map(f => (
                          <SelectItem key={f.id} value={f.id} className="text-xs font-mono">
                            {f.id}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

              {fulfillmentState.mode === 'create_and_ship' && (
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {t(
                    `待发商品：${fulfillmentState.unfulfilledItems.reduce((s, i) => s + i.quantity, 0)} 件（${fulfillmentState.unfulfilledItems.length} 项）`,
                    `Items to fulfill: ${fulfillmentState.unfulfilledItems.reduce((s, i) => s + i.quantity, 0)} unit(s) (${fulfillmentState.unfulfilledItems.length} line(s))`
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label htmlFor="native-ship-carrier" className="text-xs">
                    {t('承运商', 'Carrier')}
                  </Label>
                  <Select
                    value={
                      (COMMON_SHIPPING_CARRIERS as readonly string[]).includes(carrier)
                        ? carrier
                        : 'DHL'
                    }
                    onValueChange={val => {
                      setCarrier(val)
                      setShipError(null)
                    }}
                    disabled={shipSubmitting}
                  >
                    <SelectTrigger
                      id="native-ship-carrier"
                      data-testid="native-ship-carrier"
                      className="h-8 bg-white text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COMMON_SHIPPING_CARRIERS.map(c => (
                        <SelectItem key={c} value={c} className="text-xs">
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="native-ship-tracking-number" className="text-xs">
                    {t('快递单号', 'Tracking Number')} *
                  </Label>
                  <Input
                    id="native-ship-tracking-number"
                    data-testid="native-ship-tracking-number"
                    value={trackingNumber}
                    onChange={e => {
                      setTrackingNumber(e.target.value)
                      setShipError(null)
                    }}
                    placeholder="DHL123456789"
                    className="h-8 bg-white text-xs font-mono"
                    disabled={shipSubmitting}
                    maxLength={120}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="native-ship-tracking-url" className="text-xs">
                  {t('追踪链接（选填，http/https）', 'Tracking URL (Optional, http/https)')}
                </Label>
                <Input
                  id="native-ship-tracking-url"
                  data-testid="native-ship-tracking-url"
                  value={trackingUrl}
                  onChange={e => {
                    setTrackingUrl(e.target.value)
                    setShipError(null)
                  }}
                  placeholder="https://track.example.com/..."
                  className="h-8 bg-white text-xs"
                  disabled={shipSubmitting}
                />
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id="native-ship-no-notification"
                  checked={noNotification}
                  onCheckedChange={checked => setNoNotification(checked === true)}
                  disabled={shipSubmitting}
                />
                <Label
                  htmlFor="native-ship-no-notification"
                  className="text-[11px] font-normal text-muted-foreground cursor-pointer"
                >
                  {t('不发送客户发货邮件通知', 'Do not send shipment notification email')}
                </Label>
              </div>

              {shipError && (
                <div
                  className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-start gap-2"
                  data-testid="native-ship-error"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{shipError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={shipSubmitting}
                  className="bg-[#18181b] hover:bg-zinc-800 text-white"
                  data-testid="native-ship-submit-btn"
                >
                  {shipSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {fulfillmentState.mode === 'ship_existing'
                      ? t('填单号并标记已发货', 'Mark Shipped')
                      : t('一键发货并填单号', 'Fulfill & Ship')}
                  </span>
                </Button>
              </div>
            </form>
          )}
      </div>

      <Separator />

      {/* 2. Native Payments & Original-Route Refund Section */}
      <div className="space-y-2.5" data-testid="native-payments-section">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <CreditCard className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('支付流水与原路退款', 'Payments & Refunds')}</span>
          </h4>
          {canWrite && refundablePayments.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => openRefundDialog()}
              data-testid="native-refund-open-btn"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t('发起原路退款', 'Issue Refund')}</span>
            </Button>
          )}
        </div>

        {payments.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            {t('暂无支付流水记录', 'No payment records found')}
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-white divide-y divide-border text-xs">
            {payments.map(payment => (
              <div
                key={payment.id}
                className="p-3 space-y-2"
                data-testid={`native-payment-row-${payment.id}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant="secondary" className="text-[11px]">
                      {payment.providerLabel}
                    </Badge>
                    <span className="font-mono text-[11px] text-muted-foreground truncate">
                      {payment.id}
                    </span>
                  </div>
                  {payment.refundableMinor > 0 ? (
                    <Badge variant="outline" className="tabular-nums text-[11px]">
                      {t('可退', 'Refundable')}{' '}
                      {formatMinorAmount(
                        payment.refundableMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </Badge>
                  ) : payment.capturedMinor > 0 ? (
                    <Badge variant="secondary" className="text-[11px]">
                      {t('已全额退清', 'Fully Refunded')}
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[11px]">
                      {t('未入账', 'Uncaptured')}
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums text-muted-foreground">
                  <div>
                    {t('已收', 'Captured')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMinorAmount(
                        payment.capturedMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </span>
                  </div>
                  <div>
                    {t('已退', 'Refunded')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMinorAmount(
                        payment.refundedMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </span>
                  </div>
                  <div>
                    {t('可退余额', 'Balance')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMinorAmount(
                        payment.refundableMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </span>
                  </div>
                </div>

                {payment.refunds.length > 0 && (
                  <div className="rounded-md bg-[#fafafa] border border-border/70 px-2.5 py-1.5 space-y-1">
                    {payment.refunds.map(rf => (
                      <div
                        key={rf.id}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="text-muted-foreground truncate">
                          {t('退款', 'Refund')} ·{' '}
                          <span className="font-mono">{rf.id}</span>
                          {rf.note ? ` · ${rf.note}` : ''}
                        </span>
                        <span className="tabular-nums font-medium text-foreground shrink-0">
                          -
                          {formatMinorAmount(
                            rf.amountMinor,
                            payment.currencyCode,
                            payment.minorDigits
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Cancel Order Section (Super Admin only) */}
      {canWrite && (
        <>
          <Separator />
          <div
            className="rounded-xl border border-border bg-[#fafafa] p-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between"
            data-testid="native-cancel-section"
          >
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold text-foreground">
                {t('取消现货订单', 'Cancel Standard Order')}
              </div>
              {!cancelEligibility.allowed && cancelEligibility.reason && (
                <div
                  className="text-[11px] text-amber-800"
                  data-testid="native-cancel-disabled-reason"
                >
                  {cancelEligibility.reason}
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!cancelEligibility.allowed}
              onClick={() => {
                setCancelError(null)
                setCancelDialogOpen(true)
              }}
              className="shrink-0"
              data-testid="native-cancel-open-btn"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>{t('取消订单', 'Cancel Order')}</span>
            </Button>
          </div>
        </>
      )}

      {/* High-Risk Cancel Order Confirmation Dialog */}
      <Dialog open={cancelDialogOpen} onOpenChange={open => !cancelSubmitting && setCancelDialogOpen(open)}>
        <DialogContent className="sm:max-w-md bg-white" data-testid="native-cancel-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-700">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{t('高危操作：确认取消订单', 'High-Risk Action: Cancel Order')}</span>
            </DialogTitle>
            <DialogDescription>
              {t(
                `订单 ${orderNo} 取消后不可恢复，系统将释放库存预占并作废未入账支付单。`,
                `Cancelling order ${orderNo} cannot be undone. Stock reservations will be released and uncaptured payments cancelled.`
              )}
            </DialogDescription>
          </DialogHeader>

          {cancelError && (
            <div
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-start gap-2"
              data-testid="native-cancel-error"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>{cancelError}</span>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelSubmitting}
              onClick={() => setCancelDialogOpen(false)}
            >
              {t('返回', 'Back')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={cancelSubmitting}
              onClick={handleConfirmCancel}
              data-testid="native-cancel-confirm-btn"
            >
              {cancelSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t('确认取消订单', 'Confirm Cancel Order')}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* High-Risk Original-Route Refund Confirmation Dialog */}
      <Dialog open={refundDialogOpen} onOpenChange={open => !refundSubmitting && setRefundDialogOpen(open)}>
        <DialogContent className="sm:max-w-md bg-white" data-testid="native-refund-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0 text-red-600" />
              <span>{t('高危操作：标品原路退款', 'High-Risk Action: Original-Route Refund')}</span>
            </DialogTitle>
            <DialogDescription>
              {t(
                `订单 ${orderNo} · 退款将按主货币单位直接退回原支付通道，提交后不可撤销。`,
                `Order ${orderNo} · Refunds return directly via the original payment provider and cannot be undone.`
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            {/* Payment selector */}
            <div className="space-y-1">
              <Label htmlFor="native-refund-payment-select" className="text-xs">
                {t('目标支付单', 'Target Payment')}
              </Label>
              <Select
                value={selectedRefundPayment?.id ?? ''}
                onValueChange={handleSelectRefundPayment}
                disabled={refundSubmitting || refundablePayments.length <= 1}
              >
                <SelectTrigger
                  id="native-refund-payment-select"
                  data-testid="native-refund-payment-select"
                  className="h-9 bg-white text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {refundablePayments.map(p => (
                    <SelectItem key={p.id} value={p.id} className="text-xs">
                      {p.providerLabel} · {p.id} ({t('可退', 'Max')}{' '}
                      {formatMinorAmount(p.refundableMinor, p.currencyCode, p.minorDigits)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedRefundPayment && (
              <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-[#fafafa] p-2.5 text-[11px] tabular-nums">
                <div>
                  <div className="text-muted-foreground">{t('已收', 'Captured')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.capturedMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{t('已退', 'Refunded')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.refundedMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{t('可退余额', 'Refundable')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.refundableMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Amount input */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="native-refund-amount-input" className="text-xs">
                  {t(
                    `退款金额（${(selectedRefundPayment?.currencyCode || 'usd').toUpperCase()}）`,
                    `Refund Amount (${(selectedRefundPayment?.currencyCode || 'usd').toUpperCase()})`
                  )}{' '}
                  *
                </Label>
                {selectedRefundPayment && (
                  <button
                    type="button"
                    className="text-[11px] font-medium underline text-foreground hover:text-zinc-600 cursor-pointer"
                    onClick={() => {
                      setRefundAmountInput(
                        formatMinorToInput(
                          selectedRefundPayment.refundableMinor,
                          selectedRefundPayment.minorDigits
                        )
                      )
                      setRefundError(null)
                    }}
                    disabled={refundSubmitting}
                  >
                    {t('填入全部可退余额', 'Fill full balance')}
                  </button>
                )}
              </div>
              <Input
                id="native-refund-amount-input"
                data-testid="native-refund-amount-input"
                inputMode="decimal"
                value={refundAmountInput}
                onChange={e => {
                  setRefundAmountInput(e.target.value)
                  setRefundError(null)
                }}
                placeholder="0.00"
                className="h-9 bg-white text-xs font-mono tabular-nums"
                disabled={refundSubmitting}
              />
            </div>

            {/* Note input */}
            <div className="space-y-1">
              <Label htmlFor="native-refund-note-input" className="text-xs">
                {t('退款原因 / 备注（选填）', 'Refund Reason / Note (Optional)')}
              </Label>
              <Textarea
                id="native-refund-note-input"
                data-testid="native-refund-note-input"
                value={refundNote}
                onChange={e => {
                  setRefundNote(e.target.value)
                  setRefundError(null)
                }}
                rows={2}
                maxLength={500}
                className="bg-white text-xs resize-none"
                disabled={refundSubmitting}
              />
            </div>

            {/* High-risk exact amount warning */}
            {selectedRefundPayment && refundPreviewValidation.ok && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                {t(
                  `即将通过 ${selectedRefundPayment.providerLabel} 原路退回 ${formatMinorAmount(
                    refundPreviewValidation.amountMinor,
                    selectedRefundPayment.currencyCode,
                    selectedRefundPayment.minorDigits
                  )}。`,
                  `Will refund ${formatMinorAmount(
                    refundPreviewValidation.amountMinor,
                    selectedRefundPayment.currencyCode,
                    selectedRefundPayment.minorDigits
                  )} via ${selectedRefundPayment.providerLabel}.`
                )}
              </div>
            )}

            {/* Inline validation or server error */}
            {(refundError || (!refundPreviewValidation.ok && refundAmountInput.trim() !== '')) && (
              <div
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-start gap-2"
                data-testid="native-refund-error"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  {refundError || (!refundPreviewValidation.ok ? refundPreviewValidation.error : '')}
                </span>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refundSubmitting}
              onClick={() => setRefundDialogOpen(false)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={refundSubmitting || !refundPreviewValidation.ok}
              onClick={handleConfirmRefund}
              data-testid="native-refund-confirm-btn"
            >
              {refundSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t('确认原路退款', 'Confirm Refund')}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
