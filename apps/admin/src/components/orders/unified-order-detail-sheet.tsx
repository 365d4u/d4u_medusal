'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Truck,
  X,
} from 'lucide-react'
import type {
  AdminOrderProgressCreateResponse,
  AdminOrderProgressNoticesResponse,
  LatestProgressStatus,
  OrderProgressFocusStage,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import {
  formatNoticeStageVersion,
  isAdminOrderStageLiveChatNoticeEnabled,
  translateNoticeDeliveryStatus,
} from '@/lib/stage-live-chat-notice-helpers'
import {
  buildCustomerProgressMessage,
  buildProgressLinkCreatePayload,
  checkDraftExceedsRemaining,
  computeQuickProgressPresetFromOrder,
  formatNotifyBucketBadge,
  isOrderCollectionLocked,
  isOrderEligibleForQuickProgressLink,
  parseProgressAmountCents,
  PROGRESS_LINK_DEFAULT_TTL_DAYS,
  resolvePreferredShareUrl,
  translateQueueStatus,
} from '@/lib/progress-links-helpers'
import {
  buildAdvanceStagePayload,
  buildCancelOrderPayload,
  buildLogisticsUpdatePayload,
  buildStageAdvancePopoverModel,
  buildUpdatePricingPayload,
  centsToUsdInputString,
  computeBespokeStageReferences,
  computeOrderPaymentProgress,
  formatBigIntUsd,
  formatUnifiedOrderError,
  getNextMilestoneAction,
  getVisibleMilestonesForOrder,
  isFullPaymentRequiredError,
  isStandardOrder,
  isUnifiedOrderVersionConflict,
  parseCentsBigInt,
  resolveAdminStageMediaGroups,
  shouldShowPaymentProgressBar,
  shouldShowStageMediaSection,
  summarizeOrderPaymentLinks,
  translateFulfillmentMode,
  translateGalleryKind,
  translateManualRefundChannel,
  translatePaymentLinkEntryKind,
  translatePaymentLinkGateway,
  translateStudioStage,
  translateUnifiedOrderStatus,
  unifiedOrdersApi,
  type OrderPaymentLink,
  type OrderStageMediaGroup,
  type StudioStage,
  type UnifiedOrder,
  type UnifiedOrderStageMedia,
} from '@/lib/unified-orders-api'
import { formatDateTime, formatMoney } from '@/lib/format'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CreatePaymentBillSheet } from '@/components/payment-bills/create-payment-bill-sheet'
import { ManualRefundDialog } from '@/components/orders/manual-refund-dialog'
import { StageLiveChatNoticeModal } from '@/components/orders/StageLiveChatNoticeModal'
import { StageMediaManager } from '@/components/orders/stage-media-manager'
import { AnchoredPopover } from '@/components/ui/anchored-popover'

type UnifiedOrderDetail = UnifiedOrder & {
  stage_media: UnifiedOrderStageMedia[]
  stage_media_groups?: OrderStageMediaGroup[]
  payment_links?: OrderPaymentLink[]
  latest_progress_status?: LatestProgressStatus | null
}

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
  const stageLiveChatNoticeEnabled = isAdminOrderStageLiveChatNoticeEnabled()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled
  const router = useRouter()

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

  // Streamlined Stage Advance Anchored Popover, Independent Logistics & Cancel State
  const [popoverPortalEl, setPopoverPortalEl] = React.useState<HTMLDivElement | null>(null)
  const [stagePopover, setStagePopover] = React.useState<{
    targetStage: StudioStage
    anchorEl: HTMLElement
  } | null>(null)
  const [popoverCarrierInput, setPopoverCarrierInput] = React.useState('')
  const [popoverTrackingNumberInput, setPopoverTrackingNumberInput] = React.useState('')
  const [popoverTrackingUrlInput, setPopoverTrackingUrlInput] = React.useState('')
  const [popoverError, setPopoverError] = React.useState<string | null>(null)
  const [popoverVersionConflict, setPopoverVersionConflict] = React.useState(false)

  const [logisticsOpen, setLogisticsOpen] = React.useState(false)
  const [carrierInput, setCarrierInput] = React.useState('')
  const [trackingNumberInput, setTrackingNumberInput] = React.useState('')
  const [trackingUrlInput, setTrackingUrlInput] = React.useState('')
  const [cancelConfirmOpen, setCancelConfirmOpen] = React.useState(false)
  const [savingMilestones, setSavingMilestones] = React.useState(false)
  const [milestonesError, setMilestonesError] = React.useState<string | null>(null)
  const [milestonesVersionConflict, setMilestonesVersionConflict] = React.useState(false)
  const [milestonesPaymentBlocked, setMilestonesPaymentBlocked] = React.useState(false)

  // Stage Media Lightbox, Create Bill, Manual Refund & Live Chat Stage Notice Modal State
  const [lightboxMedia, setLightboxMedia] = React.useState<UnifiedOrderStageMedia | null>(null)
  const [createBillOpen, setCreateBillOpen] = React.useState(false)
  const [manualRefundOpen, setManualRefundOpen] = React.useState(false)
  const [stageNoticeModal, setStageNoticeModal] = React.useState<{
    open: boolean
    stageBucket?: OrderProgressFocusStage | null
    versionNo?: number | null
  }>({ open: false })
  const [noticeHistorySummary, setNoticeHistorySummary] = React.useState<
    AdminOrderProgressNoticesResponse['notices']
  >([])
  const noticeSummaryAbortRef = React.useRef<AbortController | null>(null)

  // In-place Quick Order Progress Link Panel State
  const [quickProgressOpen, setQuickProgressOpen] = React.useState(false)
  const [quickProgressCanCollect, setQuickProgressCanCollect] = React.useState(true)
  const [quickProgressAmountInput, setQuickProgressAmountInput] = React.useState('0')
  const [quickProgressDirty, setQuickProgressDirty] = React.useState(false)
  const [quickProgressSubmitting, setQuickProgressSubmitting] = React.useState(false)
  const [quickProgressError, setQuickProgressError] = React.useState<string | null>(null)
  const [quickProgressResult, setQuickProgressResult] = React.useState<{
    response: AdminOrderProgressCreateResponse
    amountCents: number
    orderNo: string
  } | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const quickProgressCheckAbortRef = React.useRef<AbortController | null>(null)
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
      const hydratedDetail: UnifiedOrderDetail = {
        ...res.order,
        latest_progress_status:
          res.order.latest_progress_status ?? res.latest_progress_status ?? null,
      }
      setDetail(hydratedDetail)
      syncFormsFromOrder(hydratedDetail)
      onOrderChanged(hydratedDetail)
      setPricingError(null)
      setPricingVersionConflict(false)
      setMilestonesError(null)
      setMilestonesVersionConflict(false)
      setMilestonesPaymentBlocked(false)
      setPopoverError(null)
      setPopoverVersionConflict(false)
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return
      setLoadError(formatUnifiedOrderError(err, locale))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [orderId, locale, onOrderChanged, syncFormsFromOrder])

  const loadNoticeSummary = React.useCallback(async () => {
    if (!stageLiveChatNoticeEnabled || !orderId) return
    noticeSummaryAbortRef.current?.abort()
    const controller = new AbortController()
    noticeSummaryAbortRef.current = controller
    try {
      const res = await adminApi.getUnifiedOrderProgressNotices(orderId, controller.signal)
      if (!controller.signal.aborted) {
        setNoticeHistorySummary(res.notices ?? [])
      }
    } catch {
      // Non-blocking summary; full details load inside StageLiveChatNoticeModal
    }
  }, [orderId, stageLiveChatNoticeEnabled])

  React.useEffect(() => {
    if (!open || !orderId) return
    setQuickProgressOpen(false)
    setQuickProgressCanCollect(true)
    setQuickProgressDirty(false)
    setQuickProgressError(null)
    setQuickProgressResult(null)
    setNoticeHistorySummary([])
    setStageNoticeModal({ open: false })
    void loadDetail()
    if (stageLiveChatNoticeEnabled) {
      void loadNoticeSummary()
    }
    return () => {
      abortRef.current?.abort()
      quickProgressCheckAbortRef.current?.abort()
      noticeSummaryAbortRef.current?.abort()
    }
  }, [open, orderId, loadDetail, loadNoticeSummary, stageLiveChatNoticeEnabled])

  const copyText = async (key: string, text: string, customToast?: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(customToast ?? t(`已复制 ${text}`, `Copied ${text}`))
      window.setTimeout(() => {
        setCopiedKey(curr => (curr === key ? null : curr))
      }, 1500)
    } catch {
      toast.error(t('复制失败，请手动选中复制', 'Copy failed'))
    }
  }

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail || (!isStandardOrder(detail) && !customOrderMutationsEnabled)) return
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
        stage_media_groups: detail.stage_media_groups,
        payment_links: detail.payment_links,
        latest_progress_status: detail.latest_progress_status ?? null,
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
        stage_media_groups: detail.stage_media_groups,
        payment_links: detail.payment_links,
        latest_progress_status: detail.latest_progress_status ?? null,
      }
      setDetail(merged)
      syncFormsFromOrder(merged)
      onOrderChanged(merged)
      setStagePopover(null)
      setPopoverError(null)
      setPopoverVersionConflict(false)
      setLogisticsOpen(false)
      setCancelConfirmOpen(false)
      toast.success(successMessage)
      void loadDetail()
      return true
    } catch (err) {
      const formatted = formatUnifiedOrderError(err, locale)
      const versionConflict = isUnifiedOrderVersionConflict(err)
      setMilestonesError(formatted)
      setMilestonesVersionConflict(versionConflict)
      setMilestonesPaymentBlocked(isFullPaymentRequiredError(err))
      setPopoverError(formatted)
      setPopoverVersionConflict(versionConflict)
      return false
    } finally {
      setSavingMilestones(false)
    }
  }

  const openStageAdvancePopover = (targetStage: StudioStage, anchorEl: HTMLElement) => {
    if (!detail || (!isStandardOrder(detail) && !customOrderMutationsEnabled)) return
    setMilestonesError(null)
    setMilestonesVersionConflict(false)
    setMilestonesPaymentBlocked(false)
    setPopoverError(null)
    setPopoverVersionConflict(false)
    setLogisticsOpen(false)
    setCancelConfirmOpen(false)
    setStagePopover(prev => {
      if (prev && prev.targetStage === targetStage && prev.anchorEl === anchorEl) {
        return null
      }
      setPopoverCarrierInput(detail.shipping_carrier ?? '')
      setPopoverTrackingNumberInput(detail.tracking_number ?? '')
      setPopoverTrackingUrlInput(detail.tracking_url ?? '')
      return { targetStage, anchorEl }
    })
  }

  const handleConfirmPopoverAdvance = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!detail || !stagePopover || (!isStandardOrder(detail) && !customOrderMutationsEnabled)) return
    const model = buildStageAdvancePopoverModel(detail, stagePopover.targetStage, locale)
    if (!model.canSubmit) return

    setPopoverError(null)
    setPopoverVersionConflict(false)

    if (model.showLogisticsForm) {
      let payload
      try {
        payload = buildLogisticsUpdatePayload(
          detail,
          {
            shipping_carrier: popoverCarrierInput,
            tracking_number: popoverTrackingNumberInput,
            tracking_url: popoverTrackingUrlInput,
            markAsShipped: true,
          },
          new Date(),
          locale
        )
      } catch (err) {
        setPopoverError(
          err instanceof Error ? err.message : t('请核对物流信息', 'Check logistics inputs')
        )
        return
      }
      await submitMilestonePatch(payload, t('已确认产品交付', 'Order marked as delivered'))
      return
    }

    let payload
    try {
      payload = buildAdvanceStagePayload(detail, stagePopover.targetStage, new Date(), locale, {
        confirmUnderThreshold: model.requiresUnderThresholdConfirm,
      })
    } catch (err) {
      setPopoverError(
        err instanceof Error ? err.message : t('无法切换阶段', 'Cannot switch stage')
      )
      return
    }
    const label = translateStudioStage(stagePopover.targetStage, locale)
    await submitMilestonePatch(payload, t(`已更新至「${label}」`, `Updated to ${label}`))
  }

  const handleOpenLogisticsEdit = () => {
    if (!detail) return
    setMilestonesError(null)
    setMilestonesVersionConflict(false)
    setMilestonesPaymentBlocked(false)
    setStagePopover(null)
    setCancelConfirmOpen(false)
    syncFormsFromOrder(detail)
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
          markAsShipped: false,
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

    await submitMilestonePatch(payload, t('物流信息已保存', 'Logistics saved'))
  }

  const handleConfirmCancelOrder = async () => {
    if (!detail || (!isStandardOrder(detail) && !customOrderMutationsEnabled)) return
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
    () => (detail ? resolveAdminStageMediaGroups(detail) : []),
    [detail]
  )

  const isStandard = isStandardOrder(detail)
  const progressPaymentEnabled = transitionCapabilities.order_progress_payment_enabled && !isStandard
  const canMutateThisOrder = isStandard || customOrderMutationsEnabled
  const isCancelled = detail?.status === 'cancelled'

  React.useEffect(() => {
    if (!customOrderMutationsEnabled) {
      setCreateBillOpen(false)
      setManualRefundOpen(false)
      if (!isStandard) {
        setPricingOpen(false)
        setStagePopover(null)
        setCancelConfirmOpen(false)
      }
    }
  }, [customOrderMutationsEnabled, isStandard])

  const isEligibleForQuickProgress = permissions.canAccessUnifiedOrders && detail
    ? isOrderEligibleForQuickProgressLink(detail)
    : false
  const quickProgressPreset = React.useMemo(
    () =>
      detail
        ? computeQuickProgressPresetFromOrder(
            detail,
            quickProgressCanCollect,
            progressPaymentEnabled
          )
        : null,
    [detail, quickProgressCanCollect, progressPaymentEnabled]
  )

  const handleToggleQuickProgress = () => {
    if (!detail) return
    if (quickProgressOpen) {
      setQuickProgressOpen(false)
      setQuickProgressError(null)
      quickProgressCheckAbortRef.current?.abort()
      return
    }
    const preset = computeQuickProgressPresetFromOrder(detail, true, progressPaymentEnabled)
    setQuickProgressCanCollect(true)
    setQuickProgressAmountInput(preset.draft.amount_input)
    setQuickProgressDirty(false)
    setQuickProgressError(null)
    setQuickProgressResult(null)
    setQuickProgressOpen(true)

    if (progressPaymentEnabled && detail.customer_no) {
      quickProgressCheckAbortRef.current?.abort()
      const controller = new AbortController()
      quickProgressCheckAbortRef.current = controller
      void adminApi
        .getOrderProgressCustomerOrders(detail.customer_no, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return
          const collectable = Boolean(res.can_collect)
          setQuickProgressCanCollect(collectable)
          if (!collectable) {
            setQuickProgressAmountInput('0')
          }
        })
        .catch(() => {
          // Keep optimistic preset; server enforces BILLING_EMAIL_REQUIRED if missing
        })
    }
  }

  const handleSubmitQuickProgress = async () => {
    if (!detail || !quickProgressPreset || quickProgressSubmitting) return
    setQuickProgressError(null)

    const draft = {
      ...quickProgressPreset.draft,
      amount_input: progressPaymentEnabled ? quickProgressAmountInput : '0',
    }
    const built = buildProgressLinkCreatePayload({
      drafts: [draft],
      canCollect: quickProgressCanCollect,
      paymentEnabled: progressPaymentEnabled,
      ttlDays: PROGRESS_LINK_DEFAULT_TTL_DAYS,
      createShortLink: true,
    })
    if (!built.ok) {
      setQuickProgressError(t(built.errorZh, built.errorEn))
      return
    }

    setQuickProgressSubmitting(true)
    try {
      const response = await adminApi.createOrderProgressLink(built.payload)
      setQuickProgressResult({
        response,
        amountCents: built.totalAmountCents,
        orderNo: detail.order_no,
      })
      toast.success(t('订单推进短链已生成', 'Progress short link created.'))
      void loadDetail()
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'BILLING_EMAIL_REQUIRED') {
        setQuickProgressCanCollect(false)
        setQuickProgressAmountInput('0')
        setQuickProgressError(
          t(
            '该客户暂无收款邮箱，已自动切换为 $0 仅确认，请再次点击生成。',
            'No billing email on file. Switched to $0 confirmation; click again to create.'
          )
        )
      } else {
        setQuickProgressError(
          err instanceof Error
            ? err.message
            : t('生成推进短链失败，请重试', 'Failed to create progress link.')
        )
      }
    } finally {
      setQuickProgressSubmitting(false)
    }
  }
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
  const paymentLinks = React.useMemo(
    () => detail?.payment_links ?? [],
    [detail?.payment_links]
  )
  const paymentLinksSummary = React.useMemo(
    () => summarizeOrderPaymentLinks(paymentLinks),
    [paymentLinks]
  )
  const canRecordManualRefund =
    customOrderMutationsEnabled &&
    permissions.canRecordManualRefund &&
    Boolean(detail) &&
    (parseCentsBigInt(detail?.total_paid_cents) ?? 0n) > 0n
  const canInitiateOrderPayment =
    customOrderMutationsEnabled && permissions.canCreateManualInvoices && !isCancelled
  const orderCoverUrl = detail?.preview_url || detail?.product_thumbnail || null
  const orderLineItems = React.useMemo(() => detail?.line_items ?? [], [detail?.line_items])
  const hasLogistics = Boolean(
    detail?.shipping_carrier || detail?.tracking_number || detail?.tracking_url
  )
  const stagePopoverModel = React.useMemo(
    () =>
      detail && stagePopover
        ? buildStageAdvancePopoverModel(detail, stagePopover.targetStage, locale)
        : null,
    [detail, stagePopover, locale]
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
                        <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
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
                      {orderCoverUrl ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={orderCoverUrl}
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
                          {detail.is_generic_custom_product ? (
                            <Badge
                              variant="muted"
                              className="text-[10px] font-normal"
                              data-testid="detail-generic-custom-product-badge"
                            >
                              {t('通用定制商品（未上架）', 'Generic Custom Product (Unlisted)')}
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
                          {detail.product_title &&
                          !detail.is_generic_custom_product &&
                          detail.product_title !== detail.title ? (
                            <span className="truncate">
                              {t('挂靠商品：', 'Product: ')}
                              <span className="font-medium text-foreground">
                                {detail.product_title}
                              </span>
                            </span>
                          ) : null}
                          <span className="font-mono tabular-nums">
                            v{detail.version}
                          </span>
                        </div>
                      </div>
                    </div>

                    {orderLineItems.length > 0 ? (
                      <div
                        className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3]/70 p-3 space-y-2 dark:border-border dark:bg-muted/30"
                        data-testid="detail-product-line-items"
                      >
                        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                          <span>{t('挂靠商品明细', 'Linked Product Items')}</span>
                          <span className="tabular-nums">
                            {t(`共 ${orderLineItems.length} 项`, `${orderLineItems.length} item(s)`)}
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {orderLineItems.map((item, idx) => (
                            <div
                              key={`${item.product_id}-${item.variant_id ?? idx}`}
                              className="flex items-center justify-between gap-2.5 rounded-md border border-[#E5E2DC]/80 bg-background px-2.5 py-1.5 text-xs dark:border-border"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {item.product_thumbnail ? (
                                  /* eslint-disable-next-line @next/next/no-img-element */
                                  <img
                                    src={item.product_thumbnail}
                                    alt={item.product_title}
                                    className="h-8 w-8 shrink-0 rounded border border-[#E5E2DC] object-cover bg-[#F7F6F3] dark:border-border"
                                  />
                                ) : (
                                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted">
                                    <ImageIcon className="h-3.5 w-3.5" />
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate font-medium text-foreground">
                                      {item.product_title}
                                    </span>
                                    {item.is_generic_custom_product ? (
                                      <Badge variant="muted" className="text-[10px] px-1.5 py-0 font-normal">
                                        {t('通用定制商品（未上架）', 'Generic Custom (Unlisted)')}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  {item.sku ? (
                                    <div className="font-mono text-[10px] text-muted-foreground">
                                      SKU: {item.sku}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                                ×{item.quantity}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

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
                              <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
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
                                  <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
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

                    {/* 订单推进状态回显 & 原地快速创建推进短链 */}
                    {detail.latest_progress_status ||
                    isEligibleForQuickProgress ? (
                      <div
                        className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 text-xs space-y-2.5 dark:border-border dark:bg-muted/40"
                        data-testid="detail-order-progress-section"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-medium text-muted-foreground">
                              {t('订单推进', 'Order Progress')}
                            </span>
                            {detail.latest_progress_status ? (
                              <>
                                {(() => {
                                  const qStatus = translateQueueStatus(
                                    detail.latest_progress_status.queue_status
                                  )
                                  return (
                                    <Badge
                                      variant={qStatus.variant}
                                      className="text-[11px]"
                                      data-testid="detail-progress-status-badge"
                                    >
                                      {t(qStatus.zh, qStatus.en)}
                                    </Badge>
                                  )
                                })()}
                                <span
                                  className="inline-flex items-center rounded border border-[#E5E2DC] bg-background px-1.5 py-0.5 text-[11px] font-medium text-foreground tabular-nums dark:border-border"
                                  data-testid="detail-progress-bucket-badge"
                                >
                                  {formatNotifyBucketBadge(
                                    detail.latest_progress_status.notify_bucket,
                                    detail.latest_progress_status.version_no,
                                    locale === 'en' ? 'en' : 'zh'
                                  )}
                                </span>
                                {detail.latest_progress_status.latest_short_url ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void copyText(
                                        'progress_short_url',
                                        detail.latest_progress_status!.latest_short_url!
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] bg-background px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent cursor-pointer dark:border-border"
                                    title={t('复制最新推进短链', 'Copy latest progress short link')}
                                    data-testid="detail-copy-progress-short-url"
                                  >
                                    {copiedKey === 'progress_short_url' ? (
                                      <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
                                    ) : (
                                      <Copy className="h-3 w-3 text-muted-foreground" />
                                    )}
                                    <span className="max-w-[160px] truncate">
                                      {detail.latest_progress_status.latest_short_url}
                                    </span>
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-muted-foreground">
                                {t('暂无推进记录', 'No progress notice yet')}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {isEligibleForQuickProgress ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={quickProgressOpen ? 'outline' : 'default'}
                                disabled={quickProgressSubmitting}
                                onClick={handleToggleQuickProgress}
                                className={
                                  quickProgressOpen
                                    ? 'h-7 border-border bg-background px-2.5 text-xs'
                                    : 'h-7 bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90'
                                }
                                data-testid="detail-toggle-quick-progress-btn"
                              >
                                <Send className="h-3 w-3" />
                                {quickProgressOpen
                                  ? t('收起', 'Close')
                                  : t('创建推进通知链接', 'Create Progress Link')}
                              </Button>
                            ) : null}

                            {isEligibleForQuickProgress && detail.customer_no ? (
                              <Link
                                href={`/order-progress?customer_no=${encodeURIComponent(detail.customer_no)}&order_id=${encodeURIComponent(detail.id)}`}
                                className="inline-flex items-center gap-0.5 text-xs font-medium text-[#0B0B0B] underline-offset-4 hover:underline dark:text-foreground"
                                data-testid="detail-go-order-progress-btn"
                              >
                                {t('多单合并推进 →', 'Combine Orders →')}
                              </Link>
                            ) : null}
                          </div>
                        </div>

                        {/* In-place Quick Progress Link Creator Panel */}
                        {quickProgressOpen &&
                        isEligibleForQuickProgress &&
                        quickProgressPreset ? (() => {
                          const lockedZero = isOrderCollectionLocked(
                            quickProgressCanCollect,
                            detail.grand_total_cents,
                            progressPaymentEnabled
                          )
                          const isUnpriced = detail.grand_total_cents === null
                          const effectiveInput = lockedZero ? '0' : quickProgressAmountInput
                          const parsedCents = lockedZero
                            ? 0
                            : parseProgressAmountCents(effectiveInput)
                          const isOverRemaining =
                            !lockedZero &&
                            checkDraftExceedsRemaining(
                              parsedCents,
                              quickProgressPreset.remainingCents
                            )
                          const suggestedInput =
                            quickProgressPreset.draft.suggested_amount_input ?? '0'
                          const shareUrl = quickProgressResult
                            ? resolvePreferredShareUrl(quickProgressResult.response)
                            : ''
                          const customerMsg = quickProgressResult
                            ? buildCustomerProgressMessage({
                                url: shareUrl,
                                itemCount: 1,
                                totalAmountCents: quickProgressResult.amountCents,
                                orderNumbers: [quickProgressResult.orderNo],
                                includesStandard: isStandard,
                              })
                            : ''

                          return (
                            <div
                              data-testid="detail-quick-progress-panel"
                              className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-3 space-y-2.5 dark:border-border dark:bg-background"
                            >
                              {quickProgressPreset.visibleMediaCount === 0 ? (
                                <div
                                  data-testid="detail-quick-progress-no-media-hint"
                                  className="flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300"
                                >
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {t(
                                      '当前暂无可见阶段素材，客户打开后将仅看到订单进度文字。',
                                      'No visible stage media yet; customer will only see text progress.'
                                    )}
                                  </span>
                                </div>
                              ) : null}

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                {progressPaymentEnabled ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[11px] font-medium text-muted-foreground">
                                      {t('本次金额 (USD)', 'Amount (USD)')}
                                    </span>
                                    <div className="relative w-28">
                                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                        $
                                      </span>
                                      <Input
                                        type="text"
                                        inputMode="decimal"
                                        disabled={lockedZero || quickProgressSubmitting}
                                        value={effectiveInput}
                                        onChange={(e) => {
                                          setQuickProgressDirty(true)
                                          setQuickProgressError(null)
                                          setQuickProgressAmountInput(e.target.value)
                                        }}
                                        aria-label={t('本次收款金额', 'Payment amount')}
                                        data-testid="detail-quick-progress-amount-input"
                                        className={`h-8 bg-background pl-6 font-mono text-xs tabular-nums ${
                                          parsedCents === null || isOverRemaining
                                            ? 'border-red-500'
                                            : 'border-border'
                                        }`}
                                      />
                                    </div>

                                    {!lockedZero ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant={parsedCents === 0 ? 'default' : 'outline'}
                                        disabled={quickProgressSubmitting}
                                        onClick={() => {
                                          setQuickProgressDirty(true)
                                          setQuickProgressError(null)
                                          setQuickProgressAmountInput(
                                            parsedCents === 0 && suggestedInput !== '0'
                                              ? suggestedInput
                                              : '0'
                                          )
                                        }}
                                        className={
                                          parsedCents === 0
                                            ? 'h-8 bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90'
                                            : 'h-8 border-border bg-background px-2.5 text-xs'
                                        }
                                        data-testid="detail-quick-progress-zero-toggle"
                                      >
                                        {t('$0 仅确认', '$0 Confirm Only')}
                                      </Button>
                                    ) : null}
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-muted-foreground">
                                    {t(
                                      '生成客户进度通知短链',
                                      'Create a customer progress link'
                                    )}
                                  </span>
                                )}

                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={
                                    quickProgressSubmitting ||
                                    (progressPaymentEnabled &&
                                      (parsedCents === null || isOverRemaining))
                                  }
                                  onClick={() => void handleSubmitQuickProgress()}
                                  className="h-8 bg-[#0B0B0B] px-3 text-xs text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                                  data-testid="detail-quick-progress-submit-btn"
                                >
                                  {quickProgressSubmitting ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Send className="h-3.5 w-3.5" />
                                  )}
                                  {quickProgressSubmitting
                                    ? t('生成中...', 'Creating...')
                                    : t('生成推进短链', 'Create Short Link')}
                                </Button>
                              </div>

                              {/* Inline validation / lock hints (only shown when progress payment collection is enabled) */}
                              {progressPaymentEnabled ? (
                                isUnpriced ? (
                                  <p
                                    data-testid="detail-quick-progress-unpriced-hint"
                                    className="text-[11px] text-amber-800 dark:text-amber-300"
                                  >
                                    {t('未定价仅支持 $0 确认', 'Unpriced · $0 confirmation only')}
                                  </p>
                                ) : !quickProgressCanCollect ? (
                                  <p
                                    data-testid="detail-quick-progress-no-email-hint"
                                    className="text-[11px] text-amber-800 dark:text-amber-300"
                                  >
                                    {t(
                                      '该客户暂无收款邮箱，仅支持 $0 确认',
                                      'Customer has no billing email · $0 confirmation only'
                                    )}
                                  </p>
                                ) : parsedCents === null ? (
                                  <p className="text-[11px] text-red-600 dark:text-red-400">
                                    {t('金额格式无效', 'Invalid amount format')}
                                  </p>
                                ) : isOverRemaining ? (
                                  <p className="text-[11px] text-red-600 dark:text-red-400">
                                    {t('超出剩余待付金额', 'Exceeds remaining balance')}
                                  </p>
                                ) : !quickProgressDirty &&
                                  suggestedInput !== '0' &&
                                  parsedCents !== null &&
                                  parsedCents > 0 ? (
                                  <p className="text-[11px] text-muted-foreground tabular-nums">
                                    {t(
                                      `已按阶段门槛自动预填建议金额 $${suggestedInput}`,
                                      `Pre-filled suggested amount $${suggestedInput}`
                                    )}
                                  </p>
                                ) : null
                              ) : null}

                              {quickProgressError ? (
                                <p
                                  data-testid="detail-quick-progress-error"
                                  className="text-[11px] font-medium text-red-600 dark:text-red-400"
                                >
                                  {quickProgressError}
                                </p>
                              ) : null}

                              {/* In-place Generated Short Link Result */}
                              {quickProgressResult ? (
                                <div
                                  data-testid="detail-quick-progress-result"
                                  className="rounded-lg border border-[#0B0B0B] bg-[#F7F6F3] p-2.5 space-y-2 dark:border-primary dark:bg-muted/40"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span
                                      data-testid="detail-quick-progress-short-url"
                                      className="break-all font-mono text-xs font-semibold text-[#0B0B0B] dark:text-foreground"
                                    >
                                      {shareUrl}
                                    </span>
                                    <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium tabular-nums">
                                      {quickProgressResult.amountCents > 0
                                        ? formatMoney(quickProgressResult.amountCents, 'usd')
                                        : progressPaymentEnabled
                                          ? t('$0 确认', '$0 Confirm')
                                          : t('纯进度通知', 'Progress Notice')}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-7 bg-primary px-2.5 text-[11px] text-primary-foreground hover:bg-primary/90"
                                      onClick={() =>
                                        void copyText(
                                          'quick_progress_url',
                                          shareUrl,
                                          t('推进短链已复制', 'Short link copied')
                                        )
                                      }
                                      data-testid="detail-quick-progress-copy-url"
                                    >
                                      {copiedKey === 'quick_progress_url' ? (
                                        <Check className="h-3 w-3" />
                                      ) : (
                                        <Copy className="h-3 w-3" />
                                      )}
                                      {t('复制短链', 'Copy Link')}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 border-border bg-background px-2.5 text-[11px]"
                                      onClick={() =>
                                        void copyText(
                                          'quick_progress_msg',
                                          customerMsg,
                                          t('英文消息模板已复制', 'Message copied')
                                        )
                                      }
                                      data-testid="detail-quick-progress-copy-msg"
                                    >
                                      {copiedKey === 'quick_progress_msg' ? (
                                        <Check className="h-3 w-3" />
                                      ) : (
                                        <MessageSquareText className="h-3 w-3" />
                                      )}
                                      {t('复制英文消息', 'Copy Message')}
                                    </Button>
                                    <Button
                                      asChild
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 border-border bg-background px-2.5 text-[11px]"
                                      data-testid="detail-quick-progress-preview"
                                    >
                                      <a
                                        href={shareUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                        {t('预览', 'Preview')}
                                      </a>
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          )
                        })() : null}
                      </div>
                    ) : null}
                    {/* Live Chat 阶段通知记录摘要入口 */}
                    {stageLiveChatNoticeEnabled ? (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2 text-xs dark:border-border dark:bg-background"
                        data-testid="detail-live-chat-notice-summary"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-medium text-muted-foreground">
                            {t('Live Chat 阶段通知记录', 'Live Chat Stage Notices')}
                          </span>
                          {noticeHistorySummary.length > 0 ? (
                            (() => {
                              const latest = noticeHistorySummary[0]
                              const statusMeta = translateNoticeDeliveryStatus(latest.status)
                              const pillClass =
                                statusMeta.tone === 'sent'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : statusMeta.tone === 'failed'
                                    ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300'
                                    : statusMeta.tone === 'sending'
                                      ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300'
                                      : 'border-border bg-muted text-muted-foreground'
                              return (
                                <>
                                  <span className="font-medium text-[#0B0B0B] dark:text-foreground">
                                    {formatNoticeStageVersion(
                                      latest.stage_bucket,
                                      latest.version_no,
                                      locale
                                    )}
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${pillClass}`}
                                    data-testid="detail-live-chat-latest-status"
                                  >
                                    {t(statusMeta.zh, statusMeta.en)}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground tabular-nums">
                                    {t(
                                      `共 ${noticeHistorySummary.length} 条`,
                                      `${noticeHistorySummary.length} total`
                                    )}
                                  </span>
                                </>
                              )
                            })()
                          ) : (
                            <span className="text-muted-foreground">
                              {t('暂无发送记录', 'No notices sent yet')}
                            </span>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setStageNoticeModal({
                              open: true,
                              stageBucket: null,
                              versionNo: null,
                            })
                          }
                          className="h-7 border-[#0B0B0B] bg-[#FFFFFF] px-2.5 text-xs text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-foreground dark:bg-background dark:text-foreground"
                          data-testid="detail-open-live-chat-notice-btn"
                        >
                          <MessageSquareText className="h-3 w-3" />
                          {noticeHistorySummary.length > 0
                            ? t('查看记录 / 发送通知', 'History / Send Notice')
                            : t('发送 Live Chat 通知', 'Send Live Chat Notice')}
                        </Button>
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
                      {canMutateThisOrder ? (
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
                      ) : null}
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
                    {canMutateThisOrder && pricingOpen ? (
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

                  {/* 2.5 收款与退款明细 + 发起收款 + 登记线下人工退款（绝不触发外部自动退款） */}
                  <section
                    className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-3 dark:border-border"
                    data-testid="detail-payment-links-section"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {t('收款与退款', 'Payments & Refunds')}
                        </h3>
                        <Badge variant="muted" className="tabular-nums">
                          {paymentLinks.length}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {canRecordManualRefund ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setManualRefundOpen(true)}
                            data-testid="order-record-manual-refund-btn"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t('登记人工退款', 'Record Manual Refund')}
                          </Button>
                        ) : null}
                        {canInitiateOrderPayment ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setCreateBillOpen(true)}
                            data-testid="order-initiate-payment-btn"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {t('发起收款', 'Request Payment')}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {paymentLinks.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3]/60 py-5 text-center text-xs text-muted-foreground dark:border-border dark:bg-muted/20">
                        {t('暂无收款记录', 'No payment records')}
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs tabular-nums dark:border-border dark:bg-muted/40">
                          <div>
                            <span className="text-[11px] text-muted-foreground">{t('本单分摊', 'Allocated')}</span>
                            <div className="font-semibold text-foreground">
                              {formatBigIntUsd(paymentLinksSummary.grossCents, {
                                currencyCode: detail.currency_code,
                                minorDigits: detail.minor_digits,
                              })}
                            </div>
                          </div>
                          <div>
                            <span className="text-[11px] text-muted-foreground">{t('已退', 'Refunded')}</span>
                            <div
                              className={
                                paymentLinksSummary.refundedCents > 0n
                                  ? 'font-semibold text-red-600 dark:text-red-400'
                                  : 'font-semibold text-foreground'
                              }
                            >
                              {formatBigIntUsd(paymentLinksSummary.refundedCents, {
                                currencyCode: detail.currency_code,
                                minorDigits: detail.minor_digits,
                              })}
                            </div>
                          </div>
                          <div>
                            <span className="text-[11px] text-muted-foreground">{t('净额', 'Net')}</span>
                            <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatBigIntUsd(paymentLinksSummary.netCents, {
                                currencyCode: detail.currency_code,
                                minorDigits: detail.minor_digits,
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-border">
                          <Table>
                            <TableHeader>
                              <TableRow className="bg-[#F7F6F3]/80 dark:bg-muted/30">
                                <TableHead className="px-3 h-9">{t('日期', 'Date')}</TableHead>
                                <TableHead className="px-3 h-9">{t('渠道', 'Channel')}</TableHead>
                                <TableHead className="px-3 h-9">{t('类型', 'Type')}</TableHead>
                                <TableHead className="px-3 h-9 text-right">{t('本单金额', 'Amount')}</TableHead>
                                <TableHead className="px-3 h-9 text-right">{t('关联账单', 'Bill')}</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {paymentLinks.map(link => {
                                const delta = parseCentsBigInt(link.delta_cents) ?? 0n
                                const isNeg = delta < 0n
                                const absFormatted = formatBigIntUsd(isNeg ? -delta : delta, {
                                  currencyCode: link.currency_code,
                                  minorDigits: 2,
                                })
                                return (
                                  <TableRow key={link.id} data-testid={`order-payment-link-${link.id}`}>
                                    <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                                      {formatDateTime(link.occurred_at, locale)}
                                    </TableCell>
                                    <TableCell className="px-3 py-2 text-xs text-foreground whitespace-nowrap">
                                      <div>
                                        {link.manual_refund
                                          ? translateManualRefundChannel(link.manual_refund.refund_channel, locale)
                                          : translatePaymentLinkGateway(link.gateway_family, locale)}
                                      </div>
                                      {link.manual_refund?.external_refund_ref ? (
                                        <div className="font-mono text-[10px] text-muted-foreground truncate max-w-[140px]">
                                          {link.manual_refund.external_refund_ref}
                                        </div>
                                      ) : null}
                                    </TableCell>
                                    <TableCell className="px-3 py-2">
                                      <Badge
                                        variant={link.entry_kind === 'refund' ? 'destructive' : 'muted'}
                                        className="text-[10px] px-1.5 py-0"
                                      >
                                        {link.manual_refund
                                          ? t('人工登记退款', 'Manual Refund')
                                          : translatePaymentLinkEntryKind(link.entry_kind, locale)}
                                      </Badge>
                                      {link.manual_refund?.reason ? (
                                        <div
                                          className="mt-0.5 text-[11px] text-muted-foreground truncate max-w-[160px]"
                                          title={link.manual_refund.reason}
                                        >
                                          {link.manual_refund.reason}
                                        </div>
                                      ) : null}
                                    </TableCell>
                                    <TableCell
                                      className={`px-3 py-2 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                                        isNeg
                                          ? 'text-red-600 dark:text-red-400'
                                          : 'text-emerald-700 dark:text-emerald-400'
                                      }`}
                                    >
                                      {isNeg ? `-${absFormatted}` : `+${absFormatted}`}
                                    </TableCell>
                                    <TableCell className="px-3 py-2 text-right whitespace-nowrap">
                                      {link.invoice_ref ? (
                                        <Link
                                          href={`/payment-bills?bill=${encodeURIComponent(`medusa_invoice:${link.invoice_ref}`)}`}
                                          data-testid={`order-payment-link-bill-${link.invoice_ref}`}
                                          className="inline-flex items-center gap-1 font-mono text-xs font-medium text-foreground hover:underline underline-offset-2"
                                        >
                                          INV-{link.invoice_ref}
                                          <ExternalLink className="h-3 w-3 text-muted-foreground" />
                                        </Link>
                                      ) : (
                                        <span className="text-xs text-muted-foreground">—</span>
                                      )}
                                    </TableCell>
                                  </TableRow>
                                )
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      </>
                    )}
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
                        canMutateThisOrder ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingMilestones}
                            onClick={e =>
                              openStageAdvancePopover(nextAction.targetStage, e.currentTarget)
                            }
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
                        ) : null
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
                        const isSelectedJump = stagePopover?.targetStage === stage
                        const canClickStage =
                          canMutateThisOrder && !isCancelled && !savingMilestones && !isCurrent

                        return (
                          <li key={stage}>
                            <button
                              type="button"
                              disabled={!canClickStage}
                              onClick={e => {
                                if (!canClickStage) return
                                openStageAdvancePopover(stage, e.currentTarget)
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
                              onClick={handleOpenLogisticsEdit}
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
                              {t('保存物流', 'Save Logistics')}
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

                  {showStageMedia ? (
                    <StageMediaManager
                      orderId={detail.id}
                      groups={stageMediaGroups}
                      onRefreshOrder={loadDetail}
                      onOpenLightbox={media => setLightboxMedia(media)}
                      onOpenStageNotice={
                        stageLiveChatNoticeEnabled
                          ? (stageBucket, versionNo) =>
                              setStageNoticeModal({
                                open: true,
                                stageBucket,
                                versionNo,
                              })
                          : undefined
                      }
                    />
                  ) : null}

                  {/* Discreet Cancel Order Footer */}
                  {canMutateThisOrder && !isCancelled ? (
                    <div className="pt-2 border-t border-border">
                      {!cancelConfirmOpen ? (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={savingMilestones}
                            onClick={() => {
                              setStagePopover(null)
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

          {/* Portal layer inside SheetContent: escapes ScrollArea clipping while staying inside Dialog focus scope */}
          <div
            ref={setPopoverPortalEl}
            className="pointer-events-none absolute inset-0 z-[60] overflow-visible"
          />

          <AnchoredPopover
            open={Boolean(canMutateThisOrder && detail && stagePopover && stagePopoverModel)}
            onOpenChange={nextOpen => {
              if (!nextOpen) {
                setStagePopover(null)
                setPopoverError(null)
                setPopoverVersionConflict(false)
              }
            }}
            anchorEl={stagePopover?.anchorEl ?? null}
            portalContainer={popoverPortalEl}
            width={344}
            data-testid="stage-advance-popover"
          >
            {detail && stagePopoverModel ? (
              <form
                onSubmit={e => void handleConfirmPopoverAdvance(e)}
                className="space-y-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-foreground">
                    {stagePopoverModel.targetStage === 'shipping'
                      ? t('填写物流并交付', 'Ship & Deliver')
                      : t(
                          `推进至「${stagePopoverModel.targetStageLabel}」`,
                          `Advance to ${stagePopoverModel.targetStageLabel}`
                        )}
                  </div>
                  <button
                    type="button"
                    aria-label={t('关闭', 'Close')}
                    onClick={() => setStagePopover(null)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* State 1: Intermediate Stage — Threshold Met */}
                {stagePopoverModel.state === 'met_intermediate' ? (
                  <div
                    className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-950 space-y-1 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                    data-testid="stage-popover-met-box"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{t('已达本阶段收款要求', 'Stage payment threshold met')}</span>
                    </div>
                    <div className="tabular-nums text-[11px] text-emerald-900/90 dark:text-emerald-200/90">
                      {t(
                        `已付 ${stagePopoverModel.paidFormatted}（${stagePopoverModel.paidRatioLabel}） · 要求 ${stagePopoverModel.thresholdFormatted}（${stagePopoverModel.thresholdRatioLabel}）`,
                        `Paid ${stagePopoverModel.paidFormatted} (${stagePopoverModel.paidRatioLabel}) · Required ${stagePopoverModel.thresholdFormatted} (${stagePopoverModel.thresholdRatioLabel})`
                      )}
                    </div>
                  </div>
                ) : null}

                {/* State 2: Intermediate Stage — Under Threshold (Prominent Warning, Explicit Confirm Allowed) */}
                {stagePopoverModel.state === 'under_threshold_intermediate' ? (
                  <div
                    className="rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-amber-950 space-y-1.5 dark:border-amber-600 dark:bg-amber-950/60 dark:text-amber-100"
                    data-testid="stage-popover-under-threshold-warning"
                  >
                    <div className="flex items-start gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        {stagePopoverModel.gate.is_unpriced
                          ? t('尚未登记产品总价，暂无法核验阶段比例', 'Product total not set yet')
                          : t(
                              `未达本阶段要求阈值（${stagePopoverModel.thresholdRatioLabel}）`,
                              `Below stage threshold (${stagePopoverModel.thresholdRatioLabel})`
                            )}
                      </span>
                    </div>
                    {stagePopoverModel.gate.is_unpriced ? (
                      <div className="tabular-nums text-[11px] text-amber-900/90 dark:text-amber-200/90">
                        {t(
                          `当前已付 ${stagePopoverModel.paidFormatted}，确认后仍可进入下一步。`,
                          `Paid ${stagePopoverModel.paidFormatted}. You may still confirm to proceed.`
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1 tabular-nums text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-amber-900/80 dark:text-amber-200/80">
                            {t('当前已付', 'Paid')}
                          </span>
                          <span className="font-semibold">
                            {stagePopoverModel.paidFormatted}（{stagePopoverModel.paidRatioLabel}）
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-amber-900/80 dark:text-amber-200/80">
                            {t('本阶段要求', 'Required')}
                          </span>
                          <span className="font-semibold">
                            {stagePopoverModel.thresholdFormatted}（{stagePopoverModel.thresholdRatioLabel}）
                          </span>
                        </div>
                        <div className="border-t border-amber-300/80 pt-1 font-semibold text-amber-950 dark:border-amber-700 dark:text-amber-100">
                          {t(
                            `尚差 ${stagePopoverModel.shortfallFormatted}，确认后仍可进入下一步`,
                            `Shortfall ${stagePopoverModel.shortfallFormatted} — you can still confirm to proceed`
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* State 3: Delivery Stage — Unpaid Balance (Hard Blocked, Never Bypassable) */}
                {stagePopoverModel.state === 'blocked_delivery' ? (
                  <div
                    className="rounded-lg border-2 border-red-400 bg-red-50 p-3 text-red-950 space-y-1.5 dark:border-red-600 dark:bg-red-950/60 dark:text-red-100"
                    data-testid="stage-popover-delivery-blocked"
                  >
                    <div className="flex items-start gap-1.5 font-semibold text-red-900 dark:text-red-200">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                      <span>
                        {t('必须全部金额付齐后才可交付', 'Full payment required before delivery')}
                      </span>
                    </div>
                    {stagePopoverModel.gate.is_unpriced ? (
                      <div className="text-[11px] text-red-900/90 dark:text-red-200/90">
                        {t(
                          '尚未登记产品总价，请先设置定价并结清全款后再交付。',
                          'Set pricing and settle the full amount before delivery.'
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1 tabular-nums text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-red-900/80 dark:text-red-200/80">
                            {t('已付金额', 'Paid')}
                          </span>
                          <span className="font-semibold">
                            {stagePopoverModel.paidFormatted}（{stagePopoverModel.paidRatioLabel}）
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-red-900/80 dark:text-red-200/80">
                            {t('应付总额（含运费）', 'Grand Total')}
                          </span>
                          <span className="font-semibold">
                            {stagePopoverModel.grandTotalFormatted}
                          </span>
                        </div>
                        <div className="border-t border-red-300/80 pt-1 font-semibold text-red-900 dark:border-red-700 dark:text-red-100">
                          {t(
                            `尚有未付金额 ${stagePopoverModel.shortfallFormatted}，结清前禁止交付`,
                            `Unpaid balance ${stagePopoverModel.shortfallFormatted} — delivery blocked`
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* State 4: Delivery Stage — 100% Settled */}
                {stagePopoverModel.state === 'met_delivery' ? (
                  <>
                    <div
                      className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-950 space-y-1 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                      data-testid="stage-popover-delivery-met"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('已付齐全部金额（100%）', 'Paid in full (100%)')}</span>
                      </div>
                      <div className="tabular-nums text-[11px] text-emerald-900/90 dark:text-emerald-200/90">
                        {t(
                          `实付 ${stagePopoverModel.paidFormatted} / 应付 ${stagePopoverModel.grandTotalFormatted}`,
                          `Paid ${stagePopoverModel.paidFormatted} / Total ${stagePopoverModel.grandTotalFormatted}`
                        )}
                      </div>
                    </div>

                    {stagePopoverModel.showLogisticsForm ? (
                      <div className="space-y-2.5" data-testid="stage-popover-logistics-fields">
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <Label htmlFor="popover-logistics-carrier" className="text-[11px]">
                              {t('承运商', 'Carrier')}
                            </Label>
                            <Input
                              id="popover-logistics-carrier"
                              value={popoverCarrierInput}
                              onChange={e => setPopoverCarrierInput(e.target.value)}
                              placeholder={t('FedEx / DHL / UPS', 'FedEx / DHL / UPS')}
                              className="h-8 bg-background text-xs"
                              data-testid="popover-logistics-carrier-input"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="popover-logistics-tracking-no" className="text-[11px]">
                              {t('运单号', 'Tracking No')}
                            </Label>
                            <Input
                              id="popover-logistics-tracking-no"
                              value={popoverTrackingNumberInput}
                              onChange={e => setPopoverTrackingNumberInput(e.target.value)}
                              placeholder={t('输入运单号', 'Tracking number')}
                              className="h-8 bg-background font-mono text-xs"
                              data-testid="popover-logistics-tracking-input"
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="popover-logistics-url" className="text-[11px]">
                            {t('查询链接（选填）', 'Tracking URL (Optional)')}
                          </Label>
                          <Input
                            id="popover-logistics-url"
                            type="url"
                            value={popoverTrackingUrlInput}
                            onChange={e => setPopoverTrackingUrlInput(e.target.value)}
                            placeholder="https://..."
                            className="h-8 bg-background text-xs"
                            data-testid="popover-logistics-url-input"
                          />
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {popoverError ? (
                  <div
                    className="rounded-lg border border-red-300 bg-red-50 px-2.5 py-2 text-[11px] text-red-900 space-y-1.5 dark:border-red-800 dark:bg-red-950/50 dark:text-red-200"
                    data-testid="stage-popover-error"
                  >
                    <div>{popoverError}</div>
                    {popoverVersionConflict ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setStagePopover(null)
                          void loadDetail()
                        }}
                        className="h-6 px-2 text-[11px] bg-background"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {t('刷新最新订单', 'Refresh Order')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={savingMilestones}
                    onClick={() => setStagePopover(null)}
                    className="h-7 px-2.5 text-xs"
                    data-testid="stage-popover-cancel-btn"
                  >
                    {stagePopoverModel.canSubmit ? t('取消', 'Cancel') : t('关闭', 'Close')}
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!stagePopoverModel.canSubmit || savingMilestones}
                    className={
                      stagePopoverModel.state === 'under_threshold_intermediate'
                        ? 'h-7 bg-amber-600 px-3 text-xs text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-zinc-950 dark:hover:bg-amber-400'
                        : 'h-7 bg-[#0B0B0B] px-3 text-xs text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground'
                    }
                    data-testid="stage-popover-confirm-btn"
                  >
                    {savingMilestones ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                    {stagePopoverModel.confirmButtonLabel}
                  </Button>
                </div>
              </form>
            ) : null}
          </AnchoredPopover>
        </SheetContent>
      </Sheet>

      {/* Create Fixed-Amount Payment Bill Sheet (Prefilled from Current Order with target_order_id) */}
      {detail && customOrderMutationsEnabled && permissions.canCreateManualInvoices ? (
        <CreatePaymentBillSheet
          key={`order-bill-${detail.id}`}
          open={createBillOpen}
          onOpenChange={setCreateBillOpen}
          initialTitle={`${detail.order_no} ${detail.title}`.trim().slice(0, 120)}
          initialAmountUsd={
            progress && progress.remainingGrandCents !== null && progress.remainingGrandCents > 0n
              ? centsToUsdInputString(progress.remainingGrandCents)
              : ''
          }
          initialNote={t(`订单号 ${detail.order_no}`, `Order ${detail.order_no}`)}
          initialTargetOrder={{
            id: detail.id,
            order_no: detail.order_no,
            title: detail.title,
            customer_no: detail.customer_no,
          }}
          onCreated={() => {
            void loadDetail()
          }}
          onViewCreatedBill={displayId => {
            setCreateBillOpen(false)
            onOpenChange(false)
            router.push(`/payment-bills?bill=${encodeURIComponent(`medusa_invoice:${displayId}`)}`)
          }}
        />
      ) : null}

      {/* Manual Offline Refund Ledger Dialog */}
      {detail && canRecordManualRefund ? (
        <ManualRefundDialog
          open={manualRefundOpen}
          onOpenChange={setManualRefundOpen}
          order={detail}
          paymentLinks={paymentLinks}
          onRecorded={res => {
            onOrderChanged(res.order)
            void loadDetail()
          }}
          onRefreshOrder={() => {
            void loadDetail()
          }}
        />
      ) : null}

      {/* Live Chat Stage Progress Notice Modal */}
      {stageLiveChatNoticeEnabled ? (
        <StageLiveChatNoticeModal
          open={stageNoticeModal.open}
          onOpenChange={nextOpen =>
            setStageNoticeModal(prev => ({ ...prev, open: nextOpen }))
          }
          orderId={detail?.id ?? null}
          initialStageBucket={stageNoticeModal.stageBucket}
          initialVersionNo={stageNoticeModal.versionNo}
          onSent={() => {
            void loadDetail()
            void loadNoticeSummary()
          }}
        />
      ) : null}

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
                  className="max-h-[70vh] w-full object-contain"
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
