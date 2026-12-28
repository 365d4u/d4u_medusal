'use client'

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertCircle, ArrowRight, Loader2, ShieldCheck, X } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  areSelfServeAttemptSnapshotsEqual,
  classifySelfServeDepositError,
  createSelfServeDepositCheckout,
  EMPTY_SELF_SERVE_BRIEF,
  generateSelfServeIdempotencyKey,
  SELF_SERVE_DEPOSIT_LIMITS,
  validateSelfServeDepositBrief,
  validateSelfServeDepositResponse,
  type ClassifiedSelfServeDepositError,
  type SelfServeAttemptSnapshot,
  type SelfServeDepositBriefErrors,
  type SelfServeDepositBriefField,
  type SelfServeDepositBriefInput,
} from '@/lib/self-serve-deposit'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'

export interface SelfServeDepositModalProps {
  mode: 'member' | 'guest' | 'expired'
  onContinueGuest: () => void
  onSignIn: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
  productId: string
  productTitle: string
  thumbnailUrl: string | null
  depositAmountLabel: string
  estimatedRangeLabel: string | null
  returnFocusRef?: RefObject<HTMLElement | null>
  onUnauthenticated: () => void
  onFallbackQuote: () => void
}

const FOUR_STAGE_ASSURANCE = [
  { num: '01', label: '2D Sketch' },
  { num: '02', label: '3D CAD' },
  { num: '03', label: 'Crafting' },
  { num: '04', label: 'Insured Ship' },
] as const

export function SelfServeDepositModal({
  open,
  onOpenChange,
  mode,
  onContinueGuest,
  onSignIn,
  productId,
  productTitle,
  thumbnailUrl,
  depositAmountLabel,
  estimatedRangeLabel,
  returnFocusRef,
  onUnauthenticated,
  onFallbackQuote,
}: SelfServeDepositModalProps) {
  const router = useRouter()
  const titleId = useId()
  const descId = useId()
  const metalInputId = useId()
  const sizeInputId = useId()
  const contactInputId = useId()
  const notesInputId = useId()

  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [brief, setBrief] = useState<SelfServeDepositBriefInput>(
    EMPTY_SELF_SERVE_BRIEF
  )
  const [fieldErrors, setFieldErrors] = useState<SelfServeDepositBriefErrors>({})
  const [submitError, setSubmitError] =
    useState<ClassifiedSelfServeDepositError | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const [rateLimitSecondsLeft, setRateLimitSecondsLeft] = useState(0)

  const mountedRef = useRef(true)
  const submitInFlightRef = useRef(false)
  const navigatingRef = useRef(false)
  const attemptKeyRef = useRef<string | null>(null)
  const attemptProductIdRef = useRef<string | null>(null)
  const lastSubmittedSnapshotRef = useRef<SelfServeAttemptSnapshot | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    mountedRef.current = true
    const handlePageShow = () => {
      navigatingRef.current = false
      submitInFlightRef.current = false
      if (mountedRef.current) {
        setNavigating(false)
        setSubmitting(false)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', handlePageShow)
    }
    return () => {
      mountedRef.current = false
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', handlePageShow)
      }
      abortRef.current?.abort()
    }
  }, [])

  // Manage attempt key lifecycle: generate once per modal open for this product,
  // retain across unchanged retries / 500s / 429s / double-clicks, rotate when the
  // normalized brief changes or after recoverable conflicts, and reset on close.
  useEffect(() => {
    if (!open) {
      if (!submitInFlightRef.current && !navigatingRef.current) {
        attemptKeyRef.current = null
        attemptProductIdRef.current = null
        lastSubmittedSnapshotRef.current = null
        setEmail('')
        setEmailError('')
        setBrief(EMPTY_SELF_SERVE_BRIEF)
        setFieldErrors({})
        setSubmitError(null)
        setRateLimitSecondsLeft(0)
      }
      return
    }

    if (
      !attemptKeyRef.current ||
      attemptProductIdRef.current !== productId
    ) {
      attemptKeyRef.current = generateSelfServeIdempotencyKey()
      attemptProductIdRef.current = productId
      lastSubmittedSnapshotRef.current = null
      setEmail('')
      setEmailError('')
      setBrief(EMPTY_SELF_SERVE_BRIEF)
      setFieldErrors({})
      setSubmitError(null)
      setRateLimitSecondsLeft(0)
    }
  }, [open, productId])

  // Countdown timer for 429 Retry-After; clears/updates stale wait copy when timer hits 0
  const hasActiveRateLimitTimer = rateLimitSecondsLeft > 0
  useEffect(() => {
    if (!hasActiveRateLimitTimer) return
    const timer = window.setInterval(() => {
      setRateLimitSecondsLeft((prev) => {
        if (prev <= 1) {
          setSubmitError((current) =>
            current?.kind === 'rate_limited'
              ? {
                  ...current,
                  retryAfterSeconds: null,
                  message:
                    'You can try again now. Select Continue to Payment to resume your checkout.',
                }
              : current
          )
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [hasActiveRateLimitTimer])

  const isBusy = submitting || navigating

  const handleFieldChange = (
    field: SelfServeDepositBriefField,
    value: string
  ) => {
    setBrief((prev) => ({ ...prev, [field]: value }))
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
    if (submitError && submitError.kind === 'validation') {
      setSubmitError(null)
    }
  }

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isBusy) return
    if (!nextOpen) {
      abortRef.current?.abort()
      abortRef.current = null
      attemptKeyRef.current = null
      attemptProductIdRef.current = null
      lastSubmittedSnapshotRef.current = null
      setSubmitError(null)
      setFieldErrors({})
      setRateLimitSecondsLeft(0)
    }
    onOpenChange(nextOpen)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (
      submitInFlightRef.current ||
      navigatingRef.current ||
      rateLimitSecondsLeft > 0
    ) {
      return
    }

    if (mode === 'expired') return
    const guestEmail = mode === 'guest' ? email.trim().toLowerCase() : undefined
    if (guestEmail !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
      setEmailError('Enter a valid email address to continue.')
      return
    }
    const validation = validateSelfServeDepositBrief(brief)
    if (!validation.valid) {
      setFieldErrors(validation.errors)
      setSubmitError(null)
      return
    }

    setFieldErrors({})
    setSubmitError(null)

    const currentSnapshot: SelfServeAttemptSnapshot = {
      productId,
      guestEmail,
      sanitizedBrief: validation.sanitized,
    }
    const mustRotateKey =
      !attemptKeyRef.current ||
      attemptProductIdRef.current !== productId ||
      (lastSubmittedSnapshotRef.current !== null &&
        !areSelfServeAttemptSnapshotsEqual(
          lastSubmittedSnapshotRef.current,
          currentSnapshot
        ))
    if (mustRotateKey) {
      attemptKeyRef.current = generateSelfServeIdempotencyKey()
      attemptProductIdRef.current = productId
    }
    const idempotencyKey = attemptKeyRef.current!
    lastSubmittedSnapshotRef.current = currentSnapshot

    submitInFlightRef.current = true
    setSubmitting(true)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      const rawResponse = await createSelfServeDepositCheckout(
        {
          productId,
          idempotencyKey,
          guestEmail,
          brief,
        },
        { signal: controller.signal }
      )

      if (!mountedRef.current) return

      const verified = validateSelfServeDepositResponse(rawResponse)
      if (!verified.ok) {
        setSubmitError({
          kind: 'retryable',
          message:
            'We received an unexpected checkout response. No payment was charged — please try again or request a custom quote.',
          retryAfterSeconds: null,
          shouldRefreshPricing: false,
          preserveIdempotencyKey: true,
        })
        return
      }

      navigatingRef.current = true
      setNavigating(true)
      navigateRespectingPrivacyBoundary(verified.payPath, (href) =>
        router.push(href)
      )
    } catch (error) {
      if (!mountedRef.current) return
      if (
        error instanceof Error &&
        error.name === 'AbortError'
      ) {
        return
      }

      const classified = classifySelfServeDepositError(error)
      if (mode === 'guest' && classified.kind === 'invalid_email') {
        setEmailError('Check your email address and try again.')
        return
      }
      if (classified.kind === 'unauthenticated') {
        submitInFlightRef.current = false
        setSubmitting(false)
        onUnauthenticated()
        return
      }

      if (!classified.preserveIdempotencyKey) {
        attemptKeyRef.current = null
        lastSubmittedSnapshotRef.current = null
      }

      if (classified.shouldRefreshPricing) {
        router.refresh()
      }

      if (
        classified.kind === 'rate_limited' &&
        classified.retryAfterSeconds &&
        classified.retryAfterSeconds > 0
      ) {
        setRateLimitSecondsLeft(classified.retryAfterSeconds)
      }

      setSubmitError(classified)
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      if (!navigatingRef.current) {
        submitInFlightRef.current = false
        if (mountedRef.current) {
          setSubmitting(false)
        }
      }
    }
  }

  const metalCodePointCount = Array.from(brief.metal_preference).length
  const sizeCodePointCount = Array.from(brief.size_note).length
  const contactCodePointCount = Array.from(brief.preferred_contact).length
  const notesCodePointCount = Array.from(brief.notes).length
  const isQuoteFallback =
    submitError?.kind === 'unavailable_quote_fallback'

  const effectiveRateLimitMessage =
    submitError?.kind === 'rate_limited' && rateLimitSecondsLeft > 0
      ? `You’ve made several attempts in a short time. Please wait ${rateLimitSecondsLeft} second${rateLimitSecondsLeft === 1 ? '' : 's'} and try again.`
      : submitError?.message ?? null

  return (
    <Dialog.Root open={open} onOpenChange={handleDialogOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-testid="self-serve-deposit-overlay"
          className="fixed inset-0 z-[70] bg-black/55"
        />
        <Dialog.Content
          aria-labelledby={titleId}
          aria-describedby={descId}
          data-testid="self-serve-deposit-modal"
          data-clarity-mask="true"
          onEscapeKeyDown={(event) => {
            if (isBusy) event.preventDefault()
          }}
          onPointerDownOutside={(event) => {
            if (isBusy) event.preventDefault()
          }}
          onCloseAutoFocus={(event) => {
            if (navigatingRef.current) {
              event.preventDefault()
              return
            }
            const target = returnFocusRef?.current
            if (target && target.isConnected) {
              event.preventDefault()
              target.focus({ preventScroll: true })
            }
          }}
          className="fixed left-1/2 top-1/2 z-[71] flex w-[calc(100vw-24px)] max-w-[540px] max-h-[calc(100dvh-28px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white text-[#0B0B0B] shadow-[0_24px_64px_rgba(11,11,11,0.18)] focus:outline-none"
        >
          {/* Header */}
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[#ECE9E2] bg-white px-5 py-4 sm:px-6 sm:py-4.5">
            <div className="min-w-0">
              <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#6B6862]">
                CUSTOM DESIGN DEPOSIT
              </p>
              <Dialog.Title
                id={titleId}
                className="m-0 mt-1 text-[18px] sm:text-[20px] font-bold leading-[1.2] tracking-[-0.015em] text-[#0B0B0B]"
              >
                Start Your Custom Piece
              </Dialog.Title>
              <Dialog.Description
                id={descId}
                className="m-0 mt-1 text-[12.5px] leading-[1.45] text-[#55524D]"
              >
                {mode === 'expired'
                  ? 'Your sign-in has expired. Choose how you’d like to continue.'
                  : 'Add optional design details below or continue straight to secure payment.'}
              </Dialog.Description>
            </div>

            <Dialog.Close asChild>
              <button
                type="button"
                disabled={isBusy}
                aria-label="Close deposit dialog"
                data-testid="self-serve-deposit-close"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#55524D] hover:border-[#0B0B0B] hover:text-[#0B0B0B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </Dialog.Close>
          </div>

          {mode === 'expired' ? (
            <div className="flex flex-col gap-3 px-5 py-5 sm:px-6">
              <button type="button" onClick={onContinueGuest}
                className="min-h-11 rounded-full bg-[#0B0B0B] px-5 text-sm font-semibold text-white">
                Continue as a guest
              </button>
              <button type="button" onClick={onSignIn}
                className="min-h-11 rounded-full border border-[#DFDCD5] px-5 text-sm font-medium">
                Sign in again
              </button>
            </div>
          ) : (
          <form
            onSubmit={(event) => void handleSubmit(event)}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5 space-y-4">
              {mode === 'guest' && (
                <div className="space-y-1.5">
                  <label htmlFor="deposit-email" className="block text-sm font-semibold">Email address</label>
                  <input id="deposit-email" type="email" autoComplete="email" required maxLength={254}
                    value={email} disabled={isBusy} data-clarity-mask="true"
                    aria-invalid={Boolean(emailError)} aria-describedby="deposit-email-help"
                    onChange={(event) => { setEmail(event.target.value); setEmailError('') }}
                    className="block min-h-11 w-full rounded-lg border border-[#C9C6C0] bg-white px-3 text-base"
                  />
                  <p id="deposit-email-help" className="text-xs leading-5 text-[#55524D]">
                    We’ll send your receipt and design updates here. Use the same email at checkout.
                  </p>
                  {emailError && <p role="alert" className="text-sm text-red-700">{emailError}</p>}
                </div>
              )}
              {/* Piece Summary Card */}
              <div
                data-testid="self-serve-deposit-summary"
                className="flex items-center gap-3.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5"
              >
                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[#E5E2DC] bg-white">
                  <SafeMediaImage
                    src={thumbnailUrl}
                    alt={productTitle}
                    className="h-full w-full object-cover block"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="m-0 text-[14px] font-semibold leading-[1.3] text-[#0B0B0B] line-clamp-2 break-words">
                    {productTitle}
                  </p>
                  <p className="m-0 text-[13px] font-semibold text-[#0B0B0B] tabular-nums">
                    <span>{depositAmountLabel} design deposit</span>
                    <span className="font-normal text-[#55524D]">
                      {' · '}100% credited toward final piece
                    </span>
                  </p>
                  {estimatedRangeLabel ? (
                    <p className="m-0 text-[12px] text-[#6B6862] tabular-nums">
                      Estimated piece total: {estimatedRangeLabel}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Concise 4-Stage Assurance */}
              <div
                aria-label="Four-stage custom design process"
                className="grid grid-cols-2 sm:grid-cols-4 gap-2"
              >
                {FOUR_STAGE_ASSURANCE.map((step) => (
                  <div
                    key={step.num}
                    className="rounded-lg border border-[#E5E2DC] bg-white px-2.5 py-2 flex items-center gap-1.5 min-w-0"
                  >
                    <span className="text-[10.5px] font-semibold text-[#8A8680] tabular-nums shrink-0">
                      {step.num}
                    </span>
                    <span className="text-[12px] font-medium text-[#0B0B0B] truncate">
                      {step.label}
                    </span>
                  </div>
                ))}
              </div>

              {/* Optional Customization Brief */}
              <div className="space-y-3 pt-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#0B0B0B]">
                    Customization Brief
                  </span>
                  <span className="text-[11.5px] text-[#6B6862]">
                    All fields optional
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={metalInputId}
                        className="block text-[12px] font-medium text-[#333333]"
                      >
                        Metal preference
                      </label>
                      {metalCodePointCount >= 70 ? (
                        <span
                          data-testid="self-serve-count-metal_preference"
                          className={`text-[11px] tabular-nums ${
                            metalCodePointCount >
                            SELF_SERVE_DEPOSIT_LIMITS.metal_preference
                              ? 'font-semibold text-[#B42336]'
                              : 'text-[#6B6862]'
                          }`}
                        >
                          {metalCodePointCount} /{' '}
                          {SELF_SERVE_DEPOSIT_LIMITS.metal_preference}
                        </span>
                      ) : null}
                    </div>
                    <input
                      id={metalInputId}
                      name="metal_preference"
                      type="text"
                      value={brief.metal_preference}
                      disabled={isBusy}
                      onChange={(e) =>
                        handleFieldChange('metal_preference', e.target.value)
                      }
                      placeholder="e.g. 14K Yellow Gold, 925 Silver"
                      aria-invalid={Boolean(fieldErrors.metal_preference)}
                      className="w-full h-10 rounded-xl border border-[#DFDCD5] bg-white px-3 text-[13.5px] text-[#0B0B0B] placeholder:text-[#8A8680] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3] disabled:opacity-60"
                    />
                    {fieldErrors.metal_preference ? (
                      <p
                        role="alert"
                        data-testid="self-serve-error-metal_preference"
                        className="m-0 text-[11.5px] font-medium text-[#B42336]"
                      >
                        {fieldErrors.metal_preference}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={sizeInputId}
                        className="block text-[12px] font-medium text-[#333333]"
                      >
                        Size / Length
                      </label>
                      {sizeCodePointCount >= 70 ? (
                        <span
                          data-testid="self-serve-count-size_note"
                          className={`text-[11px] tabular-nums ${
                            sizeCodePointCount >
                            SELF_SERVE_DEPOSIT_LIMITS.size_note
                              ? 'font-semibold text-[#B42336]'
                              : 'text-[#6B6862]'
                          }`}
                        >
                          {sizeCodePointCount} /{' '}
                          {SELF_SERVE_DEPOSIT_LIMITS.size_note}
                        </span>
                      ) : null}
                    </div>
                    <input
                      id={sizeInputId}
                      name="size_note"
                      type="text"
                      value={brief.size_note}
                      disabled={isBusy}
                      onChange={(e) =>
                        handleFieldChange('size_note', e.target.value)
                      }
                      placeholder="e.g. Ring size 9, 20 in chain"
                      aria-invalid={Boolean(fieldErrors.size_note)}
                      className="w-full h-10 rounded-xl border border-[#DFDCD5] bg-white px-3 text-[13.5px] text-[#0B0B0B] placeholder:text-[#8A8680] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3] disabled:opacity-60"
                    />
                    {fieldErrors.size_note ? (
                      <p
                        role="alert"
                        data-testid="self-serve-error-size_note"
                        className="m-0 text-[11.5px] font-medium text-[#B42336]"
                      >
                        {fieldErrors.size_note}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={contactInputId}
                      className="block text-[12px] font-medium text-[#333333]"
                    >
                      Preferred contact
                    </label>
                    {contactCodePointCount >= 110 ? (
                      <span
                        data-testid="self-serve-count-preferred_contact"
                        className={`text-[11px] tabular-nums ${
                          contactCodePointCount >
                          SELF_SERVE_DEPOSIT_LIMITS.preferred_contact
                            ? 'font-semibold text-[#B42336]'
                            : 'text-[#6B6862]'
                        }`}
                      >
                        {contactCodePointCount} /{' '}
                        {SELF_SERVE_DEPOSIT_LIMITS.preferred_contact}
                      </span>
                    ) : null}
                  </div>
                  <input
                    id={contactInputId}
                    name="preferred_contact"
                    type="text"
                    value={brief.preferred_contact}
                    disabled={isBusy}
                    onChange={(e) =>
                      handleFieldChange('preferred_contact', e.target.value)
                    }
                    placeholder="e.g. Text message, WhatsApp, or Email"
                    aria-invalid={Boolean(fieldErrors.preferred_contact)}
                    className="w-full h-10 rounded-xl border border-[#DFDCD5] bg-white px-3 text-[13.5px] text-[#0B0B0B] placeholder:text-[#8A8680] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3] disabled:opacity-60"
                  />
                  {fieldErrors.preferred_contact ? (
                    <p
                      role="alert"
                      data-testid="self-serve-error-preferred_contact"
                      className="m-0 text-[11.5px] font-medium text-[#B42336]"
                    >
                      {fieldErrors.preferred_contact}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={notesInputId}
                      className="block text-[12px] font-medium text-[#333333]"
                    >
                      Design notes
                    </label>
                    {notesCodePointCount >= 700 ? (
                      <span
                        data-testid="self-serve-count-notes"
                        className={`text-[11px] tabular-nums ${
                          notesCodePointCount > SELF_SERVE_DEPOSIT_LIMITS.notes
                            ? 'font-semibold text-[#B42336]'
                            : 'text-[#6B6862]'
                        }`}
                      >
                        {notesCodePointCount} /{' '}
                        {SELF_SERVE_DEPOSIT_LIMITS.notes}
                      </span>
                    ) : null}
                  </div>
                  <textarea
                    id={notesInputId}
                    name="notes"
                    rows={3}
                    value={brief.notes}
                    disabled={isBusy}
                    onChange={(e) => handleFieldChange('notes', e.target.value)}
                    placeholder="Share custom letters, logo details, stone choices, or inspiration (optional)"
                    aria-invalid={Boolean(fieldErrors.notes)}
                    className="w-full rounded-xl border border-[#DFDCD5] bg-white px-3 py-2.5 text-[13.5px] leading-[1.45] text-[#0B0B0B] placeholder:text-[#8A8680] focus:border-[#0B0B0B] focus:outline-none resize-y disabled:bg-[#F7F6F3] disabled:opacity-60"
                  />
                  {fieldErrors.notes ? (
                    <p
                      role="alert"
                      data-testid="self-serve-error-notes"
                      className="m-0 text-[11.5px] font-medium text-[#B42336]"
                    >
                      {fieldErrors.notes}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Pinned Footer Feedback + Actions (always visible on 320x568 & 375x667) */}
            <div className="shrink-0 border-t border-[#ECE9E2] bg-white px-5 py-3.5 sm:px-6 sm:py-4 space-y-3">
              {submitError && effectiveRateLimitMessage ? (
                <div
                  role="alert"
                  data-testid="self-serve-deposit-error"
                  data-error-kind={submitError.kind}
                  className="rounded-xl border border-[#0B0B0B] bg-[#F7F6F3] px-3.5 py-3 space-y-2.5"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 mt-0.5 text-[#0B0B0B]"
                      strokeWidth={1.9}
                    />
                    <p className="m-0 text-[12.5px] sm:text-[13px] leading-[1.45] font-medium text-[#0B0B0B]">
                      {effectiveRateLimitMessage}
                    </p>
                  </div>

                  {isQuoteFallback ? (
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <button
                        type="button"
                        data-testid="self-serve-deposit-fallback-quote"
                        onClick={() => {
                          onOpenChange(false)
                          onFallbackQuote()
                        }}
                        className="inline-flex h-9 items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[12.5px] font-semibold text-white hover:bg-[#262626] transition-colors cursor-pointer"
                      >
                        Request a Custom Quote
                      </button>
                    </div>
                  ) : submitError.kind === 'invalid_email' ? (
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <Link
                        href="/account/profile"
                        prefetch={false}
                        className="inline-flex h-9 items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[12.5px] font-semibold text-white no-underline hover:bg-[#262626] transition-colors"
                      >
                        Update Account Email
                      </Link>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-2.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleDialogOpenChange(false)}
                  className="inline-flex min-h-[44px] h-11 w-full sm:w-auto items-center justify-center rounded-full border border-[#DFDCD5] bg-white px-5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isBusy || rateLimitSecondsLeft > 0 || isQuoteFallback}
                  data-testid="self-serve-deposit-submit"
                  className="inline-flex min-h-[44px] h-11 w-full sm:w-auto sm:flex-1 items-center justify-center gap-2 rounded-full border-0 bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white hover:bg-[#262626] disabled:bg-[#737373] disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-2"
                >
                  {isBusy ? (
                    <>
                      <Loader2
                        className="h-4 w-4 animate-spin shrink-0"
                        strokeWidth={2}
                      />
                      <span>
                        {navigating
                          ? 'Opening Secure Checkout…'
                          : 'Preparing Checkout…'}
                      </span>
                    </>
                  ) : rateLimitSecondsLeft > 0 ? (
                    <span>Try again in {rateLimitSecondsLeft}s</span>
                  ) : (
                    <>
                      <span>Continue to Payment ({depositAmountLabel})</span>
                      <ArrowRight
                        className="h-4 w-4 shrink-0"
                        strokeWidth={1.9}
                      />
                    </>
                  )}
                </button>
              </div>
              <p className="m-0 flex items-center justify-center gap-1.5 text-[11.5px] text-[#6B6862]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                <span>
                  Review your deposit details on the next step before paying.
                </span>
              </p>
            </div>
          </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
