'use client'

import * as React from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  MapPin,
  Package,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import type { PaymentBillDetail } from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { CustomOrderDetailResponse } from '@/lib/admin-types'
import { withBasePath } from '@/lib/base-path'
import {
  formatDateTime,
  formatMinorAmount,
  translateFulfillmentStatus,
  translateOrderStatus,
  translatePaymentStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { extractCustomOrderIdFromCenterDetail } from '@/lib/order-id-resolver'
import {
  formatPhase4OrderError,
  getCurrencyMinorDigits,
  majorToMinorSafe,
  phase4OrdersApi,
  type NativeMedusaOrderDetail,
  type OrderCenterDetailWithFinance,
} from '@/lib/phase4-orders-api'
import {
  isMatchingCustomDetailForOrder,
  isMatchingDepositBillForOrder,
} from '@/lib/payment-bills-helpers'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { PaymentPoolBar } from '@/components/orders/order-visuals'
import {
  SelfServeOrderReadOnlyPanel,
  type SupplementaryOrderLoadIssue,
} from '@/components/orders/self-serve-order-readonly-panel'

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>()
  const rawId = typeof params?.id === 'string' ? params.id : ''
  const orderId = React.useMemo(() => {
    try {
      return decodeURIComponent(rawId)
    } catch {
      return rawId
    }
  }, [rawId])

  const { locale, t } = useAdminI18n()
  const { permissions, paymentCardsWorkbenchEnabled } = useStaffSession()

  const [loading, setLoading] = React.useState(true)
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [orderCenterDetail, setOrderCenterDetail] =
    React.useState<OrderCenterDetailWithFinance | null>(null)
  const [depositBill, setDepositBill] = React.useState<PaymentBillDetail | null>(null)
  const [customDetail, setCustomDetail] = React.useState<CustomOrderDetailResponse | null>(null)
  const [nativeOrder, setNativeOrder] = React.useState<NativeMedusaOrderDetail | null>(null)
  const [supplementaryLoadIssue, setSupplementaryLoadIssue] =
    React.useState<SupplementaryOrderLoadIssue>(null)
  const [reloadTick, setReloadTick] = React.useState(0)

  React.useEffect(() => {
    if (!permissions.canAccessOrders || !orderId) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setErrorObj(null)
    setOrderCenterDetail(null)
    setDepositBill(null)
    setCustomDetail(null)
    setNativeOrder(null)
    setSupplementaryLoadIssue(null)

    const run = async () => {
      try {
        const oc = (await adminApi.getOrderCenterDetail(
          orderId,
          controller.signal
        )) as OrderCenterDetailWithFinance
        if (!active || controller.signal.aborted) return
        if (oc.order_id !== orderId) {
          setErrorObj(new AdminApiError(502, 'Order detail ID mismatch', 'INVALID_ORDER_RESPONSE'))
          return
        }
        setOrderCenterDetail(oc)

        if (oc.order_kind === 'custom' || Boolean(oc.custom)) {
          const authCustomId =
            oc.custom?.custom_order_id || extractCustomOrderIdFromCenterDetail(oc)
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
          if (!active || controller.signal.aborted) return

          let issue: SupplementaryOrderLoadIssue = null
          const expected = { orderId, customOrderId: authCustomId || '', orderNo: oc.order_no }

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

        if (oc.order_kind === 'standard' && permissions.canAccessNativeOrders) {
          try {
            const nat = await phase4OrdersApi.getNativeOrderDetail(orderId, controller.signal)
            if (active && !controller.signal.aborted && nat.id === orderId) {
              setNativeOrder(nat)
            }
          } catch {
            // Keep unified order-center view if native order read is restricted
          }
        }
      } catch (err) {
        if (active && !controller.signal.aborted) {
          setErrorObj(err)
        }
      } finally {
        if (active && !controller.signal.aborted) {
          setLoading(false)
        }
      }
    }

    void run()
    return () => {
      active = false
      controller.abort()
    }
  }, [
    orderId,
    permissions.canAccessOrders,
    permissions.canAccessCustomOrders,
    permissions.canAccessManualInvoices,
    permissions.canAccessNativeOrders,
    reloadTick,
  ])

  if (!permissions.canAccessOrders) {
    return (
      <div className="max-w-lg mx-auto py-12">
        <Alert variant="warning" data-testid="order-detail-no-access">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无访问权限', 'Access Restricted')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前账号尚未开通订单查看权限，请联系管理员配置。',
              'Your account does not have Orders access.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const errorMessage = errorObj ? formatPhase4OrderError(errorObj, locale) : null
  const authCustomId = orderCenterDetail
    ? orderCenterDetail.custom?.custom_order_id ||
      extractCustomOrderIdFromCenterDetail(orderCenterDetail)
    : null
  const isCustom =
    Boolean(orderCenterDetail) &&
    (orderCenterDetail!.order_kind === 'custom' || Boolean(orderCenterDetail!.custom))
  const hasAllowedActions = Boolean(
    orderCenterDetail && orderCenterDetail.allowed_actions.length > 0
  )
  const canShowHiddenWorkbenchLink =
    paymentCardsWorkbenchEnabled &&
    permissions.canAccessCustomOrders &&
    hasAllowedActions &&
    Boolean(authCustomId)
  const canViewDepositBill =
    orderCenterDetail?.source === 'storefront_self_serve' &&
    Boolean(authCustomId) &&
    (permissions.canAccessManualInvoices || permissions.canAccessCustomOrders)

  return (
    <div className="max-w-3xl mx-auto space-y-5" data-testid="order-detail-page">
      {/* Header Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Button variant="outline" size="sm" asChild data-testid="order-detail-back-btn">
            <Link href="/orders">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t('返回订单列表', 'Back to Orders')}</span>
            </Link>
          </Button>
          <h1
            className="text-xl font-semibold tracking-tight text-foreground tabular-nums"
            data-testid="order-detail-heading"
          >
            {orderCenterDetail?.order_no || orderId || t('订单详情', 'Order Detail')}
          </h1>
          {orderCenterDetail && (
            <Badge variant={isCustom ? 'default' : 'secondary'}>
              {isCustom
                ? orderCenterDetail.source === 'storefront_self_serve'
                  ? t('高定自助定金', 'Self-Serve Deposit')
                  : t('定制单', 'Custom')
                : orderCenterDetail.order_kind === 'invoice'
                  ? t('人工账单', 'Manual Bill')
                  : t('现货单', 'Standard')}
            </Badge>
          )}
          {orderCenterDetail && !hasAllowedActions && (
            <Badge variant="muted" className="text-[11px]" data-testid="order-detail-readonly-badge">
              {t('只读视图', 'Read-Only')}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {canViewDepositBill && authCustomId && (
            <Button
              variant="outline"
              size="sm"
              asChild
              data-testid="order-detail-view-deposit-bill-btn"
            >
              <a
                href={withBasePath(
                  `/payment-bills?bill=${encodeURIComponent(`self_serve_deposit:${authCustomId}`)}`
                )}
              >
                <span>{t('查看定金账单', 'View Deposit Bill')}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </a>
            </Button>
          )}
          {canShowHiddenWorkbenchLink && authCustomId && (
            <Button
              size="sm"
              asChild
              className="bg-primary text-primary-foreground hover:bg-primary/90"
              data-testid="order-detail-open-custom-workbench-btn"
            >
              <Link href={`/orders/custom?orderId=${encodeURIComponent(authCustomId)}`}>
                <span>{t('进入四阶段履约处置', 'Open 4-Stage Fulfillment')}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => setReloadTick(n => n + 1)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-4">
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-36 w-full rounded-xl" />
          <Skeleton className="h-44 w-full rounded-xl" />
        </div>
      ) : errorMessage ? (
        <Alert variant="destructive" data-testid="order-detail-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载订单详情失败', 'Failed to Load Order Detail')}</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>{errorMessage}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="bg-background"
              onClick={() => setReloadTick(n => n + 1)}
            >
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : orderCenterDetail && isCustom ? (
        <Card className="border-[#E5E2DC] dark:border-border bg-card">
          <CardContent className="p-5 space-y-4">
            <div className="text-xs text-muted-foreground tabular-nums">
              {t('创建时间', 'Created')}: {formatDateTime(orderCenterDetail.created_at, locale)}
            </div>
            <SelfServeOrderReadOnlyPanel
              orderCenterDetail={orderCenterDetail}
              depositBill={depositBill}
              customDetail={customDetail}
              nativeOrder={nativeOrder}
              supplementaryLoadIssue={supplementaryLoadIssue}
              locale={locale}
              t={t}
            />
          </CardContent>
        </Card>
      ) : orderCenterDetail ? (
        <Card className="border-[#E5E2DC] dark:border-border bg-card">
          <CardContent className="p-5 space-y-4">
            <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/30 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">
                  {t('订单财务汇总', 'Order Financial Summary')}
                </span>
                <Badge variant="outline">
                  {translateOrderStatus(orderCenterDetail.order_status, locale)}
                </Badge>
              </div>
              {orderCenterDetail.amounts && orderCenterDetail.minor_digits !== null ? (
                <PaymentPoolBar
                  netMinor={orderCenterDetail.amounts.net_minor}
                  totalMinor={orderCenterDetail.amounts.total_minor}
                  refundedMinor={orderCenterDetail.amounts.refunded_minor}
                  currencyCode={orderCenterDetail.currency_code}
                  minorDigits={orderCenterDetail.minor_digits}
                  unpricedLabel={t('待核对', 'Unpriced')}
                  refundedLabelPrefix={t('已退', 'Refunded')}
                />
              ) : null}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline">
                  {t('履约', 'Fulfillment')}:{' '}
                  {translateFulfillmentStatus(orderCenterDetail.fulfillment_status, locale)}
                </Badge>
                <Badge variant="outline">
                  {t('支付', 'Payment')}:{' '}
                  {translatePaymentStatus(orderCenterDetail.payment_status, locale)}
                </Badge>
              </div>
            </div>

            {nativeOrder && (
              <>
                <div className="space-y-2">
                  <h2 className="flex items-center gap-1.5 text-xs font-semibold">
                    <Package className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>{t('商品明细', 'Line Items')}</span>
                  </h2>
                  <div className="rounded-lg border border-[#E5E2DC] dark:border-border divide-y divide-[#E5E2DC] dark:divide-border text-xs">
                    {nativeOrder.items?.length ? (
                      nativeOrder.items.map(item => {
                        const cur = nativeOrder.currency_code || orderCenterDetail.currency_code
                        const digits = getCurrencyMinorDigits(cur, orderCenterDetail.minor_digits)
                        return (
                          <div key={item.id} className="flex items-center justify-between px-3.5 py-2.5">
                            <div>
                              <div className="font-medium">{item.title}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {t('数量', 'Qty')} {item.quantity}
                                {item.variant_sku ? ` · ${item.variant_sku}` : ''}
                              </div>
                            </div>
                            <div className="font-medium tabular-nums">
                              {formatMinorAmount(majorToMinorSafe(item.unit_price || 0, digits), cur, digits)}
                            </div>
                          </div>
                        )
                      })
                    ) : (
                      <div className="px-3.5 py-3 text-muted-foreground">{t('暂无商品明细', 'No items')}</div>
                    )}
                  </div>
                </div>

                {nativeOrder.shipping_address && (
                  <div className="space-y-2">
                    <h2 className="flex items-center gap-1.5 text-xs font-semibold">
                      <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{t('收货地址', 'Shipping Address')}</span>
                    </h2>
                    <div className="rounded-lg border border-[#E5E2DC] dark:border-border p-3.5 text-xs leading-relaxed">
                      <div className="font-medium">
                        {[nativeOrder.shipping_address.first_name, nativeOrder.shipping_address.last_name]
                          .filter(Boolean)
                          .join(' ') || t('未填写', 'Not provided')}
                      </div>
                      <div>{nativeOrder.shipping_address.address_1 || '—'}</div>
                      <div>
                        {[
                          nativeOrder.shipping_address.city,
                          nativeOrder.shipping_address.province,
                          nativeOrder.shipping_address.postal_code,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
