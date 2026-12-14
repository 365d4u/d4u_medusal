'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  getCurrencySymbol,
  isImageMediaUrl,
  isVideoMediaUrl,
  parseMajorToCents,
  toSafeHttpUrl,
} from '@/lib/format'
import {
  createBffOrderPaymentIntent,
  describeAccountError,
  fetchBffCustomOrderDetail,
  reviewBffOrderArtifact,
} from '@/lib/account-api'
import {
  createOrderActionIdempotencyKey,
  describeOrderCenterError,
  executeOrderCenterAction,
  formatFulfillmentStatusBadge,
  formatMinorMoney,
  formatOrderAmountField,
  formatPaymentStatusBadge,
  formatRefundStatusBadge,
  isOrderCenterConflictError,
  normalizeOrderCenterEvidence,
  ORDER_CENTER_EVIDENCE_MAX_LENGTH,
  resolveCustomOrderCenterDetail,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderDetail,
} from '@/lib/order-center-api'
import {
  assertSessionStorageAvailable,
  buildSafeReturnPath,
  clearPaymentAttempt,
  describeStoreError,
  getOrCreatePaymentAttempt,
  hashBillingAddress,
  isAllowedPaypalEndpoint,
  isOceanProvider,
  savePaymentContext,
  shouldApplyOrderSnapshot,
  StoreApiError,
  submitOceanCheckoutForm,
  validateBillingAddressFields,
  type ArtifactReviewDecision,
  type ArtifactReviewStatus,
  type BillingAddressInput,
  type BillingValidationErrors,
  type CustomerOrderDetailResponse,
  type CustomProvider,
  type PaymentMode,
  type PublicArtifact,
  type PublicCustomOrder,
} from '@/lib/store-api'
import {
  AccountShell,
  type AccountShellContext,
} from '@/components/account/AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink, buttonClassName } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { PaymentMethodSelector } from './PaymentMethodSelector'
import { StageTimeline } from './StageTimeline'

interface OrderDetailClientProps {
  orderId: string
}

type PresetChoice = 'next_milestone' | 'full_balance' | 'custom'

const DEFAULT_BILLING: BillingAddressInput = {
  first_name: '',
  last_name: '',
  address_1: '',
  address_2: '',
  phone: '',
  country_code: 'US',
  city: '',
  province: '',
  postal_code: '',
}

const ARTIFACT_KIND_LABELS: Record<string, string> = {
  concept_sketch: 'Concept Sketch',
  cad_3d_render: '3D CAD Preview',
  wax_model: 'Wax Model',
  production_qc_photo: 'Studio Bench Inspection',
  production_qc_video: 'Final Inspection Video',
  packaging_photo: 'Presentation Box & Packaging',
  other: 'Studio Deliverable',
}

function orderStatusBadge(order: PublicCustomOrder): {
  label: string
  variant: BadgeVariant
} {
  if (order.status === 'completed') {
    return { label: 'Delivered & Completed', variant: 'success' }
  }
  if (order.status === 'shipped') {
    return { label: 'Shipped · In Transit', variant: 'dark' }
  }
  if (order.status === 'cancelled') {
    return { label: 'Cancelled', variant: 'neutral' }
  }
  if (order.status === 'draft') {
    return { label: 'Awaiting Initial Deposit', variant: 'warning' }
  }
  if (!order.stage_started) {
    return { label: 'Deposit Received · Onboarding', variant: 'dark' }
  }
  const labels = [
    'Stage 1 · Concept Sketch',
    'Stage 2 · 3D CAD Design',
    'Stage 3 · In Production',
    'Stage 4 · Ready for Insured Delivery',
  ]
  return {
    label: labels[order.current_stage - 1] ?? 'In Studio',
    variant: 'success',
  }
}

function resolveArtifactReviewStatus(artifact: PublicArtifact): ArtifactReviewStatus {
  if (
    artifact.review_status === 'approved' ||
    artifact.review_status === 'revision_requested' ||
    artifact.review_status === 'pending_review'
  ) {
    return artifact.review_status
  }
  return artifact.customer_confirmed_at ? 'approved' : 'pending_review'
}

async function copyTrackingText(value: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = value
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

function OrderDetailContent({
  orderId,
  ctx,
}: {
  orderId: string
  ctx: AccountShellContext
}) {
  const { customer, redirectToLogin, refreshSession } = ctx
  const [detail, setDetail] = useState<CustomerOrderDetailResponse | null>(null)
  const [orderCenterDetail, setOrderCenterDetail] = useState<OrderDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [preset, setPreset] = useState<PresetChoice>('next_milestone')
  const [customAmountInput, setCustomAmountInput] = useState('')
  const [provider, setProvider] = useState<CustomProvider>('paypal_ppcp')
  const [billing, setBilling] = useState<BillingAddressInput>(DEFAULT_BILLING)
  const [billingErrors, setBillingErrors] = useState<BillingValidationErrors>({})
  const [oceanBlocked, setOceanBlocked] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [conflictNeedsRefresh, setConflictNeedsRefresh] = useState(false)

  // Unified Order Center quote confirmation state
  const [confirmingQuote, setConfirmingQuote] = useState(false)
  const [quoteEvidenceInput, setQuoteEvidenceInput] = useState('')
  const [quoteFeedback, setQuoteFeedback] = useState<{
    kind: 'success' | 'danger' | 'warning'
    message: string
  } | null>(null)

  // Shipping copy feedback & client deliverable self-review state
  const [copiedTracking, setCopiedTracking] = useState(false)
  const trackingCopyTimerRef = useRef<number | null>(null)
  const [reviewingArtifactId, setReviewingArtifactId] = useState<string | null>(null)
  const [expandedRevisionId, setExpandedRevisionId] = useState<string | null>(null)
  const [expandedApproveNoteId, setExpandedApproveNoteId] = useState<string | null>(null)
  const [reviewDraftNotes, setReviewDraftNotes] = useState<Record<string, string>>({})
  const [reviewFeedback, setReviewFeedback] = useState<
    Record<string, { kind: 'success' | 'error'; message: string; needsRefresh?: boolean }>
  >({})

  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const submitSeqRef = useRef(0)
  const reviewSeqRef = useRef(0)
  const quoteSeqRef = useRef(0)
  const activeOrderIdRef = useRef(orderId)
  const activeCustomerIdRef = useRef(customer.id)
  const detailVersionRef = useRef<{ id: string; version: number } | null>(null)
  const actionIdempotencyKeysRef = useRef<Map<string, string>>(new Map())

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (trackingCopyTimerRef.current !== null) {
        window.clearTimeout(trackingCopyTimerRef.current)
        trackingCopyTimerRef.current = null
      }
    }
  }, [])

  const getOrCreateActionKey = useCallback(
    (
      attemptSlot: string,
      action: 'confirm_quote' | 'review_artifact',
      targetId: string
    ) => {
      const existing = actionIdempotencyKeysRef.current.get(attemptSlot)
      if (existing) return existing
      const created = createOrderActionIdempotencyKey(action, targetId)
      actionIdempotencyKeysRef.current.set(attemptSlot, created)
      return created
    },
    []
  )

  const clearActionKey = useCallback((attemptSlot: string) => {
    actionIdempotencyKeysRef.current.delete(attemptSlot)
  }, [])

  const resetReviewUiState = useCallback(() => {
    reviewSeqRef.current += 1
    quoteSeqRef.current += 1
    actionIdempotencyKeysRef.current.clear()
    setConfirmingQuote(false)
    setQuoteEvidenceInput('')
    setQuoteFeedback(null)
    setReviewingArtifactId(null)
    setExpandedRevisionId(null)
    setExpandedApproveNoteId(null)
    setReviewDraftNotes({})
    setReviewFeedback({})
    setCopiedTracking(false)
  }, [])

  const loadDetail = useCallback(
    async (options: { forceRefresh?: boolean } = {}) => {
      const seq = ++loadSeqRef.current
      const targetOrderId = orderId
      const requestCustomerId = activeCustomerIdRef.current
      activeOrderIdRef.current = targetOrderId

      setLoading(true)
      setLoadError(null)
      setPaymentError(null)
      setConflictNeedsRefresh(false)
      setOceanBlocked(false)

      try {
        const res = await fetchBffCustomOrderDetail(targetOrderId)
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeOrderIdRef.current !== targetOrderId ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        if (
          !options.forceRefresh &&
          !shouldApplyOrderSnapshot(detailVersionRef.current, res.order)
        ) {
          return
        }

        const ocDetail = await resolveCustomOrderCenterDetail(res.order)
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeOrderIdRef.current !== targetOrderId ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }

        detailVersionRef.current = {
          id: res.order.id,
          version: res.order.version,
        }
        setDetail(res)
        setOrderCenterDetail(ocDetail)

        const nextStage = res.stages.find((s) => s.shortfall_cents > 0)
        if (nextStage && nextStage.shortfall_cents < res.remaining_balance_cents) {
          setPreset('next_milestone')
          setCustomAmountInput(formatCentsToInput(nextStage.shortfall_cents))
        } else if (res.remaining_balance_cents > 0) {
          setPreset('full_balance')
          setCustomAmountInput(formatCentsToInput(res.remaining_balance_cents))
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeOrderIdRef.current !== targetOrderId ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        if (err instanceof StoreApiError && err.status === 401) {
          redirectToLogin('expired')
          return
        }
        setLoadError(describeAccountError(err))
      } finally {
        if (
          mountedRef.current &&
          loadSeqRef.current === seq &&
          activeCustomerIdRef.current === requestCustomerId
        ) {
          setLoading(false)
        }
      }
    },
    [orderId, redirectToLogin]
  )

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    submitSeqRef.current += 1
    detailVersionRef.current = null
    resetReviewUiState()
    activeOrderIdRef.current = orderId
    setDetail(null)
    setOrderCenterDetail(null)
    setLoadError(null)
    setPaymentError(null)
    setConflictNeedsRefresh(false)
    setOceanBlocked(false)
    setSubmitting(false)
    void loadDetail()
  }, [customer.id, orderId, loadDetail, resetReviewUiState])

  const nextUnmetStage = useMemo(
    () => detail?.stages.find((s) => s.shortfall_cents > 0) ?? null,
    [detail]
  )

  const selectedAmountCents = useMemo(() => {
    if (!detail) return null
    if (preset === 'next_milestone' && nextUnmetStage) {
      return Math.min(
        nextUnmetStage.shortfall_cents,
        detail.remaining_balance_cents
      )
    }
    if (preset === 'full_balance') {
      return detail.remaining_balance_cents
    }
    return parseMajorToCents(customAmountInput, {
      maxCents: detail.remaining_balance_cents,
    })
  }, [detail, preset, nextUnmetStage, customAmountInput])

  const customInputError = useMemo(() => {
    if (!detail || preset !== 'custom') return null
    if (!customAmountInput.trim()) return null
    const parsed = parseMajorToCents(customAmountInput)
    if (parsed === null) {
      return 'Enter a valid positive amount (e.g. 250.00 or 1,200.00).'
    }
    if (parsed > detail.remaining_balance_cents) {
      return `Amount cannot exceed the remaining balance of ${formatMoney(
        detail.remaining_balance_cents,
        detail.order.currency_code
      )}.`
    }
    return null
  }, [detail, preset, customAmountInput])

  const artifactsByStage = useMemo(() => {
    const groups = new Map<number, CustomerOrderDetailResponse['artifacts']>()
    for (const artifact of detail?.artifacts ?? []) {
      const list = groups.get(artifact.stage) ?? []
      list.push(artifact)
      groups.set(artifact.stage, list)
    }
    return groups
  }, [detail])

  const handleCopyTrackingNumber = async (trackingNo: string) => {
    const ok = await copyTrackingText(trackingNo)
    if (!ok || !mountedRef.current) return
    setCopiedTracking(true)
    if (trackingCopyTimerRef.current !== null) {
      window.clearTimeout(trackingCopyTimerRef.current)
    }
    trackingCopyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setCopiedTracking(false)
      }
      trackingCopyTimerRef.current = null
    }, 1800)
  }

  const handleConfirmQuote = async () => {
    const pendingQuote = orderCenterDetail?.custom?.pending_quote
    if (
      !orderCenterDetail ||
      !pendingQuote ||
      !orderCenterDetail.allowed_actions.includes('confirm_quote') ||
      confirmingQuote
    ) {
      return
    }

    const targetRouteOrderId = orderId
    const requestCustomerId = activeCustomerIdRef.current
    const medusaOrderId = orderCenterDetail.order_id
    const version = orderCenterDetail.version
    const normalizedEvidence = normalizeOrderCenterEvidence(quoteEvidenceInput)
    const attemptSlot = `confirm_quote:${medusaOrderId}:${version}:${pendingQuote.revision}`
    const idempotencyKey = getOrCreateActionKey(
      attemptSlot,
      'confirm_quote',
      `rev${pendingQuote.revision}`
    )

    const seq = ++quoteSeqRef.current
    setConfirmingQuote(true)
    setQuoteFeedback(null)

    try {
      await executeOrderCenterAction(medusaOrderId, {
        action: 'confirm_quote',
        version,
        idempotency_key: idempotencyKey,
        revision: pendingQuote.revision,
        ...(normalizedEvidence ? { evidence: normalizedEvidence } : {}),
      })

      if (
        !mountedRef.current ||
        quoteSeqRef.current !== seq ||
        activeOrderIdRef.current !== targetRouteOrderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }

      clearActionKey(attemptSlot)
      setQuoteEvidenceInput('')
      setQuoteFeedback({
        kind: 'success',
        message: 'Thank you. Your updated quote has been confirmed.',
      })
      void loadDetail({ forceRefresh: true })
      void refreshSession()
    } catch (err) {
      if (
        !mountedRef.current ||
        quoteSeqRef.current !== seq ||
        activeOrderIdRef.current !== targetRouteOrderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      if (isOrderCenterConflictError(err)) {
        clearActionKey(attemptSlot)
        setQuoteFeedback({
          kind: 'warning',
          message: describeOrderCenterError(err),
        })
        void loadDetail({ forceRefresh: true })
        return
      }
      setQuoteFeedback({
        kind: 'danger',
        message: describeAccountError(err),
      })
    } finally {
      if (
        mountedRef.current &&
        quoteSeqRef.current === seq &&
        activeCustomerIdRef.current === requestCustomerId
      ) {
        setConfirmingQuote(false)
      }
    }
  }

  const handleSubmitArtifactReview = async (
    artifactId: string,
    decision: ArtifactReviewDecision
  ) => {
    if (!detail || reviewingArtifactId) return
    const currentOrderId = detail.order.id
    const targetRouteOrderId = orderId
    const requestCustomerId = activeCustomerIdRef.current
    const useOrderCenter = Boolean(orderCenterDetail)

    if (
      useOrderCenter &&
      orderCenterDetail &&
      !orderCenterDetail.allowed_actions.includes('review_artifact')
    ) {
      return
    }

    const rawNote = (reviewDraftNotes[artifactId] ?? '').trim()
    const maxNoteLength = useOrderCenter ? ORDER_CENTER_EVIDENCE_MAX_LENGTH : 1000
    const normalizedOrderCenterEvidence = useOrderCenter
      ? normalizeOrderCenterEvidence(rawNote)
      : undefined

    if (
      decision === 'revision_requested' &&
      (useOrderCenter ? !normalizedOrderCenterEvidence : !rawNote)
    ) {
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: 'Please share the adjustments you would like before requesting a revision.',
        },
      }))
      return
    }
    if (rawNote.length > maxNoteLength) {
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: `Your review note must be ${maxNoteLength.toLocaleString('en-US')} characters or fewer.`,
        },
      }))
      return
    }

    const seq = ++reviewSeqRef.current
    loadSeqRef.current += 1
    setLoading(false)
    setReviewingArtifactId(artifactId)
    setReviewFeedback((prev) => {
      const next = { ...prev }
      delete next[artifactId]
      return next
    })

    const attemptSlot =
      useOrderCenter && orderCenterDetail
        ? `review_artifact:${orderCenterDetail.order_id}:${orderCenterDetail.version}:${artifactId}:${decision}`
        : ''

    try {
      if (useOrderCenter && orderCenterDetail) {
        const idempotencyKey = getOrCreateActionKey(
          attemptSlot,
          'review_artifact',
          artifactId
        )
        await executeOrderCenterAction(orderCenterDetail.order_id, {
          action: 'review_artifact',
          version: orderCenterDetail.version,
          idempotency_key: idempotencyKey,
          artifact_id: artifactId,
          decision,
          ...(normalizedOrderCenterEvidence
            ? { evidence: normalizedOrderCenterEvidence }
            : {}),
        })

        if (
          !mountedRef.current ||
          reviewSeqRef.current !== seq ||
          activeOrderIdRef.current !== targetRouteOrderId ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }

        clearActionKey(attemptSlot)
        setExpandedRevisionId((prev) => (prev === artifactId ? null : prev))
        setExpandedApproveNoteId((prev) => (prev === artifactId ? null : prev))
        setReviewDraftNotes((prev) => {
          const next = { ...prev }
          delete next[artifactId]
          return next
        })
        setReviewFeedback((prev) => ({
          ...prev,
          [artifactId]: {
            kind: 'success',
            message:
              decision === 'approved'
                ? 'Thank you. Your approval has been recorded with the studio.'
                : 'Your revision notes have been shared with your studio designer.',
          },
        }))
        void loadDetail({ forceRefresh: true })
        void refreshSession()
        return
      }

      const updated = await reviewBffOrderArtifact(
        currentOrderId,
        artifactId,
        {
          decision,
          ...(rawNote ? { review_note: rawNote } : {}),
        }
      )

      if (
        !mountedRef.current ||
        reviewSeqRef.current !== seq ||
        activeOrderIdRef.current !== targetRouteOrderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }

      if (shouldApplyOrderSnapshot(detailVersionRef.current, updated.order)) {
        loadSeqRef.current += 1
        setLoading(false)
        detailVersionRef.current = {
          id: updated.order.id,
          version: updated.order.version,
        }
        setDetail({
          can_ship: updated.can_ship,
          ship_blocked_reason: updated.ship_blocked_reason,
          order: updated.order,
          stages: updated.stages,
          remaining_balance_cents: updated.remaining_balance_cents,
          artifacts: updated.artifacts,
        })
      }
      setExpandedRevisionId((prev) => (prev === artifactId ? null : prev))
      setExpandedApproveNoteId((prev) => (prev === artifactId ? null : prev))
      setReviewDraftNotes((prev) => {
        const next = { ...prev }
        delete next[artifactId]
        return next
      })
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'success',
          message:
            decision === 'approved'
              ? 'Thank you. Your approval has been recorded with the studio.'
              : 'Your revision notes have been shared with your studio designer.',
        },
      }))
      void refreshSession()
    } catch (err) {
      if (
        !mountedRef.current ||
        reviewSeqRef.current !== seq ||
        activeOrderIdRef.current !== targetRouteOrderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      if (useOrderCenter && isOrderCenterConflictError(err)) {
        if (attemptSlot) clearActionKey(attemptSlot)
        setReviewFeedback((prev) => ({
          ...prev,
          [artifactId]: {
            kind: 'error',
            message: describeOrderCenterError(err),
            needsRefresh: true,
          },
        }))
        void loadDetail({ forceRefresh: true })
        return
      }
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: describeAccountError(err),
          needsRefresh: err instanceof StoreApiError && err.status === 409,
        },
      }))
    } finally {
      if (
        mountedRef.current &&
        reviewSeqRef.current === seq &&
        activeCustomerIdRef.current === requestCustomerId
      ) {
        setReviewingArtifactId((prev) => (prev === artifactId ? null : prev))
      }
    }
  }

  const handlePayNow = async () => {
    if (!detail || submitting) return
    const currentDetail = detail
    const currentOrderId = currentDetail.order.id
    const requestCustomerId = activeCustomerIdRef.current
    const currentProvider = provider
    const currentBilling = { ...billing }
    const snapshotAmountCents = selectedAmountCents

    setPaymentError(null)
    setConflictNeedsRefresh(false)
    setBillingErrors({})

    if (!snapshotAmountCents || snapshotAmountCents <= 0) {
      setPaymentError('Please enter a valid payment amount.')
      return
    }
    if (snapshotAmountCents > currentDetail.remaining_balance_cents) {
      setPaymentError('The payment amount exceeds your remaining order balance.')
      return
    }
    if (isOceanProvider(currentProvider)) {
      if (oceanBlocked) {
        setPaymentError(
          'Credit Card and Apple Pay are unavailable for this payment amount. Please select PayPal.'
        )
        return
      }
      const fieldErrors = validateBillingAddressFields(currentBilling)
      if (Object.keys(fieldErrors).length > 0) {
        setBillingErrors(fieldErrors)
        setPaymentError(
          Object.values(fieldErrors)[0] ?? 'Please review your billing address.'
        )
        return
      }
    }

    const paymentMode: PaymentMode =
      snapshotAmountCents === currentDetail.remaining_balance_cents
        ? 'full'
        : 'partial'

    const fingerprint = JSON.stringify({
      order_id: currentOrderId,
      version: currentDetail.order.version,
      amount_cents: snapshotAmountCents,
      provider: currentProvider,
      paymentMode,
      ...(isOceanProvider(currentProvider)
        ? { billing_hash: hashBillingAddress(currentBilling) }
        : {}),
    })

    let idempotencyKey: string
    let returnRef: string
    let returnPath: string
    try {
      assertSessionStorageAvailable()
      const attempt = getOrCreatePaymentAttempt(
        `order:${currentOrderId}`,
        fingerprint
      )
      idempotencyKey = attempt.idempotencyKey
      returnRef = attempt.returnRef
      returnPath = buildSafeReturnPath('order', undefined, {
        orderId: currentOrderId,
      })
    } catch (err) {
      setPaymentError(describeStoreError(err))
      return
    }

    const seq = ++submitSeqRef.current
    setSubmitting(true)

    try {
      const intent = await createBffOrderPaymentIntent(currentOrderId, {
        payment_provider: currentProvider,
        payment_mode: paymentMode,
        currency_code: currentDetail.order.currency_code,
        amount_cents: snapshotAmountCents,
        expected_version: currentDetail.order.version,
        idempotency_key: idempotencyKey,
        return_path: returnPath,
        ...(isOceanProvider(currentProvider)
          ? { billing_address: currentBilling }
          : {}),
      })

      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeOrderIdRef.current !== orderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }

      if (
        intent.status === 'expired' ||
        intent.status === 'cancelled' ||
        intent.status === 'failed'
      ) {
        clearPaymentAttempt(`order:${currentOrderId}`, { returnRef })
        setPaymentError(
          'Your previous checkout session expired before completion. Please click Pay again to start a fresh secure session.'
        )
        return
      }

      const effectiveRef = intent.return_ref?.trim() || returnRef

      savePaymentContext({
        intent_id: intent.id,
        intent_no: intent.intent_no,
        ref: effectiveRef,
        attempt_ref: returnRef,
        target: 'order',
        order_id: currentOrderId,
        order_no: currentDetail.order.order_no,
        amount_cents: intent.amount_cents,
        currency_code: intent.currency_code,
        payment_provider: intent.payment_provider,
        created_at: new Date().toISOString(),
      })

      if (
        intent.status === 'settled' ||
        intent.status === 'captured_pending_allocation' ||
        intent.status === 'unallocated_needs_refund'
      ) {
        window.location.assign(
          `/pay/return?ref=${encodeURIComponent(effectiveRef)}&target=order&intent_id=${encodeURIComponent(intent.id)}&order_id=${encodeURIComponent(currentOrderId)}`
        )
        return
      }

      if (intent.status === 'pending_gateway') {
        if (isOceanProvider(intent.payment_provider)) {
          if (
            intent.session?.mode === 'hosted' &&
            intent.session.action_url &&
            intent.session.fields
          ) {
            submitOceanCheckoutForm(intent.session.fields, {
              mode: intent.session.mode,
              actionUrl: intent.session.action_url,
            })
            return
          }
        } else {
          const approvalUrl = intent.session?.approval_url
          if (approvalUrl) {
            if (!isAllowedPaypalEndpoint(approvalUrl)) {
              throw new Error(
                'Blocked unverified PayPal checkout URL from payment session.'
              )
            }
            window.location.assign(approvalUrl)
            return
          }
        }
      }

      setPaymentError(
        'Your checkout session is not ready yet. Please wait a moment and try again.'
      )
    } catch (err) {
      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeOrderIdRef.current !== orderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError) {
        if (err.status === 401) {
          redirectToLogin('expired')
          return
        }
        if (err.code === 'OCEAN_LIMIT_EXCEEDED') {
          setOceanBlocked(true)
          setProvider('paypal_ppcp')
        }
        if (err.status === 409) {
          clearPaymentAttempt(`order:${currentOrderId}`, { returnRef })
          setConflictNeedsRefresh(true)
        }
      }
      setPaymentError(describeStoreError(err))
    } finally {
      if (mountedRef.current && submitSeqRef.current === seq) {
        setSubmitting(false)
      }
    }
  }

  const order = detail?.order
  const orderCenterUnpriced = Boolean(
    orderCenterDetail &&
      (orderCenterDetail.amounts === null || orderCenterDetail.minor_digits === null)
  )
  const grandTotal = orderCenterDetail?.amounts
    ? orderCenterDetail.amounts.total_minor
    : order
      ? order.product_total_cents + order.shipping_fee_cents
      : 0
  const netPaid = orderCenterDetail?.amounts
    ? orderCenterDetail.amounts.net_minor
    : order
      ? Math.max(0, order.paid_total_cents - order.refunded_total_cents)
      : 0
  const authoritativeRemaining = orderCenterDetail?.amounts
    ? orderCenterDetail.amounts.due_minor
    : detail?.remaining_balance_cents ?? 0
  const progressPct =
    !orderCenterUnpriced && grandTotal > 0
      ? Math.min(100, Math.round((netPaid / grandTotal) * 100))
      : 0
  const canPayByCustomLedger =
    Boolean(detail && order) &&
    detail!.remaining_balance_cents > 0 &&
    order!.status !== 'cancelled' &&
    order!.status !== 'completed' &&
    order!.status !== 'shipped'
  const canPay = orderCenterDetail
    ? canPayByCustomLedger &&
      !orderCenterUnpriced &&
      orderCenterDetail.allowed_actions.includes('pay')
    : canPayByCustomLedger
  const paymentPausedByOrderCenter = Boolean(
    orderCenterDetail &&
      canPayByCustomLedger &&
      !canPay
  )
  const pendingQuote = orderCenterDetail?.custom?.pending_quote ?? null
  const canConfirmQuote = Boolean(
    orderCenterDetail &&
      pendingQuote &&
      orderCenterDetail.allowed_actions.includes('confirm_quote')
  )
  const showShippingCard = Boolean(
    order &&
      (order.status === 'shipped' ||
        order.status === 'completed' ||
        order.shipping_carrier ||
        order.tracking_number)
  )
  const safeTrackingUrl = order?.tracking_url
    ? toSafeHttpUrl(order.tracking_url)
    : null
  const heroStatus = order ? orderStatusBadge(order) : null
  const currencySymbol = getCurrencySymbol(order?.currency_code)
  const ocPaymentBadge = orderCenterDetail
    ? formatPaymentStatusBadge(orderCenterDetail.payment_status)
    : null
  const ocRefundBadge = orderCenterDetail
    ? formatRefundStatusBadge(orderCenterDetail.refund_status)
    : null
  const ocFulfillmentBadge = orderCenterDetail
    ? formatFulfillmentStatusBadge(orderCenterDetail.fulfillment_status)
    : null
  const reviewMaxNoteLength = orderCenterDetail
    ? ORDER_CENTER_EVIDENCE_MAX_LENGTH
    : 1000

  return (
    <>
      {loading && !detail ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
          <p className="text-sm text-[#595959]">
            Loading your custom piece timeline…
          </p>
        </Card>
      ) : loadError || !detail || !order ? (
        <Card padding="lg" className="mx-auto max-w-xl text-center space-y-4">
          <h1 className="text-2xl font-bold text-[#0B0B0B]">
            Unable to Load Custom Order
          </h1>
          <p className="text-sm text-[#595959]">
            {loadError || 'This custom order could not be found on your account.'}
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <Button variant="secondary" onClick={() => void loadDetail()}>
              Retry
            </Button>
            <ButtonLink href="/account/custom-orders" variant="primary">
              Back to My Orders
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/account/custom-orders"
              className="text-xs font-medium text-[#595959] hover:text-[#0B0B0B]"
            >
              ← Back to My Custom Orders
            </Link>
            <button
              type="button"
              onClick={() => void loadDetail({ forceRefresh: true })}
              disabled={
                loading ||
                submitting ||
                confirmingQuote ||
                Boolean(reviewingArtifactId)
              }
              className="text-xs font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
            >
              {loading ? 'Refreshing…' : 'Refresh Latest Progress'}
            </button>
          </div>

          {/* Hero Order Summary */}
          <Card padding="lg" className="space-y-6 border-[#E5E2DC]">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959] tabular-nums">
                    {order.order_no}
                  </span>
                  {heroStatus ? (
                    <Badge variant={heroStatus.variant}>{heroStatus.label}</Badge>
                  ) : null}
                  {order.bundle_group_no ? (
                    <Badge variant="neutral">Suite {order.bundle_group_no}</Badge>
                  ) : null}
                  <Badge variant="success">
                    Physical Fine Jewelry · Insured Delivery
                  </Badge>
                </div>
                {ocPaymentBadge && ocRefundBadge && ocFulfillmentBadge ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Badge variant={ocPaymentBadge.variant}>
                      Payment: {ocPaymentBadge.label}
                    </Badge>
                    <Badge variant={ocRefundBadge.variant}>
                      Refund: {ocRefundBadge.label}
                    </Badge>
                    <Badge variant={ocFulfillmentBadge.variant}>
                      Fulfillment: {ocFulfillmentBadge.label}
                    </Badge>
                  </div>
                ) : null}
                <h1 className="text-2xl sm:text-4xl font-bold text-[#0B0B0B]">
                  {order.title}
                </h1>
                <p className="text-xs text-[#737373]">
                  Studio Reference SKU: {order.sku}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-4 sm:gap-6 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 shrink-0">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Total Piece
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B] tabular-nums">
                    {orderCenterUnpriced ? (
                      <span className="text-sm font-semibold text-[#92400E]">
                        {UNDER_REVIEW_AMOUNT_LABEL}
                      </span>
                    ) : orderCenterDetail ? (
                      formatOrderAmountField(orderCenterDetail, 'total_minor')
                    ) : (
                      <MoneyText
                        cents={grandTotal}
                        currencyCode={order.currency_code}
                      />
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Paid to Date
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#15803D] tabular-nums">
                    {orderCenterUnpriced ? (
                      <span className="text-sm font-semibold text-[#92400E]">
                        {UNDER_REVIEW_AMOUNT_LABEL}
                      </span>
                    ) : orderCenterDetail ? (
                      formatOrderAmountField(orderCenterDetail, 'net_minor')
                    ) : (
                      <MoneyText
                        cents={netPaid}
                        currencyCode={order.currency_code}
                      />
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Remaining
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B] tabular-nums">
                    {orderCenterUnpriced ? (
                      <span className="text-sm font-semibold text-[#92400E]">
                        {UNDER_REVIEW_AMOUNT_LABEL}
                      </span>
                    ) : orderCenterDetail ? (
                      formatOrderAmountField(orderCenterDetail, 'due_minor')
                    ) : (
                      <MoneyText
                        cents={authoritativeRemaining}
                        currencyCode={order.currency_code}
                      />
                    )}
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#595959]">
                <span>Overall Funding Progress</span>
                <span className="font-semibold text-[#0B0B0B] tabular-nums">
                  {orderCenterUnpriced ? UNDER_REVIEW_AMOUNT_LABEL : `${progressPct}% funded`}
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[#F7F6F3] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#0B0B0B] transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </Card>

          {/* Pending Quote Confirmation Card (driven strictly by Order Center) */}
          {(pendingQuote || quoteFeedback) ? (
            <Card
              padding="md"
              data-testid="quote-confirmation-card"
              className="space-y-4 border-[#C9A96E] bg-[#F7F6F3]"
            >
              {pendingQuote && orderCenterDetail?.custom ? (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9A783A]">
                        Updated Quote Proposal
                      </p>
                      <h2 className="text-xl font-bold text-[#0B0B0B]">
                        Confirm Quote Revision #{pendingQuote.revision}
                      </h2>
                      <p className="text-xs sm:text-sm text-[#595959]">
                        Your jewelry advisor has prepared an updated quote for this bespoke piece. Please review the updated total and confirm to apply it.
                      </p>
                    </div>
                    <Badge variant="warning">Revision #{pendingQuote.revision}</Badge>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                        Current Confirmed Total
                      </p>
                      <p className="text-lg font-bold text-[#0B0B0B] tabular-nums">
                        {formatMinorMoney(
                          orderCenterDetail.custom.product_minor +
                            orderCenterDetail.custom.shipping_minor,
                          orderCenterDetail.currency_code,
                          orderCenterDetail.minor_digits
                        )}
                      </p>
                      <p className="text-xs text-[#595959] tabular-nums">
                        Piece{' '}
                        {formatMinorMoney(
                          orderCenterDetail.custom.product_minor,
                          orderCenterDetail.currency_code,
                          orderCenterDetail.minor_digits
                        )}{' '}
                        + Delivery{' '}
                        {orderCenterDetail.custom.shipping_minor === 0
                          ? 'Complimentary'
                          : formatMinorMoney(
                              orderCenterDetail.custom.shipping_minor,
                              orderCenterDetail.currency_code,
                              orderCenterDetail.minor_digits
                            )}
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#0B0B0B] bg-white p-4 space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#9A783A]">
                        Proposed Updated Total
                      </p>
                      <p className="text-lg font-bold text-[#0B0B0B] tabular-nums">
                        {formatMinorMoney(
                          pendingQuote.product_minor +
                            pendingQuote.shipping_minor,
                          orderCenterDetail.currency_code,
                          orderCenterDetail.minor_digits
                        )}
                      </p>
                      <p className="text-xs text-[#595959] tabular-nums">
                        Piece{' '}
                        {formatMinorMoney(
                          pendingQuote.product_minor,
                          orderCenterDetail.currency_code,
                          orderCenterDetail.minor_digits
                        )}{' '}
                        + Delivery{' '}
                        {pendingQuote.shipping_minor === 0
                          ? 'Complimentary'
                          : formatMinorMoney(
                              pendingQuote.shipping_minor,
                              orderCenterDetail.currency_code,
                              orderCenterDetail.minor_digits
                            )}
                      </p>
                    </div>
                  </div>
                </>
              ) : null}

              {quoteFeedback ? (
                <Alert variant={quoteFeedback.kind}>
                  {quoteFeedback.message}
                </Alert>
              ) : null}

              {pendingQuote ? (
                canConfirmQuote ? (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <input
                        type="text"
                        aria-label="Optional confirmation note"
                        data-testid="quote-evidence-input"
                        maxLength={ORDER_CENTER_EVIDENCE_MAX_LENGTH}
                        disabled={confirmingQuote}
                        value={quoteEvidenceInput}
                        onChange={(e) => setQuoteEvidenceInput(e.target.value)}
                        placeholder="Optional confirmation note for your advisor…"
                        className="flex-1 rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2 text-xs text-[#0B0B0B] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        data-testid="confirm-quote-btn"
                        loading={confirmingQuote}
                        disabled={loading || submitting || Boolean(reviewingArtifactId)}
                        onClick={() => void handleConfirmQuote()}
                        className="shrink-0"
                      >
                        {confirmingQuote
                          ? 'Confirming Quote…'
                          : 'Confirm Updated Quote'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#595959]">
                    This quote update is currently being reviewed by our studio before confirmation.
                  </p>
                )
              ) : null}
            </Card>
          ) : null}

          {/* Shipping & Tracking Card */}
          {showShippingCard ? (
            <Card
              padding="md"
              className={`space-y-5 ${
                order.status === 'shipped' ? 'border-[#0B0B0B]' : 'border-[#E5E5E5]'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E5E5] pb-4">
                <div>
                  <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
                    Insured Courier Delivery
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5">
                    <h2 className="text-xl sm:text-2xl font-bold text-[#0B0B0B]">
                      Shipping &amp; Tracking
                    </h2>
                    <Badge
                      variant={order.status === 'completed' ? 'success' : 'dark'}
                    >
                      {order.status === 'completed'
                        ? '✓ Delivered & Signed'
                        : 'In Transit'}
                    </Badge>
                  </div>
                </div>
                {safeTrackingUrl ? (
                  <a
                    href={safeTrackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClassName({
                      variant: 'primary',
                      size: 'sm',
                      className: 'shrink-0',
                    })}
                  >
                    Track Package ↗
                  </a>
                ) : null}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-3.5">
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Carrier
                  </p>
                  <p className="mt-1 font-semibold text-[#0B0B0B]">
                    {order.shipping_carrier || 'Insured Fine Jewelry Courier'}
                  </p>
                </div>

                <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-3.5 sm:col-span-2 lg:col-span-1">
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Tracking Number
                  </p>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono text-xs sm:text-sm font-semibold text-[#0B0B0B] truncate">
                      {order.tracking_number || '—'}
                    </span>
                    {order.tracking_number ? (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyTrackingNumber(order.tracking_number!)
                        }
                        className="shrink-0 rounded-full border border-[#0B0B0B] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-colors cursor-pointer"
                      >
                        {copiedTracking ? 'Copied ✓' : 'Copy'}
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-3.5">
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Dispatched
                  </p>
                  <p className="mt-1 font-semibold text-[#0B0B0B] tabular-nums">
                    {formatDateTime(order.shipped_at)}
                  </p>
                </div>

                <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-3.5">
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    {order.completed_at ? 'Delivered & Completed' : 'Delivery Status'}
                  </p>
                  <p className="mt-1 font-semibold text-[#0B0B0B] tabular-nums">
                    {order.completed_at
                      ? formatDateTime(order.completed_at)
                      : 'Signature Required on Arrival'}
                  </p>
                </div>
              </div>
            </Card>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Column: 4-Stage Timeline, Deliverables Gallery, Payment Summary */}
            <div className="lg:col-span-7 space-y-8">
              <Card padding="md" className="space-y-5">
                <div>
                  <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
                    Four-Stage Craftsmanship Journey
                  </p>
                  <h2 className="mt-1 text-2xl font-bold text-[#0B0B0B]">
                    Studio Milestones &amp; Progress
                  </h2>
                </div>
                <StageTimeline
                  stages={detail.stages}
                  currencyCode={order.currency_code}
                  currentStage={order.current_stage}
                  stageStarted={order.stage_started}
                  orderStatus={order.status}
                />
              </Card>

              {/* Deliverables Gallery */}
              <Card padding="md" className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
                      Complimentary Previews &amp; Inspection
                    </p>
                    <h2 className="mt-1 text-2xl font-bold text-[#0B0B0B]">
                      Design &amp; Production Deliverables
                    </h2>
                  </div>
                  <span className="text-xs text-[#737373] tabular-nums">
                    {detail.artifacts.length} item
                    {detail.artifacts.length === 1 ? '' : 's'}
                  </span>
                </div>

                {detail.artifacts.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#D4D4D4] bg-[#F6F6F6] p-6 text-center space-y-1.5">
                    <p className="text-sm font-semibold text-[#0B0B0B]">
                      Studio Previews Coming Soon
                    </p>
                    <p className="text-xs text-[#595959]">
                      As your designer completes concept sketches, 3D CAD views, and bench inspection videos, they will appear here for your review.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {[1, 2, 3, 4].map((stageNo) => {
                      const list = artifactsByStage.get(stageNo)
                      if (!list || list.length === 0) return null
                      return (
                        <div key={stageNo} className="space-y-3">
                          <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                            Stage {stageNo} Deliverables
                          </h3>
                          <div className="space-y-4">
                            {list.map((artifact) => {
                              const safeUrls = (artifact.media_urls ?? [])
                                .map((u) => toSafeHttpUrl(u))
                                .filter((u): u is string => u !== null)
                              const reviewStatus = resolveArtifactReviewStatus(artifact)
                              const reviewedAt =
                                artifact.reviewed_at ?? artifact.customer_confirmed_at
                              const channelNote =
                                artifact.review_channel === 'customer_self'
                                  ? 'Confirmed by you'
                                  : artifact.review_channel === 'staff_proxy'
                                    ? 'Confirmed via concierge'
                                    : null
                              const canSelfReview = orderCenterDetail
                                ? orderCenterDetail.allowed_actions.includes(
                                    'review_artifact'
                                  ) && reviewStatus === 'pending_review'
                                : order.status === 'active' &&
                                  reviewStatus === 'pending_review'
                              const reviewPausedByServer = Boolean(
                                orderCenterDetail &&
                                  order.status === 'active' &&
                                  reviewStatus === 'pending_review' &&
                                  !orderCenterDetail.allowed_actions.includes(
                                    'review_artifact'
                                  )
                              )
                              const isSubmittingThis =
                                reviewingArtifactId === artifact.id
                              const isRevisionExpanded =
                                expandedRevisionId === artifact.id
                              const isApproveNoteExpanded =
                                expandedApproveNoteId === artifact.id
                              const draftNote = reviewDraftNotes[artifact.id] ?? ''
                              const feedback = reviewFeedback[artifact.id]

                              return (
                                <div
                                  key={artifact.id}
                                  className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6]/70 p-4 space-y-3.5"
                                >
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div>
                                      <p className="text-sm font-semibold text-[#0B0B0B]">
                                        {artifact.title}
                                      </p>
                                      <p className="text-xs text-[#737373]">
                                        {ARTIFACT_KIND_LABELS[artifact.kind] ??
                                          'Studio Deliverable'}
                                      </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {reviewStatus === 'approved' ? (
                                        <Badge variant="success">
                                          ✓ Approved
                                        </Badge>
                                      ) : reviewStatus === 'revision_requested' ? (
                                        <Badge variant="danger">
                                          Revision Requested
                                        </Badge>
                                      ) : (
                                        <Badge variant="warning">
                                          Ready for Your Review
                                        </Badge>
                                      )}
                                    </div>
                                  </div>

                                  {safeUrls.length > 0 ? (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                      {safeUrls.map((safeUrl, idx) => (
                                        <div
                                          key={`${artifact.id}-${idx}`}
                                          className="rounded-lg border border-[#E5E5E5] bg-white overflow-hidden"
                                        >
                                          {isVideoMediaUrl(safeUrl) ? (
                                            <video
                                              src={safeUrl}
                                              controls
                                              preload="metadata"
                                              className="w-full max-h-56 bg-black"
                                            />
                                          ) : isImageMediaUrl(safeUrl) ? (
                                            <a
                                              href={safeUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="block"
                                            >
                                              {/* eslint-disable-next-line @next/next/no-img-element */}
                                              <img
                                                src={safeUrl}
                                                alt={`${artifact.title} preview ${idx + 1}`}
                                                className="w-full h-44 object-cover hover:opacity-95 transition-opacity"
                                              />
                                            </a>
                                          ) : null}
                                          <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                                            <span className="text-[#737373] whitespace-nowrap shrink-0 tabular-nums">
                                              Preview {idx + 1}
                                            </span>
                                            <a
                                              href={safeUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="font-semibold text-[#0B0B0B] hover:underline whitespace-nowrap shrink-0"
                                            >
                                              Full View ↗
                                            </a>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <p className="text-xs text-[#737373]">
                                      No external preview links attached.
                                    </p>
                                  )}

                                  {/* Review Metadata Summary (when decided) */}
                                  {reviewStatus !== 'pending_review' ? (
                                    <div className="rounded-lg border border-[#E5E5E5] bg-white px-3.5 py-2.5 text-xs space-y-1">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-[#595959]">
                                        <span className="font-medium text-[#0B0B0B]">
                                          {channelNote ||
                                            (reviewStatus === 'approved'
                                              ? 'Approved'
                                              : 'Revision requested')}
                                        </span>
                                        {reviewedAt ? (
                                          <span className="tabular-nums text-[#737373]">
                                            {formatDateTime(reviewedAt)}
                                          </span>
                                        ) : null}
                                      </div>
                                      {artifact.review_note ? (
                                        <p className="text-[#595959] leading-relaxed">
                                          Your note: {artifact.review_note}
                                        </p>
                                      ) : null}
                                    </div>
                                  ) : null}

                                  {feedback ? (
                                    <Alert
                                      variant={
                                        feedback.kind === 'success'
                                          ? 'success'
                                          : 'danger'
                                      }
                                      action={
                                        feedback.needsRefresh ? (
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            loading={loading}
                                            disabled={Boolean(reviewingArtifactId)}
                                              onClick={() =>
                                                void loadDetail({ forceRefresh: true })
                                              }
                                            >
                                              Refresh Order
                                            </Button>
                                          ) : undefined
                                        }
                                      >
                                        {feedback.message}
                                      </Alert>
                                    ) : null}

                                    {reviewPausedByServer ? (
                                      <div className="rounded-xl border border-[#E5E2DC] bg-white px-4 py-3 text-xs text-[#595959]">
                                        Design review is currently paused while your order is being updated.
                                      </div>
                                    ) : null}

                                    {/* Customer Self-Review Actions (respects server allowed_actions) */}
                                    {canSelfReview ? (
                                      <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3">
                                        {isRevisionExpanded ? (
                                          <div className="space-y-3">
                                            <div className="flex items-center justify-between gap-2">
                                              <label
                                                htmlFor={`revision-note-${artifact.id}`}
                                                className="text-xs font-semibold text-[#0B0B0B]"
                                              >
                                                Requested Revisions *
                                              </label>
                                              <span className="text-[11px] text-[#737373] tabular-nums">
                                                {draftNote.length} / {reviewMaxNoteLength}
                                              </span>
                                            </div>
                                            <textarea
                                              id={`revision-note-${artifact.id}`}
                                              rows={3}
                                              maxLength={reviewMaxNoteLength}
                                            disabled={Boolean(reviewingArtifactId)}
                                            value={draftNote}
                                            onChange={(e) =>
                                              setReviewDraftNotes((prev) => ({
                                                ...prev,
                                                [artifact.id]: e.target.value,
                                              }))
                                            }
                                            placeholder="Share the adjustments you would like your designer to make (e.g., slimmer band profile, lower gallery height)…"
                                            className="w-full rounded-xl border border-[#E5E5E5] bg-white px-3.5 py-2.5 text-sm text-[#0B0B0B] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F6F6F6]"
                                          />
                                          <div className="flex flex-wrap items-center justify-end gap-2">
                                            <Button
                                              variant="ghost"
                                              size="sm"
                                              disabled={Boolean(reviewingArtifactId)}
                                              onClick={() => {
                                                setExpandedRevisionId(null)
                                                setReviewFeedback((prev) => {
                                                  const next = { ...prev }
                                                  delete next[artifact.id]
                                                  return next
                                                })
                                              }}
                                            >
                                              Cancel
                                            </Button>
                                            <Button
                                              variant="primary"
                                              size="sm"
                                              loading={isSubmittingThis}
                                              disabled={
                                                Boolean(reviewingArtifactId) &&
                                                !isSubmittingThis
                                              }
                                              onClick={() =>
                                                void handleSubmitArtifactReview(
                                                  artifact.id,
                                                  'revision_requested'
                                                )
                                              }
                                            >
                                              Submit Revision Request
                                            </Button>
                                          </div>
                                        </div>
                                      ) : (
                                        <div className="space-y-3">
                                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                            <p className="text-xs text-[#595959]">
                                              Review this preview to approve your piece for the next studio milestone or request adjustments.
                                            </p>
                                            <button
                                              type="button"
                                              disabled={Boolean(reviewingArtifactId)}
                                              onClick={() =>
                                                setExpandedApproveNoteId((prev) =>
                                                  prev === artifact.id ? null : artifact.id
                                                )
                                              }
                                              className="shrink-0 text-left sm:text-right text-[11px] font-medium text-[#595959] underline underline-offset-4 hover:text-[#0B0B0B] disabled:opacity-45 cursor-pointer"
                                            >
                                              {isApproveNoteExpanded
                                                ? 'Hide note'
                                                : 'Add optional note'}
                                            </button>
                                          </div>

                                            {isApproveNoteExpanded ? (
                                              <input
                                                type="text"
                                                maxLength={reviewMaxNoteLength}
                                              disabled={Boolean(reviewingArtifactId)}
                                              value={draftNote}
                                              onChange={(e) =>
                                                setReviewDraftNotes((prev) => ({
                                                  ...prev,
                                                  [artifact.id]: e.target.value,
                                                }))
                                              }
                                              placeholder="Optional note for your studio designer…"
                                              className="w-full rounded-xl border border-[#E5E5E5] bg-white px-3.5 py-2 text-xs text-[#0B0B0B] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F6F6F6]"
                                            />
                                          ) : null}

                                          <div className="flex flex-wrap items-center gap-2.5">
                                            <Button
                                              variant="primary"
                                              size="sm"
                                              loading={isSubmittingThis}
                                              disabled={
                                                Boolean(reviewingArtifactId) &&
                                                !isSubmittingThis
                                              }
                                              onClick={() =>
                                                void handleSubmitArtifactReview(
                                                  artifact.id,
                                                  'approved'
                                                )
                                              }
                                            >
                                              Approve Design
                                            </Button>
                                            <Button
                                              variant="secondary"
                                              size="sm"
                                              disabled={Boolean(reviewingArtifactId)}
                                              onClick={() => {
                                                setExpandedApproveNoteId(null)
                                                setExpandedRevisionId(artifact.id)
                                                setReviewFeedback((prev) => {
                                                  const next = { ...prev }
                                                  delete next[artifact.id]
                                                  return next
                                                })
                                              }}
                                            >
                                              Request Revision
                                            </Button>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  ) : null}
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </Card>

              {/* Public Projection Payment Summary */}
              <Card padding="md" className="space-y-5">
                <div>
                  <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
                    Balance Overview
                  </p>
                  <h2 className="mt-1 text-2xl font-bold text-[#0B0B0B]">
                    Payment Summary
                  </h2>
                </div>

                <div className="rounded-xl border border-[#E5E5E5] divide-y divide-[#E5E5E5] text-sm overflow-hidden">
                  <div className="px-4 py-3 flex justify-between gap-3">
                    <span className="text-[#595959]">
                      Handcrafted Fine Jewelry Piece
                    </span>
                    <span className="font-semibold text-[#0B0B0B]">
                      <MoneyText
                        cents={order.product_total_cents}
                        currencyCode={order.currency_code}
                      />
                    </span>
                  </div>
                  <div className="px-4 py-3 flex justify-between gap-3">
                    <span className="text-[#595959]">
                      Insured Physical Delivery
                    </span>
                    <span className="font-semibold text-[#0B0B0B]">
                      {order.shipping_fee_cents === 0 ? (
                        'Complimentary'
                      ) : (
                        <MoneyText
                          cents={order.shipping_fee_cents}
                          currencyCode={order.currency_code}
                        />
                      )}
                    </span>
                  </div>
                  <div className="px-4 py-3 flex justify-between gap-3">
                    <span className="text-[#595959]">
                      Confirmed Payments to Date
                    </span>
                    <span className="font-semibold text-[#15803D]">
                      <MoneyText
                        cents={order.paid_total_cents}
                        currencyCode={order.currency_code}
                      />
                    </span>
                  </div>
                  {order.refunded_total_cents > 0 ? (
                    <div className="px-4 py-3 flex justify-between gap-3">
                      <span className="text-[#595959]">Refunded Adjustments</span>
                      <span className="font-semibold text-[#B45309]">
                        -
                        <MoneyText
                          cents={order.refunded_total_cents}
                          currencyCode={order.currency_code}
                        />
                      </span>
                    </div>
                  ) : null}
                    <div className="px-4 py-3.5 bg-[#F7F6F3] flex justify-between gap-3 font-semibold">
                      <span className="text-[#0B0B0B]">Remaining Balance</span>
                      <span className="text-[#0B0B0B] tabular-nums">
                        {orderCenterUnpriced ? (
                          <span className="text-[#92400E]">
                            {UNDER_REVIEW_AMOUNT_LABEL}
                          </span>
                        ) : orderCenterDetail ? (
                          formatOrderAmountField(orderCenterDetail, 'due_minor')
                        ) : (
                          <MoneyText
                            cents={detail.remaining_balance_cents}
                            currencyCode={order.currency_code}
                          />
                        )}
                      </span>
                    </div>
                </div>
              </Card>
            </div>

            {/* Right Column: Flexible Payment Top-Up Panel */}
            <aside className="lg:col-span-5 lg:sticky lg:top-28 space-y-5">
              {canPay ? (
                <Card padding="md" className="space-y-6">
                  <div>
                    <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
                      Flexible Custom Payments
                    </p>
                    <h2 className="mt-1 text-xl sm:text-2xl font-bold text-[#0B0B0B]">
                      Make a Payment Toward This Piece
                    </h2>
                    <p className="mt-1 text-xs text-[#595959]">
                      Contribute toward your next milestone or settle your full remaining balance in one step.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    {nextUnmetStage &&
                    nextUnmetStage.shortfall_cents <
                      detail.remaining_balance_cents ? (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setPreset('next_milestone')
                          setOceanBlocked(false)
                          setPaymentError(null)
                        }}
                        className={`w-full text-left rounded-xl border p-3.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                          preset === 'next_milestone'
                            ? 'border-[#0B0B0B] bg-[#F6F6F6] ring-1 ring-[#0B0B0B]'
                            : 'border-[#E5E5E5] bg-white hover:border-[#0B0B0B]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[#0B0B0B]">
                            Pay Next Milestone (Stage {nextUnmetStage.stage_no})
                          </span>
                          <span className="text-sm font-bold text-[#0B0B0B]">
                            <MoneyText
                              cents={nextUnmetStage.shortfall_cents}
                              currencyCode={order.currency_code}
                            />
                          </span>
                        </div>
                        <p className="text-xs text-[#595959] mt-0.5">
                          Completes funding target for Stage{' '}
                          {nextUnmetStage.stage_no}
                        </p>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setPreset('full_balance')
                        setOceanBlocked(false)
                        setPaymentError(null)
                      }}
                      className={`w-full text-left rounded-xl border p-3.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                        preset === 'full_balance'
                          ? 'border-[#0B0B0B] bg-[#F6F6F6] ring-1 ring-[#0B0B0B]'
                          : 'border-[#E5E5E5] bg-white hover:border-[#0B0B0B]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[#0B0B0B]">
                          Pay Full Remaining Balance
                        </span>
                        <span className="text-sm font-bold text-[#0B0B0B]">
                          <MoneyText
                            cents={detail.remaining_balance_cents}
                            currencyCode={order.currency_code}
                          />
                        </span>
                      </div>
                      <p className="text-xs text-[#595959] mt-0.5">
                        Covers 100% of remaining piece &amp; insured shipping
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setPreset('custom')
                        setOceanBlocked(false)
                        setPaymentError(null)
                      }}
                      className={`w-full text-left rounded-xl border p-3.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                        preset === 'custom'
                          ? 'border-[#0B0B0B] bg-[#F6F6F6] ring-1 ring-[#0B0B0B]'
                          : 'border-[#E5E5E5] bg-white hover:border-[#0B0B0B]'
                      }`}
                    >
                      <span className="text-sm font-semibold text-[#0B0B0B]">
                        Custom Amount
                      </span>
                      <p className="text-xs text-[#595959] mt-0.5">
                        Choose any amount up to{' '}
                        <MoneyText
                          cents={detail.remaining_balance_cents}
                          currencyCode={order.currency_code}
                        />
                      </p>
                    </button>

                    {preset === 'custom' ? (
                      <div className="pt-1">
                        <Input
                          id="custom-topup-amount"
                          label={`Enter Amount (${order.currency_code.toUpperCase()})`}
                          type="text"
                          inputMode="decimal"
                          prefixText={currencySymbol}
                          value={customAmountInput}
                          onChange={(e) => {
                            setCustomAmountInput(e.target.value)
                            setOceanBlocked(false)
                            setPaymentError(null)
                          }}
                          placeholder="500.00"
                          error={customInputError}
                          disabled={submitting}
                          className="tabular-nums"
                        />
                      </div>
                    ) : null}
                  </div>

                  <div className="border-t border-[#E5E5E5] pt-5">
                    <PaymentMethodSelector
                      selectedProvider={provider}
                      onSelectProvider={(next) => {
                        setProvider(next)
                        setPaymentError(null)
                        setBillingErrors({})
                      }}
                      oceanBlocked={oceanBlocked}
                      billingAddress={billing}
                      onChangeBillingAddress={(next) => {
                        setBilling(next)
                        if (Object.keys(billingErrors).length > 0) {
                          setBillingErrors({})
                        }
                      }}
                      billingErrors={billingErrors}
                      disabled={submitting}
                    />
                  </div>

                  {paymentError ? (
                    <Alert
                      variant={conflictNeedsRefresh ? 'warning' : 'danger'}
                      action={
                        conflictNeedsRefresh ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={loading}
                            disabled={submitting}
                            onClick={() => void loadDetail()}
                          >
                            Refresh Latest Balance
                          </Button>
                        ) : undefined
                      }
                    >
                      {paymentError}
                    </Alert>
                  ) : null}

                  <Button
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={submitting}
                    disabled={
                      !selectedAmountCents ||
                      selectedAmountCents <= 0 ||
                      Boolean(customInputError)
                    }
                    onClick={handlePayNow}
                  >
                    {submitting
                      ? 'Connecting to Secure Gateway…'
                      : selectedAmountCents
                        ? `Pay ${formatMoney(
                            selectedAmountCents,
                            order.currency_code
                          )} Securely`
                        : 'Enter Payment Amount'}
                  </Button>
                </Card>
              ) : paymentPausedByOrderCenter ? (
                <Card
                  padding="md"
                  className="space-y-3 border-[#E5E2DC] bg-[#F7F6F3]"
                >
                  <Badge variant="warning">Payments Paused</Badge>
                  <h2 className="text-xl font-bold text-[#0B0B0B]">
                    {canConfirmQuote
                      ? 'Confirm Updated Quote First'
                      : 'Balance Under Review'}
                  </h2>
                  <p className="text-sm text-[#595959] leading-relaxed">
                    {canConfirmQuote
                      ? 'Please review and confirm the updated quote above before making your next payment.'
                      : 'Online payments are temporarily paused while your order quote or balance is being verified by our studio.'}
                  </p>
                </Card>
              ) : (
                <Card padding="md" className="space-y-3">
                  <Badge
                    variant={
                      order.status === 'cancelled'
                        ? 'neutral'
                        : order.status === 'shipped'
                          ? 'dark'
                          : 'success'
                    }
                  >
                    {order.status === 'cancelled'
                      ? 'Order Closed'
                      : order.status === 'shipped'
                        ? 'Shipped · In Transit'
                        : order.status === 'completed'
                          ? '✓ Delivered & Completed'
                          : '✓ Fully Funded'}
                  </Badge>
                  <h2 className="text-2xl font-bold text-[#0B0B0B]">
                    {order.status === 'cancelled'
                      ? 'This Order Is Cancelled'
                      : order.status === 'shipped'
                        ? 'Your Piece Is on Its Way'
                        : order.status === 'completed'
                          ? 'Delivered & Completed'
                          : 'Balance Paid in Full'}
                  </h2>
                  <p className="text-sm text-[#595959] leading-relaxed">
                    {order.status === 'cancelled'
                      ? 'No further payments are needed for this order. Contact support@custom365d.com if you have any questions.'
                      : order.status === 'shipped'
                        ? 'Your bespoke jewelry piece has been dispatched via insured courier. Use the Shipping & Tracking card above to follow delivery.'
                        : order.status === 'completed'
                          ? 'Thank you for commissioning with 365D4U. Your piece has been delivered and your order is complete.'
                          : 'Thank you. Your custom piece is fully funded and progressing through master bench production and insured delivery.'}
                  </p>
                </Card>
              )}

              <ComplianceAssurance compact />
            </aside>
          </div>
        </div>
      )}
    </>
  )
}

export function OrderDetailClient({ orderId }: OrderDetailClientProps) {
  return (
    <AccountShell activeTab="custom-orders">
      {(ctx) => <OrderDetailContent orderId={orderId} ctx={ctx} />}
    </AccountShell>
  )
}
