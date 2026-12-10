import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Drawer,
  Heading,
  Input,
  Label,
  Prompt,
  Select,
  StatusBadge,
  Tabs,
  Text,
  Textarea,
  clx,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  Check,
  CheckCircleSolid,
  Clock,
  CurrencyDollar,
  ExclamationCircleSolid,
  LockClosedSolid,
  Plus,
  ShieldCheck,
  SquareTwoStack,
} from '@medusajs/icons'
import {
  MAX_CUSTOM_ORDER_AMOUNT_CENTS,
  STAGE_LABELS,
  customOrdersApi,
  formatCentsToMajor,
  formatCurrencyCode,
  formatDateTime,
  formatMoney,
  formatSignedDeltaMoney,
  getArtifactKindLabel,
  getArtifactReviewChannelLabel,
  getArtifactReviewStatusMeta,
  getBlockingReasonLabel,
  getEffectiveTrancheRefundableCents,
  getOrderRefundableCents,
  getOrderStatusMeta,
  getOverrideTypeLabel,
  getProviderLabel,
  getStageLabel,
  getTrancheRefundSummary,
  mapApiErrorMessage,
  matchesOrderLookup,
  parseMajorToCents,
  resolveArtifactReviewStatus,
  resolveOrderShipmentGate,
  shouldApplyOrderDetailSnapshot,
  toSafeHttpUrl,
  type ArtifactKind,
  type ArtifactReviewDecision,
  type CustomOrderDetailResponse,
  type CustomOrderSpecsPatch,
  type FinanceShortcutAction,
  type FulfillmentStageNo,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'

interface OrderDetailDrawerProps {
  orderId: string | null
  context: WorkbenchContext
  onClose: () => void
  onOrderChanged?: () => void
  onOpenFinanceAction?: (action: FinanceShortcutAction, orderNo: string) => void
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

const ARTIFACT_KIND_OPTIONS: Array<{ value: ArtifactKind; label: string }> = [
  { value: 'concept_sketch', label: '平面概念草图' },
  { value: 'cad_3d_render', label: '3D 建模渲染图' },
  { value: 'wax_model', label: '蜡模实拍' },
  { value: 'production_qc_photo', label: '生产 / 成品实拍' },
  { value: 'production_qc_video', label: '成品 QC 视频' },
  { value: 'packaging_photo', label: '出货包装照' },
  { value: 'other', label: '规格单 / 其他交付物' },
]

export function OrderDetailDrawer({
  orderId,
  context,
  onClose,
  onOrderChanged,
  onOpenFinanceAction,
}: OrderDetailDrawerProps) {
  const [detail, setDetail] = useState<CustomOrderDetailResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [innerTab, setInnerTab] = useState('specs')
  const [copiedOrderId, setCopiedOrderId] = useState(false)
  const [copiedTrackingNo, setCopiedTrackingNo] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const trackingCopyTimerRef = useRef<number | null>(null)

  // Advance stage state
  const [useOverride, setUseOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')
  const [overrideApprovalRef, setOverrideApprovalRef] = useState('')
  const [advancingStage, setAdvancingStage] = useState(false)

  // Stage 4 shipment & completion state
  const [shipCarrier, setShipCarrier] = useState('')
  const [shipTrackingNumber, setShipTrackingNumber] = useState('')
  const [shipTrackingUrl, setShipTrackingUrl] = useState('')
  const [shipNote, setShipNote] = useState('')
  const [submittingShip, setSubmittingShip] = useState(false)
  const [completionNote, setCompletionNote] = useState('')
  const [submittingComplete, setSubmittingComplete] = useState(false)

  // Post-upload staff proxy review state (per artifact id)
  const [artifactReviewNotes, setArtifactReviewNotes] = useState<Record<string, string>>({})
  const [reviewingArtifactId, setReviewingArtifactId] = useState<string | null>(null)

  // Specs & SKU update state
  const [specMetal, setSpecMetal] = useState('')
  const [specMainStone, setSpecMainStone] = useState('')
  const [specSideStones, setSpecSideStones] = useState('')
  const [specSize, setSpecSize] = useState('')
  const [specEngraving, setSpecEngraving] = useState('')
  const [specCraftsmanship, setSpecCraftsmanship] = useState('')
  const [specNote, setSpecNote] = useState('')
  const [specBundleGroup, setSpecBundleGroup] = useState('')
  const [specReplacementSku, setSpecReplacementSku] = useState('')
  const [savingSpecs, setSavingSpecs] = useState(false)

  // Artifact upload state
  const [artStage, setArtStage] = useState<FulfillmentStageNo>(1)
  const [artKind, setArtKind] = useState<ArtifactKind>('concept_sketch')
  const [artTitle, setArtTitle] = useState('')
  const [artUrls, setArtUrls] = useState('')
  const [artNotes, setArtNotes] = useState('')
  const [artProxyConfirm, setArtProxyConfirm] = useState(false)
  const [artProxyDecision, setArtProxyDecision] = useState<'approved' | 'revision_requested'>('approved')
  const [artProxyCrmRef, setArtProxyCrmRef] = useState('')
  const [artProxyEvidence, setArtProxyEvidence] = useState('')
  const [submittingArtifact, setSubmittingArtifact] = useState(false)

  // Quote revision state
  const [revProductTotal, setRevProductTotal] = useState('')
  const [revShippingFee, setRevShippingFee] = useState('')
  const [revReason, setRevReason] = useState('')
  const [revCrmRef, setRevCrmRef] = useState('')
  const [revAgreed, setRevAgreed] = useState(true)
  const [submittingQuote, setSubmittingQuote] = useState(false)

  // Cancellation state
  const [cancelReason, setCancelReason] = useState('')
  const [cancelOverrideRefund, setCancelOverrideRefund] = useState(false)
  const [cancelApprovedRefund, setCancelApprovedRefund] = useState('')
  const [cancelDecisionNote, setCancelDecisionNote] = useState('')
  const [cancelApprovalRef, setCancelApprovalRef] = useState('')
  const [cancelPromptOpen, setCancelPromptOpen] = useState(false)
  const [submittingCancel, setSubmittingCancel] = useState(false)

  const reqSeqRef = useRef(0)
  const actionSeqRef = useRef(0)
  const currentOrderIdRef = useRef<string | null>(orderId)
  const detailVersionRef = useRef<{ id: string; version: number } | null>(null)

  const resetAllFormState = useCallback(() => {
    setInnerTab('specs')
    setUseOverride(false)
    setOverrideReason('')
    setOverrideApprovalRef('')
    setAdvancingStage(false)

    setShipCarrier('')
    setShipTrackingNumber('')
    setShipTrackingUrl('')
    setShipNote('')
    setSubmittingShip(false)
    setCompletionNote('')
    setSubmittingComplete(false)
    setArtifactReviewNotes({})
    setReviewingArtifactId(null)

    setSpecMetal('')
    setSpecMainStone('')
    setSpecSideStones('')
    setSpecSize('')
    setSpecEngraving('')
    setSpecCraftsmanship('')
    setSpecNote('')
    setSpecBundleGroup('')
    setSpecReplacementSku('')
    setSavingSpecs(false)

    setArtStage(1)
    setArtKind('concept_sketch')
    setArtTitle('')
    setArtUrls('')
    setArtNotes('')
    setArtProxyConfirm(false)
    setArtProxyDecision('approved')
    setArtProxyCrmRef('')
    setArtProxyEvidence('')
    setSubmittingArtifact(false)

    setRevProductTotal('')
    setRevShippingFee('')
    setRevReason('')
    setRevCrmRef('')
    setRevAgreed(true)
    setSubmittingQuote(false)

    setCancelReason('')
    setCancelOverrideRefund(false)
    setCancelApprovedRefund('')
    setCancelDecisionNote('')
    setCancelApprovalRef('')
    setCancelPromptOpen(false)
    setSubmittingCancel(false)
  }, [])

  const syncFormsFromDetail = useCallback((d: CustomOrderDetailResponse) => {
    const { order, progress, cancellation_preview } = d
    const specs = order.spec_json ?? {}
    setSpecMetal(specs.metal_type ?? '')
    setSpecMainStone(specs.main_stone ?? '')
    setSpecSideStones(specs.side_stones ?? '')
    setSpecSize(specs.ring_size_or_dimension ?? '')
    setSpecEngraving(specs.engraving_text ?? '')
    setSpecCraftsmanship(specs.craftsmanship_notes ?? '')
    setSpecNote(specs.note ?? '')
    setSpecBundleGroup(order.bundle_group_no ?? '')
    setSpecReplacementSku('')

    const defaultStage = (progress.current_unlocked_stage || 1) as FulfillmentStageNo
    setArtStage(defaultStage)
    if (defaultStage === 4) {
      setArtProxyConfirm(false)
    }
    setRevProductTotal(formatCentsToMajor(order.product_total_cents))
    setRevShippingFee(formatCentsToMajor(order.shipping_fee_cents))
    setCancelApprovedRefund(formatCentsToMajor(cancellation_preview.reference_refundable_cents))
    setUseOverride(false)
    setOverrideReason('')
    setOverrideApprovalRef('')
  }, [])

  const applyDetailIfFresh = useCallback(
    (
      nextDetail: CustomOrderDetailResponse,
      expectedSeq?: number
    ): boolean => {
      const activeLookup = currentOrderIdRef.current
      if (!activeLookup || !matchesOrderLookup(nextDetail.order, activeLookup)) {
        return false
      }
      if (expectedSeq !== undefined && expectedSeq !== reqSeqRef.current) {
        return false
      }
      if (!shouldApplyOrderDetailSnapshot(detailVersionRef.current, nextDetail.order)) {
        return false
      }
      if (expectedSeq === undefined) {
        // Mutation returned authoritative detail snapshot: invalidate any older in-flight GET.
        reqSeqRef.current += 1
        setLoading(false)
      }
      detailVersionRef.current = {
        id: nextDetail.order.id,
        version: nextDetail.order.version,
      }
      setDetail(nextDetail)
      syncFormsFromDetail(nextDetail)
      return true
    },
    [syncFormsFromDetail]
  )

  const loadDetail = useCallback(
    async (id: string) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await customOrdersApi.getOrderDetail(id)
        if (seq !== reqSeqRef.current || currentOrderIdRef.current !== id) return
        applyDetailIfFresh(res, seq)
      } catch (err) {
        if (seq !== reqSeqRef.current || currentOrderIdRef.current !== id) return
        const msg = err instanceof Error ? err.message : '加载定制单详情失败'
        setError(msg)
      } finally {
        if (seq === reqSeqRef.current && currentOrderIdRef.current === id) {
          setLoading(false)
        }
      }
    },
    [applyDetailIfFresh]
  )

  useEffect(() => {
    currentOrderIdRef.current = orderId
    reqSeqRef.current += 1
    actionSeqRef.current += 1
    detailVersionRef.current = null
    resetAllFormState()
    setCopiedOrderId(false)
    setCopiedTrackingNo(false)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    if (trackingCopyTimerRef.current !== null) {
      window.clearTimeout(trackingCopyTimerRef.current)
      trackingCopyTimerRef.current = null
    }
    setDetail(null)
    setError(null)
    if (orderId) {
      void loadDetail(orderId)
    } else {
      setLoading(false)
    }
    return () => {
      reqSeqRef.current += 1
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      if (trackingCopyTimerRef.current !== null) {
        window.clearTimeout(trackingCopyTimerRef.current)
        trackingCopyTimerRef.current = null
      }
    }
  }, [orderId, loadDetail, resetAllFormState])

  const handleCopyOrderId = async (idToCopy: string) => {
    const ok = await copyTextToClipboard(idToCopy)
    if (ok) {
      setCopiedOrderId(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedOrderId(false)
        copyTimerRef.current = null
      }, 1600)
      toast.success(`已复制内部主键 ${idToCopy}`)
    } else {
      toast.error('复制失败，请手动选中主键复制')
    }
  }

  const handleCopyTrackingNumber = async (trackingNo: string) => {
    const ok = await copyTextToClipboard(trackingNo)
    if (ok) {
      setCopiedTrackingNo(true)
      if (trackingCopyTimerRef.current !== null) {
        window.clearTimeout(trackingCopyTimerRef.current)
      }
      trackingCopyTimerRef.current = window.setTimeout(() => {
        setCopiedTrackingNo(false)
        trackingCopyTimerRef.current = null
      }, 1600)
      toast.success(`已复制运单号 ${trackingNo}`)
    } else {
      toast.error('复制失败，请手动选中运单号复制')
    }
  }

  const refreshAfterMutation = async (id: string) => {
    onOrderChanged?.()
    if (currentOrderIdRef.current === id) {
      await loadDetail(id)
    }
  }

  const order = detail?.order ?? null
  const progress = detail?.progress ?? null
  const isMutable = order ? order.status === 'draft' || order.status === 'active' : false
  const orderRefundableCents = detail ? getOrderRefundableCents(detail) : 0
  const canUseFinanceShortcuts = Boolean(
    onOpenFinanceAction && (context.actor.can_finance || context.actor.can_admin)
  )
  const canQuickRecordPayment = Boolean(canUseFinanceShortcuts && order && isMutable)
  const canQuickRefund = Boolean(
    canUseFinanceShortcuts &&
      order &&
      detail &&
      order.status !== 'draft' &&
      orderRefundableCents > 0 &&
      detail.payments.some(
        p =>
          p.status === 'captured' &&
          getEffectiveTrancheRefundableCents(p, orderRefundableCents) > 0
      )
  )
  const nextStage =
    progress && progress.next_stage_no
      ? progress.stages.find(s => s.stage_no === progress.next_stage_no) ?? null
      : null
  const shipmentGate = detail
    ? resolveOrderShipmentGate(detail)
    : {
        isReadyToShipStage: false,
        canShip: false,
        blockedReason: null,
        isBlockedByFinalPayment: false,
      }
  const isReadyToShipStage = shipmentGate.isReadyToShipStage
  const canShipOrder = shipmentGate.canShip
  const shipBlockedReason = shipmentGate.blockedReason
  const isShipBlockedByFinalPayment = shipmentGate.isBlockedByFinalPayment
  const canCompleteOrder = Boolean(order && order.status === 'shipped')
  const orderCurrencyLabel = formatCurrencyCode(order?.currency_code)
  const policyAllowsSupervisorOverrideForNextStage = Boolean(
    nextStage &&
      nextStage.stage_no !== 4 &&
      (!Array.isArray(progress?.policy?.allow_stage_override_for_stages) ||
        progress.policy.allow_stage_override_for_stages.includes(nextStage.stage_no))
  )

  const handleAdvanceStage = async () => {
    if (!detail || !order || !nextStage || !orderId || detail.order.id !== orderId) return
    const needsOverride = !nextStage.is_threshold_met
    if (needsOverride && nextStage.stage_no !== 4 && !policyAllowsSupervisorOverrideForNextStage) {
      toast.error('当前订单的门槛策略不允许对该阶段执行主管特批')
      return
    }
    if (needsOverride && !useOverride) {
      toast.error('当前累计实付未达标，请补足款项或勾选对应特批选项')
      return
    }
    if (needsOverride && !overrideReason.trim()) {
      toast.error('特批放行必须填写明确的特批理由')
      return
    }
    if (needsOverride && nextStage.stage_no === 4 && !overrideApprovalRef.trim()) {
      toast.error('第 4 阶超级管理员尾款特批必须填写审批单号')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setAdvancingStage(true)
    try {
      await customOrdersApi.advanceStage(targetOrderId, {
        expected_version: order.version,
        target_stage_no: nextStage.stage_no,
        ...(needsOverride && useOverride
          ? {
              override_reason: overrideReason.trim(),
              ...(nextStage.stage_no === 4 && overrideApprovalRef.trim()
                ? { approval_ref: overrideApprovalRef.trim() }
                : {}),
            }
          : {}),
      })
      toast.success(`已成功推进至第 ${nextStage.stage_no} 阶（${getStageLabel(nextStage.stage_no)}）`)
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '推进阶段失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setAdvancingStage(false)
      }
    }
  }

  const handleRenewStage4Override = async () => {
    if (!detail || !order || !orderId || !matchesOrderLookup(detail.order, orderId)) return
    if (!context.actor.can_override_stage_4) {
      toast.error('仅超级管理员可续签第 4 阶发货特批')
      return
    }
    if (!overrideApprovalRef.trim()) {
      toast.error('第 4 阶超级管理员尾款特批续签必须填写审批单号')
      return
    }
    if (!overrideReason.trim()) {
      toast.error('第 4 阶超级管理员尾款特批续签必须填写明确的特批理由')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setAdvancingStage(true)
    try {
      await customOrdersApi.advanceStage(targetOrderId, {
        expected_version: order.version,
        target_stage_no: 4,
        approval_ref: overrideApprovalRef.trim(),
        override_reason: overrideReason.trim(),
      })
      toast.success('已成功续签第 4 阶超管发货特批，正在刷新最新发货门禁状态')
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '续签第 4 阶超管发货特批失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setAdvancingStage(false)
      }
    }
  }

  const handleShipOrder = async (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId || submittingShip) return
    if (!canShipOrder) {
      toast.error(
        mapApiErrorMessage(shipBlockedReason ?? 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP')
      )
      return
    }
    const carrier = shipCarrier.trim()
    const trackingNo = shipTrackingNumber.trim()
    const rawTrackingUrl = shipTrackingUrl.trim()
    const note = shipNote.trim()

    if (!carrier || carrier.length > 80) {
      toast.error('请填写承运商名称（1–80 字）')
      return
    }
    if (!trackingNo || trackingNo.length > 120) {
      toast.error('请填写运单号（1–120 字）')
      return
    }
    let safeTrackingUrl: string | undefined
    if (rawTrackingUrl) {
      if (rawTrackingUrl.length > 500) {
        toast.error('物流追踪链接最多 500 字符')
        return
      }
      const validated = toSafeHttpUrl(rawTrackingUrl)
      if (!validated) {
        toast.error('物流追踪链接必须为有效的 http:// 或 https:// 绝对地址且不含内嵌凭据')
        return
      }
      safeTrackingUrl = validated
    }
    if (note.length > 1000) {
      toast.error('发货备注最多 1000 字符')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSubmittingShip(true)
    try {
      const res = await customOrdersApi.shipCustomOrder(targetOrderId, {
        expected_version: order.version,
        shipping_carrier: carrier,
        tracking_number: trackingNo,
        ...(safeTrackingUrl ? { tracking_url: safeTrackingUrl } : {}),
        ...(note ? { shipping_note: note } : {}),
      })
      if (
        res?.order &&
        currentOrderIdRef.current &&
        matchesOrderLookup(res.order, currentOrderIdRef.current)
      ) {
        reqSeqRef.current += 1
        detailVersionRef.current = { id: res.order.id, version: res.order.version }
      }
      toast.success(`定制单 ${order.order_no} 已登记发货（${carrier} · ${trackingNo}）`)
      if (currentOrderIdRef.current === targetOrderId) {
        setShipCarrier('')
        setShipTrackingNumber('')
        setShipTrackingUrl('')
        setShipNote('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '登记发货失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingShip(false)
      }
    }
  }

  const handleCompleteOrder = async (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId || submittingComplete) return
    const note = completionNote.trim()
    if (note.length > 1000) {
      toast.error('完结备注最多 1000 字符')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSubmittingComplete(true)
    try {
      const res = await customOrdersApi.completeCustomOrder(targetOrderId, {
        expected_version: order.version,
        ...(note ? { completion_note: note } : {}),
      })
      if (
        res?.order &&
        currentOrderIdRef.current &&
        matchesOrderLookup(res.order, currentOrderIdRef.current)
      ) {
        reqSeqRef.current += 1
        detailVersionRef.current = { id: res.order.id, version: res.order.version }
      }
      toast.success(`定制单 ${order.order_no} 已确认签收并完结`)
      if (currentOrderIdRef.current === targetOrderId) {
        setCompletionNote('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '确认签收完结失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingComplete(false)
      }
    }
  }

  const handleReviewArtifact = async (
    artifactId: string,
    decision: ArtifactReviewDecision
  ) => {
    if (!detail || !order || !orderId || detail.order.id !== orderId || reviewingArtifactId) return
    const note = (artifactReviewNotes[artifactId] ?? '').trim()
    if (!note) {
      toast.error(
        decision === 'approved'
          ? '员工代客户确认必须填写沟通确认凭据说明'
          : '标记需修改必须填写具体修改意见'
      )
      return
    }
    if (note.length > 1000) {
      toast.error('审阅说明最多 1000 字符')
      return
    }

    const targetOrderId = order.id
    const prevUnlockedStage = progress?.current_unlocked_stage ?? 0
    setReviewingArtifactId(artifactId)
    try {
      const updated = await customOrdersApi.reviewCustomOrderArtifact(targetOrderId, artifactId, {
        decision,
        review_note: note,
      })
      if (applyDetailIfFresh(updated)) {
        setArtifactReviewNotes(prev => {
          const next = { ...prev }
          delete next[artifactId]
          return next
        })
      }
      onOrderChanged?.()
      if (decision === 'approved' && updated.progress.current_unlocked_stage > prevUnlockedStage) {
        toast.success(
          `已代客户确认通过，订单已自动放行至第 ${updated.progress.current_unlocked_stage} 阶（${getStageLabel(updated.progress.current_unlocked_stage)}）`
        )
      } else {
        toast.success(
          decision === 'approved' ? '已记录代客户确认通过' : '已标记该交付物需修改'
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交交付物审阅失败')
    } finally {
      setReviewingArtifactId(prev => (prev === artifactId ? null : prev))
    }
  }

  const handleSaveSpecs = async (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId) return
    const existingSpecs = order.spec_json ?? {}
    const specs: CustomOrderSpecsPatch = {}
    const assignSpecField = (
      key:
        | 'metal_type'
        | 'main_stone'
        | 'side_stones'
        | 'ring_size_or_dimension'
        | 'engraving_text'
        | 'craftsmanship_notes',
      val: string
    ) => {
      const trimmed = val.trim()
      if (trimmed) {
        specs[key] = trimmed
      } else if (existingSpecs[key]) {
        specs[key] = null
      }
    }
    assignSpecField('metal_type', specMetal)
    assignSpecField('main_stone', specMainStone)
    assignSpecField('side_stones', specSideStones)
    assignSpecField('ring_size_or_dimension', specSize)
    assignSpecField('engraving_text', specEngraving)
    assignSpecField('craftsmanship_notes', specCraftsmanship)

    const trimmedNote = specNote.trim()
    const notePayload: { note?: string | null } = trimmedNote
      ? { note: trimmedNote }
      : existingSpecs.note
        ? { note: null }
        : {}

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSavingSpecs(true)
    try {
      await customOrdersApi.updateOrderSpec(targetOrderId, {
        expected_version: order.version,
        bundle_group_no: specBundleGroup.trim() ? specBundleGroup.trim() : null,
        ...(specReplacementSku.trim() ? { sku: specReplacementSku.trim() } : {}),
        specs,
        ...notePayload,
      })
      toast.success('跟单规格与换款信息已保存')
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存规格失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSavingSpecs(false)
      }
    }
  }

  const handleAddArtifact = async (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId) return
    const title = artTitle.trim()
    if (!title) {
      toast.error('请填写交付物标题')
      return
    }
    const rawLines = artUrls
      .split(/\r?\n/)
      .map(u => u.trim())
      .filter(Boolean)
    if (rawLines.length === 0) {
      toast.error('请至少填写 1 条有效的 http:// 或 https:// 媒体链接')
      return
    }
    const safeUrls: string[] = []
    for (const line of rawLines) {
      const safe = toSafeHttpUrl(line)
      if (!safe) {
        toast.error(`媒体链接格式或协议无效（仅允许 http:// 或 https://）：${line.slice(0, 60)}`)
        return
      }
      safeUrls.push(safe)
    }
    const canProxyReview = artStage !== 4
    if (
      canProxyReview &&
      artProxyConfirm &&
      !artProxyEvidence.trim() &&
      !artProxyCrmRef.trim()
    ) {
      toast.error('客服代客户确认必须填写沟通渠道编号或凭据摘要')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSubmittingArtifact(true)
    try {
      await customOrdersApi.addArtifact(targetOrderId, {
        expected_version: order.version,
        stage_no: artStage,
        kind: artKind,
        title,
        media_urls: safeUrls,
        ...(artNotes.trim() ? { notes: artNotes.trim() } : {}),
        ...(canProxyReview && artProxyConfirm
          ? {
              review: {
                decision: artProxyDecision,
                ...(artProxyEvidence.trim() ? { evidence_note: artProxyEvidence.trim() } : {}),
                ...(artProxyCrmRef.trim() ? { crm_message_ref: artProxyCrmRef.trim() } : {}),
              },
            }
          : {}),
      })
      toast.success('交付物已上传并记录留痕')
      if (currentOrderIdRef.current === targetOrderId) {
        setArtTitle('')
        setArtUrls('')
        setArtNotes('')
        setArtProxyConfirm(false)
        setArtProxyCrmRef('')
        setArtProxyEvidence('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传交付物失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingArtifact(false)
      }
    }
  }

  const handleReviseQuote = async (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId) return
    const newProductCents = parseMajorToCents(revProductTotal)
    if (newProductCents === null) {
      toast.error('新商品总价必须为正数且最多两位小数（不支持逗号作为小数点）')
      return
    }
    const newShippingCents = parseMajorToCents(revShippingFee, { allowZero: true })
    if (newShippingCents === null) {
      toast.error('新运费必须为非负数且最多两位小数（不支持逗号作为小数点）')
      return
    }
    if (newProductCents + newShippingCents > MAX_CUSTOM_ORDER_AMOUNT_CENTS) {
      toast.error(
        `新商品总价与运费之和不能超过单笔订单上限 ${formatMoney(MAX_CUSTOM_ORDER_AMOUNT_CENTS, order.currency_code)}`
      )
      return
    }
    if (!revReason.trim()) {
      toast.error('请填写改价原因')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSubmittingQuote(true)
    try {
      await customOrdersApi.reviseQuote(targetOrderId, {
        expected_version: order.version,
        new_product_total_cents: newProductCents,
        new_shipping_fee_cents: newShippingCents,
        revision_reason: revReason.trim(),
        customer_acknowledged: revAgreed,
        ...(revCrmRef.trim() ? { crm_message_ref: revCrmRef.trim() } : {}),
      })
      toast.success('报价修订已生效，阶段水位线已按服务端策略重算')
      if (currentOrderIdRef.current === targetOrderId) {
        setRevReason('')
        setRevCrmRef('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '改价修订失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingQuote(false)
      }
    }
  }

  const validateAndOpenCancelPrompt = (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !order || !orderId || detail.order.id !== orderId) return
    if (!cancelReason.trim()) {
      toast.error('请填写取消原因')
      return
    }
    if (isReadyToShipStage && !(context.actor.can_finance || context.actor.can_admin)) {
      toast.error('订单已进入第 4 阶待发货，须由财务或管理员执行取消')
      return
    }
    if (context.actor.can_finance && cancelOverrideRefund) {
      const parsed = parseMajorToCents(cancelApprovedRefund, {
        allowZero: true,
        maxCents: detail.progress.total_paid_cents,
      })
      if (parsed === null || parsed > detail.progress.total_paid_cents) {
        toast.error(
          `核准退款额必须在 ${formatMoney(0, order.currency_code)} 至累计实付 ${formatMoney(detail.progress.total_paid_cents, order.currency_code)} 之间`
        )
        return
      }
      if (!cancelDecisionNote.trim()) {
        toast.error('财务覆盖核准退款额时必须填写核准说明')
        return
      }
    }
    setCancelPromptOpen(true)
  }

  const handleConfirmCancelOrder = async () => {
    if (!detail || !order || !orderId || detail.order.id !== orderId) return
    const parsedOverride =
      context.actor.can_finance && cancelOverrideRefund
        ? parseMajorToCents(cancelApprovedRefund, {
            allowZero: true,
            maxCents: detail.progress.total_paid_cents,
          })
        : null
    if (context.actor.can_finance && cancelOverrideRefund && parsedOverride === null) {
      toast.error('财务核准退款额格式无效或超出累计实付上限')
      return
    }

    const targetOrderId = order.id
    const actionSeq = actionSeqRef.current
    setSubmittingCancel(true)
    try {
      await customOrdersApi.cancelOrder(targetOrderId, {
        expected_version: order.version,
        cancellation_reason: cancelReason.trim(),
        ...(parsedOverride !== null
          ? {
              approved_refund_cents: parsedOverride,
              refund_decision_note: cancelDecisionNote.trim(),
            }
          : {}),
        ...(cancelApprovalRef.trim() ? { approval_ref: cancelApprovalRef.trim() } : {}),
      })
      toast.success(`定制单 ${order.order_no} 已取消`)
      if (currentOrderIdRef.current === targetOrderId) {
        setCancelPromptOpen(false)
        setCancelReason('')
        setCancelDecisionNote('')
        setCancelApprovalRef('')
        setCancelOverrideRefund(false)
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消定制单失败')
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingCancel(false)
      }
    }
  }

  return (
    <>
      <Drawer open={Boolean(orderId)} onOpenChange={open => { if (!open) onClose() }}>
        <Drawer.Content className="max-w-4xl w-full">
          <Drawer.Header className="border-b border-ui-border-base">
            <div className="flex flex-1 flex-wrap items-center justify-between gap-2 pr-6">
              <div>
                <Drawer.Title className="flex flex-wrap items-center gap-2 text-base font-semibold">
                  <span>定制单履约详情</span>
                  {order && (
                    <span className="font-mono text-sm font-medium text-ui-fg-base">
                      {order.order_no}
                    </span>
                  )}
                  {order && (
                    <button
                      type="button"
                      title="点击复制内部主键"
                      onClick={() => void handleCopyOrderId(order.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-ui-border-base bg-ui-bg-subtle px-2 py-0.5 font-mono text-[11px] font-normal text-ui-fg-subtle transition-colors hover:border-ui-border-strong hover:text-ui-fg-base"
                    >
                      <span>ID: {order.id}</span>
                      {copiedOrderId ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <SquareTwoStack className="h-3 w-3" />
                      )}
                    </button>
                  )}
                </Drawer.Title>
                {order && (
                  <Drawer.Description className="mt-0.5 text-xs text-ui-fg-subtle">
                    客户：{order.customer_email} · 版本 v{order.version} · 创建于{' '}
                    {formatDateTime(order.created_at)}
                  </Drawer.Description>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {canQuickRecordPayment && order && onOpenFinanceAction && (
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    onClick={() => onOpenFinanceAction('record_payment', order.order_no)}
                  >
                    <Plus />
                    去财务录款
                  </Button>
                )}
                {canQuickRefund && order && onOpenFinanceAction && (
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    onClick={() => onOpenFinanceAction('order_refund', order.order_no)}
                  >
                    <CurrencyDollar />
                    发起退款
                  </Button>
                )}
                {orderId && (
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    disabled={loading}
                    onClick={() => void loadDetail(orderId)}
                  >
                    <ArrowPath />
                    刷新
                  </Button>
                )}
              </div>
            </div>
          </Drawer.Header>

          <Drawer.Body className="overflow-y-auto p-6">
            {loading && !detail ? (
              <div className="py-16 text-center text-sm text-ui-fg-subtle">
                正在加载定制单全生命周期数据…
              </div>
            ) : error ? (
              <div className="space-y-3 py-8">
                <Alert variant="error">{error}</Alert>
                {orderId && (
                  <Button type="button" variant="secondary" onClick={() => void loadDetail(orderId)}>
                    重新加载
                  </Button>
                )}
              </div>
            ) : !detail || !order || !progress ? null : (
              <div className="flex flex-col gap-6">
                {/* 1. Top Overview Card */}
                <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Heading level="h3" className="text-base font-semibold text-ui-fg-base">
                        {order.title}
                      </Heading>
                      <StatusBadge color={getOrderStatusMeta(order).color}>
                        {getOrderStatusMeta(order).label}
                      </StatusBadge>
                      {order.medusa_order_id && (
                        <Badge color="blue" size="2xsmall">
                          原生订单：{order.medusa_order_id}
                        </Badge>
                      )}
                      {order.bundle_group_no && (
                        <Badge color="purple" size="2xsmall">
                          合包：{order.bundle_group_no}
                        </Badge>
                      )}
                    </div>

                    <Badge
                      color={order.requires_shipping && !order.is_billable_digital_good ? 'green' : 'red'}
                      size="2xsmall"
                    >
                      <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                      实体 SKU：{order.sku}
                    </Badge>
                  </div>

                  {/* 4 Financial KPIs */}
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        订单总额（含运费）
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(progress.grand_total_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 tabular-nums text-ui-fg-muted">
                        商品 {formatMoney(order.product_total_cents, order.currency_code)} + 运费{' '}
                        {formatMoney(order.shipping_fee_cents, order.currency_code)}
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        累计净实付
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-emerald-700">
                        {formatMoney(progress.total_paid_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 tabular-nums text-ui-fg-muted">
                        收款进度 {progress.paid_percentage.toFixed(2)}%
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        剩余待付余额
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(progress.remaining_balance_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 text-ui-fg-muted">
                        {progress.overpaid_cents > 0 ? (
                          <span className="font-medium text-amber-700">
                            超付 {formatMoney(progress.overpaid_cents, order.currency_code)}（待财务复核）
                          </span>
                        ) : progress.is_fully_paid ? (
                          <span className="text-emerald-700">已 100% 结清</span>
                        ) : (
                          `策略：${order.threshold_policy_code}`
                        )}
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        累计已退金额
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(order.refunded_total_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 text-ui-fg-muted">
                        历史实收 {formatMoney(order.paid_total_cents, order.currency_code)}
                      </Text>
                    </div>
                  </div>
                </div>

                {/* 2. 4-Stage Visual Progress & Stage Advance Gate */}
                <div className="rounded-lg border border-ui-border-base bg-ui-bg-base p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                      四阶段履约放行进度与水位线门控
                    </Heading>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      当前已解锁：
                      {progress.current_unlocked_stage > 0
                        ? getStageLabel(progress.current_unlocked_stage, true)
                        : '尚未启动（等待首付达标或主管放行）'}
                    </Text>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {progress.stages.map(stage => {
                      const isNext = progress.next_stage_no === stage.stage_no
                      return (
                        <div
                          key={stage.stage_no}
                          className={clx(
                            'rounded-md border p-3 transition-colors',
                            stage.is_already_unlocked
                              ? 'border-emerald-300 bg-emerald-50/50'
                              : isNext
                                ? 'border-ui-border-strong bg-ui-bg-subtle'
                                : 'border-ui-border-base bg-ui-bg-base'
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-ui-fg-base">
                              {stage.stage_no}. {STAGE_LABELS[stage.stage_no].short}
                            </span>
                            {stage.is_already_unlocked ? (
                              <CheckCircleSolid className="h-4 w-4 text-emerald-600" />
                            ) : stage.stage_no === 4 && !stage.is_threshold_met ? (
                              <LockClosedSolid className="h-3.5 w-3.5 text-amber-600" />
                            ) : (
                              <Clock className="h-3.5 w-3.5 text-ui-fg-muted" />
                            )}
                          </div>

                          <div className="mt-2 text-xs text-ui-fg-subtle">
                            水位线：
                            <span className="font-semibold tabular-nums text-ui-fg-base">
                              {formatMoney(stage.unlock_threshold_cents, order.currency_code)}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {stage.is_already_unlocked ? (
                              <Badge color="green" size="2xsmall">
                                已放行
                              </Badge>
                            ) : stage.is_threshold_met ? (
                              <Badge color="blue" size="2xsmall">
                                资金已达标
                              </Badge>
                            ) : (
                              <Badge color="orange" size="2xsmall">
                                差 {formatMoney(stage.shortfall_cents, order.currency_code)}
                              </Badge>
                            )}

                            {stage.has_supervisor_override && (
                              <Badge color="purple" size="2xsmall">
                                含特批
                              </Badge>
                            )}
                          </div>

                          {stage.is_underfunded_after_repricing && (
                            <Text size="xsmall" className="mt-1.5 text-amber-700">
                              加价后差额顺延下阶补齐，当前阶段不回退。
                            </Text>
                          )}

                          {stage.stage_no > 1 && !stage.is_already_unlocked && (
                            <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                              前置交付物：
                              {stage.previous_stage_artifact_approved ? (
                                <span className="text-emerald-700">已确认</span>
                              ) : (
                                <span className="text-amber-700">待确认</span>
                              )}
                            </Text>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {/* Advance Next Stage Action Panel */}
                  {order.status === 'active' && nextStage && (
                    <div className="mt-4 rounded-md border border-ui-border-base bg-ui-bg-subtle p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <Text size="small" weight="plus" className="text-ui-fg-base">
                            下一推进目标：{STAGE_LABELS[nextStage.stage_no].full}
                          </Text>
                          {nextStage.blocking_reasons.length > 0 ? (
                            <div className="mt-1 flex flex-wrap gap-2 text-xs text-amber-800">
                              {nextStage.blocking_reasons.map(reason => (
                                <span key={reason} className="inline-flex items-center gap-1">
                                  <ExclamationCircleSolid className="h-3.5 w-3.5 text-amber-600" />
                                  {getBlockingReasonLabel(reason)}
                                  {reason === 'INSUFFICIENT_PAYMENT'
                                    ? `（差 ${formatMoney(nextStage.shortfall_cents, order.currency_code)}）`
                                    : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <Text size="xsmall" className="mt-0.5 text-emerald-700">
                              前置交付物与资金水位线均已达标，可直接推进。
                            </Text>
                          )}
                        </div>

                        {nextStage.is_threshold_met && nextStage.previous_stage_artifact_approved && (
                          <Button
                            type="button"
                            variant="primary"
                            size="small"
                            isLoading={advancingStage}
                            onClick={() => void handleAdvanceStage()}
                          >
                            推进至第 {nextStage.stage_no} 阶（{STAGE_LABELS[nextStage.stage_no].short}）
                          </Button>
                        )}
                      </div>

                      {/* Override section when payment shortfall exists */}
                      {!nextStage.is_threshold_met && (
                        <div className="mt-3 border-t border-ui-border-base pt-3">
                          {nextStage.stage_no === 4 ? (
                            context.actor.can_override_stage_4 ? (
                              <div className="space-y-3">
                                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-base">
                                  <Checkbox
                                    checked={useOverride}
                                    onCheckedChange={c => setUseOverride(c === true)}
                                  />
                                  超级管理员尾款特批放行发货（仍须第 3 阶成品 QC 交付物已确认）
                                </label>
                                {useOverride && (
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        超管审批单号 *
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder="如 APPR-2026-8801"
                                        value={overrideApprovalRef}
                                        onChange={e => setOverrideApprovalRef(e.target.value)}
                                      />
                                    </div>
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        特批理由 *
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder="填写尾款未清仍放行发货的审批理由"
                                        value={overrideReason}
                                        onChange={e => setOverrideReason(e.target.value)}
                                      />
                                    </div>
                                    <div className="sm:col-span-2 flex justify-end">
                                      <Button
                                        type="button"
                                        variant="primary"
                                        size="small"
                                        disabled={!nextStage.previous_stage_artifact_approved}
                                        isLoading={advancingStage}
                                        onClick={() => void handleAdvanceStage()}
                                      >
                                        提交超管尾款特批并推进至第 4 阶
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">
                                <LockClosedSolid className="h-4 w-4 shrink-0 text-amber-600" />
                                <span>
                                  发货前须 100% 结清含运费全款（还差{' '}
                                  <strong className="tabular-nums">
                                    {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                  </strong>
                                  ）。第 4 阶已锁定常规主管特批，仅超级管理员可凭审批单号特批。
                                </span>
                              </div>
                            )
                          ) : context.actor.can_override_stage_1_to_3 &&
                            policyAllowsSupervisorOverrideForNextStage ? (
                            <div className="space-y-3">
                              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-base">
                                <Checkbox
                                  checked={useOverride}
                                  onCheckedChange={c => setUseOverride(c === true)}
                                />
                                主管特批放行至第 {nextStage.stage_no} 阶（差额{' '}
                                <span className="tabular-nums">
                                  {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                </span>
                                ，将生成不可篡改审计记录）
                              </label>
                              {useOverride && (
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                                  <div className="flex-1">
                                    <Label size="small" weight="plus" className="mb-1 block">
                                      主管特批理由 *
                                    </Label>
                                    <Input
                                      size="small"
                                      placeholder="例：VIP 老客承诺本周补齐尾款，先启动工厂打版"
                                      value={overrideReason}
                                      onChange={e => setOverrideReason(e.target.value)}
                                    />
                                  </div>
                                  <Button
                                    type="button"
                                    variant="primary"
                                    size="small"
                                    disabled={
                                      nextStage.stage_no > 1 &&
                                      !nextStage.previous_stage_artifact_approved
                                    }
                                    isLoading={advancingStage}
                                    onClick={() => void handleAdvanceStage()}
                                  >
                                    主管特批并推进
                                  </Button>
                                </div>
                              )}
                            </div>
                          ) : context.actor.can_override_stage_1_to_3 ? (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              该订单所绑定的门槛策略不支持对第 {nextStage.stage_no} 阶执行主管特批，请引导客户补齐差额{' '}
                              <span className="tabular-nums font-medium">
                                {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                              </span>{' '}
                              后推进。
                            </Text>
                          ) : (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              当前账号无主管特批权限，请引导客户补齐差额{' '}
                              <span className="tabular-nums font-medium">
                                {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                              </span>{' '}
                              后推进，或联系主管特批放行。
                            </Text>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {order.status === 'draft' && (
                    <Text size="xsmall" className="mt-3 text-ui-fg-subtle">
                      初创草稿收到首笔有效付款后将自动转正进入跟单池，随后可按阶段推进履约。
                    </Text>
                  )}

                  {/* Stage 4 Shipment Registration Card */}
                  {isReadyToShipStage && (
                    <div
                      className={clx(
                        'mt-4 rounded-md border p-4 space-y-3.5',
                        canShipOrder
                          ? 'border-emerald-300 bg-emerald-50/40'
                          : 'border-red-300 bg-red-50/40'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <Text size="small" weight="plus" className="text-ui-fg-base">
                            第 4 阶发货登记
                          </Text>
                          <Text size="xsmall" className="mt-0.5 text-ui-fg-subtle">
                            {canShipOrder
                              ? `订单已正式放行至第 4 阶待发货且满足发货资金门禁；提交物流信息后订单将流转至「已发货（shipped）」，并携带乐观锁 v${order.version} 校验。`
                              : '订单虽已处于第 4 阶，但服务端实时发货门禁当前未放行，已暂停提交发货。'}
                          </Text>
                        </div>
                        <Badge color={canShipOrder ? 'green' : 'red'} size="2xsmall">
                          {canShipOrder ? '待发货' : '发货受阻'}
                        </Badge>
                      </div>

                      {!canShipOrder && (
                        <div className="space-y-3">
                          <Alert variant="error">
                            <div className="space-y-1.5 text-xs">
                              <div className="font-semibold">
                                {isShipBlockedByFinalPayment
                                  ? `尾款欠款阻断发货（当前尚差 ${formatMoney(progress.remaining_balance_cents, order.currency_code)}）`
                                  : mapApiErrorMessage(shipBlockedReason ?? undefined)}
                              </div>
                              {isShipBlockedByFinalPayment && (
                                <div>
                                  因事后退款或报价变更产生了新的未结清尾款缺口，原有放行或历史超管特批已不再覆盖当前差额。请先引导客户补齐尾款，或由超级管理员续签第 4 阶发货特批后再登记发货。
                                </div>
                              )}
                            </div>
                          </Alert>

                          {isShipBlockedByFinalPayment &&
                            (context.actor.can_override_stage_4 ? (
                              <div className="rounded-md border border-amber-300 bg-amber-50/70 p-3.5 space-y-3">
                                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-amber-950">
                                  <Checkbox
                                    checked={useOverride}
                                    onCheckedChange={c => setUseOverride(c === true)}
                                  />
                                  超级管理员续签第 4 阶尾款发货特批（覆盖当前差额{' '}
                                  <span className="tabular-nums font-semibold">
                                    {formatMoney(progress.remaining_balance_cents, order.currency_code)}
                                  </span>
                                  ）
                                </label>
                                {useOverride && (
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        超管审批单号 *
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder="如 FIN-2026-8802"
                                        disabled={advancingStage}
                                        value={overrideApprovalRef}
                                        onChange={e => setOverrideApprovalRef(e.target.value)}
                                      />
                                    </div>
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        特批续签理由 *
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder="填写覆盖最新欠款差额的发货审批理由"
                                        disabled={advancingStage}
                                        value={overrideReason}
                                        onChange={e => setOverrideReason(e.target.value)}
                                      />
                                    </div>
                                    <div className="sm:col-span-2 flex justify-end">
                                      <Button
                                        type="button"
                                        variant="primary"
                                        size="small"
                                        isLoading={advancingStage}
                                        onClick={() => void handleRenewStage4Override()}
                                      >
                                        提交超管续签第 4 阶发货特批
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                                <div className="flex items-center gap-2">
                                  <LockClosedSolid className="h-4 w-4 shrink-0 text-amber-600" />
                                  <span>
                                    当前账号非超级管理员，无法续签第 4 阶发货特批；请先补齐尾款或联系超级管理员续签特批。
                                  </span>
                                </div>
                                {canQuickRecordPayment && onOpenFinanceAction && (
                                  <Button
                                    type="button"
                                    size="small"
                                    variant="secondary"
                                    onClick={() => onOpenFinanceAction('record_payment', order.order_no)}
                                  >
                                    去财务补录尾款
                                  </Button>
                                )}
                              </div>
                            ))}
                        </div>
                      )}

                      <form onSubmit={handleShipOrder} className="space-y-3.5">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              物流承运商 *
                            </Label>
                            <Input
                              size="small"
                              required
                              maxLength={80}
                              disabled={!canShipOrder || submittingShip}
                              placeholder="如 DHL Express / FedEx / UPS"
                              value={shipCarrier}
                              onChange={e => setShipCarrier(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              运单号 *
                            </Label>
                            <Input
                              size="small"
                              required
                              maxLength={120}
                              disabled={!canShipOrder || submittingShip}
                              className="font-mono"
                              placeholder="输入快递追踪单号"
                              value={shipTrackingNumber}
                              onChange={e => setShipTrackingNumber(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              物流追踪外链（可选，仅支持 http(s)://）
                            </Label>
                            <Input
                              size="small"
                              maxLength={500}
                              disabled={!canShipOrder || submittingShip}
                              placeholder="https://www.dhl.com/global-en/home/tracking.html?tracking-id=..."
                              value={shipTrackingUrl}
                              onChange={e => setShipTrackingUrl(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              内部发货备注（可选，不向客户公开）
                            </Label>
                            <Input
                              size="small"
                              maxLength={1000}
                              disabled={!canShipOrder || submittingShip}
                              placeholder="如 保价单号、礼盒随附证书说明"
                              value={shipNote}
                              onChange={e => setShipNote(e.target.value)}
                            />
                          </div>
                        </div>

                        <div className="flex justify-end">
                          <Button
                            type="submit"
                            variant="primary"
                            size="small"
                            disabled={!canShipOrder}
                            isLoading={submittingShip}
                          >
                            确认登记发货
                          </Button>
                        </div>
                      </form>
                    </div>
                  )}

                  {/* Shipped / Completed Logistics Card + Complete Order Action */}
                  {(order.status === 'shipped' || order.status === 'completed') && (
                    <div className="mt-4 rounded-md border border-ui-border-strong bg-ui-bg-subtle p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Text size="small" weight="plus" className="text-ui-fg-base">
                            第 4 阶发货与履约闭环记录
                          </Text>
                          <StatusBadge color={getOrderStatusMeta(order).color}>
                            {getOrderStatusMeta(order).label}
                          </StatusBadge>
                        </div>
                        {order.tracking_url &&
                          (() => {
                            const safeTrackingLink = toSafeHttpUrl(order.tracking_url)
                            return safeTrackingLink ? (
                              <a
                                href={safeTrackingLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center rounded-md border border-ui-border-base bg-ui-bg-base px-2.5 py-1 text-xs font-medium text-ui-fg-interactive hover:underline"
                              >
                                查看物流追踪 ↗
                              </a>
                            ) : null
                          })()}
                      </div>

                      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">承运商</div>
                          <div className="mt-0.5 font-medium text-ui-fg-base">
                            {order.shipping_carrier || '—'}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">运单号</div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="truncate font-mono font-semibold text-ui-fg-base">
                              {order.tracking_number || '—'}
                            </span>
                            {order.tracking_number && (
                              <button
                                type="button"
                                onClick={() => void handleCopyTrackingNumber(order.tracking_number!)}
                                className="inline-flex shrink-0 items-center gap-1 rounded border border-ui-border-base bg-ui-bg-subtle px-1.5 py-0.5 text-[11px] text-ui-fg-subtle hover:text-ui-fg-base"
                              >
                                {copiedTrackingNo ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600" />
                                    已复制
                                  </>
                                ) : (
                                  <>
                                    <SquareTwoStack className="h-3 w-3" />
                                    复制
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">发货时间 / 操作人</div>
                          <div className="mt-0.5 font-medium text-ui-fg-base">
                            {formatDateTime(order.shipped_at)}
                          </div>
                          {order.shipped_by && (
                            <div className="font-mono text-[11px] text-ui-fg-muted">
                              经办：{order.shipped_by}
                            </div>
                          )}
                        </div>
                      </div>

                      {order.shipping_note && (
                        <div className="text-xs text-ui-fg-subtle">
                          发货内部备注：{order.shipping_note}
                        </div>
                      )}

                      {order.status === 'completed' && (
                        <div className="rounded border border-emerald-200 bg-emerald-50/50 p-3 text-xs space-y-1">
                          <div className="font-medium text-emerald-900">
                            订单已于 {formatDateTime(order.completed_at)} 签收完结
                            {order.completed_by ? `（操作人：${order.completed_by}）` : ''}
                          </div>
                          {order.completion_note && (
                            <div className="text-emerald-800">完结备注：{order.completion_note}</div>
                          )}
                        </div>
                      )}

                      {canCompleteOrder && (
                        <form
                          onSubmit={handleCompleteOrder}
                          className="border-t border-ui-border-base pt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
                        >
                          <div className="flex-1">
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              签收 / 完结备注（可选，最多 1000 字）
                            </Label>
                            <Input
                              size="small"
                              maxLength={1000}
                              disabled={submittingComplete}
                              placeholder="如 客户已本人签收确认无误"
                              value={completionNote}
                              onChange={e => setCompletionNote(e.target.value)}
                            />
                          </div>
                          <Button
                            type="submit"
                            variant="primary"
                            size="small"
                            isLoading={submittingComplete}
                          >
                            确认签收 / 完结订单
                          </Button>
                        </form>
                      )}
                    </div>
                  )}
                </div>

                {/* 3. Operational Tabs inside Drawer */}
                <Tabs value={innerTab} onValueChange={setInnerTab}>
                  <Tabs.List className="flex flex-wrap gap-1 border-b border-ui-border-base pb-2">
                    <Tabs.Trigger value="specs">跟单补录 & 换款</Tabs.Trigger>
                    <Tabs.Trigger value="artifacts">
                      交付物 & 确认（{detail.artifacts.length}）
                    </Tabs.Trigger>
                    <Tabs.Trigger value="quote">
                      变更改价（{detail.quote_revisions.length}）
                    </Tabs.Trigger>
                    <Tabs.Trigger value="cancel">取消 & 退款测算</Tabs.Trigger>
                    <Tabs.Trigger value="audit">审计时间线</Tabs.Trigger>
                  </Tabs.List>

                  {/* Subtab A: Specs & SKU replacement */}
                  <Tabs.Content value="specs" className="pt-4">
                    <form onSubmit={handleSaveSpecs} className="space-y-4">
                      {!isMutable && (
                        <Alert variant="warning">当前订单已闭环（{getOrderStatusMeta(order).label}），规格信息为只读。</Alert>
                      )}
                      <fieldset disabled={!isMutable || savingSpecs} className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              材质
                            </Label>
                            <Input
                              value={specMetal}
                              placeholder="18K Rose Gold / Platinum（留空可清空）"
                              onChange={e => setSpecMetal(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              尺寸 / 手寸
                            </Label>
                            <Input
                              value={specSize}
                              placeholder="US 6.5 / 45cm（留空可清空）"
                              onChange={e => setSpecSize(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              主石
                            </Label>
                            <Input
                              value={specMainStone}
                              placeholder="2.0ct Radiant Lab Diamond"
                              onChange={e => setSpecMainStone(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              副石
                            </Label>
                            <Input
                              value={specSideStones}
                              placeholder="Hidden halo pavé diamonds"
                              onChange={e => setSpecSideStones(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              刻字内容
                            </Label>
                            <Input
                              value={specEngraving}
                              placeholder="刻字文字（留空保存将清空旧刻字）"
                              onChange={e => setSpecEngraving(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              合包组号
                            </Label>
                            <Input
                              value={specBundleGroup}
                              placeholder="留空清空合包组号"
                              onChange={e => setSpecBundleGroup(e.target.value)}
                            />
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            工艺说明
                          </Label>
                          <Textarea
                            rows={2}
                            value={specCraftsmanship}
                            placeholder="戒臂宽度、爪型、抛光/拉丝要求等"
                            onChange={e => setSpecCraftsmanship(e.target.value)}
                          />
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            跟单内部备注（仅后台可见）
                          </Label>
                          <Textarea
                            rows={2}
                            value={specNote}
                            placeholder="内部交期或沟通备忘（留空保存将清空旧备注）"
                            onChange={e => setSpecNote(e.target.value)}
                          />
                        </div>

                        <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3.5">
                          <Label size="small" weight="plus" className="mb-1 block">
                            替换实物参考款 SKU（可选，当前：{order.sku}）
                          </Label>
                          <Input
                            value={specReplacementSku}
                            placeholder={`输入新的实体珠宝 SKU（留空保持 ${order.sku}，默认通用占位为 ${context.default_sku}）`}
                            onChange={e => setSpecReplacementSku(e.target.value)}
                          />
                          <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                            服务端将强校验目标 SKU 满足实体发运与非虚拟商品合规要求，并携带乐观锁 v{order.version} 提交。
                          </Text>
                        </div>

                        {isMutable && (
                          <div className="flex justify-end">
                            <Button type="submit" variant="primary" isLoading={savingSpecs}>
                              保存规格与换款更新
                            </Button>
                          </div>
                        )}
                      </fieldset>
                    </form>
                  </Tabs.Content>

                  {/* Subtab B: Artifacts & Proxy Confirmation */}
                  <Tabs.Content value="artifacts" className="pt-4 space-y-5">
                    {isMutable && (
                      <form
                        onSubmit={handleAddArtifact}
                        className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4 space-y-4"
                      >
                        <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                          上传阶段交付物与确认留痕
                        </Heading>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              所属阶段
                            </Label>
                            <Select
                              value={String(artStage)}
                              onValueChange={v => {
                                const stageNum = Number(v) as FulfillmentStageNo
                                setArtStage(stageNum)
                                if (stageNum === 4) setArtProxyConfirm(false)
                              }}
                            >
                              <Select.Trigger>
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                {([1, 2, 3, 4] as const).map(n => (
                                  <Select.Item key={n} value={String(n)}>
                                    {STAGE_LABELS[n].full}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              交付物类型
                            </Label>
                            <Select
                              value={artKind}
                              onValueChange={v => setArtKind(v as ArtifactKind)}
                            >
                              <Select.Trigger>
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                {ARTIFACT_KIND_OPTIONS.map(opt => (
                                  <Select.Item key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              交付物标题 *
                            </Label>
                            <Input
                              required
                              placeholder="例：3D 戒托正侧视图 v2"
                              value={artTitle}
                              onChange={e => setArtTitle(e.target.value)}
                            />
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            媒体文件 URL（每行 1 条，须为 http:// 或 https://）*
                          </Label>
                          <Textarea
                            rows={2}
                            required
                            placeholder="https://cdn.example.com/custom/cad-render-v2.jpg"
                            value={artUrls}
                            onChange={e => setArtUrls(e.target.value)}
                          />
                        </div>

                        <div>
                          <Label size="small" className="mb-1 block text-ui-fg-subtle">
                            跟单补充说明（可选）
                          </Label>
                          <Input
                            placeholder="交付物细节说明"
                            value={artNotes}
                            onChange={e => setArtNotes(e.target.value)}
                          />
                        </div>

                        {artStage !== 4 ? (
                          <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3.5 space-y-3">
                            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-base">
                              <Checkbox
                                checked={artProxyConfirm}
                                onCheckedChange={c => setArtProxyConfirm(c === true)}
                              />
                              客服代客户确认（客户已在 WhatsApp / 邮件 / 站外明确确认）
                            </label>

                            {artProxyConfirm && (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    确认结论
                                  </Label>
                                  <Select
                                    value={artProxyDecision}
                                    onValueChange={v =>
                                      setArtProxyDecision(v as 'approved' | 'revision_requested')
                                    }
                                  >
                                    <Select.Trigger>
                                      <Select.Value />
                                    </Select.Trigger>
                                    <Select.Content>
                                      <Select.Item value="approved">已确认通过</Select.Item>
                                      <Select.Item value="revision_requested">
                                        客户要求修改
                                      </Select.Item>
                                    </Select.Content>
                                  </Select>
                                </div>
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    沟通渠道 / 消息编号
                                  </Label>
                                  <Input
                                    placeholder="如 WhatsApp #MSG-8821"
                                    value={artProxyCrmRef}
                                    onChange={e => setArtProxyCrmRef(e.target.value)}
                                  />
                                </div>
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    客户确认凭据摘要 *
                                  </Label>
                                  <Input
                                    placeholder="如 客户回复 OK 可排产"
                                    value={artProxyEvidence}
                                    onChange={e => setArtProxyEvidence(e.target.value)}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <Text size="xsmall" className="text-ui-fg-muted">
                            注：第 4 阶为成品发货交付记录，交付物确认放行门控仅适用于第 1–3 阶。
                          </Text>
                        )}

                        <div className="flex justify-end">
                          <Button type="submit" variant="primary" isLoading={submittingArtifact}>
                            提交交付物
                          </Button>
                        </div>
                      </form>
                    )}

                    {/* Existing artifacts list */}
                    <div className="space-y-2.5">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        已上传交付物列表
                      </Heading>
                      {detail.artifacts.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          暂无交付物记录。
                        </Text>
                      ) : (
                        detail.artifacts.map(art => {
                          const reviewStatus = resolveArtifactReviewStatus(art)
                          const reviewStatusMeta = getArtifactReviewStatusMeta(art)
                          const reviewChannelLabel = getArtifactReviewChannelLabel(
                            art.review_channel ?? art.review_json?.actor_type
                          )
                          const reviewedTimestamp = art.reviewed_at ?? art.customer_confirmed_at
                          const reviewerActor =
                            art.reviewed_by ?? art.review_json?.acted_by_staff_id ?? null
                          const primaryReviewNote =
                            art.review_note ?? art.review_json?.evidence_note ?? art.review_json?.comment ?? null
                          const canStaffProxyReview =
                            order.status === 'active' && reviewStatus === 'pending_review'
                          const isReviewingThis = reviewingArtifactId === art.id

                          return (
                          <div
                            key={art.id}
                            className="rounded-md border border-ui-border-base bg-ui-bg-base p-3.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge color="blue" size="2xsmall">
                                  第 {art.stage} 阶 · {getStageLabel(art.stage)}
                                </Badge>
                                <Badge color="grey" size="2xsmall">
                                  {getArtifactKindLabel(art.kind)}
                                </Badge>
                                <span className="font-semibold text-ui-fg-base">{art.title}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {reviewChannelLabel && reviewStatus !== 'pending_review' && (
                                  <Badge
                                    color={
                                      (art.review_channel ?? art.review_json?.actor_type) ===
                                      'customer_self'
                                        ? 'blue'
                                        : 'purple'
                                    }
                                    size="2xsmall"
                                  >
                                    {reviewChannelLabel}
                                  </Badge>
                                )}
                                <StatusBadge color={reviewStatusMeta.color}>
                                  {reviewStatusMeta.label}
                                  {reviewStatus !== 'pending_review' && reviewedTimestamp
                                    ? ` · ${formatDateTime(reviewedTimestamp)}`
                                    : ''}
                                </StatusBadge>
                              </div>
                            </div>

                            <div className="mt-2 flex flex-wrap gap-2">
                              {(art.media_urls?.length ? art.media_urls : [art.url]).map((u, idx) => {
                                const safeUrl = toSafeHttpUrl(u)
                                if (!safeUrl) {
                                  return (
                                    <span
                                      key={`${art.id}-${idx}`}
                                      className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-1 font-mono text-[11px] text-amber-900"
                                      title="非 http(s) 安全链接，已禁止点击打开"
                                    >
                                      媒体附件 #{idx + 1}（非安全链接已禁用）
                                    </span>
                                  )
                                }
                                return (
                                  <a
                                    key={`${art.id}-${idx}`}
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center rounded border border-ui-border-base bg-ui-bg-subtle px-2 py-1 font-mono text-[11px] text-ui-fg-interactive hover:underline"
                                  >
                                    媒体附件 #{idx + 1}
                                  </a>
                                )
                              })}
                            </div>

                            {(art.notes || reviewStatus !== 'pending_review' || art.review_json) && (
                              <div className="mt-2 space-y-1 text-ui-fg-subtle">
                                {art.notes && <div>备注：{art.notes}</div>}
                                {(reviewStatus !== 'pending_review' || art.review_json) && (
                                  <div>
                                    审阅留痕：{reviewChannelLabel || '已审阅'}
                                    {reviewerActor ? `（操作人 ${reviewerActor}）` : ''}
                                    {art.review_json?.crm_message_ref
                                      ? ` · 渠道编号：${art.review_json.crm_message_ref}`
                                      : ''}
                                    {primaryReviewNote ? ` · 说明：${primaryReviewNote}` : ''}
                                  </div>
                                )}
                              </div>
                            )}

                            {canStaffProxyReview && (
                              <div className="mt-3 rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 space-y-2">
                                <div className="text-[11px] font-medium text-ui-fg-base">
                                  员工代客户审阅（须填写沟通确认凭据或修改意见，最多 1000 字）
                                </div>
                                <Input
                                  size="small"
                                  maxLength={1000}
                                  disabled={Boolean(reviewingArtifactId)}
                                  placeholder="例：客户在 WhatsApp #8821 回复确认通过，可推进下一阶段"
                                  value={artifactReviewNotes[art.id] ?? ''}
                                  onChange={e =>
                                    setArtifactReviewNotes(prev => ({
                                      ...prev,
                                      [art.id]: e.target.value,
                                    }))
                                  }
                                />
                                <div className="flex flex-wrap justify-end gap-2">
                                  <Button
                                    type="button"
                                    size="small"
                                    variant="secondary"
                                    disabled={Boolean(reviewingArtifactId) && !isReviewingThis}
                                    isLoading={isReviewingThis}
                                    onClick={() =>
                                      void handleReviewArtifact(art.id, 'revision_requested')
                                    }
                                  >
                                    标记需修改
                                  </Button>
                                  <Button
                                    type="button"
                                    size="small"
                                    variant="primary"
                                    disabled={Boolean(reviewingArtifactId) && !isReviewingThis}
                                    isLoading={isReviewingThis}
                                    onClick={() => void handleReviewArtifact(art.id, 'approved')}
                                  >
                                    代客户确认通过
                                  </Button>
                                </div>
                              </div>
                            )}

                            <div className="mt-1.5 text-[11px] text-ui-fg-muted">
                              上传人：{art.uploaded_by_staff_id} · {formatDateTime(art.created_at)}
                            </div>
                          </div>
                          )
                        })
                      )}
                    </div>
                  </Tabs.Content>

                  {/* Subtab C: Quote Revision */}
                  <Tabs.Content value="quote" className="pt-4 space-y-4">
                    <Alert variant="info">
                      加价不会回退或锁死已开工阶段，差额自然顺延至下一未付阶段补齐；若降价导致累计实付超过新总额，系统将自动标记超付并通知财务复核。
                    </Alert>

                    {!isMutable ? (
                      <Alert variant="warning">当前订单已闭环，不可再修订报价。</Alert>
                    ) : (
                      <form onSubmit={handleReviseQuote} className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              新商品总价（{orderCurrencyLabel}）*
                            </Label>
                            <Input
                              type="text"
                              inputMode="decimal"
                              required
                              className="tabular-nums"
                              value={revProductTotal}
                              onChange={e => setRevProductTotal(e.target.value)}
                            />
                            <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                              当前：{formatMoney(order.product_total_cents, order.currency_code)}
                            </Text>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              新运费（{orderCurrencyLabel}）
                            </Label>
                            <Input
                              type="text"
                              inputMode="decimal"
                              className="tabular-nums"
                              value={revShippingFee}
                              onChange={e => setRevShippingFee(e.target.value)}
                            />
                            <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                              当前：{formatMoney(order.shipping_fee_cents, order.currency_code)}
                            </Text>
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            改价原因 *
                          </Label>
                          <Textarea
                            rows={2}
                            required
                            placeholder="例：客户升级主石至 2.5ct D VVS1，戒托增重 1.8g"
                            value={revReason}
                            onChange={e => setRevReason(e.target.value)}
                          />
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end">
                          <div>
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              沟通留痕编号（可选）
                            </Label>
                            <Input
                              placeholder="CRM 会话 / 邮件编号"
                              value={revCrmRef}
                              onChange={e => setRevCrmRef(e.target.value)}
                            />
                          </div>

                          <label className="flex cursor-pointer items-center gap-2 pb-2 text-xs font-medium text-ui-fg-base">
                            <Checkbox
                              checked={revAgreed}
                              onCheckedChange={c => setRevAgreed(c === true)}
                            />
                            客户已明确同意本次新报价
                          </label>
                        </div>

                        <div className="flex justify-end">
                          <Button type="submit" variant="primary" isLoading={submittingQuote}>
                            提交报价修订
                          </Button>
                        </div>
                      </form>
                    )}
                  </Tabs.Content>

                  {/* Subtab D: Cancellation & Refund Preview */}
                  <Tabs.Content value="cancel" className="pt-4 space-y-4">
                    <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        服务端取消与退款参考测算
                      </Heading>
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">最高已开工阶段</div>
                          <div className="mt-1 font-semibold text-ui-fg-base">
                            {detail.cancellation_preview.highest_started_stage_no > 0
                              ? `第 ${detail.cancellation_preview.highest_started_stage_no} 阶 · ${getStageLabel(detail.cancellation_preview.highest_started_stage_no)}`
                              : '尚未开工'}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">累计实付总额</div>
                          <div className="mt-1 font-semibold tabular-nums text-ui-fg-base">
                            {formatMoney(
                              detail.cancellation_preview.total_paid_cents,
                              order.currency_code
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">已消耗基准</div>
                          <div className="mt-1 font-semibold tabular-nums text-amber-800">
                            {formatMoney(
                              detail.cancellation_preview.reference_consumed_cents,
                              order.currency_code
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">建议可退参考额</div>
                          <div className="mt-1 font-semibold tabular-nums text-emerald-700">
                            {formatMoney(
                              detail.cancellation_preview.reference_refundable_cents,
                              order.currency_code
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {order.status === 'cancelled' ? (
                      <Alert variant="warning">
                        该订单已于 {formatDateTime(order.cancelled_at)} 取消。核准可退额：
                        {formatMoney(
                          detail.cancellation_preview.approved_refund_cents,
                          order.currency_code
                        )}
                        {detail.cancellation_preview.reason
                          ? `（原因：${detail.cancellation_preview.reason}）`
                          : ''}
                      </Alert>
                    ) : !isMutable ? (
                      <Alert variant="info">
                        {order.status === 'shipped'
                          ? '当前订单已发货，无法取消（如需售后退款请前往财务对账处理）。'
                          : '当前订单已完结，无法取消。'}
                      </Alert>
                    ) : (
                      <form onSubmit={validateAndOpenCancelPrompt} className="space-y-4">
                        {isReadyToShipStage &&
                          (context.actor.can_finance || context.actor.can_admin ? (
                            <Alert variant="warning">
                              该订单已进入第 4 阶待发货，您具备财务/管理员权限，执行取消将写入待发货取消审批审计。
                            </Alert>
                          ) : (
                            <Alert variant="error">
                              该订单已进入第 4 阶待发货，发货前取消必须由财务或管理员审批操作。
                            </Alert>
                          ))}

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            取消原因 *
                          </Label>
                          <Textarea
                            rows={2}
                            required
                            placeholder="详细说明客户取消原因与协商结论"
                            value={cancelReason}
                            onChange={e => setCancelReason(e.target.value)}
                          />
                        </div>

                        {context.actor.can_finance && (
                          <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3.5 space-y-3">
                            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-base">
                              <Checkbox
                                checked={cancelOverrideRefund}
                                onCheckedChange={c => setCancelOverrideRefund(c === true)}
                              />
                              财务核准覆盖退款额（允许在 {formatMoney(0, order.currency_code)} 至累计实付之间调整最终核准可退上限）
                            </label>

                            {cancelOverrideRefund && (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    财务核准退款额（{orderCurrencyLabel}）*
                                  </Label>
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    className="tabular-nums"
                                    value={cancelApprovedRefund}
                                    onChange={e => setCancelApprovedRefund(e.target.value)}
                                  />
                                </div>
                                <div>
                                  <Label size="small" className="mb-1 block text-ui-fg-subtle">
                                    审批单号（可选）
                                  </Label>
                                  <Input
                                    placeholder="如 FIN-REF-2026-09"
                                    value={cancelApprovalRef}
                                    onChange={e => setCancelApprovalRef(e.target.value)}
                                  />
                                </div>
                                <div className="sm:col-span-2">
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    财务核准覆盖理由 *
                                  </Label>
                                  <Input
                                    placeholder="说明调整退款额的成本核算与协商依据"
                                    value={cancelDecisionNote}
                                    onChange={e => setCancelDecisionNote(e.target.value)}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="flex justify-end">
                          <Button
                            type="submit"
                            variant="danger"
                            disabled={
                              isReadyToShipStage &&
                              !(context.actor.can_finance || context.actor.can_admin)
                            }
                          >
                            确认取消该定制单
                          </Button>
                        </div>
                      </form>
                    )}
                  </Tabs.Content>

                  {/* Subtab E: Full Audit Timeline */}
                  <Tabs.Content value="audit" className="pt-4 space-y-5">
                    {/* Payment Tranches */}
                    <section className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                          收款流水（{detail.payments.length}）
                        </Heading>
                        {detail.payments.length > 0 && (
                          <Badge
                            color={orderRefundableCents > 0 ? 'green' : 'grey'}
                            size="2xsmall"
                            className="tabular-nums"
                          >
                            订单级剩余可退上限：{formatMoney(orderRefundableCents, order.currency_code)}
                          </Badge>
                        )}
                      </div>
                      {detail.payments.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          暂无实收流水。
                        </Text>
                      ) : (
                        <div className="space-y-2">
                          {detail.payments.map(tranche => {
                            const refundSummary = getTrancheRefundSummary(tranche)
                            const effectiveRefundableCents = getEffectiveTrancheRefundableCents(
                              tranche,
                              orderRefundableCents
                            )
                            return (
                              <div
                                key={tranche.id}
                                className="flex flex-col gap-2 rounded-md border border-ui-border-base bg-ui-bg-base px-3.5 py-2.5 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-semibold tabular-nums text-emerald-700">
                                        实收 {formatMoney(refundSummary.amount_cents, tranche.currency_code)}
                                      </span>
                                      <Badge color="grey" size="2xsmall">
                                        {getProviderLabel(tranche.provider)}
                                      </Badge>
                                      {tranche.payment_card_id && (
                                        <Badge color="blue" size="2xsmall">
                                          聚合卡片拆账
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="text-ui-fg-subtle">
                                      流水号：<span className="font-mono">{tranche.id}</span>
                                      {tranche.provider_payment_id
                                        ? ` · 外部单号：${tranche.provider_payment_id}`
                                        : ''}
                                      {tranche.metadata_json?.note
                                        ? ` · 备注：${tranche.metadata_json.note}`
                                        : ''}
                                    </div>
                                  </div>
                                  <div className="text-right text-[11px] text-ui-fg-muted">
                                    <div>{formatDateTime(tranche.paid_at)}</div>
                                    <div>
                                      操作方：{tranche.actor_type === 'staff' ? '员工录款' : '客户支付'}（
                                      {tranche.actor_id}）
                                    </div>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ui-border-base/70 pt-2 text-[11px] tabular-nums text-ui-fg-subtle">
                                  <span>
                                    实收：
                                    <strong className="font-medium text-ui-fg-base">
                                      {formatMoney(refundSummary.amount_cents, tranche.currency_code)}
                                    </strong>
                                  </span>
                                  <span>
                                    已退：
                                    <strong
                                      className={clx(
                                        'font-medium',
                                        refundSummary.refunded_cents > 0
                                          ? 'text-ui-fg-base'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(refundSummary.refunded_cents, tranche.currency_code)}
                                    </strong>
                                  </span>
                                  <span>
                                    在途：
                                    <strong
                                      className={clx(
                                        'font-medium',
                                        refundSummary.pending_refund_cents > 0
                                          ? 'text-amber-700'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(
                                        refundSummary.pending_refund_cents,
                                        tranche.currency_code
                                      )}
                                    </strong>
                                  </span>
                                  <span>
                                    单笔剩余可退：
                                    <strong
                                      className={clx(
                                        'font-semibold',
                                        refundSummary.refundable_cents > 0
                                          ? 'text-ui-fg-base'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(
                                        refundSummary.refundable_cents,
                                        tranche.currency_code
                                      )}
                                    </strong>
                                  </span>
                                  <span>
                                    本次实际可退上限：
                                    <strong
                                      className={clx(
                                        'font-semibold',
                                        effectiveRefundableCents > 0
                                          ? 'text-emerald-700'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(
                                        effectiveRefundableCents,
                                        tranche.currency_code
                                      )}
                                    </strong>
                                  </span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </section>

                    {/* Quote Revisions */}
                    <section className="space-y-2">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        报价修订历史（{detail.quote_revisions.length}）
                      </Heading>
                      {detail.quote_revisions.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          暂无改价记录。
                        </Text>
                      ) : (
                        <div className="space-y-2">
                          {detail.quote_revisions.map(rev => (
                            <div
                              key={rev.id}
                              className="rounded-md border border-ui-border-base bg-ui-bg-base px-3.5 py-2.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <Badge color="blue" size="2xsmall">
                                    第 {rev.revision_no} 次修订
                                  </Badge>
                                  <span
                                    className={clx(
                                      'font-semibold tabular-nums',
                                      rev.delta_cents > 0
                                        ? 'text-amber-800'
                                        : rev.delta_cents < 0
                                          ? 'text-emerald-700'
                                          : 'text-ui-fg-base'
                                    )}
                                  >
                                    总价变动 {formatSignedDeltaMoney(rev.delta_cents, order.currency_code)}
                                  </span>
                                  <Badge color={rev.customer_agreed ? 'green' : 'orange'} size="2xsmall">
                                    {rev.customer_agreed ? '客户已同意' : '待客户确认'}
                                  </Badge>
                                </div>
                                <span className="text-[11px] text-ui-fg-muted">
                                  {formatDateTime(rev.created_at)} · 经办人 {rev.actor_staff_id}
                                </span>
                              </div>
                              <div className="mt-1 tabular-nums text-ui-fg-subtle">
                                商品价：{formatMoney(rev.prev_product_total_cents, order.currency_code)}{' '}
                                → {formatMoney(rev.new_product_total_cents, order.currency_code)} · 运费：
                                {formatMoney(rev.prev_shipping_fee_cents, order.currency_code)} →{' '}
                                {formatMoney(rev.new_shipping_fee_cents, order.currency_code)}
                              </div>
                              <div className="mt-1 text-ui-fg-base">原因：{rev.reason}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Stage Overrides & Cancellation Audits */}
                    <section className="space-y-2">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        特批放行与审批审计（{detail.stage_overrides.length}）
                      </Heading>
                      {detail.stage_overrides.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          暂无特批或审批审计记录。
                        </Text>
                      ) : (
                        <div className="space-y-2">
                          {detail.stage_overrides.map(ovr => (
                            <div
                              key={ovr.id}
                              className="rounded-md border border-ui-border-base bg-ui-bg-base px-3.5 py-2.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge color="purple" size="2xsmall">
                                    {getOverrideTypeLabel(ovr.override_type)}
                                  </Badge>
                                  {ovr.target_stage && (
                                    <span className="font-medium text-ui-fg-base">
                                      目标：第 {ovr.target_stage} 阶（{getStageLabel(ovr.target_stage)}）
                                    </span>
                                  )}
                                  {ovr.approval_ref && (
                                    <Badge color="grey" size="2xsmall">
                                      审批单号：{ovr.approval_ref}
                                    </Badge>
                                  )}
                                </div>
                                <span className="text-[11px] text-ui-fg-muted">
                                  {formatDateTime(ovr.created_at)} · {ovr.actor_staff_id}（{ovr.actor_role}）
                                </span>
                              </div>
                              <div className="mt-1 text-ui-fg-base">说明：{ovr.reason}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </Tabs.Content>
                </Tabs>
              </div>
            )}
          </Drawer.Body>
        </Drawer.Content>
      </Drawer>

      {/* Secondary Confirmation Prompt for Order Cancellation */}
      <Prompt
        open={cancelPromptOpen}
        onOpenChange={open => {
          if (!open && !submittingCancel) setCancelPromptOpen(false)
        }}
      >
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>确认取消定制单</Prompt.Title>
            <Prompt.Description>
              即将不可逆取消定制单 <strong className="font-mono">{order?.order_no}</strong>
              {order?.medusa_order_id ? `（并同步取消关联原生订单 ${order.medusa_order_id}）` : ''}。
              {context.actor.can_finance && cancelOverrideRefund
                ? `财务核准退款上限将设为 ${formatMoney(
                    parseMajorToCents(cancelApprovedRefund, {
                      allowZero: true,
                      maxCents: detail?.progress.total_paid_cents,
                    }),
                    order?.currency_code
                  )}。`
                : `将按服务端参考可退额 ${formatMoney(detail?.cancellation_preview.reference_refundable_cents, order?.currency_code)} 核算。`}
            </Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel disabled={submittingCancel}>返回</Prompt.Cancel>
            <Prompt.Action
              disabled={submittingCancel}
              onClick={e => {
                e.preventDefault()
                void handleConfirmCancelOrder()
              }}
            >
              {submittingCancel ? '正在取消…' : '确认取消订单'}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </>
  )
}
