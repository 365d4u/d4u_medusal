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
import { adminMessage, translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import {
  MAX_CUSTOM_ORDER_AMOUNT_CENTS,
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

const ARTIFACT_KIND_VALUES: readonly ArtifactKind[] = [
  'concept_sketch',
  'cad_3d_render',
  'wax_model',
  'production_qc_photo',
  'production_qc_video',
  'packaging_photo',
  'other',
]

export function OrderDetailDrawer({
  orderId,
  context,
  onClose,
  onOrderChanged,
  onOpenFinanceAction,
}: OrderDetailDrawerProps) {
  const { t, locale } = useAdminI18n()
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
    (nextDetail: CustomOrderDetailResponse, expectedSeq?: number): boolean => {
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
        const msg = err instanceof Error ? err.message : translateAdmin('d4u.customOrders.drawer.loadFailed')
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
      toast.success(t('d4u.customOrders.drawer.copiedIdToast', { id: idToCopy }))
    } else {
      toast.error(t('d4u.customOrders.drawer.copyIdFailed'))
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
      toast.success(t('d4u.customOrders.drawer.copiedTrackingToast', { tracking: trackingNo }))
    } else {
      toast.error(t('d4u.customOrders.drawer.copyTrackingFailed'))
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
      p => p.status === 'captured' && getEffectiveTrancheRefundableCents(p, orderRefundableCents) > 0
    )
  )
  const nextStage =
    progress && progress.next_stage_no
      ? (progress.stages.find(s => s.stage_no === progress.next_stage_no) ?? null)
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
      toast.error(t('d4u.customOrders.drawer.toasts.policyNoOverride'))
      return
    }
    if (needsOverride && !useOverride) {
      toast.error(t('d4u.customOrders.drawer.toasts.shortfallNeedOverride'))
      return
    }
    if (needsOverride && !overrideReason.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.overrideReasonRequired'))
      return
    }
    if (needsOverride && nextStage.stage_no === 4 && !overrideApprovalRef.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.stage4ApprovalRequired'))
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
      toast.success(
        t('d4u.customOrders.drawer.toasts.stageAdvanced', {
          stage: nextStage.stage_no,
          label: getStageLabel(nextStage.stage_no),
        })
      )
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.stageAdvanceFailed'))
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setAdvancingStage(false)
      }
    }
  }

  const handleRenewStage4Override = async () => {
    if (!detail || !order || !orderId || !matchesOrderLookup(detail.order, orderId)) return
    if (!context.actor.can_override_stage_4) {
      toast.error(t('d4u.customOrders.drawer.toasts.onlySuperAdminRenew'))
      return
    }
    if (!overrideApprovalRef.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.renewRefRequired'))
      return
    }
    if (!overrideReason.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.renewReasonRequired'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.renewSuccess'))
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.renewFailed'))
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
      toast.error(mapApiErrorMessage(shipBlockedReason ?? 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP'))
      return
    }
    const carrier = shipCarrier.trim()
    const trackingNo = shipTrackingNumber.trim()
    const rawTrackingUrl = shipTrackingUrl.trim()
    const note = shipNote.trim()

    if (!carrier || carrier.length > 80) {
      toast.error(t('d4u.customOrders.drawer.toasts.invalidCarrier'))
      return
    }
    if (!trackingNo || trackingNo.length > 120) {
      toast.error(t('d4u.customOrders.drawer.toasts.invalidTrackingNo'))
      return
    }
    let safeTrackingUrl: string | undefined
    if (rawTrackingUrl) {
      if (rawTrackingUrl.length > 500) {
        toast.error(t('d4u.customOrders.drawer.toasts.trackingUrlTooLong'))
        return
      }
      const validated = toSafeHttpUrl(rawTrackingUrl)
      if (!validated) {
        toast.error(t('d4u.customOrders.drawer.toasts.invalidTrackingUrl'))
        return
      }
      safeTrackingUrl = validated
    }
    if (note.length > 1000) {
      toast.error(t('d4u.customOrders.drawer.toasts.shipNoteTooLong'))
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
      toast.success(
        t('d4u.customOrders.drawer.toasts.shippedSuccess', {
          orderNo: order.order_no,
          carrier,
          tracking: trackingNo,
        })
      )
      if (currentOrderIdRef.current === targetOrderId) {
        setShipCarrier('')
        setShipTrackingNumber('')
        setShipTrackingUrl('')
        setShipNote('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.shipFailed'))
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
      toast.error(t('d4u.customOrders.drawer.toasts.completionNoteTooLong'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.completedSuccess', { orderNo: order.order_no }))
      if (currentOrderIdRef.current === targetOrderId) {
        setCompletionNote('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.completeFailed'))
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingComplete(false)
      }
    }
  }

  const handleReviewArtifact = async (artifactId: string, decision: ArtifactReviewDecision) => {
    if (!detail || !order || !orderId || detail.order.id !== orderId || reviewingArtifactId) return
    const note = (artifactReviewNotes[artifactId] ?? '').trim()
    if (!note) {
      toast.error(
        decision === 'approved'
          ? t('d4u.customOrders.drawer.toasts.approveEvidenceRequired')
          : t('d4u.customOrders.drawer.toasts.revisionNoteRequired')
      )
      return
    }
    if (note.length > 1000) {
      toast.error(t('d4u.customOrders.drawer.toasts.reviewNoteTooLong'))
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
          t('d4u.customOrders.drawer.toasts.reviewedAndUnlocked', {
            stage: updated.progress.current_unlocked_stage,
            label: getStageLabel(updated.progress.current_unlocked_stage),
          })
        )
      } else {
        toast.success(
          decision === 'approved'
            ? t('d4u.customOrders.drawer.toasts.reviewedApproved')
            : t('d4u.customOrders.drawer.toasts.reviewedRevision')
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.reviewFailed'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.specsSaved'))
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.specsFailed'))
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
      toast.error(t('d4u.customOrders.drawer.toasts.artTitleRequired'))
      return
    }
    const rawLines = artUrls
      .split(/\r?\n/)
      .map(u => u.trim())
      .filter(Boolean)
    if (rawLines.length === 0) {
      toast.error(t('d4u.customOrders.drawer.toasts.artUrlsRequired'))
      return
    }
    const safeUrls: string[] = []
    for (const line of rawLines) {
      const safe = toSafeHttpUrl(line)
      if (!safe) {
        toast.error(t('d4u.customOrders.drawer.toasts.artUrlInvalid', { url: line.slice(0, 60) }))
        return
      }
      safeUrls.push(safe)
    }
    const canProxyReview = artStage !== 4
    if (canProxyReview && artProxyConfirm && !artProxyEvidence.trim() && !artProxyCrmRef.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.artProxyAuditRequired'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.artUploaded'))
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
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.artFailed'))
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
      toast.error(t('d4u.customOrders.drawer.toasts.invalidNewProductPrice'))
      return
    }
    const newShippingCents = parseMajorToCents(revShippingFee, { allowZero: true })
    if (newShippingCents === null) {
      toast.error(t('d4u.customOrders.drawer.toasts.invalidNewShipping'))
      return
    }
    if (newProductCents + newShippingCents > MAX_CUSTOM_ORDER_AMOUNT_CENTS) {
      toast.error(
        t('d4u.customOrders.drawer.toasts.quoteExceedsCap', {
          max: formatMoney(MAX_CUSTOM_ORDER_AMOUNT_CENTS, order.currency_code),
        })
      )
      return
    }
    if (!revReason.trim()) {
      toast.error(t('d4u.customOrders.drawer.toasts.revReasonRequired'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.quoteRevised'))
      if (currentOrderIdRef.current === targetOrderId) {
        setRevReason('')
        setRevCrmRef('')
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.quoteFailed'))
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
      toast.error(t('d4u.customOrders.drawer.toasts.cancelReasonRequired'))
      return
    }
    if (isReadyToShipStage && !(context.actor.can_finance || context.actor.can_admin)) {
      toast.error(t('d4u.customOrders.drawer.toasts.stage4CancelRoleRequired'))
      return
    }
    if (context.actor.can_finance && cancelOverrideRefund) {
      const parsed = parseMajorToCents(cancelApprovedRefund, {
        allowZero: true,
        maxCents: detail.progress.total_paid_cents,
      })
      if (parsed === null || parsed > detail.progress.total_paid_cents) {
        toast.error(
          t('d4u.customOrders.drawer.toasts.cancelRefundRange', {
            zero: formatMoney(0, order.currency_code),
            max: formatMoney(detail.progress.total_paid_cents, order.currency_code),
          })
        )
        return
      }
      if (!cancelDecisionNote.trim()) {
        toast.error(t('d4u.customOrders.drawer.toasts.cancelDecisionNoteRequired'))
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
      toast.error(t('d4u.customOrders.drawer.toasts.cancelRefundInvalid'))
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
      toast.success(t('d4u.customOrders.drawer.toasts.orderCancelled', { orderNo: order.order_no }))
      if (currentOrderIdRef.current === targetOrderId) {
        setCancelPromptOpen(false)
        setCancelReason('')
        setCancelDecisionNote('')
        setCancelApprovalRef('')
        setCancelOverrideRefund(false)
      }
      await refreshAfterMutation(targetOrderId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('d4u.customOrders.drawer.toasts.cancelFailed'))
    } finally {
      if (actionSeq === actionSeqRef.current) {
        setSubmittingCancel(false)
      }
    }
  }

  return (
    <>
      <Drawer
        open={Boolean(orderId)}
        onOpenChange={open => {
          if (!open) onClose()
        }}
      >
        <Drawer.Content className="max-w-4xl w-full">
          <Drawer.Header className="border-b border-ui-border-base">
            <div className="flex flex-1 flex-wrap items-center justify-between gap-2 pr-6">
              <div>
                <Drawer.Title className="flex flex-wrap items-center gap-2 text-base font-semibold">
                  <span>{t('d4u.customOrders.drawer.title')}</span>
                  {order && (
                    <span className="font-mono text-sm font-medium text-ui-fg-base">{order.order_no}</span>
                  )}
                  {order && (
                    <button
                      type="button"
                      title={t('d4u.customOrders.drawer.copyIdTitle')}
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
                    {t('d4u.customOrders.drawer.headerMeta', {
                      email: order.customer_email,
                      version: order.version,
                      created: formatDateTime(order.created_at),
                    })}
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
                    {t('d4u.customOrders.drawer.goRecordPayment')}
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
                    {t('d4u.customOrders.drawer.goRefund')}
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
                    {t('d4u.common.refresh')}
                  </Button>
                )}
              </div>
            </div>
          </Drawer.Header>

          <Drawer.Body className="overflow-y-auto p-6">
            {loading && !detail ? (
              <div className="py-16 text-center text-sm text-ui-fg-subtle">
                {t('d4u.customOrders.drawer.loading')}
              </div>
            ) : error ? (
              <div className="space-y-3 py-8">
                <Alert variant="error">{error}</Alert>
                {orderId && (
                  <Button type="button" variant="secondary" onClick={() => void loadDetail(orderId)}>
                    {t('d4u.customOrders.drawer.reload')}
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
                          {t('d4u.customOrders.drawer.nativeOrderBadge', { id: order.medusa_order_id })}
                        </Badge>
                      )}
                      {order.bundle_group_no && (
                        <Badge color="purple" size="2xsmall">
                          {t('d4u.customOrders.csBilling.bundleBadge', { code: order.bundle_group_no })}
                        </Badge>
                      )}
                    </div>

                    <Badge
                      color={order.requires_shipping && !order.is_billable_digital_good ? 'green' : 'red'}
                      size="2xsmall"
                    >
                      <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                      {t('d4u.customOrders.drawer.physicalSkuBadge', { sku: order.sku })}
                    </Badge>
                  </div>

                  {/* 4 Financial KPIs */}
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.drawer.kpiGrandTotal')}
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(progress.grand_total_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 tabular-nums text-ui-fg-muted">
                        {t('d4u.customOrders.drawer.kpiBreakdown', {
                          product: formatMoney(order.product_total_cents, order.currency_code),
                          shipping: formatMoney(order.shipping_fee_cents, order.currency_code),
                        })}
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.drawer.kpiNetPaid')}
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-emerald-700">
                        {formatMoney(progress.total_paid_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 tabular-nums text-ui-fg-muted">
                        {t('d4u.customOrders.drawer.kpiPaidProgress', {
                          pct: progress.paid_percentage.toFixed(2),
                        })}
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.drawer.kpiRemaining')}
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(progress.remaining_balance_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 text-ui-fg-muted">
                        {progress.overpaid_cents > 0 ? (
                          <span className="font-medium text-amber-700">
                            {t('d4u.customOrders.drawer.kpiOverpaid', {
                              amount: formatMoney(progress.overpaid_cents, order.currency_code),
                            })}
                          </span>
                        ) : progress.is_fully_paid ? (
                          <span className="text-emerald-700">{t('d4u.customOrders.drawer.kpiSettled')}</span>
                        ) : (
                          t('d4u.customOrders.drawer.kpiPolicy', { code: order.threshold_policy_code })
                        )}
                      </Text>
                    </div>

                    <div className="rounded-md border border-ui-border-base bg-ui-bg-base p-3">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.drawer.kpiRefunded')}
                      </Text>
                      <div className="mt-1 text-base font-semibold tabular-nums text-ui-fg-base">
                        {formatMoney(order.refunded_total_cents, order.currency_code)}
                      </div>
                      <Text size="xsmall" className="mt-0.5 text-ui-fg-muted">
                        {t('d4u.customOrders.drawer.kpiGrossPaid', {
                          amount: formatMoney(order.paid_total_cents, order.currency_code),
                        })}
                      </Text>
                    </div>
                  </div>
                </div>

                {/* 2. 4-Stage Visual Progress & Stage Advance Gate */}
                <div className="rounded-lg border border-ui-border-base bg-ui-bg-base p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                      {t('d4u.customOrders.drawer.stagesTitle')}
                    </Heading>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.customOrders.drawer.currentUnlocked')}
                      {progress.current_unlocked_stage > 0
                        ? getStageLabel(progress.current_unlocked_stage, true)
                        : t('d4u.customOrders.drawer.notStartedHint')}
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
                              {stage.stage_no}. {getStageLabel(stage.stage_no)}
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
                            {t('d4u.customOrders.drawer.thresholdLabel')}
                            <span className="font-semibold tabular-nums text-ui-fg-base">
                              {formatMoney(stage.unlock_threshold_cents, order.currency_code)}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {stage.is_already_unlocked ? (
                              <Badge color="green" size="2xsmall">
                                {t('d4u.customOrders.drawer.badgeUnlocked')}
                              </Badge>
                            ) : stage.is_threshold_met ? (
                              <Badge color="blue" size="2xsmall">
                                {t('d4u.customOrders.drawer.badgeThresholdMet')}
                              </Badge>
                            ) : (
                              <Badge color="orange" size="2xsmall">
                                {t('d4u.customOrders.drawer.badgeShortfall', {
                                  amount: formatMoney(stage.shortfall_cents, order.currency_code),
                                })}
                              </Badge>
                            )}

                            {stage.has_supervisor_override && (
                              <Badge color="purple" size="2xsmall">
                                {t('d4u.customOrders.drawer.badgeOverride')}
                              </Badge>
                            )}
                          </div>

                          {stage.is_underfunded_after_repricing && (
                            <Text size="xsmall" className="mt-1.5 text-amber-700">
                              {t('d4u.customOrders.drawer.underfundedRepriceHint')}
                            </Text>
                          )}

                          {stage.stage_no > 1 && !stage.is_already_unlocked && (
                            <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                              {t('d4u.customOrders.drawer.priorArtifactLabel')}
                              {stage.previous_stage_artifact_approved ? (
                                <span className="text-emerald-700">
                                  {t('d4u.customOrders.drawer.priorApproved')}
                                </span>
                              ) : (
                                <span className="text-amber-700">
                                  {t('d4u.customOrders.drawer.priorPending')}
                                </span>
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
                            {t('d4u.customOrders.drawer.nextTarget', {
                              stage: getStageLabel(nextStage.stage_no, true),
                            })}
                          </Text>
                          {nextStage.blocking_reasons.length > 0 ? (
                            <div className="mt-1 flex flex-wrap gap-2 text-xs text-amber-800">
                              {nextStage.blocking_reasons.map(reason => (
                                <span key={reason} className="inline-flex items-center gap-1">
                                  <ExclamationCircleSolid className="h-3.5 w-3.5 text-amber-600" />
                                  {getBlockingReasonLabel(reason)}
                                  {reason === 'INSUFFICIENT_PAYMENT'
                                    ? t('d4u.customOrders.drawer.shortfallParen', {
                                        amount: formatMoney(nextStage.shortfall_cents, order.currency_code),
                                      })
                                    : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <Text size="xsmall" className="mt-0.5 text-emerald-700">
                              {t('d4u.customOrders.drawer.readyToAdvance')}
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
                            {t('d4u.customOrders.drawer.advanceButton', {
                              stage: nextStage.stage_no,
                              label: getStageLabel(nextStage.stage_no),
                            })}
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
                                  {t('d4u.customOrders.drawer.stage4OverrideLabel')}
                                </label>
                                {useOverride && (
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        {t('d4u.customOrders.drawer.approvalRefLabel')}
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder={t('d4u.customOrders.drawer.approvalRefPlaceholder')}
                                        value={overrideApprovalRef}
                                        onChange={e => setOverrideApprovalRef(e.target.value)}
                                      />
                                    </div>
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        {t('d4u.customOrders.drawer.overrideReasonLabel')}
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder={t('d4u.customOrders.drawer.overrideReasonPlaceholder')}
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
                                        {t('d4u.customOrders.drawer.submitStage4Override')}
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">
                                <LockClosedSolid className="h-4 w-4 shrink-0 text-amber-600" />
                                <span>
                                  {adminMessage('d4u.customOrders.drawer.stage4LockedNotice', {
                                    amount: (
                                      <strong key="amount" className="tabular-nums">
                                        {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                      </strong>
                                    ),
                                  })}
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
                                {adminMessage('d4u.customOrders.drawer.supervisorOverrideLabel', {
                                  stage: nextStage.stage_no,
                                  amount: (
                                    <span key="amount" className="tabular-nums">
                                      {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                    </span>
                                  ),
                                })}
                              </label>
                              {useOverride && (
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                                  <div className="flex-1">
                                    <Label size="small" weight="plus" className="mb-1 block">
                                      {t('d4u.customOrders.drawer.supervisorReasonLabel')}
                                    </Label>
                                    <Input
                                      size="small"
                                      placeholder={t('d4u.customOrders.drawer.supervisorReasonPlaceholder')}
                                      value={overrideReason}
                                      onChange={e => setOverrideReason(e.target.value)}
                                    />
                                  </div>
                                  <Button
                                    type="button"
                                    variant="primary"
                                    size="small"
                                    disabled={
                                      nextStage.stage_no > 1 && !nextStage.previous_stage_artifact_approved
                                    }
                                    isLoading={advancingStage}
                                    onClick={() => void handleAdvanceStage()}
                                  >
                                    {t('d4u.customOrders.drawer.submitSupervisorOverride')}
                                  </Button>
                                </div>
                              )}
                            </div>
                          ) : context.actor.can_override_stage_1_to_3 ? (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              {adminMessage('d4u.customOrders.drawer.policyNoOverride', {
                                stage: nextStage.stage_no,
                                amount: (
                                  <span key="amount" className="tabular-nums font-medium">
                                    {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                  </span>
                                ),
                              })}
                            </Text>
                          ) : (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              {adminMessage('d4u.customOrders.drawer.noSupervisorPerm', {
                                amount: (
                                  <span key="amount" className="tabular-nums font-medium">
                                    {formatMoney(nextStage.shortfall_cents, order.currency_code)}
                                  </span>
                                ),
                              })}
                            </Text>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {order.status === 'draft' && (
                    <Text size="xsmall" className="mt-3 text-ui-fg-subtle">
                      {t('d4u.customOrders.drawer.draftHint')}
                    </Text>
                  )}

                  {/* Stage 4 Shipment Registration Card */}
                  {isReadyToShipStage && (
                    <div
                      className={clx(
                        'mt-4 rounded-md border p-4 space-y-3.5',
                        canShipOrder ? 'border-emerald-300 bg-emerald-50/40' : 'border-red-300 bg-red-50/40'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <Text size="small" weight="plus" className="text-ui-fg-base">
                            {t('d4u.customOrders.drawer.shipCardTitle')}
                          </Text>
                          <Text size="xsmall" className="mt-0.5 text-ui-fg-subtle">
                            {canShipOrder
                              ? t('d4u.customOrders.drawer.shipReadyDesc', { version: order.version })
                              : t('d4u.customOrders.drawer.shipBlockedDesc')}
                          </Text>
                        </div>
                        <Badge color={canShipOrder ? 'green' : 'red'} size="2xsmall">
                          {canShipOrder
                            ? t('d4u.customOrders.drawer.badgeReadyShip')
                            : t('d4u.customOrders.drawer.badgeShipBlocked')}
                        </Badge>
                      </div>

                      {!canShipOrder && (
                        <div className="space-y-3">
                          <Alert variant="error">
                            <div className="space-y-1.5 text-xs">
                              <div className="font-semibold">
                                {isShipBlockedByFinalPayment
                                  ? t('d4u.customOrders.drawer.shipBlockedFinalPaymentTitle', {
                                      amount: formatMoney(
                                        progress.remaining_balance_cents,
                                        order.currency_code
                                      ),
                                    })
                                  : mapApiErrorMessage(shipBlockedReason ?? undefined)}
                              </div>
                              {isShipBlockedByFinalPayment && (
                                <div>{t('d4u.customOrders.drawer.shipBlockedFinalPaymentDesc')}</div>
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
                                  {adminMessage('d4u.customOrders.drawer.renewOverrideLabel', {
                                    amount: (
                                      <span key="amount" className="tabular-nums font-semibold">
                                        {formatMoney(progress.remaining_balance_cents, order.currency_code)}
                                      </span>
                                    ),
                                  })}
                                </label>
                                {useOverride && (
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        {t('d4u.customOrders.drawer.approvalRefLabel')}
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder={t('d4u.customOrders.drawer.approvalRefPlaceholder')}
                                        disabled={advancingStage}
                                        value={overrideApprovalRef}
                                        onChange={e => setOverrideApprovalRef(e.target.value)}
                                      />
                                    </div>
                                    <div>
                                      <Label size="small" weight="plus" className="mb-1 block">
                                        {t('d4u.customOrders.drawer.renewReasonLabel')}
                                      </Label>
                                      <Input
                                        size="small"
                                        placeholder={t('d4u.customOrders.drawer.renewReasonPlaceholder')}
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
                                        {t('d4u.customOrders.drawer.submitRenewOverride')}
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                                <div className="flex items-center gap-2">
                                  <LockClosedSolid className="h-4 w-4 shrink-0 text-amber-600" />
                                  <span>{t('d4u.customOrders.drawer.noSuperAdminRenew')}</span>
                                </div>
                                {canQuickRecordPayment && onOpenFinanceAction && (
                                  <Button
                                    type="button"
                                    size="small"
                                    variant="secondary"
                                    onClick={() => onOpenFinanceAction('record_payment', order.order_no)}
                                  >
                                    {t('d4u.customOrders.drawer.goCollectFinal')}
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
                              {t('d4u.customOrders.drawer.carrierLabel')}
                            </Label>
                            <Input
                              size="small"
                              required
                              maxLength={80}
                              disabled={!canShipOrder || submittingShip}
                              placeholder={t('d4u.customOrders.drawer.carrierPlaceholder')}
                              value={shipCarrier}
                              onChange={e => setShipCarrier(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.trackingNoLabel')}
                            </Label>
                            <Input
                              size="small"
                              required
                              maxLength={120}
                              disabled={!canShipOrder || submittingShip}
                              className="font-mono"
                              placeholder={t('d4u.customOrders.drawer.trackingNoPlaceholder')}
                              value={shipTrackingNumber}
                              onChange={e => setShipTrackingNumber(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              {t('d4u.customOrders.drawer.trackingUrlLabel')}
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
                              {t('d4u.customOrders.drawer.shipNoteLabel')}
                            </Label>
                            <Input
                              size="small"
                              maxLength={1000}
                              disabled={!canShipOrder || submittingShip}
                              placeholder={t('d4u.customOrders.drawer.shipNotePlaceholder')}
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
                            {t('d4u.customOrders.drawer.submitShip')}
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
                            {t('d4u.customOrders.drawer.logisticsTitle')}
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
                                {t('d4u.customOrders.drawer.viewTracking')}
                              </a>
                            ) : null
                          })()}
                      </div>

                      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">{t('d4u.customOrders.drawer.carrierField')}</div>
                          <div className="mt-0.5 font-medium text-ui-fg-base">
                            {order.shipping_carrier || '—'}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">
                            {t('d4u.customOrders.drawer.trackingNoField')}
                          </div>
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
                                    {t('d4u.common.copied')}
                                  </>
                                ) : (
                                  <>
                                    <SquareTwoStack className="h-3 w-3" />
                                    {t('d4u.common.copy')}
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-muted">
                            {t('d4u.customOrders.drawer.shippedAtField')}
                          </div>
                          <div className="mt-0.5 font-medium text-ui-fg-base">
                            {formatDateTime(order.shipped_at)}
                          </div>
                          {order.shipped_by && (
                            <div className="font-mono text-[11px] text-ui-fg-muted">
                              {t('d4u.customOrders.drawer.handledBy', { actor: order.shipped_by })}
                            </div>
                          )}
                        </div>
                      </div>

                      {order.shipping_note && (
                        <div className="text-xs text-ui-fg-subtle">
                          {t('d4u.customOrders.drawer.internalShipNote', { note: order.shipping_note })}
                        </div>
                      )}

                      {order.status === 'completed' && (
                        <div className="rounded border border-emerald-200 bg-emerald-50/50 p-3 text-xs space-y-1">
                          <div className="font-medium text-emerald-900">
                            {t('d4u.customOrders.drawer.completedBanner', {
                              date: formatDateTime(order.completed_at),
                              actor: order.completed_by
                                ? t('d4u.customOrders.drawer.completedBy', { actor: order.completed_by })
                                : '',
                            })}
                          </div>
                          {order.completion_note && (
                            <div className="text-emerald-800">
                              {t('d4u.customOrders.drawer.completionNoteDisplay', {
                                note: order.completion_note,
                              })}
                            </div>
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
                              {t('d4u.customOrders.drawer.completionNoteLabel')}
                            </Label>
                            <Input
                              size="small"
                              maxLength={1000}
                              disabled={submittingComplete}
                              placeholder={t('d4u.customOrders.drawer.completionNotePlaceholder')}
                              value={completionNote}
                              onChange={e => setCompletionNote(e.target.value)}
                            />
                          </div>
                          <Button type="submit" variant="primary" size="small" isLoading={submittingComplete}>
                            {t('d4u.customOrders.drawer.submitComplete')}
                          </Button>
                        </form>
                      )}
                    </div>
                  )}
                </div>

                {/* 3. Operational Tabs inside Drawer */}
                <Tabs value={innerTab} onValueChange={setInnerTab}>
                  <Tabs.List className="flex flex-wrap gap-1 border-b border-ui-border-base pb-2">
                    <Tabs.Trigger value="specs">{t('d4u.customOrders.drawer.tabSpecs')}</Tabs.Trigger>
                    <Tabs.Trigger value="artifacts">
                      {t('d4u.customOrders.drawer.tabArtifacts', { count: detail.artifacts.length })}
                    </Tabs.Trigger>
                    <Tabs.Trigger value="quote">
                      {t('d4u.customOrders.drawer.tabQuote', { count: detail.quote_revisions.length })}
                    </Tabs.Trigger>
                    <Tabs.Trigger value="cancel">{t('d4u.customOrders.drawer.tabCancel')}</Tabs.Trigger>
                    <Tabs.Trigger value="audit">{t('d4u.customOrders.drawer.tabAudit')}</Tabs.Trigger>
                  </Tabs.List>

                  {/* Subtab A: Specs & SKU replacement */}
                  <Tabs.Content value="specs" className="pt-4">
                    <form onSubmit={handleSaveSpecs} className="space-y-4">
                      {!isMutable && (
                        <Alert variant="warning">
                          {t('d4u.customOrders.drawer.specsReadOnly', {
                            status: getOrderStatusMeta(order).label,
                          })}
                        </Alert>
                      )}
                      <fieldset disabled={!isMutable || savingSpecs} className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldMetal')}
                            </Label>
                            <Input
                              value={specMetal}
                              placeholder={t('d4u.customOrders.drawer.fieldMetalPlaceholder')}
                              onChange={e => setSpecMetal(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldSize')}
                            </Label>
                            <Input
                              value={specSize}
                              placeholder={t('d4u.customOrders.drawer.fieldSizePlaceholder')}
                              onChange={e => setSpecSize(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldMainStone')}
                            </Label>
                            <Input
                              value={specMainStone}
                              placeholder={t('d4u.customOrders.examples.radiant')}
                              onChange={e => setSpecMainStone(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldSideStones')}
                            </Label>
                            <Input
                              value={specSideStones}
                              placeholder={t('d4u.customOrders.examples.sideStones')}
                              onChange={e => setSpecSideStones(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldEngraving')}
                            </Label>
                            <Input
                              value={specEngraving}
                              placeholder={t('d4u.customOrders.drawer.fieldEngravingPlaceholder')}
                              onChange={e => setSpecEngraving(e.target.value)}
                            />
                          </div>
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.fieldBundleGroup')}
                            </Label>
                            <Input
                              value={specBundleGroup}
                              placeholder={t('d4u.customOrders.drawer.fieldBundlePlaceholder')}
                              onChange={e => setSpecBundleGroup(e.target.value)}
                            />
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.fieldCraftsmanship')}
                          </Label>
                          <Textarea
                            rows={2}
                            value={specCraftsmanship}
                            placeholder={t('d4u.customOrders.drawer.fieldCraftsmanshipPlaceholder')}
                            onChange={e => setSpecCraftsmanship(e.target.value)}
                          />
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.fieldInternalNote')}
                          </Label>
                          <Textarea
                            rows={2}
                            value={specNote}
                            placeholder={t('d4u.customOrders.drawer.fieldInternalNotePlaceholder')}
                            onChange={e => setSpecNote(e.target.value)}
                          />
                        </div>

                        <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle p-3.5">
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.replaceSkuLabel', { sku: order.sku })}
                          </Label>
                          <Input
                            value={specReplacementSku}
                            placeholder={t('d4u.customOrders.drawer.replaceSkuPlaceholder', {
                              sku: order.sku,
                              defaultSku: context.default_sku,
                            })}
                            onChange={e => setSpecReplacementSku(e.target.value)}
                          />
                          <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                            {t('d4u.customOrders.drawer.replaceSkuHint', { version: order.version })}
                          </Text>
                        </div>

                        {isMutable && (
                          <div className="flex justify-end">
                            <Button type="submit" variant="primary" isLoading={savingSpecs}>
                              {t('d4u.customOrders.drawer.saveSpecs')}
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
                          {t('d4u.customOrders.drawer.uploadArtifactTitle')}
                        </Heading>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.artStageLabel')}
                            </Label>
                            <Select
                              key={'artStage-' + locale}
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
                                    {getStageLabel(n, true)}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.artKindLabel')}
                            </Label>
                            <Select
                              key={'artKind-' + locale}
                              value={artKind}
                              onValueChange={v => setArtKind(v as ArtifactKind)}
                            >
                              <Select.Trigger>
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                {ARTIFACT_KIND_VALUES.map(kind => (
                                  <Select.Item key={kind} value={kind}>
                                    {getArtifactKindLabel(kind)}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.artTitleLabel')}
                            </Label>
                            <Input
                              required
                              placeholder={t('d4u.customOrders.drawer.artTitlePlaceholder')}
                              value={artTitle}
                              onChange={e => setArtTitle(e.target.value)}
                            />
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.artUrlsLabel')}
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
                            {t('d4u.customOrders.drawer.artNotesLabel')}
                          </Label>
                          <Input
                            placeholder={t('d4u.customOrders.drawer.artNotesPlaceholder')}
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
                              {t('d4u.customOrders.drawer.proxyConfirmLabel')}
                            </label>

                            {artProxyConfirm && (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    {t('d4u.customOrders.drawer.proxyDecisionLabel')}
                                  </Label>
                                  <Select
                                    key={'artProxyDecision-' + locale}
                                    value={artProxyDecision}
                                    onValueChange={v =>
                                      setArtProxyDecision(v as 'approved' | 'revision_requested')
                                    }
                                  >
                                    <Select.Trigger>
                                      <Select.Value />
                                    </Select.Trigger>
                                    <Select.Content>
                                      <Select.Item value="approved">
                                        {t('d4u.customOrders.drawer.proxyApproved')}
                                      </Select.Item>
                                      <Select.Item value="revision_requested">
                                        {t('d4u.customOrders.drawer.proxyRevision')}
                                      </Select.Item>
                                    </Select.Content>
                                  </Select>
                                </div>
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    {t('d4u.customOrders.drawer.proxyCrmRefLabel')}
                                  </Label>
                                  <Input
                                    placeholder={t('d4u.customOrders.drawer.proxyCrmRefPlaceholder')}
                                    value={artProxyCrmRef}
                                    onChange={e => setArtProxyCrmRef(e.target.value)}
                                  />
                                </div>
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    {t('d4u.customOrders.drawer.proxyEvidenceLabel')}
                                  </Label>
                                  <Input
                                    placeholder={t('d4u.customOrders.drawer.proxyEvidencePlaceholder')}
                                    value={artProxyEvidence}
                                    onChange={e => setArtProxyEvidence(e.target.value)}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <Text size="xsmall" className="text-ui-fg-muted">
                            {t('d4u.customOrders.drawer.stage4NoProxyNote')}
                          </Text>
                        )}

                        <div className="flex justify-end">
                          <Button type="submit" variant="primary" isLoading={submittingArtifact}>
                            {t('d4u.customOrders.drawer.submitArtifact')}
                          </Button>
                        </div>
                      </form>
                    )}

                    {/* Existing artifacts list */}
                    <div className="space-y-2.5">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        {t('d4u.customOrders.drawer.artifactsListTitle')}
                      </Heading>
                      {detail.artifacts.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          {t('d4u.customOrders.drawer.noArtifacts')}
                        </Text>
                      ) : (
                        detail.artifacts.map(art => {
                          const reviewStatus = resolveArtifactReviewStatus(art)
                          const reviewStatusMeta = getArtifactReviewStatusMeta(art)
                          const reviewChannelLabel = getArtifactReviewChannelLabel(
                            art.review_channel ?? art.review_json?.actor_type
                          )
                          const reviewedTimestamp = art.reviewed_at ?? art.customer_confirmed_at
                          const reviewerActor = art.reviewed_by ?? art.review_json?.acted_by_staff_id ?? null
                          const primaryReviewNote =
                            art.review_note ??
                            art.review_json?.evidence_note ??
                            art.review_json?.comment ??
                            null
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
                                    {t('d4u.customOrders.drawer.artStageBadge', {
                                      stage: art.stage,
                                      label: getStageLabel(art.stage),
                                    })}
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
                                        title={t('d4u.customOrders.drawer.unsafeUrlTitle')}
                                      >
                                        {t('d4u.customOrders.drawer.unsafeAttachment', { index: idx + 1 })}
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
                                      {t('d4u.customOrders.drawer.mediaAttachment', { index: idx + 1 })}
                                    </a>
                                  )
                                })}
                              </div>

                              {(art.notes || reviewStatus !== 'pending_review' || art.review_json) && (
                                <div className="mt-2 space-y-1 text-ui-fg-subtle">
                                  {art.notes && (
                                    <div>
                                      {t('d4u.customOrders.drawer.artNoteDisplay', { note: art.notes })}
                                    </div>
                                  )}
                                  {(reviewStatus !== 'pending_review' || art.review_json) && (
                                    <div>
                                      {t('d4u.customOrders.drawer.artReviewRecord', {
                                        channel:
                                          reviewChannelLabel ||
                                          t('d4u.customOrders.drawer.artReviewedFallback'),
                                        actor: reviewerActor
                                          ? t('d4u.customOrders.drawer.artReviewerActor', {
                                              actor: reviewerActor,
                                            })
                                          : '',
                                        ref: art.review_json?.crm_message_ref
                                          ? t('d4u.customOrders.drawer.artChannelRef', {
                                              ref: art.review_json.crm_message_ref,
                                            })
                                          : '',
                                        note: primaryReviewNote
                                          ? t('d4u.customOrders.drawer.artReviewNoteDisplay', {
                                              note: primaryReviewNote,
                                            })
                                          : '',
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}

                              {canStaffProxyReview && (
                                <div className="mt-3 rounded-md border border-ui-border-base bg-ui-bg-subtle p-3 space-y-2">
                                  <div className="text-[11px] font-medium text-ui-fg-base">
                                    {t('d4u.customOrders.drawer.postUploadReviewTitle')}
                                  </div>
                                  <Input
                                    size="small"
                                    maxLength={1000}
                                    disabled={Boolean(reviewingArtifactId)}
                                    placeholder={t('d4u.customOrders.drawer.postUploadReviewPlaceholder')}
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
                                      onClick={() => void handleReviewArtifact(art.id, 'revision_requested')}
                                    >
                                      {t('d4u.customOrders.drawer.markRevision')}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="small"
                                      variant="primary"
                                      disabled={Boolean(reviewingArtifactId) && !isReviewingThis}
                                      isLoading={isReviewingThis}
                                      onClick={() => void handleReviewArtifact(art.id, 'approved')}
                                    >
                                      {t('d4u.customOrders.drawer.approveProxy')}
                                    </Button>
                                  </div>
                                </div>
                              )}

                              <div className="mt-1.5 text-[11px] text-ui-fg-muted">
                                {t('d4u.customOrders.drawer.uploadedBy', {
                                  staff: art.uploaded_by_staff_id,
                                  date: formatDateTime(art.created_at),
                                })}
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>
                  </Tabs.Content>

                  {/* Subtab C: Quote Revision */}
                  <Tabs.Content value="quote" className="pt-4 space-y-4">
                    <Alert variant="info">{t('d4u.customOrders.drawer.quoteInfoAlert')}</Alert>

                    {!isMutable ? (
                      <Alert variant="warning">{t('d4u.customOrders.drawer.quoteReadOnly')}</Alert>
                    ) : (
                      <form onSubmit={handleReviseQuote} className="space-y-4">
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.newProductPrice', { currency: orderCurrencyLabel })}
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
                              {t('d4u.customOrders.drawer.currentAmount', {
                                amount: formatMoney(order.product_total_cents, order.currency_code),
                              })}
                            </Text>
                          </div>

                          <div>
                            <Label size="small" weight="plus" className="mb-1 block">
                              {t('d4u.customOrders.drawer.newShippingFee', { currency: orderCurrencyLabel })}
                            </Label>
                            <Input
                              type="text"
                              inputMode="decimal"
                              className="tabular-nums"
                              value={revShippingFee}
                              onChange={e => setRevShippingFee(e.target.value)}
                            />
                            <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                              {t('d4u.customOrders.drawer.currentAmount', {
                                amount: formatMoney(order.shipping_fee_cents, order.currency_code),
                              })}
                            </Text>
                          </div>
                        </div>

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.revReasonLabel')}
                          </Label>
                          <Textarea
                            rows={2}
                            required
                            placeholder={t('d4u.customOrders.drawer.revReasonPlaceholder')}
                            value={revReason}
                            onChange={e => setRevReason(e.target.value)}
                          />
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end">
                          <div>
                            <Label size="small" className="mb-1 block text-ui-fg-subtle">
                              {t('d4u.customOrders.drawer.revCrmRefLabel')}
                            </Label>
                            <Input
                              placeholder={t('d4u.customOrders.drawer.revCrmRefPlaceholder')}
                              value={revCrmRef}
                              onChange={e => setRevCrmRef(e.target.value)}
                            />
                          </div>

                          <label className="flex cursor-pointer items-center gap-2 pb-2 text-xs font-medium text-ui-fg-base">
                            <Checkbox checked={revAgreed} onCheckedChange={c => setRevAgreed(c === true)} />
                            {t('d4u.customOrders.drawer.revAgreedLabel')}
                          </label>
                        </div>

                        <div className="flex justify-end">
                          <Button type="submit" variant="primary" isLoading={submittingQuote}>
                            {t('d4u.customOrders.drawer.submitQuote')}
                          </Button>
                        </div>
                      </form>
                    )}
                  </Tabs.Content>

                  {/* Subtab D: Cancellation & Refund Preview */}
                  <Tabs.Content value="cancel" className="pt-4 space-y-4">
                    <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        {t('d4u.customOrders.drawer.cancelPreviewTitle')}
                      </Heading>
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">{t('d4u.customOrders.drawer.highestStage')}</div>
                          <div className="mt-1 font-semibold text-ui-fg-base">
                            {detail.cancellation_preview.highest_started_stage_no > 0
                              ? t('d4u.customOrders.drawer.artStageBadge', {
                                  stage: detail.cancellation_preview.highest_started_stage_no,
                                  label: getStageLabel(detail.cancellation_preview.highest_started_stage_no),
                                })
                              : t('d4u.customOrders.drawer.notStartedStage')}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">
                            {t('d4u.customOrders.drawer.totalPaidLabel')}
                          </div>
                          <div className="mt-1 font-semibold tabular-nums text-ui-fg-base">
                            {formatMoney(detail.cancellation_preview.total_paid_cents, order.currency_code)}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">{t('d4u.customOrders.drawer.consumedBase')}</div>
                          <div className="mt-1 font-semibold tabular-nums text-amber-800">
                            {formatMoney(
                              detail.cancellation_preview.reference_consumed_cents,
                              order.currency_code
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-ui-border-base bg-ui-bg-base p-2.5">
                          <div className="text-ui-fg-subtle">
                            {t('d4u.customOrders.drawer.suggestedRefund')}
                          </div>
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
                        {t('d4u.customOrders.drawer.alreadyCancelled', {
                          date: formatDateTime(order.cancelled_at),
                          amount: formatMoney(
                            detail.cancellation_preview.approved_refund_cents,
                            order.currency_code
                          ),
                          reason: detail.cancellation_preview.reason
                            ? t('d4u.customOrders.drawer.cancelReasonParen', {
                                reason: detail.cancellation_preview.reason,
                              })
                            : '',
                        })}
                      </Alert>
                    ) : !isMutable ? (
                      <Alert variant="info">
                        {order.status === 'shipped'
                          ? t('d4u.customOrders.drawer.cannotCancelShipped')
                          : t('d4u.customOrders.drawer.cannotCancelCompleted')}
                      </Alert>
                    ) : (
                      <form onSubmit={validateAndOpenCancelPrompt} className="space-y-4">
                        {isReadyToShipStage &&
                          (context.actor.can_finance || context.actor.can_admin ? (
                            <Alert variant="warning">
                              {t('d4u.customOrders.drawer.stage4CancelAllowed')}
                            </Alert>
                          ) : (
                            <Alert variant="error">{t('d4u.customOrders.drawer.stage4CancelDenied')}</Alert>
                          ))}

                        <div>
                          <Label size="small" weight="plus" className="mb-1 block">
                            {t('d4u.customOrders.drawer.cancelReasonLabel')}
                          </Label>
                          <Textarea
                            rows={2}
                            required
                            placeholder={t('d4u.customOrders.drawer.cancelReasonPlaceholder')}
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
                              {t('d4u.customOrders.drawer.overrideRefundLabel', {
                                zero: formatMoney(0, order.currency_code),
                              })}
                            </label>

                            {cancelOverrideRefund && (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    {t('d4u.customOrders.drawer.approvedRefundLabel', {
                                      currency: orderCurrencyLabel,
                                    })}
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
                                    {t('d4u.customOrders.drawer.cancelApprovalRefLabel')}
                                  </Label>
                                  <Input
                                    placeholder={t('d4u.customOrders.drawer.cancelApprovalRefPlaceholder')}
                                    value={cancelApprovalRef}
                                    onChange={e => setCancelApprovalRef(e.target.value)}
                                  />
                                </div>
                                <div className="sm:col-span-2">
                                  <Label size="small" weight="plus" className="mb-1 block">
                                    {t('d4u.customOrders.drawer.cancelDecisionNoteLabel')}
                                  </Label>
                                  <Input
                                    placeholder={t('d4u.customOrders.drawer.cancelDecisionNotePlaceholder')}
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
                              isReadyToShipStage && !(context.actor.can_finance || context.actor.can_admin)
                            }
                          >
                            {t('d4u.customOrders.drawer.submitCancel')}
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
                          {t('d4u.customOrders.drawer.paymentsSectionTitle', {
                            count: detail.payments.length,
                          })}
                        </Heading>
                        {detail.payments.length > 0 && (
                          <Badge
                            color={orderRefundableCents > 0 ? 'green' : 'grey'}
                            size="2xsmall"
                            className="tabular-nums"
                          >
                            {t('d4u.customOrders.drawer.orderRefundCapBadge', {
                              amount: formatMoney(orderRefundableCents, order.currency_code),
                            })}
                          </Badge>
                        )}
                      </div>
                      {detail.payments.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          {t('d4u.customOrders.drawer.noPayments')}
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
                                        {t('d4u.customOrders.drawer.trancheCaptured', {
                                          amount: formatMoney(
                                            refundSummary.amount_cents,
                                            tranche.currency_code
                                          ),
                                        })}
                                      </span>
                                      <Badge color="grey" size="2xsmall">
                                        {getProviderLabel(tranche.provider)}
                                      </Badge>
                                      {tranche.payment_card_id && (
                                        <Badge color="blue" size="2xsmall">
                                          {t('d4u.customOrders.drawer.combinedSplitBadge')}
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="text-ui-fg-subtle">
                                      {t('d4u.customOrders.drawer.trancheIdLabel')}
                                      <span className="font-mono">{tranche.id}</span>
                                      {tranche.provider_payment_id
                                        ? t('d4u.customOrders.drawer.externalRefDisplay', {
                                            ref: tranche.provider_payment_id,
                                          })
                                        : ''}
                                      {tranche.metadata_json?.note
                                        ? t('d4u.customOrders.drawer.trancheNoteDisplay', {
                                            note: tranche.metadata_json.note,
                                          })
                                        : ''}
                                    </div>
                                  </div>
                                  <div className="text-right text-[11px] text-ui-fg-muted">
                                    <div>{formatDateTime(tranche.paid_at)}</div>
                                    <div>
                                      {t('d4u.customOrders.drawer.actorDisplay', {
                                        type:
                                          tranche.actor_type === 'staff'
                                            ? t('d4u.customOrders.drawer.actorStaff')
                                            : t('d4u.customOrders.drawer.actorCustomer'),
                                        id: tranche.actor_id,
                                      })}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ui-border-base/70 pt-2 text-[11px] tabular-nums text-ui-fg-subtle">
                                  <span>
                                    {t('d4u.customOrders.drawer.trancheStatCaptured')}
                                    <strong className="font-medium text-ui-fg-base">
                                      {formatMoney(refundSummary.amount_cents, tranche.currency_code)}
                                    </strong>
                                  </span>
                                  <span>
                                    {t('d4u.customOrders.drawer.trancheStatRefunded')}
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
                                    {t('d4u.customOrders.drawer.trancheStatPending')}
                                    <strong
                                      className={clx(
                                        'font-medium',
                                        refundSummary.pending_refund_cents > 0
                                          ? 'text-amber-700'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(refundSummary.pending_refund_cents, tranche.currency_code)}
                                    </strong>
                                  </span>
                                  <span>
                                    {t('d4u.customOrders.drawer.trancheStatSingleRem')}
                                    <strong
                                      className={clx(
                                        'font-semibold',
                                        refundSummary.refundable_cents > 0
                                          ? 'text-ui-fg-base'
                                          : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(refundSummary.refundable_cents, tranche.currency_code)}
                                    </strong>
                                  </span>
                                  <span>
                                    {t('d4u.customOrders.drawer.trancheStatEffective')}
                                    <strong
                                      className={clx(
                                        'font-semibold',
                                        effectiveRefundableCents > 0 ? 'text-emerald-700' : 'text-ui-fg-muted'
                                      )}
                                    >
                                      {formatMoney(effectiveRefundableCents, tranche.currency_code)}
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
                        {t('d4u.customOrders.drawer.quotesSectionTitle', {
                          count: detail.quote_revisions.length,
                        })}
                      </Heading>
                      {detail.quote_revisions.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          {t('d4u.customOrders.drawer.noQuotes')}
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
                                    {t('d4u.customOrders.drawer.revBadge', { no: rev.revision_no })}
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
                                    {t('d4u.customOrders.drawer.totalDelta', {
                                      delta: formatSignedDeltaMoney(rev.delta_cents, order.currency_code),
                                    })}
                                  </span>
                                  <Badge color={rev.customer_agreed ? 'green' : 'orange'} size="2xsmall">
                                    {rev.customer_agreed
                                      ? t('d4u.customOrders.drawer.customerAgreed')
                                      : t('d4u.customOrders.drawer.pendingCustomer')}
                                  </Badge>
                                </div>
                                <span className="text-[11px] text-ui-fg-muted">
                                  {formatDateTime(rev.created_at)} ·{' '}
                                  {t('d4u.customOrders.drawer.handledByShort', { staff: rev.actor_staff_id })}
                                </span>
                              </div>
                              <div className="mt-1 tabular-nums text-ui-fg-subtle">
                                {t('d4u.customOrders.drawer.quoteTransition', {
                                  prevProd: formatMoney(rev.prev_product_total_cents, order.currency_code),
                                  newProd: formatMoney(rev.new_product_total_cents, order.currency_code),
                                  prevShip: formatMoney(rev.prev_shipping_fee_cents, order.currency_code),
                                  newShip: formatMoney(rev.new_shipping_fee_cents, order.currency_code),
                                })}
                              </div>
                              <div className="mt-1 text-ui-fg-base">
                                {t('d4u.customOrders.drawer.reasonDisplay', { reason: rev.reason })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Stage Overrides & Cancellation Audits */}
                    <section className="space-y-2">
                      <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                        {t('d4u.customOrders.drawer.overridesSectionTitle', {
                          count: detail.stage_overrides.length,
                        })}
                      </Heading>
                      {detail.stage_overrides.length === 0 ? (
                        <Text size="small" className="text-ui-fg-subtle">
                          {t('d4u.customOrders.drawer.noOverrides')}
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
                                      {t('d4u.customOrders.drawer.overrideTarget', {
                                        stage: ovr.target_stage,
                                        label: getStageLabel(ovr.target_stage),
                                      })}
                                    </span>
                                  )}
                                  {ovr.approval_ref && (
                                    <Badge color="grey" size="2xsmall">
                                      {t('d4u.customOrders.drawer.overrideRefBadge', {
                                        ref: ovr.approval_ref,
                                      })}
                                    </Badge>
                                  )}
                                </div>
                                <span className="text-[11px] text-ui-fg-muted">
                                  {formatDateTime(ovr.created_at)} · {ovr.actor_staff_id} ({ovr.actor_role})
                                </span>
                              </div>
                              <div className="mt-1 text-ui-fg-base">
                                {t('d4u.customOrders.drawer.overrideNoteDisplay', { reason: ovr.reason })}
                              </div>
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
            <Prompt.Title>{t('d4u.customOrders.drawer.cancelPromptTitle')}</Prompt.Title>
            <Prompt.Description>
              {adminMessage('d4u.customOrders.drawer.cancelPromptDesc', {
                orderNo: (
                  <strong key="order" className="font-mono">
                    {order?.order_no}
                  </strong>
                ),
                medusaNote: order?.medusa_order_id
                  ? t('d4u.customOrders.drawer.cancelPromptMedusa', { id: order.medusa_order_id })
                  : '',
                refundNote:
                  context.actor.can_finance && cancelOverrideRefund
                    ? t('d4u.customOrders.drawer.cancelPromptOverride', {
                        amount: formatMoney(
                          parseMajorToCents(cancelApprovedRefund, {
                            allowZero: true,
                            maxCents: detail?.progress.total_paid_cents,
                          }),
                          order?.currency_code
                        ),
                      })
                    : t('d4u.customOrders.drawer.cancelPromptRef', {
                        amount: formatMoney(
                          detail?.cancellation_preview.reference_refundable_cents,
                          order?.currency_code
                        ),
                      }),
              })}
            </Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel disabled={submittingCancel}>{t('d4u.customOrders.csBilling.back')}</Prompt.Cancel>
            <Prompt.Action
              disabled={submittingCancel}
              onClick={e => {
                e.preventDefault()
                void handleConfirmCancelOrder()
              }}
            >
              {submittingCancel
                ? t('d4u.customOrders.drawer.cancelling')
                : t('d4u.customOrders.drawer.confirmCancelOrder')}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </>
  )
}
