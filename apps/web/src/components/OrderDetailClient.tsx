'use client'

import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { DeferredVideo } from '@/components/storefront/DeferredVideo'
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
import { toSafeMediaUrl } from '@/lib/media-url'
import {
  createBffOrderPaymentIntent,
  describeAccountError,
  fetchBffCustomOrderDetail,
  reviewBffOrderArtifact,
} from '@/lib/account-api'
import {
  createOrderActionIdempotencyKey,
  executeOrderCenterAction,
  formatFulfillmentStatusBadge,
  formatMinorMoney,
  formatOrderAmountField,
  orderBalanceLabel,
  orderBalanceState,
  orderPaymentBadge,
  formatRefundStatusBadge,
  isOrderCenterConflictError,
  normalizeOrderCenterEvidence,
  ORDER_CENTER_EVIDENCE_MAX_LENGTH,
  resolveCustomOrderCenterDetail,
  UNDER_REVIEW_AMOUNT_LABEL,
  type CustomOrderResolution,
} from '@/lib/order-center-api'
import {
  type MemoryPaymentAttempt,
  buildSafeReturnPath,
  clearCardPaymentAttempt,
  describeStoreError,
  fetchStorePaymentPolicy,
  getOrCreateCardPaymentAttempt,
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
  type PaymentCardPolicy,
  type PaymentMode,
  type PublicArtifact,
  type PublicCustomOrder,
} from '@/lib/store-api'
import { deriveDepositCardPolicy } from '@/lib/deposit-checkout-policy'
import {
  AccountShell,
  type AccountShellContext,
} from '@/components/account/AccountShell'
import { useOrderReadContext } from '@/components/account/OrderReadContext'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink, buttonClassName } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { PaymentMethodSelector } from './PaymentMethodSelector'
import { StageTimeline } from './StageTimeline'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

interface OrderDetailClientProps {
  orderId: string
}

type CustomOrderSnapshot = {
  detail: CustomerOrderDetailResponse
  resolution: Exclude<CustomOrderResolution, { kind: 'unavailable' }>
}

const ORDER_UNAVAILABLE = 'Order details are temporarily unavailable. Please retry to refresh your order.'
const ORDER_UPDATING = 'Your order is being updated. Please refresh and try again.'
const MAX_VERSION_RETRIES = 2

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
  concept_sketch: 'Sketch',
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
    'Stage 1 · Sketch',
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

export function OrderDetailContent({
  orderId,
  ctx,
}: {
  orderId: string
  ctx: AccountShellContext
}) {
  const { customer, redirectToLogin, refreshSession } = ctx
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const backToCustomOrdersHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'custom-list' })
    : '/account/custom-orders'
  const [snapshot, setSnapshot] = useState<CustomOrderSnapshot | null>(null)
  const detail = snapshot?.detail
  const orderCenterDetail =
    snapshot?.resolution.kind === 'resolved' ? snapshot.resolution.order : null
  const usesLegacyFlow =
    snapshot?.resolution.kind === 'draft' || snapshot?.resolution.kind === 'unlinked'
  const remainingCents = orderCenterDetail
    ? orderCenterDetail.amounts?.due_minor ?? 0
    : detail?.remaining_balance_cents ?? 0
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [preset, setPreset] = useState<PresetChoice>('next_milestone')
  const [customAmountInput, setCustomAmountInput] = useState('')
  const [provider, setProvider] = useState<CustomProvider>('paypal_ppcp')
  const [paymentPolicy, setPaymentPolicy] = useState<PaymentCardPolicy | null>(null)
  const [billing, setBilling] = useState<BillingAddressInput>(DEFAULT_BILLING)
  const [billingErrors, setBillingErrors] = useState<BillingValidationErrors>({})
  const inMemoryAttempts = useRef(new Map<string, MemoryPaymentAttempt>())
  const [submitting, setSubmitting] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [refreshedAfterConflict, setRefreshedAfterConflict] = useState(false)
  const writeInFlight = useRef(false)
  const linkedOrderRef = useRef(false)

  // Unified Order Center quote confirmation state
  const [confirmingQuote, setConfirmingQuote] = useState(false)
  const [quoteEvidenceInput, setQuoteEvidenceInput] = useState('')
  const [quoteFeedback, setQuoteFeedback] = useState<{
    kind: 'success' | 'danger'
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
    Record<string, { kind: 'success' | 'error'; message: string }>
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
    writeInFlight.current = false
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
    async (options: { afterConflict?: boolean } = {}) => {
      const seq = ++loadSeqRef.current
      const requestCustomerId = activeCustomerIdRef.current
      const isCurrent = () => mountedRef.current && loadSeqRef.current === seq &&
        activeOrderIdRef.current === orderId && activeCustomerIdRef.current === requestCustomerId

      setLoading(true)
      setLoadError(null)
      setPaymentError(null)
      setRefreshedAfterConflict(false)

      try {
        for (let attempt = 0; attempt <= MAX_VERSION_RETRIES; attempt++) {
          const res = await fetchBffCustomOrderDetail(orderId, previewFetchImpl)
          if (!isCurrent()) return
          if (res.order.id !== orderId) {
            setSnapshot(null)
            setLoadError(ORDER_UNAVAILABLE)
            return
          }
          const resolution = await resolveCustomOrderCenterDetail(
            res.order,
            previewFetchImpl
          )
          if (!isCurrent()) return
          if (
            resolution.kind === 'unavailable' ||
            (linkedOrderRef.current && resolution.kind !== 'resolved')
          ) {
            // Do not downgrade to legacy actions on a later, incomplete retry.
            if (resolution.kind === 'unavailable' && resolution.matched) linkedOrderRef.current = true
            setSnapshot(null)
            setLoadError(ORDER_UNAVAILABLE)
            return
          }

          const center = resolution.kind === 'resolved' ? resolution.order : null
          if (center) linkedOrderRef.current = true
          // Compare the two workflow versions. The opaque action version is independent.
          if (
            !shouldApplyOrderSnapshot(detailVersionRef.current, res.order) ||
            (center && center.custom.version !== res.order.version)
          ) {
            setSnapshot(null)
            continue
          }

          if (center && (
            center.currency_code.toLowerCase() !== res.order.currency_code.toLowerCase() ||
            (center.minor_digits != null && center.minor_digits !== 2)
          )) {
            setSnapshot(null)
            setLoadError(ORDER_UNAVAILABLE)
            return
          }

          detailVersionRef.current = { id: res.order.id, version: res.order.version }
          setSnapshot({ detail: res, resolution })
          setRefreshedAfterConflict(Boolean(options.afterConflict))

          const remaining = center ? center.amounts?.due_minor : res.remaining_balance_cents
          const nextStage = res.stages.find((s) => s.shortfall_cents > 0)
          if (remaining && nextStage && nextStage.shortfall_cents < remaining) {
            setPreset('next_milestone')
            setCustomAmountInput(formatCentsToInput(nextStage.shortfall_cents))
          } else {
            setPreset('full_balance')
            setCustomAmountInput(remaining ? formatCentsToInput(remaining) : '')
          }
          return
        }
        setLoadError(ORDER_UPDATING)
      } catch (err) {
        if (!isCurrent()) return
        setSnapshot(null)
        if (
          err instanceof StoreApiError &&
          (err.status === 401 || (isPreview && err.status === 403))
        ) {
          if (isPreview) {
            readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
            return
          }
          redirectToLogin('expired')
          return
        }
        setLoadError(options.afterConflict ? ORDER_UNAVAILABLE : describeAccountError(err))
      } finally {
        if (isCurrent()) setLoading(false)
      }
    },
    [isPreview, orderId, previewFetchImpl, readCtx, redirectToLogin]
  )

  useEffect(() => {
    let active = true
    void fetchStorePaymentPolicy(previewFetchImpl)
      .then((raw) => {
        if (!active) return
        setPaymentPolicy(deriveDepositCardPolicy(raw))
      })
      .catch(() => {
        // Degrade gracefully without blocking order detail rendering.
      })
    return () => {
      active = false
    }
  }, [previewFetchImpl])

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    submitSeqRef.current += 1
    detailVersionRef.current = null
    resetReviewUiState()
    activeOrderIdRef.current = orderId
    linkedOrderRef.current = false
    setSnapshot(null)
    setLoadError(null)
    setPaymentError(null)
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
        remainingCents
      )
    }
    if (preset === 'full_balance') {
      return remainingCents
    }
    return parseMajorToCents(customAmountInput, {
      maxCents: remainingCents,
    })
  }, [detail, remainingCents, preset, nextUnmetStage, customAmountInput])

  const customInputError = useMemo(() => {
    if (!detail || preset !== 'custom') return null
    if (!customAmountInput.trim()) return null
    const parsed = parseMajorToCents(customAmountInput)
    if (parsed === null) {
      return 'Enter a valid positive amount (e.g. 250.00 or 1,200.00).'
    }
    if (parsed > remainingCents) {
      return `Amount cannot exceed the remaining balance of ${formatMoney(
        remainingCents,
        detail.order.currency_code
      )}.`
    }
    return null
  }, [detail, remainingCents, preset, customAmountInput])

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

  const actionsBusy = loading || submitting || confirmingQuote || Boolean(reviewingArtifactId)

  const handleConfirmQuote = async () => {
    if (isPreview) return
    const pendingQuote = orderCenterDetail?.custom?.pending_quote
    if (
      !orderCenterDetail ||
      !pendingQuote ||
      !orderCenterDetail.allowed_actions.includes('confirm_quote') ||
      actionsBusy ||
      writeInFlight.current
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

    writeInFlight.current = true
    setRefreshedAfterConflict(false)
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
      void refreshSession()
      await loadDetail()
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
        await loadDetail({ afterConflict: true })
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
        writeInFlight.current = false
        setConfirmingQuote(false)
      }
    }
  }

  const canReviewArtifact = (id: string) => {
    if (!orderCenterDetail) return usesLegacyFlow && detail?.order.status === 'active'
    return orderCenterDetail.allowed_actions.includes('review_artifact') &&
      orderCenterDetail.custom.artifacts?.some(item =>
        item.id === id && item.review_status === 'pending_review'
      )
  }

  const handleSubmitArtifactReview = async (
    artifactId: string,
    decision: ArtifactReviewDecision
  ) => {
    if (isPreview) return
    if (!detail || actionsBusy || writeInFlight.current) return
    const currentOrderId = detail.order.id
    const targetRouteOrderId = orderId
    const requestCustomerId = activeCustomerIdRef.current
    if (!canReviewArtifact(artifactId)) return

    const rawNote = (reviewDraftNotes[artifactId] ?? '').trim()
    const maxNoteLength = orderCenterDetail ? ORDER_CENTER_EVIDENCE_MAX_LENGTH : 1000
    const normalizedOrderCenterEvidence = orderCenterDetail
      ? normalizeOrderCenterEvidence(rawNote)
      : undefined

    if (
      decision === 'revision_requested' &&
      (orderCenterDetail ? !normalizedOrderCenterEvidence : !rawNote)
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

    writeInFlight.current = true
    setRefreshedAfterConflict(false)
    const seq = ++reviewSeqRef.current
    setReviewingArtifactId(artifactId)
    setReviewFeedback((prev) => {
      const next = { ...prev }
      delete next[artifactId]
      return next
    })

    const attemptSlot = orderCenterDetail
      ? `review_artifact:${orderCenterDetail.order_id}:${orderCenterDetail.version}:${artifactId}:${decision}`
      : ''

    try {
      if (orderCenterDetail) {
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
      } else if (usesLegacyFlow) {
        await reviewBffOrderArtifact(currentOrderId, artifactId, {
          decision,
          ...(rawNote ? { review_note: rawNote } : {}),
        })
      } else {
        return
      }

      if (
        !mountedRef.current ||
        reviewSeqRef.current !== seq ||
        activeOrderIdRef.current !== targetRouteOrderId ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }

      if (attemptSlot) clearActionKey(attemptSlot)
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
      await loadDetail()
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
      if (isOrderCenterConflictError(err)) {
        if (attemptSlot) clearActionKey(attemptSlot)
        await loadDetail({ afterConflict: true })
        return
      }
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: describeAccountError(err),
        },
      }))
    } finally {
      if (
        mountedRef.current &&
        reviewSeqRef.current === seq &&
        activeCustomerIdRef.current === requestCustomerId
      ) {
        writeInFlight.current = false
        setReviewingArtifactId((prev) => (prev === artifactId ? null : prev))
      }
    }
  }

  const handlePayNow = async () => {
    if (isPreview) return
    if (!detail || actionsBusy || writeInFlight.current || !canPay) return
    const currentDetail = detail
    const currentOrderId = currentDetail.order.id
    const requestCustomerId = activeCustomerIdRef.current
    const currentProvider = provider
    const currentBilling = { ...billing }
    const snapshotAmountCents = selectedAmountCents

    setPaymentError(null)
    setBillingErrors({})

    if (!snapshotAmountCents || snapshotAmountCents <= 0) {
      setPaymentError('Please enter a valid payment amount.')
      return
    }
    if (snapshotAmountCents > remainingCents) {
      setPaymentError('The payment amount exceeds your remaining order balance.')
      return
    }
    if (isOceanProvider(currentProvider)) {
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
      snapshotAmountCents === remainingCents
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
      const attempt = getOrCreateCardPaymentAttempt(
        `order:${currentOrderId}`,
        fingerprint,
        inMemoryAttempts.current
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

    writeInFlight.current = true
    setRefreshedAfterConflict(false)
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
        clearCardPaymentAttempt(`order:${currentOrderId}`, inMemoryAttempts.current, { returnRef })
        setPaymentError(
          'Your previous checkout session expired before completion. Please click Pay again to start a fresh secure session.'
        )
        return
      }

      const effectiveRef = intent.return_ref?.trim() || returnRef

      try {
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
      } catch {
        // Restricted storage still permits a server-verified return.
      }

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
        if (err.status === 409) {
          clearCardPaymentAttempt(`order:${currentOrderId}`, inMemoryAttempts.current, { returnRef })
          await loadDetail({ afterConflict: true })
          return
        }
      }
      setPaymentError(describeStoreError(err))
    } finally {
      if (mountedRef.current && submitSeqRef.current === seq) {
        writeInFlight.current = false
        setSubmitting(false)
      }
    }
  }

  const order = detail?.order
  const balanceState = orderCenterDetail ? orderBalanceState(orderCenterDetail) : null
  const fundingPaused = balanceState === 'review' || balanceState === 'refunded'
  const settled = orderCenterDetail
    ? balanceState === 'settled'
    : usesLegacyFlow && remainingCents === 0
  const closedStatus =
    orderCenterDetail?.order_status === 'cancelled' || orderCenterDetail?.order_status === 'completed'
      ? orderCenterDetail.order_status
      : order?.status
  const closed =
    closedStatus === 'cancelled' || closedStatus === 'completed' || closedStatus === 'shipped'
  const canPay = !closed && (orderCenterDetail
    ? balanceState === 'payable'
    : usesLegacyFlow && remainingCents > 0)
  const grandTotal = orderCenterDetail
    ? orderCenterDetail.amounts?.total_minor
    : order && order.product_total_cents + order.shipping_fee_cents
  const netPaid = orderCenterDetail
    ? orderCenterDetail.amounts?.net_minor
    : order && Math.max(0, order.paid_total_cents - order.refunded_total_cents)
  const progressPct = !fundingPaused && grandTotal && netPaid != null
    ? Math.min(100, Math.round((netPaid / grandTotal) * 100))
    : 0
  const balanceText = orderCenterDetail
    ? orderBalanceLabel(orderCenterDetail)
    : formatMoney(remainingCents, order?.currency_code)
  const pendingQuote = orderCenterDetail?.custom?.pending_quote ?? null
  const canConfirmQuote = Boolean(
    orderCenterDetail &&
      pendingQuote &&
      orderCenterDetail.allowed_actions.includes('confirm_quote')
  )
  const carrier = formatStorefrontCarrier(order?.shipping_carrier)
  const safeTrackingUrl = order?.tracking_url
    ? toSafeHttpUrl(order.tracking_url)
    : null
  const showShippingCard = Boolean(
    carrier || order?.tracking_number || order?.shipped_at || safeTrackingUrl
  )
  const heroStatus = order ? orderStatusBadge(order) : null
  const currencySymbol = getCurrencySymbol(order?.currency_code)
  const ocPaymentBadge = orderCenterDetail
    ? orderPaymentBadge(orderCenterDetail)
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
            {loadError === ORDER_UNAVAILABLE ? 'Under review' : 'Unable to Load Custom Order'}
          </h1>
          <p className="text-sm text-[#595959]">
            {loadError || 'This custom order could not be found on your account.'}
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Button variant="secondary" onClick={() => void loadDetail()}>
              Retry
            </Button>
            <ButtonLink
              href={backToCustomOrdersHref}
              prefetch={isPreview ? false : undefined}
              variant="primary"
            >
              Back to My Orders
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href={backToCustomOrdersHref}
              prefetch={isPreview ? false : undefined}
              className="text-xs font-medium text-[#595959] hover:text-[#0B0B0B]"
            >
              ← Back to My Custom Orders
            </Link>
            <button
              type="button"
              onClick={() => void loadDetail()}
              disabled={actionsBusy}
              className="text-xs font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
            >
              {loading ? 'Refreshing…' : 'Refresh Latest Progress'}
            </button>
          </div>

          {refreshedAfterConflict ? (
            <Alert variant="warning">
              This order changed. We have refreshed the latest details. Please review them before trying again.
            </Alert>
          ) : null}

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

              <div className="grid grid-cols-3 gap-4 sm:gap-6 [overflow-wrap:anywhere] rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 shrink-0">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Total Piece
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B] tabular-nums">
                    {fundingPaused ? (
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
                    {fundingPaused ? (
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
                    Balance
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B] tabular-nums">
                    {balanceText}
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#595959]">
                <span>Overall Funding Progress</span>
                <span className="font-semibold text-[#0B0B0B] tabular-nums">
                  {fundingPaused ? balanceText : `${progressPct}% funded`}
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
                  isPreview ? (
                    <div
                      data-testid="preview-quote-readonly-notice"
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-white px-4 py-3"
                    >
                      <p className="text-xs text-[#595959]">
                        Read-only preview · Customer quote confirmation is disabled.
                      </p>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled
                        data-testid="confirm-quote-btn"
                        className="shrink-0"
                      >
                        Confirm Updated Quote
                      </Button>
                    </div>
                  ) : (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <input
                        type="text"
                        aria-label="Optional confirmation note"
                        data-testid="quote-evidence-input"
                        maxLength={ORDER_CENTER_EVIDENCE_MAX_LENGTH}
                        disabled={actionsBusy}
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
                        disabled={actionsBusy}
                        onClick={() => void handleConfirmQuote()}
                        className="shrink-0"
                      >
                        {confirmingQuote
                          ? 'Confirming Quote…'
                          : 'Confirm Updated Quote'}
                      </Button>
                    </div>
                  </div>
                  )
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
                {safeTrackingUrl && !isPreview ? (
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
                {carrier ? (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-3.5">
                    <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                      Carrier
                    </p>
                    <p className="mt-1 font-semibold text-[#0B0B0B]">
                      {carrier}
                    </p>
                  </div>
                ) : null}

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
                  showFunding={!fundingPaused && !closed}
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
                                .map((u) => (isPreview ? toSafeMediaUrl(u) : toSafeHttpUrl(u)))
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
                              const canSelfReview =
                                reviewStatus === 'pending_review' && canReviewArtifact(artifact.id)
                              const reviewPausedByServer =
                                orderCenterDetail && order.status === 'active' &&
                                reviewStatus === 'pending_review' && !canSelfReview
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
                                          {reviewPausedByServer ? 'Review Paused' : 'Ready for Your Review'}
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
                                            <DeferredVideo
                                              src={safeUrl}
                                              controls
                                              className="w-full max-h-56 bg-black"
                                            />
                                          ) : isImageMediaUrl(safeUrl) ? (
                                            isPreview ? (
                                              /* eslint-disable-next-line @next/next/no-img-element */
                                              <img
                                                loading="lazy"
                                                decoding="async"
                                                src={safeUrl}
                                                alt={`${artifact.title} preview ${idx + 1}`}
                                                className="w-full h-44 object-cover"
                                              />
                                            ) : (
                                              <a
                                                href={safeUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="block"
                                              >
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img
                                                  loading="lazy"
                                                  decoding="async"
                                                  src={safeUrl}
                                                  alt={`${artifact.title} preview ${idx + 1}`}
                                                  className="w-full h-44 object-cover hover:opacity-95 transition-opacity"
                                                />
                                              </a>
                                            )
                                          ) : null}
                                          <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                                            <span className="text-[#737373] whitespace-nowrap shrink-0 tabular-nums">
                                              Preview {idx + 1}
                                            </span>
                                            {!isPreview ? (
                                              <a
                                                href={safeUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="font-semibold text-[#0B0B0B] hover:underline whitespace-nowrap shrink-0"
                                              >
                                                Full View ↗
                                              </a>
                                            ) : null}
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
                                    <Alert variant={feedback.kind === 'success' ? 'success' : 'danger'}>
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
                                      isPreview ? (
                                        <div
                                          data-testid={`preview-artifact-readonly-${artifact.id}`}
                                          className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-2.5"
                                        >
                                          <p className="text-xs text-[#595959]">
                                            Read-only preview · Design approval and revision actions are disabled.
                                          </p>
                                          <div className="flex flex-wrap items-center gap-2.5">
                                            <Button variant="primary" size="sm" disabled>
                                              Approve Design
                                            </Button>
                                            <Button variant="secondary" size="sm" disabled>
                                              Request Revision
                                            </Button>
                                          </div>
                                        </div>
                                      ) : (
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
                                            disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                              disabled={actionsBusy}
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
                                    )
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

                {fundingPaused ? (
                  <p className="text-sm font-semibold text-[#92400E]">{balanceText}</p>
                ) : (
                  <div className="rounded-xl border border-[#E5E5E5] divide-y divide-[#E5E5E5] text-sm overflow-hidden">
                    <div className="px-4 py-3 flex justify-between gap-3">
                      <span className="text-[#595959]">Handcrafted Fine Jewelry Piece</span>
                      <span className="font-semibold text-[#0B0B0B]">
                        {orderCenterDetail
                          ? formatMinorMoney(orderCenterDetail.custom.product_minor, orderCenterDetail.currency_code, orderCenterDetail.minor_digits)
                          : formatMoney(order.product_total_cents, order.currency_code)}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex justify-between gap-3">
                      <span className="text-[#595959]">Insured Physical Delivery</span>
                      <span className="font-semibold text-[#0B0B0B]">
                        {(orderCenterDetail?.custom.shipping_minor ?? order.shipping_fee_cents) === 0
                          ? 'Complimentary'
                          : orderCenterDetail
                            ? formatMinorMoney(orderCenterDetail.custom.shipping_minor, orderCenterDetail.currency_code, orderCenterDetail.minor_digits)
                            : formatMoney(order.shipping_fee_cents, order.currency_code)}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex justify-between gap-3">
                      <span className="text-[#595959]">Confirmed Payments to Date</span>
                      <span className="font-semibold text-[#15803D]">
                        {orderCenterDetail
                          ? formatOrderAmountField(orderCenterDetail, 'captured_minor')
                          : formatMoney(order.paid_total_cents, order.currency_code)}
                      </span>
                    </div>
                    {(orderCenterDetail ? orderCenterDetail.amounts?.refunded_minor ?? 0 : order.refunded_total_cents) > 0 ? (
                      <div className="px-4 py-3 flex justify-between gap-3">
                        <span className="text-[#595959]">Refunded Adjustments</span>
                        <span className="font-semibold text-[#B45309]">
                          -{orderCenterDetail
                            ? formatOrderAmountField(orderCenterDetail, 'refunded_minor')
                            : formatMoney(order.refunded_total_cents, order.currency_code)}
                        </span>
                      </div>
                    ) : null}
                    <div className="px-4 py-3.5 bg-[#F7F6F3] flex justify-between gap-3 font-semibold">
                      <span className="text-[#0B0B0B]">Balance</span>
                      <span className="text-[#0B0B0B] tabular-nums">{balanceText}</span>
                    </div>
                  </div>
                )}
              </Card>
            </div>

            {/* Right Column: Flexible Payment Top-Up Panel */}
            <aside className="lg:col-span-5 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-5">
              {canPay && isPreview ? (
                <Card
                  padding="md"
                  data-testid="preview-payment-readonly-card"
                  className="space-y-4 border-[#E5E2DC] bg-[#F7F6F3]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="dark">Read-Only Preview</Badge>
                    <span className="text-[11px] font-medium text-[#595959]">
                      Payments Disabled
                    </span>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-[#595959]">
                      Remaining Balance Due
                    </p>
                    <p
                      data-testid="preview-payable-balance"
                      className="text-2xl font-bold text-[#0B0B0B] tabular-nums"
                    >
                      <MoneyText
                        cents={remainingCents}
                        currencyCode={order.currency_code}
                      />
                    </p>
                  </div>
                  {nextUnmetStage && nextUnmetStage.shortfall_cents < remainingCents ? (
                    <div className="rounded-xl border border-[#E5E2DC] bg-white p-3.5 text-xs space-y-1">
                      <p className="font-semibold text-[#0B0B0B]">
                        Next Milestone (Stage {nextUnmetStage.stage_no})
                      </p>
                      <p className="text-[#595959] tabular-nums">
                        Milestone amount due:{' '}
                        <strong className="text-[#0B0B0B]">
                          <MoneyText
                            cents={nextUnmetStage.shortfall_cents}
                            currencyCode={order.currency_code}
                          />
                        </strong>
                      </p>
                    </div>
                  ) : null}
                  <p className="text-xs text-[#595959] leading-relaxed">
                    This customer currently has an open balance due. Online payment actions are disabled in staff preview mode.
                  </p>
                  <Button variant="primary" size="md" fullWidth disabled>
                    Payment Actions Disabled in Preview
                  </Button>
                </Card>
              ) : canPay ? (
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
                      remainingCents ? (
                      <button
                        type="button"
                        disabled={actionsBusy}
                        onClick={() => {
                          setPreset('next_milestone')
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
                      disabled={actionsBusy}
                      onClick={() => {
                        setPreset('full_balance')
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
                            cents={remainingCents}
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
                      disabled={actionsBusy}
                      onClick={() => {
                        setPreset('custom')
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
                          cents={remainingCents}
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
                            setPaymentError(null)
                          }}
                          placeholder="500.00"
                          error={customInputError}
                          disabled={actionsBusy}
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
                      paymentPolicy={paymentPolicy}
                      currencyCode={detail.order.currency_code}
                      billingAddress={billing}
                      onChangeBillingAddress={(next) => {
                        setBilling(next)
                        if (Object.keys(billingErrors).length > 0) {
                          setBillingErrors({})
                        }
                      }}
                      billingErrors={billingErrors}
                      disabled={actionsBusy}
                    />
                  </div>

                  {paymentError ? (
                    <Alert variant="danger">{paymentError}</Alert>
                  ) : null}

                  <Button
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={submitting}
                    disabled={
                      actionsBusy ||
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
              ) : balanceState === 'refunded' ? (
                <Card padding="md" className="space-y-3">
                  <Badge variant="neutral">Refunded</Badge>
                  <h2 className="text-xl font-bold text-[#0B0B0B]">Payment Refunded</h2>
                </Card>
              ) : fundingPaused || (!closed && !settled) ? (
                <Card
                  padding="md"
                  className="space-y-3 border-[#E5E2DC] bg-[#F7F6F3]"
                >
                  <Badge variant="warning">Payments Paused</Badge>
                  <h2 className="text-xl font-bold text-[#0B0B0B]">
                    Balance Under Review
                  </h2>
                  <p className="text-sm text-[#595959] leading-relaxed">
                    {canConfirmQuote
                      ? 'Please review the updated quote above.'
                      : 'Online payments are temporarily paused while your order quote or balance is being verified by our studio.'}
                  </p>
                </Card>
              ) : (
                <Card padding="md" className="space-y-3">
                  <Badge
                    variant={
                      closedStatus === 'cancelled'
                        ? 'neutral'
                        : closedStatus === 'shipped'
                          ? 'dark'
                          : 'success'
                    }
                  >
                    {closedStatus === 'cancelled'
                      ? 'Order Closed'
                      : closedStatus === 'shipped'
                        ? 'Shipped · In Transit'
                        : closedStatus === 'completed'
                          ? '✓ Delivered & Completed'
                          : '✓ Fully Funded'}
                  </Badge>
                  <h2 className="text-2xl font-bold text-[#0B0B0B]">
                    {closedStatus === 'cancelled'
                      ? 'This Order Is Cancelled'
                      : closedStatus === 'shipped'
                        ? 'Your Piece Is on Its Way'
                        : closedStatus === 'completed'
                          ? 'Delivered & Completed'
                          : 'Balance Paid in Full'}
                  </h2>
                  <p className="text-sm text-[#595959] leading-relaxed">
                    {closedStatus === 'cancelled'
                      ? `No further payments are needed for this order. Contact ${SITE_CONTACT_CONFIG.email.displayValue} if you have any questions.`
                      : closedStatus === 'shipped'
                        ? 'Your bespoke jewelry piece has been dispatched via insured courier. Use the Shipping & Tracking card above to follow delivery.'
                        : closedStatus === 'completed'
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
    <AccountShell activeTab="custom-orders" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <OrderDetailContent orderId={orderId} ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}
