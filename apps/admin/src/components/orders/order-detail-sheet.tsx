'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  Package,
  ShieldAlert,
} from 'lucide-react'
import type { PaymentBillDetail } from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { CustomOrderDetailResponse } from '@/lib/admin-types'
import { withBasePath } from '@/lib/base-path'
import {
  acknowledgeNativeOrderReloadFailure,
  acknowledgeNativeOrderReloadSuccess,
  formatPhase4OrderError,
  getCurrencyMinorDigits,
  getNativeOrderCoordinationState,
  majorToMinorSafe,
  phase4OrdersApi,
  subscribeNativeOrderWriteLocks,
  type NativeMedusaOrderDetail,
  type OrderCenterDetailWithFinance,
} from '@/lib/phase4-orders-api'
import {
  formatDateTime,
  formatMinorAmount,
  formatMoney,
  getStageDisplayLabel,
  translateBlockingReason,
  translateFulfillmentStatus,
  translateOrderStatus,
  translatePaymentStatus,
} from '@/lib/format'
import { extractCustomOrderIdFromCenterDetail, resolveCustomOrderId } from '@/lib/order-id-resolver'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  customOrderIdentity,
  isMatchingCustomDetailForOrder,
  isMatchingDepositBillForOrder,
} from '@/lib/payment-bills-helpers'
import { NativeOrderActions } from './native-order-actions'
import { LinkedShippingBillsCard } from './linked-shipping-bills-card'
import { PaymentPoolBar, StatusDotPill, type UnifiedOrderRow } from './order-visuals'
import {
  SelfServeOrderReadOnlyPanel,
  type SupplementaryOrderLoadIssue,
} from './self-serve-order-readonly-panel'
import { normalizeNativeSourceOrderNo } from '@/lib/shipping-bills-helpers'

export function OrderDetailSheet({
  order,
  open,
  onOpenChange,
  onOrderMutated,
}: {
  order: UnifiedOrderRow | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOrderMutated?: (orderId: string) => void
}) {
  const { locale, t } = useAdminI18n()
  const { permissions, paymentCardsWorkbenchEnabled } = useStaffSession()
  const [loading, setLoading] = React.useState(false)
  const [customDetail, setCustomDetail] = React.useState<CustomOrderDetailResponse | null>(null)
  const [depositBill, setDepositBill] = React.useState<PaymentBillDetail | null>(null)
  const [supplementaryLoadIssue, setSupplementaryLoadIssue] =
    React.useState<SupplementaryOrderLoadIssue>(null)
  const [orderCenterDetail, setOrderCenterDetail] =
    React.useState<OrderCenterDetailWithFinance | null>(null)
  const [nativeOrder, setNativeOrder] = React.useState<NativeMedusaOrderDetail | null>(null)
  const [nativeStatus, setNativeStatus] = React.useState<'idle' | 'loaded' | 'forbidden' | 'error'>(
    'idle'
  )
  const [nativeErrorObj, setNativeErrorObj] = React.useState<unknown>(null)
  const [refreshLockErrorObj, setRefreshLockErrorObj] = React.useState<unknown>(null)
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [customIdUnresolved, setCustomIdUnresolved] = React.useState(false)
  const [reloadNonce, setReloadNonce] = React.useState(0)

  // P0-1 & P1-1: Monotonic sheet sequence + session ID + module-level per-orderId coordination state
  const sheetSeqRef = React.useRef(0)
  const [sheetSeq, setSheetSeq] = React.useState(0)
  const sheetSessionRef = React.useRef(0)
  const [sheetSessionId, setSheetSessionId] = React.useState(0)
  const [loadedEpoch, setLoadedEpoch] = React.useState<number>(-1)
  const autoReloadedEpochRef = React.useRef<string | null>(null)
  const activeOrderIdRef = React.useRef<string | null>(open && order ? order.id : null)
  const activeAbortRef = React.useRef<AbortController | null>(null)
  activeOrderIdRef.current = open && order ? order.id : null

  const orderId = order?.id ?? null
  const orderKindHint = order?.kind ?? null
  const orderSourceHint = order?.source ?? null
  const orderNoHint = order?.orderNo ?? ''
  const knownCustomOrderIdHint = order?.customOrderId || order?.customRecord?.id || null

  const coord = React.useSyncExternalStore(
    subscribeNativeOrderWriteLocks,
    () => getNativeOrderCoordinationState(orderId),
    () => getNativeOrderCoordinationState(null)
  )

  React.useEffect(() => {
    const seq = ++sheetSeqRef.current
    const session = ++sheetSessionRef.current
    setSheetSeq(seq)
    setSheetSessionId(session)
    setLoadedEpoch(-1)
    autoReloadedEpochRef.current = null
    activeAbortRef.current?.abort()
    activeAbortRef.current = null

    if (!open || !orderId) {
      activeOrderIdRef.current = null
      setLoading(false)
      setCustomDetail(null)
      setDepositBill(null)
      setSupplementaryLoadIssue(null)
      setOrderCenterDetail(null)
      setNativeOrder(null)
      setNativeStatus('idle')
      setNativeErrorObj(null)
      setRefreshLockErrorObj(null)
      setErrorObj(null)
      setCustomIdUnresolved(false)
      return
    }

    const controller = new AbortController()
    activeAbortRef.current = controller
    activeOrderIdRef.current = orderId
    const startCoord = getNativeOrderCoordinationState(orderId)
    const epochAtLoadStart = startCoord.inFlight ? -1 : startCoord.mutationEpoch

    const isStillValid = () =>
      !controller.signal.aborted &&
      seq === sheetSeqRef.current &&
      activeOrderIdRef.current === orderId

    setLoading(true)
    setErrorObj(null)
    setRefreshLockErrorObj(null)
    setCustomIdUnresolved(false)
    setCustomDetail(null)
    setDepositBill(null)
    setSupplementaryLoadIssue(null)
    setOrderCenterDetail(null)
    setNativeOrder(null)
    setNativeStatus('idle')
    setNativeErrorObj(null)

    const loadCustomOrderFlow = async (knownCustomId: string | null) => {
      const resolvedCustomId = await resolveCustomOrderId(
        {
          nativeOrderId: orderId,
          knownCustomOrderId: knownCustomId,
          orderNo: orderNoHint,
        },
        controller.signal
      )
      if (!isStillValid()) return
      if (!resolvedCustomId) {
        setCustomIdUnresolved(true)
        return
      }
      const res = await adminApi.getCustomOrderDetail(resolvedCustomId, controller.signal)
      if (!isStillValid()) return
      setCustomDetail(res)
    }

    const run = async () => {
      try {
        if (
          orderKindHint === 'custom' &&
          orderSourceHint !== 'storefront_self_serve' &&
          permissions.canAccessCustomOrders
        ) {
          await loadCustomOrderFlow(knownCustomOrderIdHint)
          return
        }

        // P1-3: Always fetch authoritative OrderCenterDetail FIRST before touching native Medusa APIs!
        const oc = (await adminApi.getOrderCenterDetail(
          orderId,
          controller.signal
        )) as OrderCenterDetailWithFinance
        if (!isStillValid()) return
        if (oc.order_id !== orderId) {
          setErrorObj(new AdminApiError(502, 'Order detail ID mismatch', 'INVALID_ORDER_RESPONSE'))
          return
        }
        setOrderCenterDetail(oc)

        // P1-3 + Wave 2: Authoritative custom order isolation (covers ?openId= & storefront_self_serve read-only!)
        if (oc.order_kind === 'custom' || Boolean(oc.custom)) {
          const authCustomId =
            oc.custom?.custom_order_id || extractCustomOrderIdFromCenterDetail(oc)
          if (oc.source === 'storefront_self_serve' || !permissions.canAccessCustomOrders) {
            const shouldFetchDeposit =
              oc.source === 'storefront_self_serve' &&
              Boolean(authCustomId) &&
              (permissions.canAccessManualInvoices || permissions.canAccessCustomOrders)
            const shouldFetchCustom = Boolean(permissions.canAccessCustomOrders && authCustomId)
            const shouldFetchNative =
              !permissions.canAccessCustomOrders && permissions.canAccessNativeOrders

            const [depRes, custRes, natRes] = await Promise.allSettled([
              shouldFetchDeposit
                ? adminApi.getPaymentBillDetail('self_serve_deposit', authCustomId!, {
                    signal: controller.signal,
                  })
                : Promise.resolve(null),
              shouldFetchCustom
                ? adminApi.getCustomOrderDetail(authCustomId!, controller.signal)
                : Promise.resolve(null),
              shouldFetchNative
                ? phase4OrdersApi.getNativeOrderDetail(orderId, controller.signal)
                : Promise.resolve(null),
            ])
            if (!isStillValid()) return

            let issue: SupplementaryOrderLoadIssue = null
            const expected = customOrderIdentity(oc, authCustomId || '')

            if (shouldFetchDeposit) {
              if (depRes.status === 'fulfilled' && depRes.value) {
                if (isMatchingDepositBillForOrder(depRes.value, expected)) {
                  setDepositBill(depRes.value)
                } else {
                  issue = 'mismatch'
                }
              } else if (depRes.status === 'rejected') {
                const status = depRes.reason instanceof AdminApiError ? depRes.reason.status : 0
                if (status !== 403 && status !== 404) {
                  issue = issue ?? 'failed'
                }
              }
            }

            if (shouldFetchCustom) {
              if (custRes.status === 'fulfilled' && custRes.value) {
                if (isMatchingCustomDetailForOrder(custRes.value, expected)) {
                  setCustomDetail(custRes.value)
                } else {
                  issue = 'mismatch'
                }
              } else if (custRes.status === 'rejected') {
                const status = custRes.reason instanceof AdminApiError ? custRes.reason.status : 0
                if (status !== 403 && status !== 404) {
                  issue = issue ?? 'failed'
                }
              }
            }

            if (shouldFetchNative) {
              if (natRes.status === 'fulfilled' && natRes.value) {
                if (natRes.value.id === orderId) {
                  setNativeOrder(natRes.value)
                } else {
                  issue = 'mismatch'
                }
              } else if (natRes.status === 'rejected') {
                const status = natRes.reason instanceof AdminApiError ? natRes.reason.status : 0
                if (status !== 403 && status !== 404) {
                  issue = issue ?? 'failed'
                }
              }
            }

            setSupplementaryLoadIssue(issue)
            return
          }
          await loadCustomOrderFlow(authCustomId)
          return
        }

        // Only authoritative standard orders may fetch native Medusa order details
        if (oc.order_kind !== 'standard') {
          return
        }

        if (permissions.canAccessNativeOrders) {
          try {
            const nat = await phase4OrdersApi.getNativeOrderDetail(orderId, controller.signal)
            if (!isStillValid()) return
            if (nat.id !== orderId) {
              setNativeStatus('error')
              setNativeErrorObj(
                new AdminApiError(502, 'Native order detail ID mismatch', 'INVALID_ORDER_RESPONSE')
              )
              return
            }
            setNativeOrder(nat)
            setNativeStatus('loaded')
            setNativeErrorObj(null)

            // R3 P0-1 / P1-1: Only mark this snapshot fresh & unlock pendingReload if NO write
            // was in flight when the load began AND mutationEpoch did not advance during the load!
            const endCoord = getNativeOrderCoordinationState(orderId)
            if (
              !endCoord.inFlight &&
              epochAtLoadStart >= 0 &&
              endCoord.mutationEpoch === epochAtLoadStart
            ) {
              acknowledgeNativeOrderReloadSuccess(orderId, epochAtLoadStart)
              setLoadedEpoch(epochAtLoadStart)
              setRefreshLockErrorObj(null)
            } else {
              // Stale snapshot read while a write was in flight or completing -> keep locked!
              setLoadedEpoch(-1)
            }
          } catch (natErr) {
            if (!isStillValid()) return
            if (natErr instanceof AdminApiError && natErr.status === 403) {
              setNativeStatus('forbidden')
              setNativeErrorObj(null)
            } else {
              setNativeStatus('error')
              setNativeErrorObj(natErr)
              if (epochAtLoadStart >= 0) {
                acknowledgeNativeOrderReloadFailure(orderId, epochAtLoadStart, natErr)
              }
            }
          }
        } else {
          setNativeStatus('forbidden')
        }
      } catch (err) {
        if (isStillValid()) {
          setErrorObj(err)
          if (epochAtLoadStart >= 0) {
            acknowledgeNativeOrderReloadFailure(orderId, epochAtLoadStart, err)
          }
        }
      } finally {
        if (isStillValid()) setLoading(false)
      }
    }

    void run()
    return () => {
      controller.abort()
    }
  }, [
    open,
    orderId,
    orderKindHint,
    orderSourceHint,
    orderNoHint,
    knownCustomOrderIdHint,
    permissions.canAccessNativeOrders,
    permissions.canAccessCustomOrders,
    permissions.canAccessManualInvoices,
    reloadNonce,
  ])

  const effectiveKind: 'standard' | 'custom' | 'invoice' | undefined =
    customDetail || orderCenterDetail?.order_kind === 'custom' || Boolean(orderCenterDetail?.custom)
      ? 'custom'
      : orderCenterDetail?.order_kind ?? order?.kind

  const runAuthoritativeStandardReload = React.useCallback(
    async (targetOrderId: string, targetEpoch: number, originSessionId: number) => {
      if (
        !targetOrderId ||
        targetOrderId !== activeOrderIdRef.current ||
        originSessionId !== sheetSessionRef.current
      ) {
        return
      }

      const refreshSeq = ++sheetSeqRef.current
      setSheetSeq(refreshSeq)
      activeAbortRef.current?.abort()
      const refreshController = new AbortController()
      activeAbortRef.current = refreshController

      const isRefreshValid = () =>
        !refreshController.signal.aborted &&
        refreshSeq === sheetSeqRef.current &&
        originSessionId === sheetSessionRef.current &&
        activeOrderIdRef.current === targetOrderId

      const [ocRes, natRes] = await Promise.allSettled([
        adminApi.getOrderCenterDetail(targetOrderId, refreshController.signal),
        phase4OrdersApi.getNativeOrderDetail(targetOrderId, refreshController.signal),
      ])

      if (!isRefreshValid()) return

      let refreshError: unknown = null

      if (ocRes.status === 'fulfilled') {
        const oc = ocRes.value as OrderCenterDetailWithFinance
        if (oc.order_id === targetOrderId) {
          setOrderCenterDetail(oc)
        } else {
          refreshError = new AdminApiError(
            502,
            'Order detail ID mismatch during refresh',
            'INVALID_ORDER_RESPONSE'
          )
        }
      } else {
        refreshError = ocRes.reason
      }

      if (natRes.status === 'fulfilled') {
        const nat = natRes.value
        if (nat.id === targetOrderId) {
          setNativeOrder(nat)
          setNativeStatus('loaded')
          setNativeErrorObj(null)
        } else {
          refreshError =
            refreshError ??
            new AdminApiError(
              502,
              'Native order ID mismatch during refresh',
              'INVALID_ORDER_RESPONSE'
            )
        }
      } else {
        refreshError = refreshError ?? natRes.reason
      }

      if (refreshError) {
        acknowledgeNativeOrderReloadFailure(targetOrderId, targetEpoch, refreshError)
        setRefreshLockErrorObj(refreshError)
      } else {
        const unlocked = acknowledgeNativeOrderReloadSuccess(targetOrderId, targetEpoch)
        if (unlocked) {
          setLoadedEpoch(targetEpoch)
          setRefreshLockErrorObj(null)
        }
      }

      onOrderMutated?.(targetOrderId)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('admin:orders-mutated', { detail: { orderId: targetOrderId } })
        )
      }
    },
    [onOrderMutated]
  )

  // R3 P0-1 & P1-1: Whenever an in-flight write for this order finishes (even after close/navigate/reopen),
  // automatically reload fresh dual-GET details before unlocking ANY write buttons!
  React.useEffect(() => {
    if (
      !open ||
      !orderId ||
      loading ||
      effectiveKind !== 'standard' ||
      !permissions.canAccessNativeOrders ||
      coord.inFlight ||
      coord.pendingError !== null
    ) {
      return
    }
    const needsReload = coord.pendingReload || loadedEpoch < coord.mutationEpoch
    if (!needsReload) return

    const dedupeKey = `${orderId}:${sheetSessionId}:${coord.mutationEpoch}`
    if (autoReloadedEpochRef.current === dedupeKey) return
    autoReloadedEpochRef.current = dedupeKey

    void runAuthoritativeStandardReload(orderId, coord.mutationEpoch, sheetSessionId)
  }, [
    open,
    orderId,
    loading,
    effectiveKind,
    permissions.canAccessNativeOrders,
    coord.inFlight,
    coord.pendingReload,
    coord.pendingError,
    coord.mutationEpoch,
    loadedEpoch,
    sheetSessionId,
    runAuthoritativeStandardReload,
  ])

  const error = customIdUnresolved
    ? t(
        '暂无法关联该定制单详情，请刷新后重试。',
        'Could not load linked customization details. Please retry.'
      )
    : errorObj
      ? formatPhase4OrderError(errorObj, locale)
      : null
  const nativeError = nativeErrorObj ? formatPhase4OrderError(nativeErrorObj, locale) : null
  const effectiveRefreshLockErrorObj = refreshLockErrorObj ?? coord.pendingError
  const refreshLockError = effectiveRefreshLockErrorObj
    ? formatPhase4OrderError(effectiveRefreshLockErrorObj, locale)
    : null
  const isWriteLocked =
    Boolean(effectiveRefreshLockErrorObj) ||
    coord.inFlight ||
    coord.pendingReload ||
    loadedEpoch < coord.mutationEpoch

  const handleRequestReload = React.useCallback(() => {
    autoReloadedEpochRef.current = null
    setReloadNonce(n => n + 1)
  }, [])

  const handleRetryStandardReloadInPlace = React.useCallback(() => {
    if (!orderId || effectiveKind !== 'standard') {
      handleRequestReload()
      return
    }
    void runAuthoritativeStandardReload(orderId, coord.mutationEpoch, sheetSessionId)
  }, [
    orderId,
    effectiveKind,
    coord.mutationEpoch,
    sheetSessionId,
    runAuthoritativeStandardReload,
    handleRequestReload,
  ])

  const unpricedLabel = t('待核对', 'Unpriced')
  const resolvedCustomIdForLink =
    customDetail?.order.id ||
    orderCenterDetail?.custom?.custom_order_id ||
    order?.customOrderId ||
    null
  const isSelfServeReadOnlyView =
    Boolean(orderCenterDetail) &&
    (orderCenterDetail?.source === 'storefront_self_serve' ||
      (effectiveKind === 'custom' && !customDetail))
  const hasAllowedActions = orderCenterDetail
    ? orderCenterDetail.allowed_actions.length > 0
    : permissions.canAccessCustomOrders
  const canShowWorkbenchLinks =
    paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders && hasAllowedActions
  const canLinkDepositBill =
    orderCenterDetail?.source === 'storefront_self_serve' &&
    Boolean(resolvedCustomIdForLink) &&
    (permissions.canAccessManualInvoices || permissions.canAccessCustomOrders)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-[560px] p-0 flex flex-col"
        data-testid="order-detail-sheet"
      >
        <SheetHeader>
          <div className="flex items-center gap-2">
            <SheetTitle className="tabular-nums">
              {orderCenterDetail?.order_no || customDetail?.order.order_no || order?.orderNo || '—'}
            </SheetTitle>
            {effectiveKind && (
              <Badge variant={effectiveKind === 'custom' ? 'default' : 'secondary'}>
                {effectiveKind === 'custom'
                  ? t('定制单', 'Custom')
                  : effectiveKind === 'invoice'
                    ? t('老账单', 'Invoice')
                    : t('现货单', 'Standard')}
              </Badge>
            )}
          </div>
          <SheetDescription>
            {order
              ? `${
                  depositBill?.self_serve_deposit?.customer_email ||
                  customDetail?.order.customer_email ||
                  nativeOrder?.email ||
                  nativeOrder?.customer?.email ||
                  order.customerEmail ||
                  t('未填写', 'Not provided')
                } · ${formatDateTime(orderCenterDetail?.created_at || order.createdAt, locale)}`
              : ''}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1 px-6 py-4">
          {loading ? (
            <div className="space-y-4">
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-32 w-full rounded-lg" />
              <Skeleton className="h-28 w-full rounded-lg" />
            </div>
          ) : error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="bg-background shrink-0"
                onClick={() => setReloadNonce(n => n + 1)}
              >
                {t('重试', 'Retry')}
              </Button>
            </div>
          ) : isSelfServeReadOnlyView && orderCenterDetail ? (
            <SelfServeOrderReadOnlyPanel
              orderCenterDetail={orderCenterDetail}
              depositBill={depositBill}
              customDetail={customDetail}
              nativeOrder={nativeOrder}
              supplementaryLoadIssue={supplementaryLoadIssue}
              locale={locale}
              t={t}
            />
          ) : effectiveKind === 'custom' && customDetail ? (
            <div className="space-y-4">
              {/* Authoritative Payment Pool Card (Net of Refunds) */}
              <div className="rounded-xl border border-border bg-muted/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">
                    {t('总收款进度池（净额）', 'Net Payment Pool')}
                  </span>
                  <span className="font-medium tabular-nums text-foreground">
                    {t('待补差额', 'Remaining')}:{' '}
                    {formatMoney(
                      customDetail.progress.remaining_balance_cents,
                      customDetail.order.currency_code
                    )}
                  </span>
                </div>
                <PaymentPoolBar
                  netMinor={customDetail.progress.total_paid_cents}
                  totalMinor={customDetail.progress.grand_total_cents}
                  refundedMinor={customDetail.order.refunded_total_cents}
                  currencyCode={customDetail.order.currency_code}
                  minorDigits={2}
                  unpricedLabel={unpricedLabel}
                  refundedLabelPrefix={t('已退', 'Refunded')}
                />
                <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] tabular-nums text-muted-foreground border-t border-border/70">
                  <div>
                    {t('毛收', 'Gross')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMoney(
                        customDetail.order.paid_total_cents,
                        customDetail.order.currency_code
                      )}
                    </span>
                  </div>
                  <div>
                    {t('已退', 'Refunded')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMoney(
                        customDetail.order.refunded_total_cents,
                        customDetail.order.currency_code
                      )}
                    </span>
                  </div>
                  <div>
                    {t('净收', 'Net')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMoney(
                        customDetail.progress.total_paid_cents,
                        customDetail.order.currency_code
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Linked Shipping Fee Bills (Custom Order — hidden when payment cards workbench is disabled) */}
              {paymentCardsWorkbenchEnabled && (
                <LinkedShippingBillsCard
                  sourceOrderType="custom_order"
                  sourceOrderId={customDetail.order.id}
                  sourceOrderNo={customDetail.order.order_no}
                  customerEmail={customDetail.order.customer_email}
                  customerId={customDetail.order.customer_id}
                  refreshKey={reloadNonce}
                />
              )}

              {/* 4-Stage Fulfillment Progress */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {t('四阶段履约进度与解锁条件', '4-Stage Fulfillment Progress')}
                </h4>
                <div className="space-y-2" data-testid="sheet-authoritative-stages">
                  {customDetail.progress.stages.map(st => (
                    <div
                      key={st.stage_no}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {st.is_already_unlocked ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        ) : (
                          <Clock className="h-4 w-4 text-muted-foreground shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-foreground truncate">
                            {getStageDisplayLabel(st.stage_no, locale)}
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {t('解锁所需金额', 'Unlock Amount')}:{' '}
                            {formatMoney(st.unlock_threshold_cents, customDetail.order.currency_code)}
                            {st.is_underfunded_after_repricing && (
                              <span className="text-amber-700 dark:text-amber-400 ml-1.5">
                                ({t('改价后不足', 'Underfunded after repricing')})
                              </span>
                            )}
                          </div>
                          {!st.is_already_unlocked && st.blocking_reasons.length > 0 && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-400">
                              {st.blocking_reasons
                                .map(r => translateBlockingReason(r, locale))
                                .join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                      {st.is_already_unlocked ? (
                        <StatusDotPill tone="emerald" label={t('已解锁', 'Unlocked')} />
                      ) : st.shortfall_cents > 0 ? (
                        <StatusDotPill
                          tone="amber"
                          label={`${t('缺口', 'Short')} ${formatMoney(st.shortfall_cents, customDetail.order.currency_code)}`}
                        />
                      ) : !st.previous_stage_artifact_approved ? (
                        <StatusDotPill tone="amber" label={t('待前序确认', 'Approval Needed')} />
                      ) : (
                        <StatusDotPill tone="blue" label={t('水位达标', 'Threshold Met')} />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <Separator />

              {/* Specs Summary */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {t('定制规格参数', 'Custom Specifications')}
                </h4>
                <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-border p-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">{t('材质', 'Metal')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail.order.spec_json?.metal_type || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('主石', 'Main Stone')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail.order.spec_json?.main_stone || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('尺寸 / 链长', 'Size / Length')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail.order.spec_json?.ring_size_or_dimension || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('刻字', 'Engraving')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail.order.spec_json?.engraving_text || '—'}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-muted-foreground">{t('工艺说明', 'Craftsmanship Notes')}</div>
                    <div className="font-medium mt-0.5 text-foreground/85">
                      {customDetail.order.spec_json?.craftsmanship_notes || '—'}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-muted-foreground">{t('跟单备注', 'Staff Note')}</div>
                    <div className="font-medium mt-0.5 text-foreground/85">
                      {customDetail.order.spec_json?.note || '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Artifacts */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {t('交付物与确认状态', 'Deliverables & Approvals')} (
                  {customDetail.artifacts.length})
                </h4>
                {customDetail.artifacts.length ? (
                  <div className="space-y-2">
                    {customDetail.artifacts.map(art => (
                      <div
                        key={art.id}
                        className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">
                            S{art.stage} · {art.title}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {formatDateTime(art.created_at, locale)}
                          </div>
                        </div>
                        <StatusDotPill
                          tone={
                            art.review_status === 'approved' || art.customer_confirmed_at
                              ? 'emerald'
                              : art.review_status === 'revision_requested'
                                ? 'red'
                                : 'amber'
                          }
                          label={
                            art.review_status === 'approved' || art.customer_confirmed_at
                              ? t('已确认', 'Approved')
                              : art.review_status === 'revision_requested'
                                ? t('需修改', 'Revision')
                                : t('待确认', 'Pending')
                          }
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                    {t(
                      '暂无交付物记录，可前往四阶段履约抽屉上传草图 / 3D / 质检图。',
                      'No deliverables yet.'
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : orderCenterDetail ? (
            /* Standard / Invoice Unified Ledger + Native Medusa Details */
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-muted/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">
                    {t('统一账本财务汇总', 'Unified Ledger Financial Summary')}
                  </span>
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
                    <div className="grid grid-cols-2 gap-2 pt-1.5 text-[11px] tabular-nums text-muted-foreground border-t border-border/70">
                      <div>
                        {t('毛收', 'Captured')}:{' '}
                        <span className="text-foreground font-medium">
                          {formatMinorAmount(
                            orderCenterDetail.amounts.captured_minor,
                            orderCenterDetail.currency_code,
                            orderCenterDetail.minor_digits
                          )}
                        </span>
                      </div>
                      <div>
                        {t('已退', 'Refunded')}:{' '}
                        <span className="text-foreground font-medium">
                          {formatMinorAmount(
                            orderCenterDetail.amounts.refunded_minor,
                            orderCenterDetail.currency_code,
                            orderCenterDetail.minor_digits
                          )}
                        </span>
                      </div>
                      <div>
                        {t('净收', 'Net')}:{' '}
                        <span className="text-foreground font-medium">
                          {formatMinorAmount(
                            orderCenterDetail.amounts.net_minor,
                            orderCenterDetail.currency_code,
                            orderCenterDetail.minor_digits
                          )}
                        </span>
                      </div>
                      <div>
                        {t('应收余额', 'Due')}:{' '}
                        <span className="text-foreground font-medium">
                          {formatMinorAmount(
                            orderCenterDetail.amounts.due_minor,
                            orderCenterDetail.currency_code,
                            orderCenterDetail.minor_digits
                          )}
                        </span>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                    {t('该订单金额未定价或缺失精度（待核对）', 'Order amounts unpriced / pending audit')}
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
                  {orderCenterDetail.risk_status === 'review' && (
                    <Badge variant="warning">{t('风控复核', 'Risk Review')}</Badge>
                  )}
                </div>
              </div>

              {nativeStatus === 'loaded' && nativeOrder ? (
                <>
                  <div className="space-y-2" data-testid="native-order-items">
                    <h4 className="flex items-center gap-1.5 text-xs font-semibold">
                      <Package className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t('商品明细', 'Line Items')}</span>
                    </h4>
                    <div className="rounded-lg border border-border divide-y divide-border text-xs">
                      {nativeOrder.items?.length ? (
                        nativeOrder.items.map(item => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between px-3.5 py-2.5"
                          >
                            <div>
                              <div className="font-medium">{item.title}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {t('数量', 'Qty')} {item.quantity}
                                {item.variant_sku ? ` · ${item.variant_sku}` : ''}
                              </div>
                            </div>
                            <div className="font-medium tabular-nums">
                              {(() => {
                                const cur =
                                  nativeOrder.currency_code || orderCenterDetail.currency_code
                                const digits = getCurrencyMinorDigits(
                                  cur,
                                  orderCenterDetail.minor_digits
                                )
                                return formatMinorAmount(
                                  majorToMinorSafe(item.unit_price || 0, digits),
                                  cur,
                                  digits
                                )
                              })()}
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="px-3.5 py-3 text-muted-foreground">
                          {t('该订单暂无商品明细', 'No line items on this order')}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2" data-testid="native-order-address">
                    <h4 className="flex items-center gap-1.5 text-xs font-semibold">
                      <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t('收货地址', 'Shipping Address')}</span>
                    </h4>
                    <div className="rounded-lg border border-border p-3.5 text-xs text-foreground/85 leading-relaxed">
                      {nativeOrder.shipping_address ? (
                        <>
                          <div className="font-medium text-foreground">
                            {[
                              nativeOrder.shipping_address.first_name,
                              nativeOrder.shipping_address.last_name,
                            ]
                              .filter(Boolean)
                              .join(' ') || '—'}
                          </div>
                          <div>{nativeOrder.shipping_address.address_1 || '—'}</div>
                          {nativeOrder.shipping_address.address_2 && (
                            <div>{nativeOrder.shipping_address.address_2}</div>
                          )}
                          <div>
                            {[
                              nativeOrder.shipping_address.city,
                              nativeOrder.shipping_address.province,
                              nativeOrder.shipping_address.postal_code,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </div>
                          <div className="uppercase">
                            {nativeOrder.shipping_address.country_code || ''}
                          </div>
                          {nativeOrder.shipping_address.phone && (
                            <div className="text-muted-foreground mt-1">
                              {nativeOrder.shipping_address.phone}
                            </div>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">
                          {t('该订单未填写收货地址', 'No shipping address on record')}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Linked Shipping Fee Bills (Native Standard Order — hidden when payment cards workbench is disabled) */}
                  {paymentCardsWorkbenchEnabled && (
                    <LinkedShippingBillsCard
                      sourceOrderType="native_order"
                      sourceOrderId={nativeOrder.id}
                      sourceOrderNo={normalizeNativeSourceOrderNo(
                        nativeOrder.display_id,
                        orderCenterDetail.order_no || order?.orderNo
                      )}
                      customerEmail={
                        nativeOrder.email ||
                        nativeOrder.customer?.email ||
                        order?.customerEmail ||
                        ''
                      }
                      customerId={nativeOrder.customer?.id || null}
                      refreshKey={coord.mutationEpoch + reloadNonce}
                    />
                  )}

                  {Boolean(effectiveRefreshLockErrorObj) && (
                    <div
                      className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-center justify-between gap-2"
                      data-testid="native-refresh-lock-banner"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>
                          {t(
                            `操作后刷新最新账本失败，已锁定全部写操作以防基于过期余额重复提交：${refreshLockError || ''}`,
                            `Post-action refresh failed; all write actions are locked to prevent stale-balance writes: ${refreshLockError || ''}`
                          )}
                        </span>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="bg-background shrink-0"
                        onClick={handleRequestReload}
                        data-testid="native-refresh-reload-btn"
                      >
                        {t('重新加载', 'Reload')}
                      </Button>
                    </div>
                  )}

                  {effectiveKind === 'standard' &&
                    orderCenterDetail.order_kind === 'standard' &&
                    !orderCenterDetail.custom &&
                    order?.id === nativeOrder.id &&
                    nativeOrder.id === orderCenterDetail.order_id && (
                      <NativeOrderActions
                        key={`${nativeOrder.id}:${sheetSessionId}`}
                        orderNo={orderCenterDetail.order_no || order.orderNo}
                        nativeOrder={nativeOrder}
                        orderCenterDetail={orderCenterDetail}
                        sheetSeq={sheetSeq}
                        sheetSessionId={sheetSessionId}
                        writeLocked={isWriteLocked}
                        onRequestReload={handleRequestReload}
                        onRetryReloadInPlace={handleRetryStandardReloadInPlace}
                      />
                    )}
                </>
              ) : nativeStatus === 'forbidden' ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 flex items-start gap-2">
                  <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    {t(
                      '当前账号未开通「订单」查看权限，无法读取客户联系方式、商品明细与收货地址。',
                      'Your account lacks Orders permission to view customer contact details, line items, and shipping address.'
                    )}
                  </span>
                </div>
              ) : nativeStatus === 'error' ? (
                <div
                  className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-xs text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300 flex items-center justify-between gap-2"
                  data-testid="native-order-error"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      {nativeError ||
                        t(
                          '未能加载订单详情，请稍后重试。',
                          'Unable to load order details right now.'
                        )}
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="bg-background shrink-0"
                    onClick={() => setReloadNonce(n => n + 1)}
                    data-testid="native-order-retry-btn"
                  >
                    {t('重试', 'Retry')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </ScrollArea>

        <SheetFooter>
          {effectiveKind === 'custom' ? (
            <div className="flex w-full items-center justify-between gap-2">
              {canShowWorkbenchLinks && customDetail?.order.customer_email && (
                <Button variant="outline" size="sm" asChild>
                  <Link
                    href={`/orders/payment-cards?email=${encodeURIComponent(customDetail.order.customer_email)}`}
                    onClick={() => onOpenChange(false)}
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    <span>{t('打包发收款卡', 'Issue Payment Card')}</span>
                  </Link>
                </Button>
              )}
              {canLinkDepositBill && resolvedCustomIdForLink && (
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  data-testid="sheet-view-deposit-bill-link"
                >
                  <a
                    href={withBasePath(
                      `/payment-bills?bill=${encodeURIComponent(`self_serve_deposit:${resolvedCustomIdForLink}`)}`
                    )}
                  >
                    <span>{t('查看定金账单', 'View Deposit Bill')}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </a>
                </Button>
              )}
              {canShowWorkbenchLinks && resolvedCustomIdForLink ? (
                <Button
                  size="sm"
                  asChild
                  className="bg-primary hover:bg-primary/90 text-primary-foreground ml-auto"
                  data-testid="sheet-open-custom-fulfillment-link"
                >
                  <Link
                    href={`/orders/custom?orderId=${encodeURIComponent(resolvedCustomIdForLink)}`}
                    onClick={() => onOpenChange(false)}
                  >
                    <span>{t('进入四阶段履约处置', 'Open 4-Stage Fulfillment')}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={() => onOpenChange(false)}
                >
                  {t('关闭', 'Close')}
                </Button>
              )}
            </div>
          ) : order ? (
            <div className="flex w-full items-center justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                {t('关闭', 'Close')}
              </Button>
            </div>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
