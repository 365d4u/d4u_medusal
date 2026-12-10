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
  assertSessionStorageAvailable,
  buildSafeReturnPath,
  clearCustomerSessionIfMatches,
  clearPaymentAttempt,
  createOrderPaymentIntent,
  describeStoreError,
  fetchCustomerOrderDetail,
  getCustomerToken,
  getOrCreatePaymentAttempt,
  hashBillingAddress,
  isAllowedPaypalEndpoint,
  isOceanProvider,
  reviewStoreOrderArtifact,
  savePaymentContext,
  SESSION_CHANGE_EVENT,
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
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink, buttonClassName } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { CustomerSignInCard } from './CustomerSignInCard'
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

export function OrderDetailClient({ orderId }: OrderDetailClientProps) {
  const [token, setToken] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)

  const [detail, setDetail] = useState<CustomerOrderDetailResponse | null>(null)
  const [loading, setLoading] = useState(false)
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
  const activeTokenRef = useRef<string | null>(null)
  const activeOrderIdRef = useRef(orderId)
  const detailVersionRef = useRef<{ id: string; version: number } | null>(null)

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

  const resetReviewUiState = useCallback(() => {
    reviewSeqRef.current += 1
    setReviewingArtifactId(null)
    setExpandedRevisionId(null)
    setExpandedApproveNoteId(null)
    setReviewDraftNotes({})
    setReviewFeedback({})
    setCopiedTracking(false)
  }, [])

  const resetForSignOut = useCallback((notice: string | null) => {
    loadSeqRef.current += 1
    submitSeqRef.current += 1
    detailVersionRef.current = null
    resetReviewUiState()
    activeTokenRef.current = null
    setToken(null)
    setDetail(null)
    setLoading(false)
    setSubmitting(false)
    setLoadError(null)
    setPaymentError(null)
    setConflictNeedsRefresh(false)
    setOceanBlocked(false)
    setBilling({ ...DEFAULT_BILLING })
    setBillingErrors({})
    setSessionNotice(notice)
  }, [resetReviewUiState])

  const loadDetail = useCallback(
    async (jwt: string) => {
      const seq = ++loadSeqRef.current
      const targetOrderId = orderId
      activeTokenRef.current = jwt
      activeOrderIdRef.current = targetOrderId

      setLoading(true)
      setLoadError(null)
      setPaymentError(null)
      setConflictNeedsRefresh(false)
      setOceanBlocked(false)

      try {
        const res = await fetchCustomerOrderDetail(jwt, targetOrderId)
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeTokenRef.current !== jwt ||
          activeOrderIdRef.current !== targetOrderId ||
          !shouldApplyOrderSnapshot(detailVersionRef.current, res.order)
        ) {
          return
        }
        detailVersionRef.current = {
          id: res.order.id,
          version: res.order.version,
        }
        setDetail(res)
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
          activeTokenRef.current !== jwt ||
          activeOrderIdRef.current !== targetOrderId
        ) {
          return
        }
        if (err instanceof StoreApiError && err.status === 401) {
          activeTokenRef.current = null
          clearCustomerSessionIfMatches(jwt)
          resetForSignOut(
            'Your private client session expired. Please sign in to view this order.'
          )
        } else {
          setLoadError(describeStoreError(err))
        }
      } finally {
        if (mountedRef.current && loadSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [orderId, resetForSignOut]
  )

  const switchToSession = useCallback(
    (newToken: string) => {
      loadSeqRef.current += 1
      submitSeqRef.current += 1
      detailVersionRef.current = null
      resetReviewUiState()
      activeTokenRef.current = newToken
      setToken(newToken)
      setDetail(null)
      setLoading(false)
      setSubmitting(false)
      setLoadError(null)
      setPaymentError(null)
      setConflictNeedsRefresh(false)
      setOceanBlocked(false)
      setBilling({ ...DEFAULT_BILLING })
      setBillingErrors({})
      setSessionNotice(null)
      void loadDetail(newToken)
    },
    [loadDetail, resetReviewUiState]
  )

  useEffect(() => {
    submitSeqRef.current += 1
    detailVersionRef.current = null
    resetReviewUiState()
    activeOrderIdRef.current = orderId
    setDetail(null)
    setLoadError(null)
    setPaymentError(null)
    setConflictNeedsRefresh(false)
    setOceanBlocked(false)
    setSubmitting(false)

    const storedToken = getCustomerToken()
    activeTokenRef.current = storedToken
    setToken(storedToken)
    setAuthChecked(true)
    if (storedToken) {
      void loadDetail(storedToken)
    }

    const handleSessionChange = () => {
      const current = getCustomerToken()
      if (current === activeTokenRef.current) {
        return
      }
      if (!current) {
        resetForSignOut('You have signed out cleanly.')
      } else {
        switchToSession(current)
      }
    }
    window.addEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    return () => {
      window.removeEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    }
  }, [orderId, loadDetail, resetForSignOut, resetReviewUiState, switchToSession])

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

  const handleSignedIn = (newToken: string) => {
    if (activeTokenRef.current === newToken) {
      return
    }
    switchToSession(newToken)
  }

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

  const handleSubmitArtifactReview = async (
    artifactId: string,
    decision: ArtifactReviewDecision
  ) => {
    if (!token || !detail || reviewingArtifactId) return
    const currentJwt = token
    const currentOrderId = detail.order.id
    const targetRouteOrderId = orderId
    const rawNote = (reviewDraftNotes[artifactId] ?? '').trim()

    if (decision === 'revision_requested' && !rawNote) {
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: 'Please share the adjustments you would like before requesting a revision.',
        },
      }))
      return
    }
    if (rawNote.length > 1000) {
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: 'Your review note must be 1,000 characters or fewer.',
        },
      }))
      return
    }

    const seq = ++reviewSeqRef.current
    // Invalidate any earlier in-flight GET detail refresh so it cannot overwrite the review outcome.
    loadSeqRef.current += 1
    setLoading(false)
    setReviewingArtifactId(artifactId)
    setReviewFeedback((prev) => {
      const next = { ...prev }
      delete next[artifactId]
      return next
    })

    try {
      const updated = await reviewStoreOrderArtifact(
        currentOrderId,
        artifactId,
        {
          decision,
          ...(rawNote ? { review_note: rawNote } : {}),
        },
        currentJwt
      )

      if (
        !mountedRef.current ||
        reviewSeqRef.current !== seq ||
        activeTokenRef.current !== currentJwt ||
        activeOrderIdRef.current !== targetRouteOrderId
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
    } catch (err) {
      if (
        !mountedRef.current ||
        reviewSeqRef.current !== seq ||
        activeTokenRef.current !== currentJwt ||
        activeOrderIdRef.current !== targetRouteOrderId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        activeTokenRef.current = null
        clearCustomerSessionIfMatches(currentJwt)
        resetForSignOut(
          'Your private client session expired. Please sign in to submit your review.'
        )
        return
      }
      setReviewFeedback((prev) => ({
        ...prev,
        [artifactId]: {
          kind: 'error',
          message: describeStoreError(err),
          needsRefresh: err instanceof StoreApiError && err.status === 409,
        },
      }))
    } finally {
      if (mountedRef.current && reviewSeqRef.current === seq) {
        setReviewingArtifactId((prev) => (prev === artifactId ? null : prev))
      }
    }
  }

  const handlePayNow = async () => {
    if (!token || !detail || submitting) return
    const currentJwt = token
    const currentDetail = detail
    const currentOrderId = currentDetail.order.id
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
      const intent = await createOrderPaymentIntent(currentJwt, currentOrderId, {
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
        activeTokenRef.current !== currentJwt ||
        activeOrderIdRef.current !== orderId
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
        activeTokenRef.current !== currentJwt ||
        activeOrderIdRef.current !== orderId
      ) {
        return
      }
      if (err instanceof StoreApiError) {
        if (err.status === 401) {
          activeTokenRef.current = null
          clearCustomerSessionIfMatches(currentJwt)
          resetForSignOut(
            'Your session expired before checkout started. Please sign in and try again.'
          )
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
  const grandTotal = order
    ? order.product_total_cents + order.shipping_fee_cents
    : 0
  const netPaid = order
    ? Math.max(0, order.paid_total_cents - order.refunded_total_cents)
    : 0
  const progressPct =
    grandTotal > 0 ? Math.min(100, Math.round((netPaid / grandTotal) * 100)) : 0
  const canPay =
    Boolean(detail && order) &&
    detail!.remaining_balance_cents > 0 &&
    order!.status !== 'cancelled' &&
    order!.status !== 'completed' &&
    order!.status !== 'shipped'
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

  return (
    <PageContainer>
      {!authChecked ? (
        <Card padding="lg" className="text-center">
          <p className="text-sm text-[#595959]">Loading order record…</p>
        </Card>
      ) : !token ? (
        <CustomerSignInCard
          onSignedIn={handleSignedIn}
          notice={sessionNotice}
        />
      ) : loading && !detail ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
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
            <Button variant="secondary" onClick={() => void loadDetail(token)}>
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
              onClick={() => void loadDetail(token)}
              disabled={loading || submitting || Boolean(reviewingArtifactId)}
              className="text-xs font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
            >
              {loading ? 'Refreshing…' : 'Refresh Latest Progress'}
            </button>
          </div>

          {/* Hero Order Summary */}
          <Card padding="lg" className="space-y-6">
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
                <h1 className="text-2xl sm:text-4xl font-bold text-[#0B0B0B]">
                  {order.title}
                </h1>
                <p className="text-xs text-[#737373]">
                  Studio Reference SKU: {order.sku}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-4 sm:gap-6 rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 shrink-0">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Total Piece
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B]">
                    <MoneyText
                      cents={grandTotal}
                      currencyCode={order.currency_code}
                    />
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Paid to Date
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#15803D]">
                    <MoneyText
                      cents={netPaid}
                      currencyCode={order.currency_code}
                    />
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                    Remaining
                  </p>
                  <p className="mt-1 text-base sm:text-lg font-bold text-[#0B0B0B]">
                    <MoneyText
                      cents={detail.remaining_balance_cents}
                      currencyCode={order.currency_code}
                    />
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#595959]">
                <span>Overall Funding Progress</span>
                <span className="font-semibold text-[#0B0B0B] tabular-nums">
                  {progressPct}% funded
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-[#F6F6F6] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#0B0B0B] transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </Card>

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
                              const canSelfReview =
                                order.status === 'active' &&
                                reviewStatus === 'pending_review'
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
                                          <div className="px-3 py-2 flex items-center justify-between text-xs">
                                            <span className="text-[#737373]">
                                              Preview {idx + 1}
                                            </span>
                                            <a
                                              href={safeUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="font-semibold text-[#0B0B0B] hover:underline"
                                            >
                                              Open Full View ↗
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
                                        feedback.needsRefresh && token ? (
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            loading={loading}
                                            disabled={Boolean(reviewingArtifactId)}
                                            onClick={() => void loadDetail(token)}
                                          >
                                            Refresh Order
                                          </Button>
                                        ) : undefined
                                      }
                                    >
                                      {feedback.message}
                                    </Alert>
                                  ) : null}

                                  {/* Customer Self-Review Actions (active order + pending_review only) */}
                                  {canSelfReview ? (
                                    <div className="rounded-xl border border-[#E5E5E5] bg-white p-4 space-y-3">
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
                                              {draftNote.length} / 1000
                                            </span>
                                          </div>
                                          <textarea
                                            id={`revision-note-${artifact.id}`}
                                            rows={3}
                                            maxLength={1000}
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
                                              maxLength={1000}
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
                  <div className="px-4 py-3.5 bg-[#F6F6F6] flex justify-between gap-3 font-semibold">
                    <span className="text-[#0B0B0B]">Remaining Balance</span>
                    <span className="text-[#0B0B0B]">
                      <MoneyText
                        cents={detail.remaining_balance_cents}
                        currencyCode={order.currency_code}
                      />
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
                            onClick={() => void loadDetail(token)}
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
    </PageContainer>
  )
}
