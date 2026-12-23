'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import {
  buildAdvanceStagePayload,
  buildCancelOrderPayload,
  buildLogisticsUpdatePayload,
  buildUpdatePricingPayload,
  centsToUsdInputString,
  computeBespokeStageReferences,
  computeOrderPaymentProgress,
  formatBigIntUsd,
  formatUnifiedOrderError,
  getNextMilestoneAction,
  getVisibleMilestonesForOrder,
  groupStageMediaByFourStages,
  isFullPaymentRequiredError,
  isStandardOrder,
  isUnifiedOrderVersionConflict,
  shouldShowPaymentProgressBar,
  shouldShowStageMediaSection,
  translateFulfillmentMode,
  translateGalleryKind,
  translateStudioStage,
  translateUnifiedOrderStatus,
  unifiedOrdersApi,
  type StudioStage,
  type UnifiedOrder,
  type UnifiedOrderStageMedia,
} from '@/lib/unified-orders-api'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'

type UnifiedOrderDetail = UnifiedOrder & { stage_media: UnifiedOrderStageMedia[] }

interface UnifiedOrderDetailSheetProps {
  orderId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOrderChanged: (order: UnifiedOrder) => void
}

function statusBadgeVariant(
  status: string
): 'success' | 'info' | 'warning' | 'destructive' | 'muted' {
  switch (status) {
    case 'delivered':
    case 'completed':
      return 'success'
    case 'active':
    case 'shipping':
    case 'shipped':
      return 'info'
    case 'ready':
      return 'warning'
    case 'cancelled':
      return 'destructive'
    default:
      return 'muted'
  }
}

export function UnifiedOrderDetailSheet({
  orderId,
  open,
  onOpenChange,
  onOrderChanged,
}: UnifiedOrderDetailSheetProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [detail, setDetail] = React.useState<UnifiedOrderDetail | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  // Inline Pricing Edit State
  const [pricingOpen, setPricingOpen] = React.useState(false)
  const [productTotalInput, setProductTotalInput] = React.useState('')
  const [shippingFeeInput, setShippingFeeInput] = React.useState('')
  const [savingPricing, setSavingPricing] = React.useState(false)
  const [pricingError, setPricingError] = React.useState<string | null>(null)
  const [pricingVersionConflict, setPricingVersionConflict] = React.useState(false)

  // Streamlined Stage Advance, Independent Logistics & Cancel State
  const [pendingJumpStage, setPendingJumpStage] = React.useState<StudioStage | null>(null)
  const [logisticsOpen, setLogisticsOpen] = React.useState(false)
  const [logisticsMode, setLogisticsMode] = React.useState<'edit' | 'deliver'>('edit')
  const [carrierInput, setCarrierInput] = React.useState('')
  const [trackingNumberInput, setTrackingNumberInput] = React.useState('')
  const [trackingUrlInput, setTrackingUrlInput] = React.useState('')
  const [cancelConfirmOpen, setCancelConfirmOpen] = React.useState(false)
  const [savingMilestones, setSavingMilestones] = React.useState(false)
  const [milestonesError, setMilestonesError] = React.useState<string | null>(null)
  const [milestonesVersionConflict, setMilestonesVersionConflict] = React.useState(false)
  const [milestonesPaymentBlocked, setMilestonesPaymentBlocked] = React.useState(false)

  // Stage Media Lightbox State
  const [lightboxMedia, setLightboxMedia] = React.useState<UnifiedOrderStageMedia | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const seqRef = React.useRef(0)

  const syncFormsFromOrder = React.useCallback((order: UnifiedOrder) => {
    setProductTotalInput(centsToUsdInputString(order.product_total_cents))
    setShippingFeeInput(centsToUsdInputString(order.shipping_fee_cents))
    setCarrierInput(order.shipping_carrier ?? '')
    setTrackingNumberInput(order.tracking_number ?? '')
    setTrackingUrlInput(order.tracking_url ?? '')
  }, [])

  const loadDetail = React.useCallback(async () => {
    if (!orderId) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++seqRef.current

    setLoading(true)
    setLoadError(null)
    try {
      const res = await unifiedOrdersApi.getDetail(orderId, controller.signal)
      if (controller.signal.aborted || seq !== seqRef.current) return
      setDetail(res.order)
      syncFormsFromOrder(res.order)
      onOrderChanged(res.order)
      setPricingError(null)
      setPricingVersionConflict(false)
      setMilestonesError(null)
      setMilestonesVersionConflict(false)
      setMilestonesPaymentBlocked(false)
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return
      setLoadError(formatUnifiedOrderError(err, locale))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [orderId, locale, onOrderChanged, syncFormsFromOrder])

  React.useEffect(() => {
    if (!open || !orderId) return
    void loadDetail()
    return () => {
      abortRef.current?.abort()
    }
  }, [open, orderId, loadDetail])

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(t(`已复制 ${text}`, `Copied ${text}`))
      window.setTimeout(() => {
        setCopiedKey(curr => (curr === key ? null : curr))
      }, 1500)
    } catch {
      toast.error(t('复制失败，请手动选中复制', 'Copy failed'))
    }
  }

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
    setPricingError(null)
    setPricingVersionConflict(false)

    let payload
    try {
      payload = buildUpdatePricingPayload({
        version: detail.version,
        product_total_usd: productTotalInput,
        shipping_fee_usd: shippingFeeInput,
        current_product_total_cents: detail.product_total_cents,
        current_shipping_fee_cents: detail.shipping_fee_cents,
        locale,
      })
    } catch (err) {
      setPricingError(err instanceof Error ? err.message : t('请核对价格输入', 'Check pricing input'))
      return
    }

    setSavingPricing(true)
    try {
      const res = await unifiedOrdersApi.updatePricing(detail.id, payload)
      const merged: UnifiedOrderDetail = {
        ...res.order,
        stage_media: detail.stage_media,
      }
      setDetail(merged)
      syncFormsFromOrder(merged)
      onOrderChanged(merged)
      setPricingOpen(false)
      toast.success(
        t(
          `定价已更新（当前版本 v${merged.version}）`,
          `Pricing updated (v${merged.version})`
        )
      )
    } catch (err) {
      setPricingError(formatUnifiedOrderError(err, locale))
      setPricingVersionConflict(isUnifiedOrderVersionConflict(err))
    } finally {
      setSavingPricing(false)
    }
  }

  const submitMilestonePatch = async (
    payload: Parameters<typeof unifiedOrdersApi.updateMilestones>[1],
    successMessage: string
  ): Promise<boolean> => {
    if (!detail) return false
    setMilestonesError(null)
    setMilestonesVersionConflict(false)
    setMilestonesPaymentBlocked(false)
    setSavingMilestones(true)
    try {
      const res = await unifiedOrdersApi.updateMilestones(detail.id, payload)
      const merged: UnifiedOrderDetail = {
        ...res.order,
        stage_media: detail.stage_media,
      }
      setDetail(merged)
      syncFormsFromOrder(merged)
      onOrderChanged(merged)
      setPendingJumpStage(null)
      setLogisticsOpen(false)
      setCancelConfirmOpen(false)
      toast.success(successMessage)
      return true
    } catch (err) {
      setMilestonesError(formatUnifiedOrderError(err, locale))
      setMilestonesVersionConflict(isUnifiedOrderVersionConflict(err))
      setMilestonesPaymentBlocked(isFullPaymentRequiredError(err))
      return false
    } finally {
      setSavingMilestones(false)
    }
  }

  const handleAdvanceToStage = async (targetStage: StudioStage) => {
    if (!detail) return
    let payload
    try {
      payload = buildAdvanceStagePayload(detail, targetStage, new Date(), locale)
    } catch (err) {
      setMilestonesError(err instanceof Error ? err.message : t('无法切换阶段', 'Cannot switch stage'))
      return
    }
    const label = translateStudioStage(targetStage, locale)
    await submitMilestonePatch(payload, t(`已更新至「${label}」`, `Updated to ${label}`))
  }

  const handleOpenLogistics = (mode: 'edit' | 'deliver') => {
    if (!detail) return
    setMilestonesError(null)
    setMilestonesVersionConflict(false)
    setMilestonesPaymentBlocked(false)
    setPendingJumpStage(null)
    setCancelConfirmOpen(false)
    syncFormsFromOrder(detail)
    setLogisticsMode(mode)
    setLogisticsOpen(true)
  }

  const handleSaveLogistics = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
    setMilestonesError(null)
    setMilestonesVersionConflict(false)
    setMilestonesPaymentBlocked(false)

    let payload
    try {
      payload = buildLogisticsUpdatePayload(
        detail,
        {
          shipping_carrier: carrierInput,
          tracking_number: trackingNumberInput,
          tracking_url: trackingUrlInput,
          markAsShipped: logisticsMode === 'deliver',
        },
        new Date(),
        locale
      )
    } catch (err) {
      setMilestonesError(
        err instanceof Error ? err.message : t('请核对物流信息', 'Check logistics inputs')
      )
      return
    }

    await submitMilestonePatch(
      payload,
      logisticsMode === 'deliver'
        ? t('已确认产品交付', 'Order marked as delivered to shipping')
        : t('物流信息已保存', 'Logistics saved')
    )
  }

  const handleConfirmCancelOrder = async () => {
    if (!detail) return
    let payload
    try {
      payload = buildCancelOrderPayload(detail, locale)
    } catch (err) {
      setMilestonesError(err instanceof Error ? err.message : t('无法取消订单', 'Cannot cancel order'))
      return
    }
    await submitMilestonePatch(payload, t('订单已取消', 'Order cancelled'))
  }

  const progress = React.useMemo(
    () => (detail ? computeOrderPaymentProgress(detail, locale) : null),
    [detail, locale]
  )

  const bespokeStageRefs = React.useMemo(
    () =>
      detail && shouldShowPaymentProgressBar(detail.fulfillment_mode)
        ? computeBespokeStageReferences(detail, locale)
        : null,
    [detail, locale]
  )

  const stageMediaGroups = React.useMemo(
    () => (detail ? groupStageMediaByFourStages(detail.stage_media || []) : []),
    [detail]
  )

  const isStandard = isStandardOrder(detail)
  const isCancelled = detail?.status === 'cancelled'
  const showProgressBar = detail ? shouldShowPaymentProgressBar(detail.fulfillment_mode) : false
  const showStageMedia = detail ? shouldShowStageMediaSection(detail.fulfillment_mode) : false
  const visibleMilestones = React.useMemo(
    () => (detail ? getVisibleMilestonesForOrder(detail.fulfillment_mode) : []),
    [detail]
  )
  const nextAction = React.useMemo(
    () => (detail ? getNextMilestoneAction(detail) : null),
    [detail]
  )
  const currentStageIndex =
    detail?.current_stage ? visibleMilestones.indexOf(detail.current_stage) : -1
  const hasLogistics = Boolean(
    detail?.shipping_carrier || detail?.tracking_number || detail?.tracking_url
  )

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl p-0 bg-background"
          data-testid="unified-order-detail-sheet"
        >
          <SheetHeader className="bg-background">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <SheetTitle className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-[#0B0B0B] px-2.5 py-0.5 font-mono text-sm font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                    {detail?.order_no || '—'}
                  </span>
                  {detail ? (
                    <button
                      type="button"
                      onClick={() => void copyText('order_no', detail.order_no)}
                      title={t('复制主单号', 'Copy order no')}
                      data-testid="detail-copy-order-no"
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-[#E5E2DC] bg-[#F7F6F3] text-foreground hover:bg-accent cursor-pointer dark:border-border dark:bg-muted"
                    >
                      {copiedKey === 'order_no' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  ) : null}
                  {detail ? (
                    <Badge variant={statusBadgeVariant(detail.status)}>
                      {translateUnifiedOrderStatus(detail.status, locale)}
                    </Badge>
                  ) : null}
                  {detail ? (
                    <Badge
                      variant={detail.fulfillment_mode === 'bespoke' ? 'secondary' : 'outline'}
                    >
                      {translateFulfillmentMode(detail.fulfillment_mode, locale)}
                    </Badge>
                  ) : null}
                  {detail ? (
                    <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                      v{detail.version}
                    </span>
                  ) : null}
                </SheetTitle>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading}
                onClick={() => void loadDetail()}
                data-testid="order-detail-refresh-btn"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                {t('刷新', 'Refresh')}
              </Button>
            </div>
            <SheetDescription className="truncate">
              {detail?.title || t('订单详情', 'Order detail')}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1 h-[calc(100vh-88px)]">
            <div className="space-y-6 px-6 py-5">
              {loading && !detail ? (
                <div className="space-y-4">
                  <Skeleton className="h-28 w-full rounded-xl" />
                  <Skeleton className="h-44 w-full rounded-xl" />
                  <Skeleton className="h-52 w-full rounded-xl" />
                </div>
              ) : loadError ? (
                <Alert variant="destructive" data-testid="order-detail-load-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('加载订单详情失败', 'Failed to Load Order')}</AlertTitle>
                  <AlertDescription className="mt-2 flex items-center justify-between gap-2 text-xs">
                    <span>{loadError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void loadDetail()}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : detail && progress ? (
                <>
                  {/* 1. 订单总览 */}
                  <section
                    className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-3 dark:border-border"
                    data-testid="detail-overview-section"
                  >
                    <div className="flex items-start gap-3">
                      {detail.preview_url ? (
                        <img
                          src={detail.preview_url}
                          alt={detail.title}
                          className="h-14 w-14 shrink-0 rounded-lg border border-[#E5E2DC] object-cover bg-[#F7F6F3] dark:border-border"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted">
                          <ImageIcon className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h2 className="text-sm font-semibold text-foreground break-words">
                            {detail.title}
                          </h2>
                          {detail.is_test ? (
                            <Badge variant="warning" className="text-[10px]">
                              {t('测试单', 'Test')}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>
                            {t('类型：', 'Type: ')}
                            <span className="font-medium text-foreground">
                              {translateFulfillmentMode(detail.fulfillment_mode, locale)}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums">
                            v{detail.version}
                          </span>
                        </div>
                      </div>
                    </div>

                    <Separator />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="text-muted-foreground">
                          {t('订单号', 'Order No')}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-foreground">
                            {detail.order_no}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copyText('overview_order_no', detail.order_no)}
                            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                            title={t('复制', 'Copy')}
                          >
                            {copiedKey === 'overview_order_no' ? (
                              <Check className="h-3 w-3 text-emerald-700" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="text-muted-foreground">
                          {t('原单号', 'Legacy Order No')}
                        </div>
                        <div className="font-mono text-foreground">
                          {detail.legacy_order_no || <span className="text-muted-foreground">—</span>}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="text-muted-foreground">
                          {t('客户编号', 'Customer')}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {detail.customer_no ? (
                            <>
                              {permissions.canAccessCustomers ? (
                                <Link
                                  href={`/customer-profiles?cus=${encodeURIComponent(detail.customer_no)}`}
                                  className="inline-flex items-center gap-1 rounded bg-[#0B0B0B] px-2 py-0.5 font-mono text-[11px] font-semibold text-white hover:bg-[#0B0B0B]/85 dark:bg-primary dark:text-primary-foreground"
                                  data-testid="detail-cus-link"
                                >
                                  {detail.customer_no}
                                  <ExternalLink className="h-3 w-3" />
                                </Link>
                              ) : (
                                <span className="rounded bg-[#0B0B0B] px-2 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                                  {detail.customer_no}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => void copyText('cus', detail.customer_no!)}
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                title={t('复制客户号', 'Copy CUS')}
                              >
                                {copiedKey === 'cus' ? (
                                  <Check className="h-3 w-3 text-emerald-700" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </>
                          ) : (
                            <span className="text-muted-foreground">
                              {t('未归属客户', 'Unassigned')}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="text-muted-foreground">
                          {t('创建时间 / 最近更新', 'Created / Updated')}
                        </div>
                        <div className="tabular-nums text-foreground">
                          {formatDateTime(detail.created_at, locale)}
                        </div>
                        <div className="tabular-nums text-[11px] text-muted-foreground">
                          {t('更新于 ', 'Updated ')}
                          {formatDateTime(detail.updated_at, locale)}
                        </div>
                      </div>
                    </div>

                    {!isStandard && detail.threshold_policy_code ? (
                      <div className="flex items-center gap-2 rounded-lg bg-[#F7F6F3] px-3 py-1.5 text-[11px] text-muted-foreground dark:bg-muted/40">
                        <span>{t('创建时水位模板：', 'Threshold Policy: ')}</span>
                        <span className="font-mono font-medium text-foreground">
                          {detail.threshold_policy_code}
                        </span>
                      </div>
                    ) : null}
                  </section>

                  {/* 2. 价格与支付区块（标品展示金额与状态，定制展示实付池进度条） */}
                  <section
                    className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-4 dark:border-border"
                    data-testid="detail-pricing-section"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {isStandard
                          ? t('金额与支付状态', 'Pricing & Payment Status')
                          : t('金额与实付进度', 'Pricing & Payment')}
                      </h3>
                      <Button
                        type="button"
                        size="sm"
                        variant={pricingOpen ? 'secondary' : 'outline'}
                        onClick={() => {
                          setPricingOpen(prev => !prev)
                          setPricingError(null)
                          setPricingVersionConflict(false)
                          syncFormsFromOrder(detail)
                        }}
                        data-testid="toggle-edit-pricing-btn"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        {pricingOpen ? t('收起', 'Close') : t('修改价格', 'Edit Pricing')}
                      </Button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 dark:border-border dark:bg-muted/40">
                        <div className="text-[11px] text-muted-foreground">
                          {isStandard ? t('产品金额', 'Product Amount') : t('产品总价', 'Product Total')}
                        </div>
                        <div className="mt-1 text-sm font-semibold text-foreground tabular-nums">
                          {formatBigIntUsd(detail.product_total_cents, {
                            currencyCode: detail.currency_code,
                            minorDigits: detail.minor_digits,
                            unpricedLabel: t('未定价', 'Unpriced'),
                          })}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 dark:border-border dark:bg-muted/40">
                        <div className="text-[11px] text-muted-foreground">
                          {t('运费', 'Shipping')}
                        </div>
                        <div className="mt-1 text-sm font-semibold text-foreground tabular-nums">
                          {formatBigIntUsd(detail.shipping_fee_cents, {
                            currencyCode: detail.currency_code,
                            minorDigits: detail.minor_digits,
                          })}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 dark:border-border dark:bg-muted/40">
                        <div className="text-[11px] text-muted-foreground">
                          {t('应付总额', 'Grand Total')}
                        </div>
                        <div className="mt-1 text-sm font-semibold text-foreground tabular-nums">
                          {formatBigIntUsd(detail.grand_total_cents, {
                            currencyCode: detail.currency_code,
                            minorDigits: detail.minor_digits,
                            unpricedLabel: t('未定价', 'Unpriced'),
                          })}
                        </div>
                        {progress.adjustmentCents !== 0n ? (
                          <div className="mt-0.5 text-[10px] text-muted-foreground tabular-nums">
                            {t('含调整 ', 'Adj. ')}
                            {formatBigIntUsd(progress.adjustmentCents, {
                              currencyCode: detail.currency_code,
                              minorDigits: detail.minor_digits,
                            })}
                          </div>
                        ) : null}
                      </div>
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 dark:border-border dark:bg-muted/40">
                        <div className="text-[11px] text-muted-foreground">
                          {isStandard ? t('实付金额', 'Paid Amount') : t('累计净实付', 'Net Paid')}
                        </div>
                        <div className="mt-1 text-sm font-semibold text-foreground tabular-nums">
                          {formatBigIntUsd(detail.total_paid_cents, {
                            currencyCode: detail.currency_code,
                            minorDigits: detail.minor_digits,
                          })}
                        </div>
                      </div>
                    </div>

                    {showProgressBar ? (
                      <div className="space-y-3" data-testid="detail-bespoke-progress-block">
                        {bespokeStageRefs ? (
                          <>
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-medium text-foreground">
                                  {t('实付进度', 'Payment Progress')}
                                </span>
                                <span
                                  className={
                                    progress.isFullSettlementMet
                                      ? 'font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums'
                                      : 'font-semibold text-foreground tabular-nums'
                                  }
                                  data-testid="detail-paid-percent"
                                >
                                  {bespokeStageRefs.headlineLabel}
                                </span>
                              </div>

                              {/* Progress Bar with Stage Reference Tick Marks */}
                              <div
                                className="relative h-2.5 w-full overflow-hidden rounded-full bg-[#E5E2DC] dark:bg-muted"
                                data-testid="detail-bespoke-progress-bar"
                              >
                                <div
                                  className={
                                    progress.isFullSettlementMet
                                      ? 'h-full rounded-full bg-emerald-700 transition-all'
                                      : 'h-full rounded-full bg-[#0B0B0B] transition-all dark:bg-primary'
                                  }
                                  style={{ width: `${bespokeStageRefs.barFillPercent}%` }}
                                />
                                {bespokeStageRefs.ticks.map(tick => (
                                  <span
                                    key={tick.key}
                                    data-testid={`bespoke-tick-${tick.key}`}
                                    title={tick.stages
                                      .map(
                                        s =>
                                          `${locale === 'en' ? s.labelEn : s.labelZh} ${formatBigIntUsd(s.thresholdCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits, compactWhole: true })}`
                                      )
                                      .join(' / ')}
                                    style={{ left: `${tick.barPositionPercent}%` }}
                                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-white dark:bg-background"
                                  />
                                ))}
                              </div>
                            </div>

                            {/* Compact 4-Stage Reference Threshold Grid */}
                            <div
                              className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                              data-testid="detail-bespoke-stage-thresholds"
                            >
                              {bespokeStageRefs.stages.map(stage => (
                                <div
                                  key={stage.stageNo}
                                  data-testid={`bespoke-threshold-stage-${stage.stageNo}`}
                                  className={
                                    stage.isMet
                                      ? 'rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-2 dark:border-emerald-900/50 dark:bg-emerald-950/30'
                                      : 'rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-2 dark:border-border dark:bg-muted/40'
                                  }
                                >
                                  <div className="flex items-center justify-between gap-1 text-[11px]">
                                    <span className="font-medium text-foreground truncate">
                                      {locale === 'en' ? stage.labelEn : stage.labelZh}
                                    </span>
                                    <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                                      {stage.ratioLabel}
                                    </span>
                                  </div>
                                  <div className="mt-1 text-xs font-semibold text-foreground tabular-nums">
                                    {formatBigIntUsd(stage.thresholdCents, {
                                      currencyCode: detail.currency_code,
                                      minorDigits: detail.minor_digits,
                                      compactWhole: true,
                                    })}
                                  </div>
                                  <div className="mt-1">
                                    {stage.isMet ? (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                                        {t('已达标', 'Met')}
                                      </span>
                                    ) : (
                                      <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300 tabular-nums">
                                        {t('差 ', 'Due ')}
                                        {formatBigIntUsd(stage.shortfallCents, {
                                          currencyCode: detail.currency_code,
                                          minorDigits: detail.minor_digits,
                                          compactWhole: true,
                                        })}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>

                            {progress.isProductPaidButShippingDue ? (
                              <Alert variant="warning" data-testid="detail-shipping-shortfall-alert">
                                <AlertTriangle className="h-4 w-4" />
                                <AlertDescription className="text-xs font-medium tabular-nums">
                                  {t(
                                    `产品款已结清，待补运费 ${formatBigIntUsd(progress.shippingShortfallCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}，发货需结清全款`,
                                    `Product total settled. Shipping due: ${formatBigIntUsd(progress.shippingShortfallCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}.`
                                  )}
                                </AlertDescription>
                              </Alert>
                            ) : null}
                          </>
                        ) : (
                          <div
                            className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
                            data-testid="detail-bespoke-unpriced-notice"
                          >
                            <span>{t('实付进度', 'Payment Progress')}</span>
                            <span className="font-medium">{t('待登记产品总价', 'Pending product total')}</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 text-xs dark:border-border dark:bg-muted/40"
                        data-testid="detail-standard-payment-status"
                      >
                        <span className="text-muted-foreground">{t('支付状态', 'Payment Status')}</span>
                        {progress.grandTotalCents === null ? (
                          <Badge variant="muted">{t('未定价', 'Unpriced')}</Badge>
                        ) : progress.isFullSettlementMet ? (
                          <Badge variant="success">{t('已结清', 'Paid in Full')}</Badge>
                        ) : (
                          <Badge variant="warning" className="tabular-nums">
                            {t(
                              `待支付 ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}`,
                              `Balance due ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}`
                            )}
                          </Badge>
                        )}
                      </div>
                    )}

                    {/* Inline Pricing Form */}
                    {pricingOpen ? (
                      <form
                        onSubmit={handleSavePricing}
                        className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 space-y-3 dark:border-border dark:bg-muted/40"
                        data-testid="edit-pricing-form"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <Label htmlFor="edit-product-total-usd" className="text-xs">
                              {t('新产品总价 (USD)', 'New Product Total (USD)')}
                            </Label>
                            <div className="relative">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                $
                              </span>
                              <Input
                                id="edit-product-total-usd"
                                inputMode="decimal"
                                value={productTotalInput}
                                onChange={e => setProductTotalInput(e.target.value)}
                                placeholder={t('留空表示未定价', 'Empty = unpriced')}
                                className="h-8 bg-background pl-6 text-xs tabular-nums"
                                data-testid="edit-pricing-product-input"
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="edit-shipping-fee-usd" className="text-xs">
                              {t('新运费 (USD)', 'New Shipping Fee (USD)')}
                            </Label>
                            <div className="relative">
                              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                $
                              </span>
                              <Input
                                id="edit-shipping-fee-usd"
                                inputMode="decimal"
                                value={shippingFeeInput}
                                onChange={e => setShippingFeeInput(e.target.value)}
                                placeholder="0.00"
                                className="h-8 bg-background pl-6 text-xs tabular-nums"
                                required
                                data-testid="edit-pricing-shipping-input"
                              />
                            </div>
                          </div>
                        </div>

                        {!isStandard ? (
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              '涨价不回锁已开工阶段，仅影响后续发货全款核验。',
                              'Price increases never lock already-started stages.'
                            )}
                          </p>
                        ) : null}

                        {pricingError ? (
                          <Alert variant="destructive" data-testid="edit-pricing-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span>{pricingError}</span>
                              {pricingVersionConflict ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void loadDetail()}
                                  data-testid="pricing-conflict-refresh-btn"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  {t('刷新最新订单', 'Refresh Order')}
                                </Button>
                              ) : null}
                            </AlertDescription>
                          </Alert>
                        ) : null}

                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingPricing}
                            onClick={() => setPricingOpen(false)}
                          >
                            {t('取消', 'Cancel')}
                          </Button>
                          <Button
                            type="submit"
                            size="sm"
                            disabled={savingPricing}
                            className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                            data-testid="save-pricing-btn"
                          >
                            {savingPricing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                            {t('保存调价', 'Save Pricing')}
                          </Button>
                        </div>
                      </form>
                    ) : null}
                  </section>

                  {/* 3. 一键推进履约进度 + 独立轻量物流卡片 */}
                  <section
                    className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-4 dark:border-border"
                    data-testid="detail-milestones-section"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {isStandard
                          ? t('物流与签收', 'Shipping & Delivery')
                          : t('履约进度与物流', 'Milestones & Logistics')}
                      </h3>

                      {isCancelled ? (
                        <Badge variant="destructive" data-testid="detail-cancelled-badge">
                          {t('已取消', 'Cancelled')}
                        </Badge>
                      ) : nextAction ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={savingMilestones}
                          onClick={() => {
                            if (nextAction.kind === 'open_logistics') {
                              handleOpenLogistics('deliver')
                            } else {
                              void handleAdvanceToStage(nextAction.targetStage)
                            }
                          }}
                          className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                          data-testid="smart-advance-stage-btn"
                        >
                          {savingMilestones ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : nextAction.kind === 'open_logistics' ? (
                            <Truck className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowRight className="h-3.5 w-3.5" />
                          )}
                          {locale === 'en' ? nextAction.labelEn : nextAction.labelZh}
                        </Button>
                      ) : (
                        <Badge variant="success" data-testid="detail-delivered-badge">
                          <CheckCircle2 className="h-3 w-3" />
                          {t('已签收', 'Delivered')}
                        </Badge>
                      )}
                    </div>

                    {/* Clickable Stage Cards Grid: 2 steps for standard, 6 steps for bespoke */}
                    <ol
                      className={
                        isStandard
                          ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                          : 'grid grid-cols-2 sm:grid-cols-3 gap-2.5'
                      }
                    >
                      {visibleMilestones.map((stage, idx) => {
                        const tsKey = `${stage}_at` as const
                        const timestamp = detail[tsKey]
                        const isCurrent = detail.current_stage === stage
                        const isCompleted =
                          Boolean(timestamp) ||
                          (currentStageIndex >= 0 && idx < currentStageIndex)
                        const isSelectedJump = pendingJumpStage === stage
                        const canClickStage = !isCancelled && !savingMilestones && !isCurrent

                        return (
                          <li key={stage}>
                            <button
                              type="button"
                              disabled={!canClickStage}
                              onClick={() => {
                                if (!canClickStage) return
                                setMilestonesError(null)
                                setMilestonesVersionConflict(false)
                                setMilestonesPaymentBlocked(false)
                                if (stage === 'shipping') {
                                  handleOpenLogistics('deliver')
                                } else {
                                  setLogisticsOpen(false)
                                  setPendingJumpStage(prev => (prev === stage ? null : stage))
                                }
                              }}
                              data-testid={`stage-card-${stage}`}
                              className={
                                isSelectedJump
                                  ? 'w-full rounded-lg border-2 border-[#0B0B0B] bg-[#F7F6F3] p-2.5 text-left transition-colors cursor-pointer dark:border-primary dark:bg-muted/60'
                                  : isCurrent
                                    ? 'w-full rounded-lg border-2 border-[#0B0B0B] bg-[#F7F6F3] p-2.5 text-left dark:border-primary dark:bg-muted/60'
                                    : isCompleted
                                      ? `w-full rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5 text-left transition-colors dark:border-emerald-900/50 dark:bg-emerald-950/30 ${canClickStage ? 'hover:border-[#0B0B0B] cursor-pointer' : ''}`
                                      : `w-full rounded-lg border border-[#E5E2DC] bg-background p-2.5 text-left transition-colors dark:border-border ${canClickStage ? 'hover:border-[#0B0B0B] hover:bg-[#F7F6F3]/60 cursor-pointer' : ''}`
                              }
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-semibold text-foreground">
                                  {isStandard
                                    ? translateStudioStage(stage, locale)
                                    : `${idx + 1}. ${translateStudioStage(stage, locale)}`}
                                </span>
                                {isCurrent ? (
                                  <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                                    {t('当前', 'Now')}
                                  </Badge>
                                ) : isCompleted ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                                ) : null}
                              </div>
                              <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                                {timestamp ? formatDateTime(timestamp, locale) : '—'}
                              </div>
                            </button>
                          </li>
                        )
                      })}
                    </ol>

                    {/* Lightweight inline confirmation strip when clicking a stage card */}
                    {pendingJumpStage && !isCancelled ? (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#0B0B0B]/20 bg-[#F7F6F3] px-3 py-2 text-xs dark:border-border dark:bg-muted/50"
                        data-testid="stage-jump-confirm-bar"
                      >
                        <span className="font-medium text-foreground">
                          {t(
                            `切换至「${translateStudioStage(pendingJumpStage, locale)}」？`,
                            `Switch stage to ${translateStudioStage(pendingJumpStage, locale)}?`
                          )}
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingMilestones}
                            onClick={() => setPendingJumpStage(null)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {t('取消', 'Cancel')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingMilestones}
                            onClick={() => void handleAdvanceToStage(pendingJumpStage)}
                            className="h-7 bg-[#0B0B0B] px-2.5 text-xs text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                            data-testid="confirm-stage-jump-btn"
                          >
                            {savingMilestones ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            {t('确认切换', 'Confirm')}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {/* Independent Lightweight Logistics Sub-Card */}
                    <div
                      className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 text-xs space-y-2.5 dark:border-border dark:bg-muted/40"
                      data-testid="detail-logistics-card"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">{t('物流信息', 'Shipment')}</span>
                        <div className="flex items-center gap-2">
                          {detail.tracking_url && !logisticsOpen ? (
                            <a
                              href={detail.tracking_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2 hover:opacity-80"
                            >
                              {t('查看物流轨迹', 'Track')}
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : null}
                          {!isCancelled && !logisticsOpen ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={savingMilestones}
                              onClick={() => handleOpenLogistics('edit')}
                              className="h-7 px-2.5 text-xs bg-background"
                              data-testid="toggle-logistics-edit-btn"
                            >
                              <Pencil className="h-3 w-3" />
                              {hasLogistics
                                ? t('修改物流', 'Edit')
                                : t('填写物流', 'Add')}
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {!logisticsOpen ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div>
                            <span className="text-muted-foreground">{t('承运商：', 'Carrier: ')}</span>
                            <span className="font-medium text-foreground">
                              {detail.shipping_carrier || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground">{t('运单号：', 'Tracking No: ')}</span>
                            <span className="font-mono font-medium text-foreground">
                              {detail.tracking_number || '—'}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <form
                          onSubmit={handleSaveLogistics}
                          className="space-y-3 pt-1"
                          data-testid="edit-logistics-form"
                        >
                          {logisticsMode === 'deliver' && !progress.isFullSettlementMet ? (
                            <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300 tabular-nums">
                              {progress.remainingGrandCents !== null &&
                              progress.remainingGrandCents > 0n
                                ? t(
                                    `尚差 ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}，需结清全款后方可交付。`,
                                    `Balance due ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })} — full settlement required.`
                                  )
                                : t('请先确认定价并结清全款后交付。', 'Set pricing and settle in full before delivery.')}
                            </div>
                          ) : null}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                              <Label htmlFor="logistics-carrier" className="text-xs">
                                {t('承运商', 'Carrier')}
                              </Label>
                              <Input
                                id="logistics-carrier"
                                value={carrierInput}
                                onChange={e => setCarrierInput(e.target.value)}
                                placeholder={t('例如：FedEx / DHL / UPS', 'e.g. FedEx / DHL / UPS')}
                                className="h-8 bg-background text-xs"
                                data-testid="edit-logistics-carrier-input"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor="logistics-tracking-no" className="text-xs">
                                {t('运单号', 'Tracking Number')}
                              </Label>
                              <Input
                                id="logistics-tracking-no"
                                value={trackingNumberInput}
                                onChange={e => setTrackingNumberInput(e.target.value)}
                                placeholder={t('输入运单号', 'Enter tracking number')}
                                className="h-8 bg-background font-mono text-xs"
                                data-testid="edit-logistics-tracking-input"
                              />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor="logistics-tracking-url" className="text-xs">
                              {t('查询链接（选填）', 'Tracking URL (Optional)')}
                            </Label>
                            <Input
                              id="logistics-tracking-url"
                              type="url"
                              value={trackingUrlInput}
                              onChange={e => setTrackingUrlInput(e.target.value)}
                              placeholder="https://..."
                              className="h-8 bg-background text-xs"
                              data-testid="edit-logistics-url-input"
                            />
                          </div>

                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={savingMilestones}
                              onClick={() => {
                                setLogisticsOpen(false)
                                syncFormsFromOrder(detail)
                              }}
                              className="h-7 px-2.5 text-xs bg-background"
                            >
                              {t('取消', 'Cancel')}
                            </Button>
                            <Button
                              type="submit"
                              size="sm"
                              disabled={savingMilestones}
                              className="h-7 bg-[#0B0B0B] px-3 text-xs text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                              data-testid="save-logistics-btn"
                            >
                              {savingMilestones ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              {logisticsMode === 'deliver'
                                ? t('确认交付', 'Confirm Delivery')
                                : t('保存物流', 'Save Logistics')}
                            </Button>
                          </div>
                        </form>
                      )}
                    </div>

                    {/* Error / 409 Block Alert */}
                    {milestonesError ? (
                      <Alert
                        variant={milestonesPaymentBlocked ? 'warning' : 'destructive'}
                        data-testid="edit-milestones-error"
                      >
                        {milestonesPaymentBlocked ? (
                          <ShieldAlert className="h-4 w-4" />
                        ) : (
                          <AlertTriangle className="h-4 w-4" />
                        )}
                        <AlertTitle className="text-xs font-semibold">
                          {milestonesPaymentBlocked
                            ? t('需结清全款后交付（已阻断）', 'Full Payment Required Before Delivery')
                            : t('操作未完成', 'Update Failed')}
                        </AlertTitle>
                        <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span>
                            {milestonesError}
                            {milestonesPaymentBlocked &&
                            progress.remainingGrandCents !== null &&
                            progress.remainingGrandCents > 0n
                              ? t(
                                  `（尚差 ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })}）`,
                                  ` (Due: ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: detail.currency_code, minorDigits: detail.minor_digits })})`
                                )
                              : ''}
                          </span>
                          {milestonesVersionConflict ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void loadDetail()}
                              data-testid="milestones-conflict-refresh-btn"
                            >
                              <RefreshCw className="h-3 w-3" />
                              {t('刷新最新订单', 'Refresh Order')}
                            </Button>
                          ) : null}
                        </AlertDescription>
                      </Alert>
                    ) : null}
                  </section>

                  {/* 4. 阶段素材图库（仅定制订单展示，标品无条件不渲染） */}
                  {showStageMedia ? (
                    <section
                      className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-4 dark:border-border"
                      data-testid="detail-stage-media-section"
                    >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('阶段素材', 'Stage Media')}
                      </h3>
                      <Badge variant="muted" className="tabular-nums">
                        {detail.stage_media.length}
                      </Badge>
                    </div>

                    {detail.stage_media.length === 0 ? (
                      <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3]/60 py-6 text-xs text-muted-foreground dark:border-border dark:bg-muted/20">
                        <ImageIcon className="h-5 w-5 text-muted-foreground/60" />
                        <span>{t('暂无素材', 'No media')}</span>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {stageMediaGroups
                          .filter(group => group.items.length > 0)
                          .map(group => (
                            <div key={group.key} className="space-y-2">
                              <div className="flex items-center justify-between text-xs">
                                <span className="font-medium text-foreground">
                                  {locale === 'en' ? group.labelEn : group.labelZh}
                                </span>
                                <span className="text-[11px] text-muted-foreground tabular-nums">
                                  {group.items.length}
                                </span>
                              </div>

                              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                                {group.items.map(media => (
                                  <button
                                    key={media.id}
                                    type="button"
                                    onClick={() => setLightboxMedia(media)}
                                    data-testid={`stage-media-item-${media.id}`}
                                    className="group relative aspect-square overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] text-left transition-colors hover:border-[#0B0B0B] cursor-pointer dark:border-border dark:bg-muted"
                                  >
                                    {media.media_type === 'video' ? (
                                      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[#0B0B0B] text-white">
                                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15">
                                          <Play className="h-4 w-4 fill-white text-white" />
                                        </span>
                                        <span className="text-[10px] font-medium">
                                          {t('播放', 'Play')}
                                        </span>
                                      </div>
                                    ) : (
                                      <img
                                        src={media.media_url}
                                        alt={translateGalleryKind(media.gallery_kind, locale)}
                                        loading="lazy"
                                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                                      />
                                    )}

                                    <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-[#0B0B0B] px-1.5 py-0.5 text-[10px] font-medium text-white">
                                      {media.media_type === 'video' ? (
                                        <Film className="h-2.5 w-2.5" />
                                      ) : null}
                                      {translateGalleryKind(media.gallery_kind, locale)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                    </section>
                  ) : null}

                  {/* Discreet Cancel Order Footer */}
                  {!isCancelled ? (
                    <div className="pt-2 border-t border-border">
                      {!cancelConfirmOpen ? (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={savingMilestones}
                            onClick={() => {
                              setPendingJumpStage(null)
                              setLogisticsOpen(false)
                              setCancelConfirmOpen(true)
                            }}
                            data-testid="trigger-cancel-order-btn"
                            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-red-600 transition-colors cursor-pointer"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            {t('取消订单', 'Cancel Order')}
                          </button>
                        </div>
                      ) : (
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50/70 px-3 py-2 text-xs dark:border-red-900/60 dark:bg-red-950/30"
                          data-testid="cancel-order-confirm-bar"
                        >
                          <span className="font-medium text-red-800 dark:text-red-200">
                            {t(
                              `确认取消订单 ${detail.order_no}？`,
                              `Cancel order ${detail.order_no}?`
                            )}
                          </span>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={savingMilestones}
                              onClick={() => setCancelConfirmOpen(false)}
                              className="h-7 px-2.5 text-xs bg-background"
                            >
                              {t('保留订单', 'Keep')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={savingMilestones}
                              onClick={() => void handleConfirmCancelOrder()}
                              className="h-7 px-2.5 text-xs"
                              data-testid="confirm-cancel-order-btn"
                            >
                              {savingMilestones ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              {t('确认取消', 'Confirm Cancel')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Solid Media Lightbox Dialog */}
      <Dialog open={Boolean(lightboxMedia)} onOpenChange={openState => !openState && setLightboxMedia(null)}>
        <DialogContent
          className="sm:max-w-3xl bg-background border-[#E5E2DC] dark:border-border"
          data-testid="stage-media-lightbox"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <span>
                {lightboxMedia ? translateGalleryKind(lightboxMedia.gallery_kind, locale) : ''}
              </span>
              {lightboxMedia?.media_type === 'video' ? (
                <Badge variant="secondary" className="text-[10px]">
                  {t('视频', 'Video')}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[10px]">
                  {t('图片', 'Image')}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="tabular-nums">
                {lightboxMedia?.captured_at
                  ? `${t('拍摄时间：', 'Captured: ')}${formatDateTime(lightboxMedia.captured_at, locale)}`
                  : lightboxMedia
                    ? `${t('同步时间：', 'Synced: ')}${formatDateTime(lightboxMedia.snapshot_at, locale)}`
                    : ''}
              </span>
              {lightboxMedia ? (
                <a
                  href={lightboxMedia.media_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
                >
                  {t('新窗口打开原文件', 'Open Original')}
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : null}
            </DialogDescription>
          </DialogHeader>

          {lightboxMedia ? (
            <div className="flex max-h-[70vh] items-center justify-center overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#0B0B0B] dark:border-border">
              {lightboxMedia.media_type === 'video' ? (
                <video
                  src={lightboxMedia.media_url}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[70vh] w-full"
                />
              ) : (
                <img
                  src={lightboxMedia.media_url}
                  alt={translateGalleryKind(lightboxMedia.gallery_kind, locale)}
                  className="max-h-[70vh] w-auto max-w-full object-contain"
                />
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
