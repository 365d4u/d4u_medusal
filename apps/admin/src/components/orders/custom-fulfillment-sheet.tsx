'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  FileCheck,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type {
  ArtifactKind,
  CustomOrderDetailResponse,
  CustomOrderSpecs,
  UnpaidShippingBillWarning,
} from '@/lib/admin-types'
import { extractUnpaidShippingBillWarning } from '@/lib/shipping-bills-helpers'
import { translateCardPaymentChannel } from '@/lib/card-payment-contact-helpers'
import {
  OrderShippingAddressCard,
  SubmittedPaymentContactBlock,
} from '@/components/payment-bills/payment-contact-cards'
import { LinkedShippingBillsCard } from './linked-shipping-bills-card'
import { UnpaidShippingBillOverrideDialog } from './unpaid-shipping-bill-override-dialog'
import {
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  getStageDisplayLabel,
  parseMajorToCents,
  translateArtifactKind,
  translateBlockingReason,
  translatePaymentTrancheStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { PaymentPoolBar, StatusDotPill } from './order-visuals'

interface SpecFormSnapshot {
  metal_type: string
  main_stone: string
  ring_size_or_dimension: string
  engraving_text: string
  craftsmanship_notes: string
  note: string
}

const EMPTY_SPECS: SpecFormSnapshot = {
  metal_type: '',
  main_stone: '',
  ring_size_or_dimension: '',
  engraving_text: '',
  craftsmanship_notes: '',
  note: '',
}

export function CustomFulfillmentSheet({
  orderId,
  open,
  onOpenChange,
  onMutated,
}: {
  orderId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onMutated: () => void
}) {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  const [loading, setLoading] = React.useState(false)
  const [detail, setDetail] = React.useState<CustomOrderDetailResponse | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [submitting, setSubmitting] = React.useState(false)
  const [reviewingArtifactIds, setReviewingArtifactIds] = React.useState<Set<string>>(new Set())

  // Monotonic sequence & active-order guards (P1-01)
  const readSeqRef = React.useRef(0)
  const readAbortRef = React.useRef<AbortController | null>(null)
  const activeOrderIdRef = React.useRef<string | null>(orderId)

  // Advance stage state
  const [useOverride, setUseOverride] = React.useState(false)
  const [overrideReason, setOverrideReason] = React.useState('')
  const [approvalRef, setApprovalRef] = React.useState('')

  // Ship state
  const [carrier, setCarrier] = React.useState('DHL')
  const [trackingNo, setTrackingNo] = React.useState('')
  const [shippingNote, setShippingNote] = React.useState('')
  const [shippingBillsRefreshKey, setShippingBillsRefreshKey] = React.useState(0)
  const [unpaidWarning, setUnpaidWarning] = React.useState<UnpaidShippingBillWarning | null>(null)
  const [unpaidOverrideOpen, setUnpaidOverrideOpen] = React.useState(false)
  const [unpaidOverrideError, setUnpaidOverrideError] = React.useState<string | null>(null)
  const pendingShipPayloadRef = React.useRef<{
    orderId: string
    body: {
      expected_version?: number
      shipping_carrier: string
      tracking_number: string
      shipping_note?: string
    }
  } | null>(null)

  // Specs state (craftsmanship_notes & note strictly separated for P1-14)
  const [specForm, setSpecForm] = React.useState<SpecFormSnapshot>(EMPTY_SPECS)
  const origSpecsRef = React.useRef<SpecFormSnapshot>(EMPTY_SPECS)

  // Artifact upload & per-artifact proxy review note state (P1-14)
  const [artKind, setArtKind] = React.useState<ArtifactKind>('cad_3d_render')
  const [artTitle, setArtTitle] = React.useState('')
  const [artUrl, setArtUrl] = React.useState('')
  const [artNotes, setArtNotes] = React.useState('')
  const [reviewNotes, setReviewNotes] = React.useState<Record<string, string>>({})

  // Quote revision state (P1-03: default quoteAgreed = false + explicit crm_message_ref input)
  const [newProductMajor, setNewProductMajor] = React.useState('')
  const [newShippingMajor, setNewShippingMajor] = React.useState('0.00')
  const [quoteReason, setQuoteReason] = React.useState('')
  const [quoteAgreed, setQuoteAgreed] = React.useState(false)
  const [crmRef, setCrmRef] = React.useState('')

  const resetAllForms = React.useCallback(() => {
    setUseOverride(false)
    setOverrideReason('')
    setApprovalRef('')
    setCarrier('DHL')
    setTrackingNo('')
    setShippingNote('')
    setUnpaidWarning(null)
    setUnpaidOverrideOpen(false)
    setUnpaidOverrideError(null)
    pendingShipPayloadRef.current = null
    setSpecForm(EMPTY_SPECS)
    origSpecsRef.current = EMPTY_SPECS
    setArtKind('cad_3d_render')
    setArtTitle('')
    setArtUrl('')
    setArtNotes('')
    setReviewNotes({})
    setNewProductMajor('')
    setNewShippingMajor('0.00')
    setQuoteReason('')
    setQuoteAgreed(false)
    setCrmRef('')
  }, [])

  const hydrateFormsFromDetail = React.useCallback((res: CustomOrderDetailResponse) => {
    const s = res.order.spec_json || {}
    const snapshot: SpecFormSnapshot = {
      metal_type: s.metal_type || '',
      main_stone: s.main_stone || '',
      ring_size_or_dimension: s.ring_size_or_dimension || '',
      engraving_text: s.engraving_text || '',
      craftsmanship_notes: s.craftsmanship_notes || '',
      note: s.note || '',
    }
    setSpecForm(snapshot)
    origSpecsRef.current = snapshot
    setNewProductMajor(formatCentsToInput(res.order.product_total_cents))
    setNewShippingMajor(formatCentsToInput(res.order.shipping_fee_cents))
    setQuoteAgreed(false)
    setQuoteReason('')
    setCrmRef('')
  }, [])

  const loadDetail = React.useCallback(
    async (
      targetId: string
    ): Promise<{ ok: boolean; superseded?: boolean; error?: string }> => {
      readAbortRef.current?.abort()
      const controller = new AbortController()
      readAbortRef.current = controller
      const seq = ++readSeqRef.current

      setLoading(true)
      setError(null)
      try {
        const res = await adminApi.getCustomOrderDetail(targetId, controller.signal)
        if (
          controller.signal.aborted ||
          seq !== readSeqRef.current ||
          activeOrderIdRef.current !== targetId
        ) {
          return { ok: false, superseded: true }
        }
        setDetail(res)
        hydrateFormsFromDetail(res)
        return { ok: true }
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== readSeqRef.current ||
          activeOrderIdRef.current !== targetId
        ) {
          return { ok: false, superseded: true }
        }
        const msg = err instanceof Error ? err.message : 'Failed to load custom order'
        setError(msg)
        return { ok: false, error: msg }
      } finally {
        if (seq === readSeqRef.current && activeOrderIdRef.current === targetId) {
          setLoading(false)
        }
      }
    },
    [hydrateFormsFromDetail]
  )

  React.useEffect(() => {
    activeOrderIdRef.current = open ? orderId : null
    readAbortRef.current?.abort()
    readSeqRef.current += 1
    setDetail(null)
    setError(null)
    resetAllForms()

    if (open && orderId) {
      void loadDetail(orderId)
    } else {
      setLoading(false)
    }

    return () => {
      readAbortRef.current?.abort()
    }
  }, [open, orderId, loadDetail, resetAllForms])

  const isDetailBound = Boolean(detail && orderId && detail.order.id === orderId && !loading)

  const refreshAfterMutation = async (targetId: string) => {
    const res = await loadDetail(targetId)
    if (res.superseded) {
      // Newer concurrent reload took over; do NOT misreport aborted/superseded refresh as failure
      return
    }
    if (!res.ok) {
      toast.warning(
        t('写入已成功，但刷新详情失败，请点击重试。', 'Saved, but refresh failed — please reload.')
      )
      return
    }
    onMutated()
  }

  // Stage advancement & override rules (P1-13)
  const nextStageNo = detail?.progress?.next_stage_no ?? null
  const nextStageGate = detail?.progress?.stages?.find(s => s.stage_no === nextStageNo) ?? null
  const policyOverrideList = detail?.progress?.policy?.allow_stage_override_for_stages
  const policyAllowsOverride =
    nextStageNo === null
      ? false
      : nextStageNo === 4
        ? true
        : !Array.isArray(policyOverrideList) || policyOverrideList.includes(nextStageNo)

  const actorCanOverrideNext =
    nextStageNo !== null &&
    (nextStageNo <= 3 ? permissions.canOverrideStage1To3 : permissions.canOverrideStage4)

  const prevArtifactApproved = nextStageGate ? nextStageGate.previous_stage_artifact_approved : true
  const needsShortfallOverride = Boolean(
    nextStageGate && !nextStageGate.is_threshold_met && prevArtifactApproved
  )
  const canOfferOverride = Boolean(
    needsShortfallOverride && actorCanOverrideNext && policyAllowsOverride
  )
  const stage4RequiresApprovalRef = nextStageNo === 4 && needsShortfallOverride

  // Shipment gate rules (P1-13)
  const rawCanShip = detail?.can_ship ?? detail?.progress?.can_ship
  const shipBlockedReason = detail?.ship_blocked_reason ?? detail?.progress?.ship_blocked_reason ?? null
  const canShipNow = Boolean(
    isDetailBound &&
      detail?.order.status === 'active' &&
      detail.order.stage_started &&
      detail.order.current_stage === 4 &&
      rawCanShip === true
  )

  // Pending quote proposal check (P1-03)
  const hasPendingQuoteProposal = Boolean(
    detail?.quote_revisions?.some(
      r => !r.customer_agreed && !r.snapshot_json?.voided_at
    )
  )

  const handleAdvanceStage = async () => {
    if (!customOrderMutationsEnabled || !isDetailBound || !detail || !nextStageNo || !nextStageGate) return
    if (!prevArtifactApproved) {
      toast.error(
        t(
          '前序阶段交付物尚未确认定稿，无法推进或特批。',
          'Previous stage deliverable must be approved before advancing.'
        )
      )
      return
    }
    if (!nextStageGate.is_threshold_met) {
      if (!canOfferOverride) {
        toast.error(t('当前策略或角色不允许特批该阶段', 'Override not permitted for this stage'))
        return
      }
      if (!useOverride) {
        toast.error(t('净收款未达水位线，需勾选主管特批', 'Check supervisor override to proceed'))
        return
      }
      if (!overrideReason.trim()) {
        toast.error(t('特批放行必须填写审计理由', 'Override requires an audit reason'))
        return
      }
      if (stage4RequiresApprovalRef && !approvalRef.trim()) {
        toast.error(
          t('阶段 04 欠款特批必须填写审批单号/凭据', 'Stage 04 override requires approval_ref')
        )
        return
      }
    }

    const targetId = detail.order.id
    setSubmitting(true)
    try {
      await adminApi.advanceCustomStage(targetId, {
        expected_version: detail.order.version,
        target_stage_no: nextStageNo,
        ...(useOverride
          ? {
              override_reason: overrideReason.trim(),
              ...(approvalRef.trim() ? { approval_ref: approvalRef.trim() } : {}),
            }
          : {}),
      })
      toast.success(t(`已推进至 ${getStageDisplayLabel(nextStageNo, locale)}`, `Advanced to Stage 0${nextStageNo}`))
      if (activeOrderIdRef.current === targetId) {
        setUseOverride(false)
        setOverrideReason('')
        setApprovalRef('')
      }
      await refreshAfterMutation(targetId)
    } catch (err) {
      toast.error(err instanceof AdminApiError ? err.message : t('推进失败', 'Failed to advance stage'))
    } finally {
      setSubmitting(false)
    }
  }

  // P1-14: Explicit null when clearing a field; separate craftsmanship_notes & note
  const handleSaveSpecs = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isDetailBound || !detail) return
    const orig = origSpecsRef.current
    const patchSpecs: CustomOrderSpecs = {}
    let hasSpecChange = false

    const specKeys: Array<keyof Omit<SpecFormSnapshot, 'note'>> = [
      'metal_type',
      'main_stone',
      'ring_size_or_dimension',
      'engraving_text',
      'craftsmanship_notes',
    ]

    for (const key of specKeys) {
      const prevVal = orig[key].trim()
      const nextVal = specForm[key].trim()
      if (prevVal === nextVal) continue
      hasSpecChange = true
      patchSpecs[key] = nextVal === '' ? null : nextVal
    }

    const prevNote = orig.note.trim()
    const nextNote = specForm.note.trim()
    const noteChanged = prevNote !== nextNote

    if (!hasSpecChange && !noteChanged) {
      toast.info(t('未检测到规格或备注变更', 'No specification changes to save'))
      return
    }

    const targetId = detail.order.id
    setSubmitting(true)
    try {
      await adminApi.updateCustomOrderSpecs(targetId, {
        expected_version: detail.order.version,
        specs: patchSpecs,
        ...(noteChanged ? { note: nextNote === '' ? null : nextNote } : {}),
      })
      toast.success(t('定制规格与跟单备注已更新', 'Specifications saved'))
      await refreshAfterMutation(targetId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存失败', 'Failed to save specs'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleAddArtifact = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isDetailBound || !detail) return
    if (!artTitle.trim() || !artUrl.trim()) {
      toast.error(t('请填写交付物标题和有效 HTTPS 链接', 'Title and valid HTTPS URL are required'))
      return
    }
    const targetId = detail.order.id
    setSubmitting(true)
    try {
      await adminApi.addCustomArtifact(targetId, {
        expected_version: detail.order.version,
        stage_no: detail.order.current_stage,
        kind: artKind,
        title: artTitle.trim(),
        media_urls: [artUrl.trim()],
        notes: artNotes.trim() || undefined,
      })
      toast.success(t('已新增交付物记录', 'Deliverable added'))
      if (activeOrderIdRef.current === targetId) {
        setArtTitle('')
        setArtUrl('')
        setArtNotes('')
      }
      await refreshAfterMutation(targetId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('新增失败', 'Failed to add deliverable'))
    } finally {
      setSubmitting(false)
    }
  }

  // P1-14 & P2-1: Per-artifact Set lock covering through post-write reload + employee-authored evidence required
  const handleProxyApprove = async (artifactId: string) => {
    if (!isDetailBound || !detail) return
    if (reviewingArtifactIds.has(artifactId)) return
    const note = (reviewNotes[artifactId] || '').trim()
    if (!note) {
      toast.error(
        t(
          '代客确认必须填写客户沟通确认依据（如聊天记录编号/时间）',
          'Please enter customer approval evidence before proxy-approving'
        )
      )
      return
    }
    const targetId = detail.order.id
    setReviewingArtifactIds(prev => new Set(prev).add(artifactId))
    try {
      await adminApi.reviewCustomArtifact(targetId, artifactId, {
        decision: 'approved',
        review_note: note,
      })
      toast.success(t('已提交代客确认并留痕', 'Deliverable approved with audit note'))
      setReviewNotes(prev => {
        const next = { ...prev }
        delete next[artifactId]
        return next
      })
      await refreshAfterMutation(targetId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('确认失败', 'Approval failed'))
    } finally {
      setReviewingArtifactIds(prev => {
        const next = new Set(prev)
        next.delete(artifactId)
        return next
      })
    }
  }

  // P1-03: Strict draft / acknowledged+crm_message_ref / pending proposal semantics
  const handleReviseQuote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customOrderMutationsEnabled || !isDetailBound || !detail) return
    if (hasPendingQuoteProposal) {
      toast.error(
        t(
          '当前存在待客户确认的报价提案，请先处理后再发起新修订。',
          'A pending quote proposal already exists — decide it before submitting a new one.'
        )
      )
      return
    }
    if (detail.order.status === 'draft' && !quoteAgreed) {
      toast.error(
        t(
          '草稿单改价必须先取得客户确认并填写 CRM 沟通凭据。',
          'Draft quote revisions require customer confirmation and a CRM reference.'
        )
      )
      return
    }
    const prodCents = parseMajorToCents(newProductMajor)
    const shipCents = parseMajorToCents(newShippingMajor, { allowZero: true })
    if (prodCents === null || shipCents === null) {
      toast.error(t('请输入合法的报价金额', 'Enter valid quote amounts'))
      return
    }
    if (!quoteReason.trim()) {
      toast.error(t('请填写改价原因', 'Revision reason is required'))
      return
    }
    if (quoteAgreed && !crmRef.trim()) {
      toast.error(
        t(
          '勾选「客户已确认」时必须填写 CRM 沟通凭据（crm_message_ref）',
          'CRM message reference is required when marking customer acknowledged'
        )
      )
      return
    }

    const targetId = detail.order.id
    setSubmitting(true)
    try {
      const res = await adminApi.reviseCustomQuote(targetId, {
        expected_version: detail.order.version,
        new_product_total_cents: prodCents,
        new_shipping_fee_cents: shipCents,
        revision_reason: quoteReason.trim(),
        customer_acknowledged: quoteAgreed,
        ...(crmRef.trim() ? { crm_message_ref: crmRef.trim() } : {}),
      })
      const applied = res?.revision?.customer_acknowledged === true || quoteAgreed
      if (applied) {
        toast.success(
          t('报价修订已生效，差额已更新至待补款池', 'Quote revision applied to order total')
        )
      } else {
        toast.info(
          t(
            '已保存为待客户确认报价提案（原总价与水位线在客户确认前暂不变更）',
            'Saved as pending quote proposal (original totals & thresholds remain until confirmed)'
          )
        )
      }
      await refreshAfterMutation(targetId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('改价失败', 'Failed to revise quote'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleShip = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customOrderMutationsEnabled || !isDetailBound || !detail || !canShipNow) return
    if (!carrier.trim() || !trackingNo.trim()) {
      toast.error(t('请填写承运商和物流单号', 'Carrier and tracking number are required'))
      return
    }
    const targetId = detail.order.id
    const body = {
      expected_version: detail.order.version,
      shipping_carrier: carrier.trim(),
      tracking_number: trackingNo.trim(),
      shipping_note: shippingNote.trim() || undefined,
    }
    setSubmitting(true)
    setUnpaidOverrideError(null)
    try {
      await adminApi.shipCustomOrder(targetId, body)
      toast.success(t('定制单已标记发货', 'Order marked as shipped'))
      if (activeOrderIdRef.current === targetId) {
        setTrackingNo('')
        setShippingNote('')
        setShippingBillsRefreshKey(n => n + 1)
      }
      await refreshAfterMutation(targetId)
    } catch (err) {
      const warning = extractUnpaidShippingBillWarning(err)
      if (warning) {
        if (activeOrderIdRef.current === targetId) {
          pendingShipPayloadRef.current = { orderId: targetId, body }
          setUnpaidWarning(warning)
          setUnpaidOverrideOpen(true)
        }
        return
      }
      toast.error(err instanceof Error ? err.message : t('发货失败', 'Shipment failed'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmForceShip = async (reason: string) => {
    const pending = pendingShipPayloadRef.current
    if (!customOrderMutationsEnabled || !pending || activeOrderIdRef.current !== pending.orderId) return
    setSubmitting(true)
    setUnpaidOverrideError(null)
    try {
      await adminApi.shipCustomOrder(pending.orderId, {
        ...pending.body,
        force_ship_with_unpaid_shipping_bill: true,
        force_ship_reason: reason,
      })
      toast.success(t('定制单已强行放行发货并留审计记录', 'Order force-shipped with audit recorded'))
      if (activeOrderIdRef.current === pending.orderId) {
        setUnpaidOverrideOpen(false)
        setUnpaidWarning(null)
        pendingShipPayloadRef.current = null
        setTrackingNo('')
        setShippingNote('')
        setShippingBillsRefreshKey(n => n + 1)
      }
      await refreshAfterMutation(pending.orderId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('强行放行发货失败', 'Force-ship failed')
      setUnpaidOverrideError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-[680px] p-0 flex flex-col"
        data-testid="custom-fulfillment-sheet"
      >
        <SheetHeader>
          <div className="flex items-center gap-2">
            <SheetTitle className="tabular-nums" data-testid="fulfillment-sheet-order-no">
              {detail && detail.order.id === orderId
                ? detail.order.order_no
                : t('定制履约详情', 'Custom Fulfillment')}
            </SheetTitle>
            {detail && detail.order.id === orderId && (
              <Badge variant="default">
                {detail.order.status === 'draft'
                  ? t('草稿', 'Draft')
                  : getStageDisplayLabel(detail.order.current_stage, locale)}
              </Badge>
            )}
          </div>
          <SheetDescription>
            {detail && detail.order.id === orderId
              ? `${detail.order.title} · ${t('订单客户', 'Order Owner')}: ${detail.order.customer_email}`
              : t('加载定制履约详情中...', 'Loading custom order details...')}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1 px-6 py-4">
          {loading || !detail || detail.order.id !== orderId ? (
            error ? (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('加载失败', 'Load Error')}</AlertTitle>
                <AlertDescription className="flex items-center justify-between gap-2">
                  <span>{error}</span>
                  {orderId && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={() => void loadDetail(orderId)}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-4">
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-44 w-full rounded-xl" />
              </div>
            )
          ) : (
            <div className="space-y-5">
              {/* P2-1: When a post-write reload fails while keeping previous detail, render an explicit Retry banner */}
              {error && orderId && (
                <Alert variant="warning" data-testid="fulfillment-sheet-refresh-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>
                    {t('刷新订单详情失败（当前显示上次快照）', 'Failed to Refresh Order Details')}
                  </AlertTitle>
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{error}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="bg-background shrink-0"
                      onClick={() => void loadDetail(orderId)}
                      data-testid="fulfillment-sheet-retry-reload"
                    >
                      {t('重新加载详情', 'Reload Details')}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              {/* Top Net Payment Pool Summary */}
              <div className="rounded-xl border border-border bg-muted/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5 flex-1">
                  <div className="text-xs text-muted-foreground">
                    {t('总收款进度池（净额，已扣退款）', 'Net Payment Pool (After Refunds)')}
                  </div>
                  <PaymentPoolBar
                    netMinor={detail.progress.total_paid_cents}
                    totalMinor={detail.progress.grand_total_cents}
                    refundedMinor={detail.order.refunded_total_cents}
                    currencyCode={detail.order.currency_code}
                    minorDigits={2}
                    unpricedLabel={t('待核对', 'Unpriced')}
                    refundedLabelPrefix={t('已退', 'Refunded')}
                  />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button variant="outline" size="sm" asChild>
                    <Link
                      href={`/orders/payment-cards?email=${encodeURIComponent(detail.order.customer_email)}`}
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      <span>{t('发补款 / 尾款卡', 'Issue Balance Card')}</span>
                    </Link>
                  </Button>
                </div>
              </div>

              {/* Order Current Attached Shipping Address (kept distinct from per-payment payer contact) */}
              <OrderShippingAddressCard
                address={detail.order.shipping_address}
                orderStatus={detail.order.status}
                currentStage={detail.order.current_stage}
                stageStarted={detail.order.stage_started}
                canShip={rawCanShip}
                shipBlockedReason={shipBlockedReason}
                testId="custom-order-shipping-address-card"
              />

              {/* Linked Shipping Fee Bills */}
              <LinkedShippingBillsCard
                sourceOrderType="custom_order"
                sourceOrderId={detail.order.id}
                sourceOrderNo={detail.order.order_no}
                customerEmail={detail.order.customer_email}
                customerId={detail.order.customer_id}
                refreshKey={shippingBillsRefreshKey}
              />

              <Tabs defaultValue="stages">
                <TabsList className="w-full grid grid-cols-4">
                  <TabsTrigger value="stages" data-testid="sheet-tab-stages">
                    {t('四阶段推进', 'Stages')}
                  </TabsTrigger>
                  <TabsTrigger value="specs" data-testid="sheet-tab-specs">
                    {t('规格备注', 'Specs')}
                  </TabsTrigger>
                  <TabsTrigger value="artifacts" data-testid="sheet-tab-artifacts">
                    {t('交付物', 'Artifacts')} ({detail.artifacts.length})
                  </TabsTrigger>
                  <TabsTrigger value="quote" data-testid="sheet-tab-quote">
                    {t('改价与支付', 'Quote & Pay')}
                  </TabsTrigger>
                </TabsList>

                {/* Tab 1: Authoritative Stage Progression & Shipment Gate */}
                <TabsContent value="stages" className="space-y-4">
                  <div className="space-y-2">
                    {detail.progress.stages.map(st => (
                      <div
                        key={st.stage_no}
                        className="rounded-lg border border-border p-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-medium text-foreground">
                            {getStageDisplayLabel(st.stage_no, locale)}
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {t('权威水位线', 'Threshold')}:{' '}
                            {formatMoney(st.unlock_threshold_cents, detail.order.currency_code)}
                            {st.shortfall_cents > 0 &&
                              ` · ${t('仍缺', 'Shortfall')} ${formatMoney(st.shortfall_cents, detail.order.currency_code)}`}
                            {st.is_underfunded_after_repricing &&
                              ` · ${t('改价后水位不足', 'Underfunded after repricing')}`}
                          </div>
                          {st.blocking_reasons.length > 0 && !st.is_already_unlocked && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-400">
                              {st.blocking_reasons
                                .map(r => translateBlockingReason(r, locale))
                                .join(' · ')}
                            </div>
                          )}
                        </div>
                        {st.is_already_unlocked ? (
                          <StatusDotPill tone="emerald" label={t('已解锁', 'Unlocked')} />
                        ) : st.can_auto_unlock ? (
                          <StatusDotPill tone="blue" label={t('可推进', 'Ready')} />
                        ) : !st.previous_stage_artifact_approved ? (
                          <StatusDotPill tone="amber" label={t('待前序确认', 'Approval Needed')} />
                        ) : (
                          <StatusDotPill tone="amber" label={t('待达标', 'Blocked')} />
                        )}
                      </div>
                    ))}
                  </div>

                  {customOrderMutationsEnabled && nextStageNo && nextStageGate && detail.order.status === 'active' && (
                    <div className="rounded-xl border border-border p-4 space-y-3 bg-card">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold">
                          {t(
                            `推进至下一阶段：${getStageDisplayLabel(nextStageNo, locale)}`,
                            `Advance to ${getStageDisplayLabel(nextStageNo, locale)}`
                          )}
                        </div>
                        {nextStageGate.shortfall_cents > 0 && (
                          <Badge variant="warning" className="tabular-nums">
                            {t('水位缺口', 'Shortfall')}{' '}
                            {formatMoney(nextStageGate.shortfall_cents, detail.order.currency_code)}
                          </Badge>
                        )}
                      </div>

                      {!prevArtifactApproved && (
                        <Alert variant="warning" data-testid="prev-artifact-blocked-alert">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertTitle>
                            {t('前序交付物未确认，无法推进', 'Previous Deliverable Unapproved')}
                          </AlertTitle>
                          <AlertDescription>
                            {t(
                              '后端规则要求前序阶段交付物必须经过客户确认（或有效代客确认），主管特批仅可放行水位线缺口，无法跳过交付物确认。',
                              'Previous stage deliverable must be approved first. Supervisor overrides cannot bypass unapproved deliverables.'
                            )}
                          </AlertDescription>
                        </Alert>
                      )}

                      {needsShortfallOverride && !policyAllowsOverride && (
                        <Alert variant="warning">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertTitle>{t('政策禁止该阶段特批', 'Override Disabled by Policy')}</AlertTitle>
                          <AlertDescription>
                            {t(
                              '当前订单水位线政策禁止对该阶段执行欠款特批，请先收取补款。',
                              'The active threshold policy does not permit overriding this stage.'
                            )}
                          </AlertDescription>
                        </Alert>
                      )}

                      {canOfferOverride && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/40 p-3 space-y-2.5">
                          <label className="flex items-center gap-2 text-xs font-medium text-amber-900 dark:text-amber-300 cursor-pointer">
                            <Checkbox
                              checked={useOverride}
                              onCheckedChange={checked => setUseOverride(checked === true)}
                              data-testid="stage-override-checkbox"
                            />
                            <ShieldAlert className="h-3.5 w-3.5" />
                            <span>
                              {stage4RequiresApprovalRef
                                ? t(
                                    '定制管理员阶段 04 特批放行（必填理由与审批凭据）',
                                    'Custom Admin Stage 04 Override (Reason & Approval Ref Required)'
                                  )
                                : t('主管特批放行（需填写审计理由）', 'Supervisor Override (Audit Required)')}
                            </span>
                          </label>
                          {useOverride && (
                            <div className="space-y-2 pt-1">
                              <Input
                                placeholder={t('特批放行理由（必填）', 'Override reason (required)')}
                                value={overrideReason}
                                onChange={e => setOverrideReason(e.target.value)}
                                data-testid="stage-override-reason"
                              />
                              <Input
                                placeholder={
                                  stage4RequiresApprovalRef
                                    ? t('审批单号 / 飞书审批编号（必填）*', 'Approval ref (required)*')
                                    : t('审批单号 / 飞书记录（选填）', 'Approval ref (optional)')
                                }
                                value={approvalRef}
                                onChange={e => setApprovalRef(e.target.value)}
                                data-testid="stage-override-approval-ref"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      <Button
                        type="button"
                        onClick={handleAdvanceStage}
                        disabled={
                          submitting ||
                          !isDetailBound ||
                          !prevArtifactApproved ||
                          (!nextStageGate.is_threshold_met && (!canOfferOverride || !useOverride))
                        }
                        data-testid="advance-stage-submit"
                        className="w-full bg-primary hover:bg-primary/90 text-primary-foreground"
                      >
                        <span>
                          {submitting
                            ? t('处理中...', 'Processing...')
                            : t(
                                `确认推进至 ${getStageDisplayLabel(nextStageNo, locale)}`,
                                `Advance to ${getStageDisplayLabel(nextStageNo, locale)}`
                              )}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </div>
                  )}

                  {/* Stage 4 Shipment Gate (strictly enforces can_ship & ship_blocked_reason) */}
                  {customOrderMutationsEnabled &&
                    detail.order.status === 'active' &&
                    detail.order.stage_started &&
                    detail.order.current_stage === 4 && (
                      <form
                        onSubmit={handleShip}
                        className="rounded-xl border border-border p-4 space-y-3 bg-muted/40"
                        data-testid="stage4-ship-form"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                          <span className="flex items-center gap-2">
                            <Truck className="h-4 w-4" />
                            <span>{t('阶段 04 · 登记发货单号', 'Stage 04 · Ship Order')}</span>
                          </span>
                          <Badge variant={canShipNow ? 'success' : 'warning'}>
                            {canShipNow ? t('可发货', 'Eligible to Ship') : t('发货受阻', 'Ship Blocked')}
                          </Badge>
                        </div>

                        {!canShipNow && (
                          <Alert variant="warning" data-testid="ship-blocked-alert">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle>{t('当前不可发货', 'Shipment Gate Blocked')}</AlertTitle>
                            <AlertDescription>
                              {shipBlockedReason
                                ? translateBlockingReason(shipBlockedReason, locale)
                                : t(
                                    '后端未确认发货资格（可能尚未结清尾款或未核验地址），请刷新核对。',
                                    'Server shipment eligibility not met (check final payment or address verification).'
                                  )}
                            </AlertDescription>
                          </Alert>
                        )}

                        <div className="grid grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <Label>{t('承运商', 'Carrier')}</Label>
                            <Input
                              value={carrier}
                              onChange={e => setCarrier(e.target.value)}
                              disabled={!canShipNow || submitting}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label>{t('物流单号', 'Tracking Number')}</Label>
                            <Input
                              value={trackingNo}
                              onChange={e => setTrackingNo(e.target.value)}
                              placeholder="DHL-99281726"
                              disabled={!canShipNow || submitting}
                            />
                          </div>
                        </div>
                        <Input
                          value={shippingNote}
                          onChange={e => setShippingNote(e.target.value)}
                          placeholder={t('发货备注（选填）', 'Shipping note (optional)')}
                          disabled={!canShipNow || submitting}
                        />
                        <Button
                          type="submit"
                          disabled={!canShipNow || submitting}
                          size="sm"
                          data-testid="ship-order-submit"
                        >
                          {t('确认发货', 'Mark Shipped')}
                        </Button>
                      </form>
                    )}
                </TabsContent>

                {/* Tab 2: Specs (P1-14: Separate craftsmanship_notes & note; explicit null clearing) */}
                <TabsContent value="specs">
                  <form onSubmit={handleSaveSpecs} className="space-y-3.5" data-testid="specs-form">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>{t('材质', 'Metal Type')}</Label>
                        <Input
                          value={specForm.metal_type}
                          onChange={e =>
                            setSpecForm(prev => ({ ...prev, metal_type: e.target.value }))
                          }
                          placeholder="14K White Gold / S925"
                          data-testid="spec-metal-input"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('主石', 'Main Stone')}</Label>
                        <Input
                          value={specForm.main_stone}
                          onChange={e =>
                            setSpecForm(prev => ({ ...prev, main_stone: e.target.value }))
                          }
                          placeholder="VVS Moissanite"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('尺寸 / 链长', 'Size / Dimension')}</Label>
                        <Input
                          value={specForm.ring_size_or_dimension}
                          onChange={e =>
                            setSpecForm(prev => ({
                              ...prev,
                              ring_size_or_dimension: e.target.value,
                            }))
                          }
                          placeholder="18 inch / Ring #9"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('刻字内容', 'Engraving')}</Label>
                        <Input
                          value={specForm.engraving_text}
                          onChange={e =>
                            setSpecForm(prev => ({ ...prev, engraving_text: e.target.value }))
                          }
                          placeholder="365D4U"
                          data-testid="spec-engraving-input"
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>{t('工艺说明', 'Craftsmanship Notes')}</Label>
                      <Textarea
                        value={specForm.craftsmanship_notes}
                        onChange={e =>
                          setSpecForm(prev => ({ ...prev, craftsmanship_notes: e.target.value }))
                        }
                        placeholder={t('镶嵌工艺、拉丝/抛光、克重等工厂工艺要求...', 'Factory craftsmanship specs...')}
                        data-testid="spec-craftsmanship-input"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>{t('跟单备注', 'Staff Follow-up Note')}</Label>
                      <Textarea
                        value={specForm.note}
                        onChange={e => setSpecForm(prev => ({ ...prev, note: e.target.value }))}
                        placeholder={t('客户沟通记录、交期提醒等内部跟单备注...', 'Internal staff note...')}
                        data-testid="spec-staff-note-input"
                      />
                    </div>
                    <Button
                      type="submit"
                      disabled={submitting || !isDetailBound}
                      data-testid="save-specs-submit"
                    >
                      {t('保存定制规格与备注', 'Save Specs & Notes')}
                    </Button>
                  </form>
                </TabsContent>

                {/* Tab 3: Artifacts (P1-14: Only active + pending_review; requires real evidence note) */}
                <TabsContent value="artifacts" className="space-y-4">
                  <div className="space-y-2">
                    {detail.artifacts.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground text-center">
                        {t('暂无交付物记录', 'No artifacts uploaded yet')}
                      </div>
                    ) : (
                      detail.artifacts.map(art => {
                        const reviewStatus =
                          art.review_status ||
                          (art.customer_confirmed_at ? 'approved' : 'pending_review')
                        const canProxyReview =
                          detail.order.status === 'active' && reviewStatus === 'pending_review'
                        return (
                          <div
                            key={art.id}
                            className="rounded-lg border border-border p-3 space-y-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-medium truncate">
                                  S{art.stage} · {art.title}
                                </div>
                                <div className="text-[11px] text-muted-foreground truncate">
                                  {translateArtifactKind(art.kind, locale)} ·{' '}
                                  {formatDateTime(art.created_at, locale)}
                                </div>
                              </div>
                              <StatusDotPill
                                tone={
                                  reviewStatus === 'approved'
                                    ? 'emerald'
                                    : reviewStatus === 'revision_requested'
                                      ? 'red'
                                      : 'amber'
                                }
                                label={
                                  reviewStatus === 'approved'
                                    ? t('已确认', 'Approved')
                                    : reviewStatus === 'revision_requested'
                                      ? t('客户要求修改', 'Revision Requested')
                                      : t('待确认', 'Pending Review')
                                }
                              />
                            </div>
                            {art.review_note && (
                              <div className="text-[11px] text-muted-foreground bg-muted rounded px-2.5 py-1.5">
                                {t('审核留痕：', 'Review note: ')}
                                {art.review_note}
                              </div>
                            )}
                            {canProxyReview && (
                              <div className="flex items-center gap-2 pt-1">
                                <Input
                                  value={reviewNotes[art.id] || ''}
                                  onChange={e =>
                                    setReviewNotes(prev => ({
                                      ...prev,
                                      [art.id]: e.target.value,
                                    }))
                                  }
                                  placeholder={t(
                                    '填写客户确认依据（必填，如 WhatsApp 消息时间/截图说明）',
                                    'Enter customer approval evidence (required)'
                                  )}
                                  className="h-8 text-xs flex-1"
                                  data-testid={`artifact-evidence-${art.id}`}
                                />
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={reviewingArtifactIds.has(art.id) || !isDetailBound}
                                  onClick={() => void handleProxyApprove(art.id)}
                                  data-testid={`approve-artifact-${art.id}`}
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>
                                    {reviewingArtifactIds.has(art.id)
                                      ? t('确认中...', 'Approving...')
                                      : t('代客确认', 'Proxy Approve')}
                                  </span>
                                </Button>
                              </div>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>

                  <form
                    onSubmit={handleAddArtifact}
                    className="rounded-xl border border-border bg-muted/40 p-4 space-y-3"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <FileCheck className="h-3.5 w-3.5" />
                      <span>{t('新增当前阶段交付物', 'Add Deliverable')}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label>{t('交付物类型', 'Kind')}</Label>
                        <Select value={artKind} onValueChange={v => setArtKind(v as ArtifactKind)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="concept_sketch">
                              {t('平面草图', '2D Concept Sketch')}
                            </SelectItem>
                            <SelectItem value="cad_3d_render">
                              {t('3D 建模渲染', '3D CAD Render')}
                            </SelectItem>
                            <SelectItem value="wax_model">{t('蜡模照片', 'Wax Model')}</SelectItem>
                            <SelectItem value="production_qc_photo">
                              {t('成品实拍质检', 'Production QC Photo')}
                            </SelectItem>
                            <SelectItem value="production_qc_video">
                              {t('成品视频质检', 'Production QC Video')}
                            </SelectItem>
                            <SelectItem value="packaging_photo">
                              {t('包装发货图', 'Packaging Photo')}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label>{t('标题', 'Title')}</Label>
                        <Input
                          value={artTitle}
                          onChange={e => setArtTitle(e.target.value)}
                          placeholder={t('例如：3D 终稿渲染 v2', 'e.g. 3D CAD Render v2')}
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label>{t('图片 / 文件链接 (HTTPS)', 'Media URL (HTTPS)')}</Label>
                      <Input
                        value={artUrl}
                        onChange={e => setArtUrl(e.target.value)}
                        placeholder="https://img.365d4u.com/cad/preview.png"
                      />
                    </div>
                    <Button type="submit" size="sm" disabled={submitting || !isDetailBound}>
                      {t('提交交付物', 'Upload Deliverable')}
                    </Button>
                  </form>
                </TabsContent>

                {/* Tab 4: Quote Revisions & Payments (P1-03) */}
                <TabsContent value="quote" className="space-y-4">
                  {hasPendingQuoteProposal && (
                    <Alert variant="warning" data-testid="pending-quote-proposal-alert">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {t('存在待客户确认的报价提案', 'Pending Quote Proposal Exists')}
                      </AlertTitle>
                      <AlertDescription>
                        {t(
                          '请先在客户确认或作废当前提案后再发起新报价修订，避免 409 冲突。',
                          'Resolve or void the pending proposal before creating another quote revision.'
                        )}
                      </AlertDescription>
                    </Alert>
                  )}

                  {customOrderMutationsEnabled && (
                    <form
                      onSubmit={handleReviseQuote}
                      className="rounded-xl border border-border p-4 space-y-3"
                      data-testid="quote-revision-form"
                    >
                      <div className="text-xs font-semibold">
                        {t('修订报价', 'Revise Quote')}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label>{t('新商品总价 (USD)', 'New Product Total (USD)')}</Label>
                          <Input
                            value={newProductMajor}
                            onChange={e => setNewProductMajor(e.target.value)}
                            className="tabular-nums"
                            data-testid="quote-product-input"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label>{t('新运费 (USD)', 'New Shipping (USD)')}</Label>
                          <Input
                            value={newShippingMajor}
                            onChange={e => setNewShippingMajor(e.target.value)}
                            className="tabular-nums"
                            data-testid="quote-shipping-input"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label>{t('改价原因 *', 'Revision Reason *')}</Label>
                        <Input
                          value={quoteReason}
                          onChange={e => setQuoteReason(e.target.value)}
                          placeholder={t('如：客户升级 18K 金 + 加重克数', 'e.g. Upgraded to 18K gold')}
                          data-testid="quote-reason-input"
                        />
                      </div>
                      <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
                        <label className="flex items-center gap-2 text-xs cursor-pointer">
                          <Checkbox
                            checked={quoteAgreed}
                            onCheckedChange={c => setQuoteAgreed(c === true)}
                            data-testid="quote-agreed-checkbox"
                          />
                          <span>
                            {t(
                              '客户已书面确认（需填 CRM 凭据，立即生效）',
                              'Customer confirmed (CRM ref required, applies immediately)'
                            )}
                          </span>
                        </label>
                        {quoteAgreed && (
                          <div className="space-y-1 pt-1">
                            <Label>
                              {t('CRM 沟通凭据 (crm_message_ref) *', 'CRM Message Reference *')}
                            </Label>
                            <Input
                              value={crmRef}
                              onChange={e => setCrmRef(e.target.value)}
                              placeholder={t('如：WA-MSG-20261216-998', 'e.g. WA-MSG-20261216-998')}
                              data-testid="quote-crm-ref-input"
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex justify-end">
                        <Button
                          type="submit"
                          size="sm"
                          disabled={submitting || !isDetailBound || hasPendingQuoteProposal}
                          data-testid="quote-revision-submit"
                        >
                          {quoteAgreed
                            ? t('提交并立即生效改价', 'Apply Confirmed Quote')
                            : t('保存为待确认提案', 'Save Pending Proposal')}
                        </Button>
                      </div>
                    </form>
                  )}

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold">
                      {t('关联收款流水', 'Payment Tranches')} ({detail.payments.length})
                    </h4>
                    {detail.payments.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                        {t('暂无支付流水', 'No payments recorded yet')}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[#E5E2DC] dark:border-border bg-white dark:bg-background divide-y divide-[#E5E2DC] dark:divide-border text-xs">
                        {detail.payments.map(p => (
                          <div
                            key={p.id}
                            className="px-3.5 py-3 space-y-2.5"
                            data-testid={`custom-payment-row-${p.id}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-medium tabular-nums text-foreground">
                                  {formatMoney(p.amount_cents, p.currency_code)} ·{' '}
                                  {translateCardPaymentChannel(p.provider, locale)}
                                </div>
                                <div className="text-[11px] text-muted-foreground tabular-nums">
                                  {formatDateTime(p.paid_at, locale)}
                                </div>
                              </div>
                              <Badge variant={p.status === 'captured' ? 'success' : 'outline'}>
                                {translatePaymentTrancheStatus(p.status, locale)}
                              </Badge>
                            </div>
                            {p.status === 'captured' && p.submitted_contact != null ? (
                              <SubmittedPaymentContactBlock
                                submittedContact={p.submitted_contact}
                                variant="payment_row"
                                testIdSuffix={p.id}
                              />
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          )}
        </ScrollArea>

        <UnpaidShippingBillOverrideDialog
          warning={unpaidWarning}
          open={unpaidOverrideOpen}
          submitting={submitting}
          error={unpaidOverrideError}
          onOpenChange={next => {
            if (!next && !submitting) {
              setUnpaidOverrideOpen(false)
              setUnpaidOverrideError(null)
            }
          }}
          onConfirm={handleConfirmForceShip}
        />
      </SheetContent>
    </Sheet>
  )
}
