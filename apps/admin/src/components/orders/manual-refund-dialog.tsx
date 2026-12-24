'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import {
  formatBigIntUsd,
  formatUnifiedOrderError,
  getManualRefundableSourceLinks,
  isManualRefundConflictError,
  manualRefundChannels,
  parseCentsBigInt,
  resolveStableManualRefundIdempotencyKey,
  translateManualRefundChannel,
  translatePaymentLinkGateway,
  unifiedOrdersApi,
  validateAndBuildManualRefundPayload,
  type ManualRefundChannel,
  type ManualRefundResponse,
  type OrderPaymentLink,
  type StableManualRefundKeyState,
  type UnifiedOrder,
} from '@/lib/unified-orders-api'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
import { Textarea } from '@/components/ui/textarea'

const AUTO_SOURCE_VALUE = '__auto__'

export interface ManualRefundDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  order: UnifiedOrder
  paymentLinks: readonly OrderPaymentLink[]
  onRecorded: (response: ManualRefundResponse) => void
  onRefreshOrder: () => void
}

export function ManualRefundDialog({
  open,
  onOpenChange,
  order,
  paymentLinks,
  onRecorded,
  onRefreshOrder,
}: ManualRefundDialogProps) {
  const { locale, t } = useAdminI18n()
  const { transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  const netPaidCents = React.useMemo(
    () => parseCentsBigInt(order.total_paid_cents) ?? 0n,
    [order.total_paid_cents]
  )
  const sourceLinks = React.useMemo(
    () => getManualRefundableSourceLinks(paymentLinks),
    [paymentLinks]
  )

  const [amountUsd, setAmountUsd] = React.useState('')
  const [refundChannel, setRefundChannel] =
    React.useState<ManualRefundChannel>('paypal_manual')
  const [externalRefundRef, setExternalRefundRef] = React.useState('')
  const [reason, setReason] = React.useState('')
  const [sourceLinkId, setSourceLinkId] = React.useState<string>(AUTO_SOURCE_VALUE)
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [isConflictError, setIsConflictError] = React.useState(false)

  const requestKeyRef = React.useRef<StableManualRefundKeyState | null>(null)

  React.useEffect(() => {
    if (!open) {
      requestKeyRef.current = null
      return
    }
    setAmountUsd('')
    setRefundChannel('paypal_manual')
    setExternalRefundRef('')
    setReason('')
    setSourceLinkId(AUTO_SOURCE_VALUE)
    setSubmitting(false)
    setSubmitError(null)
    setIsConflictError(false)
    requestKeyRef.current = null
  }, [open, order.id])

  const selectedSourceLink = React.useMemo(
    () =>
      sourceLinkId === AUTO_SOURCE_VALUE
        ? null
        : sourceLinks.find(l => l.id === sourceLinkId) ?? null,
    [sourceLinkId, sourceLinks]
  )

  const validation = React.useMemo(
    () =>
      validateAndBuildManualRefundPayload({
        amountUsd,
        netPaidCents,
        refundChannel,
        reason,
        externalRefundRef,
        sourcePaymentLinkId: selectedSourceLink?.id ?? null,
        sourceLinkDeltaCents: selectedSourceLink?.delta_cents ?? null,
        locale,
      }),
    [amountUsd, netPaidCents, refundChannel, reason, externalRefundRef, selectedSourceLink, locale]
  )

  const hasAmountInput = amountUsd.trim().length > 0
  const amountValidationHint = React.useMemo(() => {
    if (!hasAmountInput) return null
    const amountOnlyCheck = validateAndBuildManualRefundPayload({
      amountUsd,
      netPaidCents,
      refundChannel,
      reason: 'placeholder',
      sourcePaymentLinkId: selectedSourceLink?.id ?? null,
      sourceLinkDeltaCents: selectedSourceLink?.delta_cents ?? null,
      locale,
    })
    return amountOnlyCheck.ok ? null : amountOnlyCheck.message
  }, [hasAmountInput, amountUsd, netPaidCents, refundChannel, selectedSourceLink, locale])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || !customOrderMutationsEnabled) return
    setSubmitError(null)
    setIsConflictError(false)

    if (!validation.ok) {
      setSubmitError(validation.message)
      return
    }

    const stableKey = resolveStableManualRefundIdempotencyKey(
      requestKeyRef.current,
      validation.payloadWithoutKey
    )
    requestKeyRef.current = stableKey

    setSubmitting(true)
    try {
      const res = await unifiedOrdersApi.recordManualRefund(order.id, {
        ...validation.payloadWithoutKey,
        idempotency_key: stableKey.key,
      })
      requestKeyRef.current = null
      toast.success(
        t(
          `已登记人工退款 ${formatBigIntUsd(validation.amountCentsBigInt, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`,
          `Recorded manual refund of ${formatBigIntUsd(validation.amountCentsBigInt, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`
        )
      )
      onOpenChange(false)
      onRecorded(res)
    } catch (err) {
      setSubmitError(formatUnifiedOrderError(err, locale))
      setIsConflictError(isManualRefundConflictError(err))
    } finally {
      setSubmitting(false)
    }
  }

  if (!customOrderMutationsEnabled) return null

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen && submitting) return
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        className="sm:max-w-lg bg-white dark:bg-card border-[#E5E2DC] dark:border-border"
        data-testid="manual-refund-dialog"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            {t('登记人工退款', 'Record Manual Refund')}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground tabular-nums">
            {t(
              `订单 ${order.order_no} · 当前净实付 ${formatBigIntUsd(netPaidCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`,
              `Order ${order.order_no} · Net paid ${formatBigIntUsd(netPaidCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`
            )}
          </DialogDescription>
        </DialogHeader>

        {/* Explicit Offline-Only Notice */}
        <Alert variant="warning" data-testid="manual-refund-offline-notice">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle className="text-xs font-semibold">
            {t('仅做财务台账登记，不触发自动退款', 'Ledger Record Only — No Automatic Payout')}
          </AlertTitle>
          <AlertDescription className="text-xs">
            {t(
              '仅登记财务在商户后台完成的线下退款，系统不会向支付平台发起自动退款。',
              'Records an offline refund already completed by finance in the merchant portal. The system will NOT initiate an automatic refund to any payment platform.'
            )}
          </AlertDescription>
        </Alert>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Amount & Channel */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="manual-refund-amount" className="text-xs">
                {t('退款金额 (USD)', 'Refund Amount (USD)')}
                <span className="ml-1 text-red-600">*</span>
              </Label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  $
                </span>
                <Input
                  id="manual-refund-amount"
                  inputMode="decimal"
                  value={amountUsd}
                  onChange={e => {
                    setAmountUsd(e.target.value)
                    setSubmitError(null)
                    setIsConflictError(false)
                  }}
                  placeholder="0.00"
                  disabled={submitting}
                  className="pl-7 tabular-nums bg-background"
                  required
                  data-testid="manual-refund-amount-input"
                />
              </div>
              {amountValidationHint ? (
                <p className="text-[11px] font-medium text-red-600 dark:text-red-400" data-testid="manual-refund-amount-error">
                  {amountValidationHint}
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  {t(
                    `上限 ${formatBigIntUsd(netPaidCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`,
                    `Max ${formatBigIntUsd(netPaidCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`
                  )}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">
                {t('退款渠道', 'Refund Channel')}
                <span className="ml-1 text-red-600">*</span>
              </Label>
              <Select
                value={refundChannel}
                onValueChange={v => {
                  setRefundChannel(v as ManualRefundChannel)
                  setSubmitError(null)
                }}
                disabled={submitting}
              >
                <SelectTrigger className="bg-background text-xs" data-testid="manual-refund-channel-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {manualRefundChannels.map(ch => (
                    <SelectItem key={ch} value={ch}>
                      {translateManualRefundChannel(ch, locale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Optional Source Payment Link */}
          <div className="space-y-1.5">
            <Label className="text-xs">
              {t('关联入账流水', 'Source Payment Record')}{' '}
              <span className="font-normal text-muted-foreground">({t('可选', 'optional')})</span>
            </Label>
            <Select
              value={sourceLinkId}
              onValueChange={v => {
                setSourceLinkId(v)
                setSubmitError(null)
                setIsConflictError(false)
              }}
              disabled={submitting}
            >
              <SelectTrigger className="bg-background text-xs" data-testid="manual-refund-source-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_SOURCE_VALUE}>
                  {t('留空（按入账时间自动分摊）', 'Auto-allocate by payment date')}
                </SelectItem>
                {sourceLinks.map(link => {
                  const amt = formatBigIntUsd(link.delta_cents, {
                    currencyCode: link.currency_code,
                    minorDigits: 2,
                  })
                  const refLabel = link.invoice_ref ? `INV-${link.invoice_ref}` : translatePaymentLinkGateway(link.gateway_family, locale)
                  return (
                    <SelectItem key={link.id} value={link.id}>
                      {`${amt} · ${refLabel} · ${formatDateTime(link.occurred_at, locale)}`}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              {t(
                '不指定时系统按正向入账时间先后自动分摊；如明确退回某笔入账可在此选择。',
                'Leave on auto to allocate in chronological order, or select a specific payment.'
              )}
            </p>
          </div>

          {/* Optional External Refund Reference */}
          <div className="space-y-1.5">
            <Label htmlFor="manual-refund-ref" className="text-xs">
              {t('商户退款流水号', 'Merchant Refund Reference')}{' '}
              <span className="font-normal text-muted-foreground">({t('可选', 'optional')})</span>
            </Label>
            <Input
              id="manual-refund-ref"
              value={externalRefundRef}
              onChange={e => {
                setExternalRefundRef(e.target.value)
                setSubmitError(null)
              }}
              maxLength={256}
              placeholder={t(
                '例如：PayPal / Oceanpayment / 银行回单退款号',
                'e.g. PayPal / Oceanpayment / bank refund reference'
              )}
              disabled={submitting}
              className="bg-background font-mono text-xs"
              data-testid="manual-refund-ref-input"
            />
          </div>

          {/* Required Reason */}
          <div className="space-y-1.5">
            <Label htmlFor="manual-refund-reason" className="text-xs">
              {t('退款原因', 'Refund Reason')}
              <span className="ml-1 text-red-600">*</span>
            </Label>
            <Textarea
              id="manual-refund-reason"
              rows={3}
              maxLength={2000}
              required
              value={reason}
              onChange={e => {
                setReason(e.target.value)
                setSubmitError(null)
              }}
              placeholder={t(
                '填写线下退款说明（例如：客户取消部分饰品，财务已在 PayPal 商户后台退回）',
                'Describe the offline refund reason'
              )}
              disabled={submitting}
              className="bg-background text-xs"
              data-testid="manual-refund-reason-input"
            />
          </div>

          {submitError ? (
            <Alert variant="destructive" data-testid="manual-refund-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs">
                {t('登记失败', 'Failed to Record Refund')}
              </AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{submitError}</span>
                {isConflictError ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 bg-background text-xs"
                    onClick={() => {
                      requestKeyRef.current = null
                      setSubmitError(null)
                      setIsConflictError(false)
                      onRefreshOrder()
                    }}
                    data-testid="manual-refund-refresh-order-btn"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('刷新订单余额', 'Refresh Balance')}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter className="pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={submitting || !validation.ok}
              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
              data-testid="manual-refund-submit-btn"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {t('确认登记线下退款', 'Confirm Manual Refund')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
