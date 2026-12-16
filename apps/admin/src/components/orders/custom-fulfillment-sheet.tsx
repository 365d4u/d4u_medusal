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
  FulfillmentStageNo,
} from '@/lib/admin-types'
import { formatCentsToInput, formatDateTime, formatMoney, parseMajorToCents } from '@/lib/format'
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
  const { permissions } = useStaffSession()
  const [loading, setLoading] = React.useState(false)
  const [detail, setDetail] = React.useState<CustomOrderDetailResponse | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [submitting, setSubmitting] = React.useState(false)

  // Advance stage state
  const [useOverride, setUseOverride] = React.useState(false)
  const [overrideReason, setOverrideReason] = React.useState('')
  const [approvalRef, setApprovalRef] = React.useState('')

  // Ship state
  const [carrier, setCarrier] = React.useState('DHL')
  const [trackingNo, setTrackingNo] = React.useState('')
  const [shippingNote, setShippingNote] = React.useState('')

  // Specs state
  const [metalType, setMetalType] = React.useState('')
  const [mainStone, setMainStone] = React.useState('')
  const [sizeDim, setSizeDim] = React.useState('')
  const [engraving, setEngraving] = React.useState('')
  const [craftNotes, setCraftNotes] = React.useState('')

  // Artifact state
  const [artKind, setArtKind] = React.useState<ArtifactKind>('cad_3d_render')
  const [artTitle, setArtTitle] = React.useState('')
  const [artUrl, setArtUrl] = React.useState('')
  const [artNotes, setArtNotes] = React.useState('')

  // Quote revision state
  const [newProductMajor, setNewProductMajor] = React.useState('')
  const [newShippingMajor, setNewShippingMajor] = React.useState('0.00')
  const [quoteReason, setQuoteReason] = React.useState('')
  const [quoteAgreed, setQuoteAgreed] = React.useState(true)
  const [crmRef, setCrmRef] = React.useState('')

  const loadDetail = React.useCallback(async () => {
    if (!orderId) return
    setLoading(true)
    setError(null)
    try {
      const res = await adminApi.getCustomOrderDetail(orderId)
      setDetail(res)
      const s = res.order.spec_json || {}
      setMetalType(s.metal_type || '')
      setMainStone(s.main_stone || '')
      setSizeDim(s.ring_size_or_dimension || '')
      setEngraving(s.engraving_text || '')
      setCraftNotes(s.craftsmanship_notes || s.note || '')
      setNewProductMajor(formatCentsToInput(res.order.product_total_cents))
      setNewShippingMajor(formatCentsToInput(res.order.shipping_fee_cents))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load custom order')
    } finally {
      setLoading(false)
    }
  }, [orderId])

  React.useEffect(() => {
    if (open && orderId) {
      setUseOverride(false)
      setOverrideReason('')
      setApprovalRef('')
      void loadDetail()
    }
  }, [open, orderId, loadDetail])

  const nextStageNo = detail?.progress?.next_stage_no ?? null
  const nextStageGate = detail?.progress?.stages?.find(s => s.stage_no === nextStageNo) ?? null
  const canOverrideNext =
    nextStageNo !== null &&
    (nextStageNo <= 3 ? permissions.canOverrideStage1To3 : permissions.canOverrideStage4)

  const handleAdvanceStage = async () => {
    if (!detail || !nextStageNo) return
    if (useOverride && !overrideReason.trim()) {
      toast.error(t('特批放行必须填写审计理由', 'Override requires an audit reason'))
      return
    }
    setSubmitting(true)
    try {
      await adminApi.advanceCustomStage(detail.order.id, {
        expected_version: detail.order.version,
        target_stage_no: nextStageNo,
        ...(useOverride
          ? {
              override_reason: overrideReason.trim(),
              approval_ref: approvalRef.trim() || undefined,
            }
          : {}),
      })
      toast.success(t(`已推进至阶段 0${nextStageNo}`, `Advanced to Stage 0${nextStageNo}`))
      setUseOverride(false)
      setOverrideReason('')
      setApprovalRef('')
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof AdminApiError ? err.message : t('推进失败', 'Failed to advance stage'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveSpecs = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
    setSubmitting(true)
    try {
      await adminApi.updateCustomOrderSpecs(detail.order.id, {
        expected_version: detail.order.version,
        specs: {
          metal_type: metalType.trim() || undefined,
          main_stone: mainStone.trim() || undefined,
          ring_size_or_dimension: sizeDim.trim() || undefined,
          engraving_text: engraving.trim() || undefined,
          craftsmanship_notes: craftNotes.trim() || undefined,
        },
        note: craftNotes.trim() || null,
      })
      toast.success(t('定制规格与备注已更新', 'Specifications saved'))
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存失败', 'Failed to save specs'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleAddArtifact = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
    if (!artTitle.trim() || !artUrl.trim()) {
      toast.error(t('请填写交付物标题和有效链接', 'Title and media URL are required'))
      return
    }
    setSubmitting(true)
    try {
      await adminApi.addCustomArtifact(detail.order.id, {
        expected_version: detail.order.version,
        stage_no: detail.order.current_stage,
        kind: artKind,
        title: artTitle.trim(),
        media_urls: [artUrl.trim()],
        notes: artNotes.trim() || undefined,
      })
      toast.success(t('已新增交付物记录', 'Deliverable added'))
      setArtTitle('')
      setArtUrl('')
      setArtNotes('')
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('新增失败', 'Failed to add deliverable'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleProxyApprove = async (artifactId: string) => {
    if (!detail) return
    setSubmitting(true)
    try {
      await adminApi.reviewCustomArtifact(detail.order.id, artifactId, {
        decision: 'approved',
        review_note: '客服代客确认（客户已在沟通过程中同意定稿）',
      })
      toast.success(t('已代客确认交付物并留痕', 'Deliverable approved on behalf of customer'))
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('确认失败', 'Approval failed'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleReviseQuote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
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
    setSubmitting(true)
    try {
      await adminApi.reviseCustomQuote(detail.order.id, {
        expected_version: detail.order.version,
        new_product_total_cents: prodCents,
        new_shipping_fee_cents: shipCents,
        revision_reason: quoteReason.trim(),
        customer_acknowledged: quoteAgreed,
        crm_message_ref: crmRef.trim() || undefined,
      })
      toast.success(t('报价已修订并顺延至补款池', 'Quote revised'))
      setQuoteReason('')
      setCrmRef('')
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('改价失败', 'Failed to revise quote'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleShip = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail) return
    if (!carrier.trim() || !trackingNo.trim()) {
      toast.error(t('请填写承运商和物流单号', 'Carrier and tracking number are required'))
      return
    }
    setSubmitting(true)
    try {
      await adminApi.shipCustomOrder(detail.order.id, {
        expected_version: detail.order.version,
        shipping_carrier: carrier.trim(),
        tracking_number: trackingNo.trim(),
        shipping_note: shippingNote.trim() || undefined,
      })
      toast.success(t('定制单已标记发货', 'Order marked as shipped'))
      setTrackingNo('')
      setShippingNote('')
      await loadDetail()
      onMutated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('发货失败', 'Shipment failed'))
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
            <SheetTitle className="tabular-nums">
              {detail?.order.order_no || t('定制履约详情', 'Custom Fulfillment')}
            </SheetTitle>
            {detail && (
              <Badge variant="default">
                {t(`阶段 0${detail.order.current_stage}`, `Stage 0${detail.order.current_stage}`)}
              </Badge>
            )}
          </div>
          <SheetDescription>
            {detail
              ? `${detail.order.title} · ${detail.order.customer_email}`
              : t('加载定制履约详情中...', 'Loading custom order details...')}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1 px-6 py-4">
          {loading && !detail ? (
            <div className="space-y-4">
              <Skeleton className="h-24 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : error ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Error')}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : detail ? (
            <div className="space-y-5">
              {/* Top Payment Pool Summary */}
              <div className="rounded-xl border border-border bg-[#fafafa] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5 flex-1">
                  <div className="text-xs text-muted-foreground">
                    {t('总收款进度池（所有阶段共享）', 'Unified Payment Pool')}
                  </div>
                  <PaymentPoolBar
                    paidCents={detail.progress.total_paid_cents}
                    totalCents={detail.progress.grand_total_cents}
                    currencyCode={detail.order.currency_code}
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

              <Tabs defaultValue="stages">
                <TabsList className="w-full grid grid-cols-4">
                  <TabsTrigger value="stages">{t('四阶段推进', 'Stages')}</TabsTrigger>
                  <TabsTrigger value="specs">{t('规格备注', 'Specs')}</TabsTrigger>
                  <TabsTrigger value="artifacts">
                    {t('交付物', 'Artifacts')} ({detail.artifacts.length})
                  </TabsTrigger>
                  <TabsTrigger value="quote">{t('改价与支付', 'Quote & Pay')}</TabsTrigger>
                </TabsList>

                {/* Tab 1: Stage Progression & Watermark */}
                <TabsContent value="stages" className="space-y-4">
                  <div className="space-y-2">
                    {detail.progress.stages.map(st => (
                      <div
                        key={st.stage_no}
                        className="rounded-lg border border-border p-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="font-medium text-foreground">
                            0{st.stage_no} {st.label}
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {t('水位线', 'Threshold')}:{' '}
                            {formatMoney(st.unlock_threshold_cents, detail.order.currency_code)}
                            {st.shortfall_cents > 0 &&
                              ` · ${t('仍缺', 'Shortfall')} ${formatMoney(st.shortfall_cents, detail.order.currency_code)}`}
                          </div>
                          {st.blocking_reasons.length > 0 && !st.is_already_unlocked && (
                            <div className="text-[11px] text-amber-700">
                              {st.shortfall_message || st.blocking_reasons.join(', ')}
                            </div>
                          )}
                        </div>
                        {st.is_already_unlocked ? (
                          <StatusDotPill tone="emerald" label={t('已解锁', 'Unlocked')} />
                        ) : st.can_auto_unlock ? (
                          <StatusDotPill tone="blue" label={t('可推进', 'Ready')} />
                        ) : (
                          <StatusDotPill tone="amber" label={t('待达标', 'Blocked')} />
                        )}
                      </div>
                    ))}
                  </div>

                  {nextStageNo && detail.order.status === 'active' && (
                    <div className="rounded-xl border border-border p-4 space-y-3 bg-white">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-semibold">
                          {t(
                            `推进至下一阶段：0${nextStageNo} ${nextStageGate?.label || ''}`,
                            `Advance to Stage 0${nextStageNo}`
                          )}
                        </div>
                        {nextStageGate && nextStageGate.shortfall_cents > 0 && (
                          <Badge variant="warning" className="tabular-nums">
                            {t('水位缺口', 'Shortfall')}{' '}
                            {formatMoney(nextStageGate.shortfall_cents, detail.order.currency_code)}
                          </Badge>
                        )}
                      </div>

                      {nextStageGate && !nextStageGate.can_auto_unlock && canOverrideNext && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-2.5">
                          <label className="flex items-center gap-2 text-xs font-medium text-amber-900 cursor-pointer">
                            <Checkbox
                              checked={useOverride}
                              onCheckedChange={checked => setUseOverride(checked === true)}
                              data-testid="stage-override-checkbox"
                            />
                            <ShieldAlert className="h-3.5 w-3.5" />
                            <span>
                              {t('主管特批放行（需填写审计理由）', 'Supervisor Override (Audit Required)')}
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
                                placeholder={t('审批单号 / 飞书记录（选填）', 'Approval ref (optional)')}
                                value={approvalRef}
                                onChange={e => setApprovalRef(e.target.value)}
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
                          (Boolean(nextStageGate && !nextStageGate.can_auto_unlock) && !useOverride)
                        }
                        data-testid="advance-stage-submit"
                        className="w-full bg-[#18181b] hover:bg-zinc-800 text-white"
                      >
                        <span>
                          {submitting
                            ? t('处理中...', 'Processing...')
                            : t(`确认推进至阶段 0${nextStageNo}`, `Advance to Stage 0${nextStageNo}`)}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </div>
                  )}

                  {/* Stage 4 Shipment box */}
                  {detail.order.status === 'active' && detail.order.current_stage === 4 && (
                    <form
                      onSubmit={handleShip}
                      className="rounded-xl border border-border p-4 space-y-3 bg-[#fafafa]"
                    >
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        <Truck className="h-4 w-4" />
                        <span>{t('阶段 04 · 登记发货单号', 'Stage 04 · Ship Order')}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <Label>{t('承运商', 'Carrier')}</Label>
                          <Input value={carrier} onChange={e => setCarrier(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                          <Label>{t('物流单号', 'Tracking Number')}</Label>
                          <Input
                            value={trackingNo}
                            onChange={e => setTrackingNo(e.target.value)}
                            placeholder="DHL-99281726"
                          />
                        </div>
                      </div>
                      <Input
                        value={shippingNote}
                        onChange={e => setShippingNote(e.target.value)}
                        placeholder={t('发货备注（选填）', 'Shipping note (optional)')}
                      />
                      <Button type="submit" disabled={submitting} size="sm">
                        {t('确认发货', 'Mark Shipped')}
                      </Button>
                    </form>
                  )}
                </TabsContent>

                {/* Tab 2: Specs */}
                <TabsContent value="specs">
                  <form onSubmit={handleSaveSpecs} className="space-y-3.5">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>{t('材质', 'Metal Type')}</Label>
                        <Input
                          value={metalType}
                          onChange={e => setMetalType(e.target.value)}
                          placeholder="14K White Gold / S925"
                          data-testid="spec-metal-input"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('主石', 'Main Stone')}</Label>
                        <Input
                          value={mainStone}
                          onChange={e => setMainStone(e.target.value)}
                          placeholder="VVS Moissanite"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('尺寸 / 链长', 'Size / Dimension')}</Label>
                        <Input
                          value={sizeDim}
                          onChange={e => setSizeDim(e.target.value)}
                          placeholder="18 inch / Ring #9"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>{t('刻字内容', 'Engraving')}</Label>
                        <Input
                          value={engraving}
                          onChange={e => setEngraving(e.target.value)}
                          placeholder="365D4U"
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>{t('工艺与跟单备注', 'Craftsmanship & Staff Notes')}</Label>
                      <Textarea
                        value={craftNotes}
                        onChange={e => setCraftNotes(e.target.value)}
                        placeholder={t('记录客户确认的尺寸、配链、特殊工艺要求...', 'Notes...')}
                      />
                    </div>
                    <Button type="submit" disabled={submitting} data-testid="save-specs-submit">
                      {t('保存定制规格', 'Save Specifications')}
                    </Button>
                  </form>
                </TabsContent>

                {/* Tab 3: Artifacts */}
                <TabsContent value="artifacts" className="space-y-4">
                  <div className="space-y-2">
                    {detail.artifacts.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground text-center">
                        {t('暂无交付物记录', 'No artifacts uploaded yet')}
                      </div>
                    ) : (
                      detail.artifacts.map(art => {
                        const isApproved =
                          art.review_status === 'approved' || Boolean(art.customer_confirmed_at)
                        return (
                          <div
                            key={art.id}
                            className="rounded-lg border border-border p-3 flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-medium truncate">
                                S{art.stage} · {art.title}
                              </div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                {art.kind} · {formatDateTime(art.created_at, locale)}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {isApproved ? (
                                <StatusDotPill tone="emerald" label={t('已确认', 'Approved')} />
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={submitting}
                                  onClick={() => void handleProxyApprove(art.id)}
                                  data-testid={`approve-artifact-${art.id}`}
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>{t('代客确认', 'Proxy Approve')}</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>

                  <form
                    onSubmit={handleAddArtifact}
                    className="rounded-xl border border-border bg-[#fafafa] p-4 space-y-3"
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
                            <SelectItem value="concept_sketch">{t('平面草图', '2D Concept Sketch')}</SelectItem>
                            <SelectItem value="cad_3d_render">{t('3D 建模渲染', '3D CAD Render')}</SelectItem>
                            <SelectItem value="wax_model">{t('蜡模照片', 'Wax Model')}</SelectItem>
                            <SelectItem value="production_qc_photo">{t('成品实拍质检', 'Production QC Photo')}</SelectItem>
                            <SelectItem value="production_qc_video">{t('成品视频质检', 'Production QC Video')}</SelectItem>
                            <SelectItem value="packaging_photo">{t('包装发货图', 'Packaging Photo')}</SelectItem>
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
                    <Button type="submit" size="sm" disabled={submitting}>
                      {t('提交交付物', 'Upload Deliverable')}
                    </Button>
                  </form>
                </TabsContent>

                {/* Tab 4: Quote Revisions & Payments */}
                <TabsContent value="quote" className="space-y-4">
                  <form
                    onSubmit={handleReviseQuote}
                    className="rounded-xl border border-border p-4 space-y-3"
                  >
                    <div className="text-xs font-semibold">
                      {t('修订报价（差额自动顺延至待补款池）', 'Revise Quote (Carryover to Pool)')}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label>{t('新商品总价 (USD)', 'New Product Total (USD)')}</Label>
                        <Input
                          value={newProductMajor}
                          onChange={e => setNewProductMajor(e.target.value)}
                          className="tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('新运费 (USD)', 'New Shipping (USD)')}</Label>
                        <Input
                          value={newShippingMajor}
                          onChange={e => setNewShippingMajor(e.target.value)}
                          className="tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label>{t('改价原因', 'Revision Reason')}</Label>
                      <Input
                        value={quoteReason}
                        onChange={e => setQuoteReason(e.target.value)}
                        placeholder={t('如：客户升级 18K 金 + 加重克数', 'e.g. Upgraded to 18K gold')}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-xs cursor-pointer">
                        <Checkbox
                          checked={quoteAgreed}
                          onCheckedChange={c => setQuoteAgreed(c === true)}
                        />
                        <span>{t('客户已书面确认新报价', 'Customer acknowledged revision')}</span>
                      </label>
                      <Button type="submit" size="sm" disabled={submitting}>
                        {t('提交报价修订', 'Save Quote Revision')}
                      </Button>
                    </div>
                  </form>

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold">
                      {t('关联收款流水', 'Payment Tranches')} ({detail.payments.length})
                    </h4>
                    {detail.payments.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                        {t('暂无支付流水', 'No payments recorded yet')}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-border divide-y divide-border text-xs">
                        {detail.payments.map(p => (
                          <div key={p.id} className="flex items-center justify-between px-3 py-2.5">
                            <div>
                              <div className="font-medium tabular-nums">
                                {formatMoney(p.amount_cents, p.currency_code)} · {p.provider}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {formatDateTime(p.paid_at, locale)}
                              </div>
                            </div>
                            <Badge variant="success">{p.status}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          ) : null}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
