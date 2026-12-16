'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  MapPin,
  Package,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { CustomOrderDetailResponse, OrderCenterDetail } from '@/lib/admin-types'
import { evaluateStageWatermarks, formatDateTime, formatMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { getPublicMedusaAdminUrl } from '@/lib/bff/config'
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
import { PaymentPoolBar, StatusDotPill, type UnifiedOrderRow } from './order-visuals'

export function OrderDetailSheet({
  order,
  open,
  onOpenChange,
}: {
  order: UnifiedOrderRow | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const [loading, setLoading] = React.useState(false)
  const [customDetail, setCustomDetail] = React.useState<CustomOrderDetailResponse | null>(null)
  const [standardDetail, setStandardDetail] = React.useState<OrderCenterDetail | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open || !order) return
    let active = true
    setLoading(true)
    setError(null)
    setCustomDetail(null)
    setStandardDetail(null)

    if (order.kind === 'custom') {
      const targetId = order.customRecord?.id || order.id
      adminApi
        .getCustomOrderDetail(targetId)
        .then(res => {
          if (active) setCustomDetail(res)
        })
        .catch(err => {
          if (active) setError(err instanceof Error ? err.message : 'Failed to load detail')
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    } else {
      adminApi
        .getOrderCenterDetail(order.id)
        .then(res => {
          if (active) setStandardDetail(res)
        })
        .catch(err => {
          if (active) setError(err instanceof Error ? err.message : 'Failed to load detail')
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }

    return () => {
      active = false
    }
  }, [open, order])

  const watermarks = React.useMemo(() => {
    if (!order || order.kind !== 'custom') return []
    const paid = customDetail?.progress?.total_paid_cents ?? order.paidCents
    const total = customDetail?.progress?.grand_total_cents ?? order.totalCents
    return evaluateStageWatermarks(paid, total)
  }, [order, customDetail])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-[560px] p-0 flex flex-col"
        data-testid="order-detail-sheet"
      >
        <SheetHeader>
          <div className="flex items-center gap-2">
            <SheetTitle className="tabular-nums">{order?.orderNo || '—'}</SheetTitle>
            {order && (
              <Badge variant={order.kind === 'custom' ? 'default' : 'secondary'}>
                {order.kind === 'custom' ? t('定制单', 'Custom') : t('现货单', 'Standard')}
              </Badge>
            )}
          </div>
          <SheetDescription>
            {order ? `${order.customerEmail} · ${formatDateTime(order.createdAt, locale)}` : ''}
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
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700">
              {error}
            </div>
          ) : order?.kind === 'custom' ? (
            <div className="space-y-4">
              {/* Payment Pool Card */}
              <div className="rounded-xl border border-border bg-[#fafafa] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('总收款进度池', 'Payment Pool')}
                  </span>
                  <span className="text-xs font-medium tabular-nums text-foreground">
                    {t('待补差额', 'Remaining')}:{' '}
                    {formatMoney(
                      customDetail?.progress?.remaining_balance_cents ??
                        Math.max(0, order.totalCents - order.paidCents),
                      order.currencyCode
                    )}
                  </span>
                </div>
                <PaymentPoolBar
                  paidCents={customDetail?.progress?.total_paid_cents ?? order.paidCents}
                  totalCents={customDetail?.progress?.grand_total_cents ?? order.totalCents}
                  currencyCode={order.currencyCode}
                />
              </div>

              {/* 4-Stage Watermark Gate */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold text-foreground">
                  {t('四阶段状态机与水位线', '4-Stage Fulfillment & Watermarks')}
                </h4>
                <div className="space-y-2">
                  {(customDetail?.progress?.stages?.length
                    ? customDetail.progress.stages.map(st => ({
                        stage: st.stage_no,
                        label: st.label,
                        thresholdCents: st.unlock_threshold_cents,
                        shortfallCents: st.shortfall_cents,
                        unlocked: st.is_already_unlocked,
                        met: st.is_threshold_met,
                      }))
                    : watermarks.map(w => ({
                        stage: w.stage,
                        label: locale === 'en' ? w.labelEn : w.labelZh,
                        thresholdCents: w.thresholdCents,
                        shortfallCents: w.shortfallCents,
                        unlocked: order.stageStarted && (order.stage ?? 1) >= w.stage,
                        met: w.met,
                      }))
                  ).map(st => (
                    <div
                      key={st.stage}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {st.unlocked ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        ) : (
                          <Clock className="h-4 w-4 text-zinc-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-foreground truncate">{st.label}</div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {t('水位线', 'Threshold')}: {formatMoney(st.thresholdCents, order.currencyCode)}
                          </div>
                        </div>
                      </div>
                      {st.unlocked ? (
                        <StatusDotPill tone="emerald" label={t('已解锁', 'Unlocked')} />
                      ) : st.shortfallCents > 0 ? (
                        <StatusDotPill
                          tone="amber"
                          label={`${t('缺口', 'Short')} ${formatMoney(st.shortfallCents, order.currencyCode)}`}
                        />
                      ) : (
                        <StatusDotPill tone="blue" label={t('水位达标', 'Funded')} />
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
                <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-border p-3.5 text-xs">
                  <div>
                    <div className="text-muted-foreground">{t('材质', 'Metal')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail?.order.spec_json?.metal_type || order.customRecord?.spec_json?.metal_type || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('主石', 'Main Stone')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail?.order.spec_json?.main_stone || order.customRecord?.spec_json?.main_stone || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('尺寸 / 链长', 'Size / Length')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail?.order.spec_json?.ring_size_or_dimension ||
                        order.customRecord?.spec_json?.ring_size_or_dimension ||
                        '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('刻字', 'Engraving')}</div>
                    <div className="font-medium mt-0.5">
                      {customDetail?.order.spec_json?.engraving_text || '—'}
                    </div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-muted-foreground">{t('工艺与跟单备注', 'Notes')}</div>
                    <div className="font-medium mt-0.5 text-zinc-700">
                      {customDetail?.order.spec_json?.craftsmanship_notes ||
                        customDetail?.order.spec_json?.note ||
                        '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Artifacts */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {t('交付物与确认状态', 'Deliverables & Approvals')} (
                  {customDetail?.artifacts?.length ?? 0})
                </h4>
                {customDetail?.artifacts?.length ? (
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
                  <div className="rounded-lg border border-dashed border-border p-3.5 text-xs text-muted-foreground">
                    {t('暂无交付物记录，可前往四阶段履约抽屉上传草图 / 3D / 质检图。', 'No deliverables yet.')}
                  </div>
                )}
              </div>
            </div>
          ) : order ? (
            /* Standard Order Detail */
            <div className="space-y-5">
              <div className="rounded-xl border border-border bg-[#fafafa] p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">{t('实付 / 总价', 'Paid / Total')}</span>
                  <span className="font-semibold tabular-nums">
                    {formatMoney(
                      standardDetail?.amounts?.captured_minor ?? order.paidCents,
                      order.currencyCode
                    )}{' '}
                    /{' '}
                    {formatMoney(
                      standardDetail?.amounts?.total_minor ?? order.totalCents,
                      order.currencyCode
                    )}
                  </span>
                </div>
                <PaymentPoolBar
                  paidCents={standardDetail?.amounts?.captured_minor ?? order.paidCents}
                  totalCents={standardDetail?.amounts?.total_minor ?? order.totalCents}
                  currencyCode={order.currencyCode}
                />
                <div className="flex items-center justify-between text-xs pt-1">
                  <span className="text-muted-foreground">{t('履约状态', 'Fulfillment')}</span>
                  <Badge variant="outline">
                    {standardDetail?.fulfillment_status || order.status}
                  </Badge>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="flex items-center gap-1.5 text-xs font-semibold">
                  <Package className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{t('商品明细', 'Line Items')}</span>
                </h4>
                <div className="rounded-lg border border-border divide-y divide-border text-xs">
                  {standardDetail?.items?.length ? (
                    standardDetail.items.map((item, idx) => (
                      <div key={item.id || idx} className="flex items-center justify-between px-3.5 py-2.5">
                        <div>
                          <div className="font-medium">{item.title}</div>
                          <div className="text-[11px] text-muted-foreground">
                            Qty {item.quantity}
                            {item.variant_sku ? ` · ${item.variant_sku}` : ''}
                          </div>
                        </div>
                        <div className="font-medium tabular-nums">
                          {formatMoney(Math.round((item.unit_price || 0) * 100), order.currencyCode)}
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="px-3.5 py-3">
                      <div className="font-medium">{order.productTitle}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {order.productSubtitle}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="flex items-center gap-1.5 text-xs font-semibold">
                  <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{t('收货地址', 'Shipping Address')}</span>
                </h4>
                <div className="rounded-lg border border-border p-3.5 text-xs text-zinc-700 leading-relaxed">
                  {standardDetail?.shipping_address ? (
                    <>
                      <div className="font-medium text-foreground">
                        {standardDetail.shipping_address.first_name}{' '}
                        {standardDetail.shipping_address.last_name}
                      </div>
                      <div>{standardDetail.shipping_address.address_1}</div>
                      {standardDetail.shipping_address.address_2 && (
                        <div>{standardDetail.shipping_address.address_2}</div>
                      )}
                      <div>
                        {[
                          standardDetail.shipping_address.city,
                          standardDetail.shipping_address.province,
                          standardDetail.shipping_address.postal_code,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                      <div className="uppercase">{standardDetail.shipping_address.country_code}</div>
                      {standardDetail.shipping_address.phone && (
                        <div className="text-muted-foreground mt-1">
                          {standardDetail.shipping_address.phone}
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {t('客户地址已归档至 Medusa 原生订单，可在详情中核对。', 'Shipping address stored on native Medusa order.')}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </ScrollArea>

        <SheetFooter>
          {order?.kind === 'custom' ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link
                  href={`/orders/payment-cards?email=${encodeURIComponent(order.customerEmail)}`}
                  onClick={() => onOpenChange(false)}
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>{t('打包发收款卡', 'Issue Payment Card')}</span>
                </Link>
              </Button>
              <Button size="sm" asChild className="bg-[#18181b] hover:bg-zinc-800 text-white">
                <Link
                  href={`/orders/custom?orderId=${encodeURIComponent(order.id)}`}
                  onClick={() => onOpenChange(false)}
                >
                  <span>{t('进入四阶段履约处置', 'Open 4-Stage Fulfillment')}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </div>
          ) : order ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                {t('关闭', 'Close')}
              </Button>
              {permissions.isSuperAdmin && (
                <Button size="sm" variant="outline" asChild>
                  <a
                    href={`${getPublicMedusaAdminUrl()}/orders/${encodeURIComponent(order.id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>{t('在 Medusa 底层查看', 'Open in Medusa Admin')}</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </Button>
              )}
            </div>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
