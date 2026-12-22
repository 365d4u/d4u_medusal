'use client'

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type RefObject,
} from 'react'
import Link from 'next/link'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Lock,
  Paperclip,
  Play,
  X,
} from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  ReviewMediaUploadError,
  uploadReviewMediaFile,
  type UploadedReviewMedia,
} from '@/components/reviews/MediaUploadHelper'
import type { PublicMediaAttachment } from '@/lib/catalog-api'
import { trackLead, trackProductReview, type ProductReviewContext } from '@/lib/tracking'
import {
  buildFeedbackLoginHref,
  clearSavedFeedbackDraft,
  mapFeedbackSubmissionError,
  mapMediaUploadError,
  readFeedbackDraftForAccount,
  resolveFeedbackSubmissionReceipt,
  saveFeedbackDraft,
  validateGuestStoreReviewSubmission,
  validateQaSubmission,
  validateStoreReviewSubmission,
  type FeedbackAuthState,
  type FeedbackReturnIntent,
  type FeedbackSubmissionReceipt,
  type SessionPrefillResult,
} from '@/lib/pdp-reviews-qa'

const MAX_QA_ATTACHMENTS = 20
const MAX_REVIEW_ATTACHMENTS = 5

export function ObsidianStars({
  rating,
  sizeClass = 'h-3.5 w-3.5',
}: {
  rating: number
  sizeClass?: string
}) {
  const filled = Math.max(0, Math.min(5, Math.round(rating)))
  return (
    <div
      role="img"
      aria-label={`${filled} out of 5 stars`}
      className="inline-flex items-center gap-0.5 shrink-0"
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <svg
          key={star}
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`${sizeClass} ${
            star <= filled ? 'text-[#0B0B0B]' : 'text-[#D9D4CA]'
          }`}
        >
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
      ))}
    </div>
  )
}

function buildBatchUploadFeedback(
  limitNotice: string | null,
  failures: string[]
): string | null {
  const parts: string[] = []
  if (limitNotice) parts.push(limitNotice)
  if (failures.length > 0) {
    const shown = failures.slice(0, 3).join(' ')
    const extra =
      failures.length > 3
        ? ` (${failures.length - 3} more ${failures.length - 3 === 1 ? 'file' : 'files'} failed.)`
        : ''
    parts.push(`${shown}${extra}`)
  }
  return parts.length > 0 ? parts.join(' ') : null
}

function FeedbackAuthGatePanel({
  authState,
  kind,
  loginHref,
  onCancel,
  onRetryAuth,
}: {
  authState: Exclude<FeedbackAuthState, 'authenticated'>
  kind: 'review' | 'qa'
  loginHref: string
  onCancel: () => void
  onRetryAuth: () => void
}) {
  if (authState === 'idle' || authState === 'loading') {
    return (
      <div
        data-feedback-auth-loading="true"
        className="px-6 py-10 text-center space-y-3 bg-white"
      >
        <div
          aria-hidden="true"
          className="mx-auto h-9 w-9 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin"
        />
        <p className="m-0 text-[13.5px] font-medium text-[#595959]">
          Verifying your 365D4U account...
        </p>
      </div>
    )
  }

  if (authState === 'error') {
    return (
      <div
        data-feedback-auth-error="true"
        className="px-6 py-8 text-center space-y-5 bg-white"
      >
        <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F6F6F6] text-[#0B0B0B]">
          <Lock className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <div className="space-y-1.5">
          <h3 className="m-0 text-[17px] font-semibold text-[#0B0B0B]">
            Unable to verify your sign-in status
          </h3>
          <p className="m-0 mx-auto max-w-[400px] text-[13.5px] leading-[1.6] text-[#595959]">
            Please try again, or sign in to your 365D4U account to continue.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={onRetryAuth}
            data-feedback-auth-retry="true"
            className="rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
          >
            Try Again
          </button>
          <Link
            href={loginHref}
            prefetch={false}
            data-feedback-auth-cta="true"
            className="rounded-full border border-[#E5E5E5] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] no-underline hover:border-[#0B0B0B] transition-colors"
          >
            Sign In / Create Account
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div
      data-feedback-auth-gate="true"
      className="px-6 py-8 text-center space-y-5 bg-white"
    >
      <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F6F6F6] text-[#0B0B0B]">
        <Lock className="h-5 w-5" strokeWidth={1.75} />
      </div>
      <div className="space-y-2">
        <h3 className="m-0 text-[18px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
          Sign in to continue
        </h3>
        <p className="m-0 mx-auto max-w-[410px] text-[13.5px] leading-[1.6] text-[#595959]">
          {kind === 'review'
            ? 'Please sign in to your 365D4U account to submit a verified review or question.'
            : 'Please sign in to your 365D4U account to submit a verified review or question.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
        <Link
          href={loginHref}
          prefetch={false}
          data-feedback-auth-cta="true"
          className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
        >
          Sign In / Create Account
        </Link>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border border-[#E5E5E5] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function PendingModerationReceiptPanel({
  receipt,
  onDone,
}: {
  receipt: FeedbackSubmissionReceipt
  onDone: () => void
}) {
  return (
    <div
      role="status"
      data-feedback-moderation-receipt={receipt.status}
      className="px-6 py-9 text-center space-y-5 bg-white"
    >
      <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F6F6F6] text-[#0B0B0B]">
        <Check className="h-5 w-5" strokeWidth={2} />
      </div>
      <div className="space-y-2">
        <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
          PENDING MODERATION
        </p>
        <h3 className="m-0 text-[18px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
          {receipt.title}
        </h3>
        <p className="m-0 mx-auto max-w-[420px] text-[13.5px] leading-[1.65] text-[#404040]">
          {receipt.notice}
        </p>
      </div>
      <div className="pt-1">
        <button
          type="button"
          onClick={onDone}
          data-feedback-receipt-done="true"
          className="rounded-full bg-[#0B0B0B] px-7 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] transition-colors cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  )
}

function SessionExpiredInlineAlert({
  loginHref,
  onBeforeSignIn,
}: {
  loginHref: string
  onBeforeSignIn?: () => void
}) {
  return (
    <div
      role="alert"
      data-feedback-reauth-alert="true"
      className="rounded-xl border border-[#0B0B0B] bg-[#F6F6F6] px-4 py-3.5 space-y-2.5"
    >
      <p className="m-0 text-[13px] font-medium leading-[1.55] text-[#0B0B0B]">
        Your session has expired. Your draft is saved — please sign in again to continue.
      </p>
      <Link
        href={loginHref}
        prefetch={false}
        onPointerDown={onBeforeSignIn}
        onClick={onBeforeSignIn}
        data-feedback-reauth-cta="true"
        className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-1.5 text-[12.5px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
      >
        Sign In Again
      </Link>
    </div>
  )
}

export interface AskQuestionModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  lifecycleKey: string
  sessionEpoch: number
  authState: FeedbackAuthState
  accountKey: string | null
  onRetryAuth: () => void
  onSessionExpired?: () => void
  loginFallbackPath: string
  productId: string
  replyTarget: { id: string; name: string } | null
  prefill: SessionPrefillResult | null
  returnFocusRef?: RefObject<HTMLElement | null>
  onSubmitted: (receipt: FeedbackSubmissionReceipt, lifecycleKey: string) => void
}

export function AskQuestionModal({
  open,
  onOpenChange,
  lifecycleKey,
  sessionEpoch,
  authState,
  accountKey,
  onRetryAuth,
  onSessionExpired,
  loginFallbackPath,
  productId,
  replyTarget,
  prefill,
  returnFocusRef,
  onSubmitted,
}: AskQuestionModalProps) {
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [restoredReplyTarget, setRestoredReplyTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [replyTargetClearedByAccountSwitch, setReplyTargetClearedByAccountSwitch] =
    useState(false)
  const [draftRestored, setDraftRestored] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [pendingReceipt, setPendingReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)

  const activeSeqRef = useRef(0)
  const submitAbortRef = useRef<AbortController | null>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const attachmentsRef = useRef<UploadedReviewMedia[]>([])
  const nameDirtyRef = useRef(false)
  const lastSessionEpochRef = useRef(sessionEpoch)
  const lastAccountKeyRef = useRef<string | null>(accountKey)
  const draftOwnerKeyRef = useRef<string | null>(null)
  const restoredDraftForOpenRef = useRef(false)

  if (accountKey) {
    lastAccountKeyRef.current = accountKey
  }

  const effectiveReplyTarget = replyTargetClearedByAccountSwitch
    ? null
    : (replyTarget ?? restoredReplyTarget)

  const returnIntent = useMemo<FeedbackReturnIntent>(
    () =>
      effectiveReplyTarget
        ? { type: 'reply', replyTo: effectiveReplyTarget.id }
        : { type: 'question' },
    [effectiveReplyTarget]
  )

  const loginHref = useMemo(
    () =>
      open
        ? buildFeedbackLoginHref(loginFallbackPath, returnIntent)
        : buildFeedbackLoginHref(loginFallbackPath, returnIntent, loginFallbackPath),
    [open, loginFallbackPath, returnIntent]
  )

  const persistDraftForReauth = (override?: {
    name?: string
    content?: string
    attachments?: UploadedReviewMedia[]
    replyTarget?: { id: string; name: string } | null
  }) => {
    const key = accountKey || lastAccountKeyRef.current
    if (!key) return
    saveFeedbackDraft({
      kind: 'qa',
      accountKey: key,
      productId,
      replyTarget:
        override && 'replyTarget' in override
          ? override.replyTarget ?? null
          : effectiveReplyTarget,
      name: override?.name ?? name,
      content: override?.content ?? content,
      attachments: override?.attachments ?? attachmentsRef.current,
    })
  }

  const handleModalOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      submitAbortRef.current?.abort()
      submitAbortRef.current = null
      if (!sessionExpired && draftRestored) {
        clearSavedFeedbackDraft('qa', productId)
      }
    }
    onOpenChange(nextOpen)
  }

  // Isolate every open / target / product / page lifecycle cleanly
  useEffect(() => {
    activeSeqRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    attachmentsRef.current = []
    nameDirtyRef.current = false
    draftOwnerKeyRef.current = null
    restoredDraftForOpenRef.current = false
    setName('')
    setContent('')
    setAttachments([])
    setRestoredReplyTarget(null)
    setReplyTargetClearedByAccountSwitch(false)
    setDraftRestored(false)
    setUploading(false)
    setSubmitting(false)
    setError(null)
    setSessionExpired(false)
    setPendingReceipt(null)
  }, [open, lifecycleKey])

  // Abort in-flight work if session logs out while modal remains open
  useEffect(() => {
    if (!open || authState !== 'unauthenticated') return
    activeSeqRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    setUploading(false)
    setSubmitting(false)
  }, [open, authState])

  // Clear auto-prefilled identity on logout/account switch while preserving manual edits
  useEffect(() => {
    if (lastSessionEpochRef.current === sessionEpoch) return
    lastSessionEpochRef.current = sessionEpoch
    if (!nameDirtyRef.current) setName('')
  }, [sessionEpoch])

  // Bind open modal draft strictly to the originating account; purge all in-memory & storage state on account switch
  useEffect(() => {
    if (!open || authState !== 'authenticated' || !accountKey) return

    const previousOwner = draftOwnerKeyRef.current
    if (previousOwner && previousOwner !== accountKey) {
      activeSeqRef.current += 1
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      submitAbortRef.current?.abort()
      submitAbortRef.current = null
      attachmentsRef.current = []
      draftOwnerKeyRef.current = accountKey
      lastAccountKeyRef.current = accountKey
      nameDirtyRef.current = false
      restoredDraftForOpenRef.current = true

      clearSavedFeedbackDraft('qa', productId)
      setName(prefill?.name ?? '')
      setContent('')
      setAttachments([])
      setRestoredReplyTarget(null)
      setReplyTargetClearedByAccountSwitch(true)
      setDraftRestored(false)
      setUploading(false)
      setSubmitting(false)
      setError(null)
      setSessionExpired(false)
      setPendingReceipt(null)
      return
    }

    if (previousOwner === accountKey) {
      // Same account re-authenticated (e.g. in another tab after 401): keep draft and clear stale 401 alert
      setSessionExpired(false)
    } else {
      draftOwnerKeyRef.current = accountKey
    }

    if (restoredDraftForOpenRef.current) return
    restoredDraftForOpenRef.current = true

    const saved = readFeedbackDraftForAccount({
      kind: 'qa',
      productId,
      accountKey,
    })
    if (!saved) return
    if (replyTarget && saved.replyTarget?.id !== replyTarget.id) return

    if (saved.name.trim()) {
      nameDirtyRef.current = true
      setName(saved.name)
    }
    if (saved.content) {
      setContent(saved.content)
    }
    if (saved.attachments.length > 0) {
      attachmentsRef.current = saved.attachments
      setAttachments(saved.attachments)
    }
    if (!replyTarget && saved.replyTarget) {
      setRestoredReplyTarget(saved.replyTarget)
    }
    setDraftRestored(true)
  }, [open, lifecycleKey, authState, accountKey, prefill, productId, replyTarget])

  // Apply signed-in prefill only into untouched, empty fields
  useEffect(() => {
    if (!open || !prefill) return
    if (!nameDirtyRef.current && prefill.name) {
      setName((prev) => (prev.trim() ? prev : prefill.name))
    }
  }, [open, lifecycleKey, prefill])

  // Abort any in-flight request on unmount
  useEffect(() => {
    return () => {
      activeSeqRef.current += 1
      uploadAbortRef.current?.abort()
      submitAbortRef.current?.abort()
    }
  }, [])

  const hasAccountName = Boolean(prefill?.name?.trim())
  const displayIdentity = name.trim() || prefill?.name?.trim() || ''

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0 || authState !== 'authenticated') return

    const remaining = Math.max(0, MAX_QA_ATTACHMENTS - attachmentsRef.current.length)
    if (remaining === 0) {
      setError(
        `You can attach up to ${MAX_QA_ATTACHMENTS} photos or videos per message.`
      )
      return
    }

    const skippedCount = Math.max(0, files.length - remaining)
    const limitNotice =
      skippedCount > 0
        ? `Only ${remaining} more ${remaining === 1 ? 'file' : 'files'} could be added (maximum ${MAX_QA_ATTACHMENTS} per message); ${skippedCount} extra ${skippedCount === 1 ? 'file was' : 'files were'} skipped.`
        : null

    const requestSeq = activeSeqRef.current
    const uploadController = new AbortController()
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = uploadController
    setError(null)
    setSessionExpired(false)
    setUploading(true)

    const failures: string[] = []
    try {
      for (const file of files.slice(0, remaining)) {
        if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
        try {
          const res = await uploadReviewMediaFile(file, {
            signal: uploadController.signal,
          })
          if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
          setAttachments((prev) => {
            const next = [...prev, res]
            attachmentsRef.current = next
            return next
          })
        } catch (err) {
          if (
            activeSeqRef.current !== requestSeq ||
            uploadController.signal.aborted ||
            (err instanceof ReviewMediaUploadError && err.code === 'UPLOAD_ABORTED')
          ) {
            return
          }
          if (err instanceof ReviewMediaUploadError && err.status === 401) {
            persistDraftForReauth({ attachments: attachmentsRef.current })
            setSessionExpired(true)
            setError(null)
            onSessionExpired?.()
            return
          }
          const label = file.name.trim() || 'Selected file'
          failures.push(`${label}: ${mapMediaUploadError(err)}`)
        }
      }
      if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
      const feedback = buildBatchUploadFeedback(limitNotice, failures)
      if (feedback) {
        setError(feedback)
      }
    } finally {
      if (uploadAbortRef.current === uploadController) {
        uploadAbortRef.current = null
      }
      if (activeSeqRef.current === requestSeq) {
        setUploading(false)
      }
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading || authState !== 'authenticated') return
    setError(null)
    setSessionExpired(false)

    const validationError = validateQaSubmission({
      name,
      content,
      requireName: !hasAccountName,
    })
    if (validationError) {
      setError(validationError)
      return
    }

    const requestSeq = activeSeqRef.current
    const capturedLifecycleKey = lifecycleKey
    const capturedProductId = productId
    const capturedReplyTarget = effectiveReplyTarget
    const controller = new AbortController()
    submitAbortRef.current?.abort()
    submitAbortRef.current = controller

    setSubmitting(true)
    try {
      const cleanName = name.trim()
      const res = await fetch('/account/api/discussion', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          product_id: capturedProductId,
          ...(cleanName ? { name: cleanName } : {}),
          content: content.trim(),
          ...(capturedReplyTarget ? { parent_id: capturedReplyTarget.id } : {}),
          media: attachments,
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        code?: string
        status?: string
        requires_approval?: boolean
      } | null

      if (activeSeqRef.current !== requestSeq) return

      if (res.status === 401) {
        persistDraftForReauth({ replyTarget: capturedReplyTarget })
        setSessionExpired(true)
        onSessionExpired?.()
        return
      }

      if (!res.ok || body?.success !== true) {
        setError(mapFeedbackSubmissionError(body?.code, res.status, 'qa'))
        return
      }

      clearSavedFeedbackDraft('qa', capturedProductId)
      setDraftRestored(false)

      if (!capturedReplyTarget) {
        trackLead({
          leadType: 'product_question',
          placement: 'qa_modal',
          productId: capturedProductId,
          pageType: 'pdp',
        })
      }

      const receipt = resolveFeedbackSubmissionReceipt(
        body,
        capturedReplyTarget ? 'reply' : 'question'
      )

      activeSeqRef.current += 1
      setContent('')
      setAttachments([])
      setRestoredReplyTarget(null)
      if (receipt.status === 'pending' || receipt.requiresApproval) {
        setPendingReceipt(receipt)
      }
      onSubmitted(receipt, capturedLifecycleKey)
    } catch {
      if (activeSeqRef.current !== requestSeq) return
      setError('We could not post your message right now. Please try again.')
    } finally {
      if (activeSeqRef.current === requestSeq) {
        setSubmitting(false)
      }
    }
  }

  const title = effectiveReplyTarget
    ? `Reply to ${effectiveReplyTarget.name}`
    : 'Ask a Question'
  const description = effectiveReplyTarget
    ? 'Share an answer or follow-up note with the studio thread.'
    : 'Ask our jewelers about sizing, chain pairings, solid gold upgrades, or custom engraving.'

  return (
    <Dialog.Root open={open} onOpenChange={handleModalOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-pdp-modal-overlay="qa"
          className="fixed inset-0 z-50 bg-black/60 d4u-overlay-animate"
        />
        <Dialog.Content
          aria-modal="true"
          data-pdp-qa-modal="true"
          data-clarity-mask="true"
          onCloseAutoFocus={(event) => {
            const target = returnFocusRef?.current
            if (target && target.isConnected) {
              event.preventDefault()
              target.focus()
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[560px] max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E5E5E5] bg-white shadow-2xl focus:outline-none d4u-overlay-animate"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E5E5E5] px-6 py-5">
            <div className="min-w-0 space-y-1">
              <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
                ATELIER Q&amp;A
              </p>
              <Dialog.Title className="m-0 text-[18px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
                {title}
              </Dialog.Title>
              <Dialog.Description className="m-0 text-[13px] leading-[1.5] text-[#595959]">
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={`Close ${title}`}
                data-pdp-qa-modal-close="true"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E5E5E5] bg-white text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </Dialog.Close>
          </div>

          {pendingReceipt ? (
            <PendingModerationReceiptPanel
              receipt={pendingReceipt}
              onDone={() => handleModalOpenChange(false)}
            />
          ) : authState !== 'authenticated' ? (
            <FeedbackAuthGatePanel
              authState={authState}
              kind="qa"
              loginHref={loginHref}
              onCancel={() => handleModalOpenChange(false)}
              onRetryAuth={onRetryAuth}
            />
          ) : (
            <form
              onSubmit={handleSubmit}
              data-clarity-mask="true"
              className="overflow-y-auto px-6 py-5 space-y-4"
            >
              {draftRestored ? (
                <p
                  data-feedback-draft-restored="true"
                  className="m-0 rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-3.5 py-2 text-[12.5px] font-medium text-[#0B0B0B]"
                >
                  Your unsent draft has been restored.
                </p>
              ) : null}

              <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                <span className="font-medium text-[#0B0B0B]">
                  {displayIdentity
                    ? `Posting as ${displayIdentity}`
                    : 'Signed in with your 365D4U account'}
                </span>
                <span className="text-[#737373]">
                  Account verified · Email stays private
                </span>
              </div>
              <div>
                <label
                  htmlFor="pdp-qa-name"
                  className="block text-[12.5px] font-medium text-[#0B0B0B] mb-1.5"
                >
                  {hasAccountName ? (
                    <>
                      Display Name{' '}
                      <span className="font-normal text-[#737373]">(optional)</span>
                    </>
                  ) : (
                    'Display Name *'
                  )}
                </label>
                <input
                  id="pdp-qa-name"
                  type="text"
                  required={!hasAccountName}
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    nameDirtyRef.current = true
                    setName(e.target.value)
                  }}
                  placeholder={prefill?.name || 'e.g. Jordan'}
                  className="w-full rounded-xl border border-[#E5E5E5] bg-white px-3.5 py-2.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8C8C8C] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="pdp-qa-content"
                  className="block text-[12.5px] font-medium text-[#0B0B0B] mb-1.5"
                >
                  {effectiveReplyTarget ? 'Your Reply *' : 'Your Question *'}
                </label>
                <textarea
                  id="pdp-qa-content"
                  required
                  rows={4}
                  minLength={3}
                  maxLength={5000}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder={
                    effectiveReplyTarget
                      ? 'Write your reply...'
                      : 'Ask about stone clarity, sizing, solid gold upgrades, or shipping timing...'
                  }
                  className="w-full rounded-xl border border-[#E5E5E5] bg-white px-3.5 py-2.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8C8C8C] focus:border-[#0B0B0B] focus:outline-none resize-y"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 rounded-full border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-2 text-[12.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer">
                    <Paperclip className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>
                      {uploading
                        ? 'Uploading...'
                        : `Attach Photo / MP4 (${attachments.length}/${MAX_QA_ATTACHMENTS})`}
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                      multiple
                      disabled={uploading || attachments.length >= MAX_QA_ATTACHMENTS}
                      onChange={handleFileChange}
                      className="sr-only"
                    />
                  </label>
                  <span className="text-[12px] text-[#737373]">
                    Up to {MAX_QA_ATTACHMENTS} files · JPG, PNG, WebP, GIF, or MP4 · max 10 MB each
                  </span>
                </div>

                {attachments.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((att, idx) => (
                      <div
                        key={`${att.url}-${idx}`}
                        className="relative h-16 w-16 overflow-hidden rounded-xl border border-[#E5E5E5] bg-[#F6F6F6]"
                      >
                        {att.type === 'video' ? (
                          <div className="flex h-full w-full items-center justify-center bg-[#0B0B0B] text-[11px] font-medium text-white">
                            MP4
                          </div>
                        ) : (
                          <SafeMediaImage
                            src={att.url}
                            alt="Uploaded attachment"
                            className="h-full w-full object-cover block"
                          />
                        )}
                        <button
                          type="button"
                          aria-label="Remove attachment"
                          onClick={() =>
                            setAttachments((prev) => {
                              const next = prev.filter((_, i) => i !== idx)
                              attachmentsRef.current = next
                              return next
                            })
                          }
                          className="absolute top-0.5 right-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0B0B0B] text-white cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {sessionExpired ? (
                <SessionExpiredInlineAlert
                  loginHref={loginHref}
                  onBeforeSignIn={() => persistDraftForReauth()}
                />
              ) : null}

              {error ? (
                <p role="alert" className="m-0 text-[13px] font-medium text-[#b91c1c]">
                  {error}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E5E5] pt-4">
                <button
                  type="button"
                  onClick={() => handleModalOpenChange(false)}
                  className="rounded-full border border-[#E5E5E5] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || uploading}
                  className="rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {submitting
                    ? 'Posting...'
                    : effectiveReplyTarget
                      ? 'Post Reply'
                      : 'Post Question'}
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export interface WriteStoreReviewModalProps {
  open: boolean
  /** Browser analytics only. Store-wide reviews on /customer-says have no product. */
  pdp?: ProductReviewContext
  onOpenChange: (open: boolean) => void
  lifecycleKey: string
  sessionEpoch: number
  authState: FeedbackAuthState
  accountKey: string | null
  onRetryAuth: () => void
  onSessionExpired?: () => void
  loginFallbackPath: string
  prefill: SessionPrefillResult | null
  /**
   * Explicitly enables guest (no-login) review submission on `/customer-says`.
   * Must remain false/omitted on PDP product review modals.
   */
  allowGuest?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  onSubmitted: (receipt: FeedbackSubmissionReceipt, lifecycleKey: string) => void
}

export function WriteStoreReviewModal({
  open,
  pdp,
  onOpenChange,
  lifecycleKey,
  sessionEpoch,
  authState,
  accountKey,
  onRetryAuth,
  onSessionExpired,
  loginFallbackPath,
  prefill,
  allowGuest = false,
  returnFocusRef,
  onSubmitted,
}: WriteStoreReviewModalProps) {
  const [rating, setRating] = useState(5)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [company, setCompany] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [draftRestored, setDraftRestored] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [pendingReceipt, setPendingReceipt] =
    useState<FeedbackSubmissionReceipt | null>(null)
  const [lockedToAuthenticated, setLockedToAuthenticated] = useState(false)

  const activeSeqRef = useRef(0)
  const submitAbortRef = useRef<AbortController | null>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const attachmentsRef = useRef<UploadedReviewMedia[]>([])
  const nameDirtyRef = useRef(false)
  const lastSessionEpochRef = useRef(sessionEpoch)
  const lastAccountKeyRef = useRef<string | null>(accountKey)
  const draftOwnerKeyRef = useRef<string | null>(null)
  const restoredDraftForOpenRef = useRef(false)
  const wasGuestModeRef = useRef(false)

  if (accountKey) {
    lastAccountKeyRef.current = accountKey
  }

  // Once a modal session starts or upgrades to authenticated, NEVER silently downgrade it to guest.
  const isGuestMode =
    allowGuest &&
    !lockedToAuthenticated &&
    (authState === 'unauthenticated' || authState === 'error')

  const loginHref = useMemo(
    () =>
      open
        ? buildFeedbackLoginHref(loginFallbackPath, { type: 'review' })
        : buildFeedbackLoginHref(
            loginFallbackPath,
            { type: 'review' },
            loginFallbackPath
          ),
    [open, loginFallbackPath]
  )

  const persistDraftForReauth = (override?: {
    rating?: number
    name?: string
    content?: string
    attachments?: UploadedReviewMedia[]
  }) => {
    const key = accountKey || lastAccountKeyRef.current
    if (!key) return
    saveFeedbackDraft({
      kind: 'review',
      accountKey: key,
      rating: override?.rating ?? rating,
      name: override?.name ?? name,
      content: override?.content ?? content,
      attachments: override?.attachments ?? attachmentsRef.current,
    })
  }

  const handleModalOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      submitAbortRef.current?.abort()
      submitAbortRef.current = null
      if (!sessionExpired && draftRestored) {
        clearSavedFeedbackDraft('review')
      }
    }
    onOpenChange(nextOpen)
  }

  // Isolate every modal open lifecycle cleanly
  useEffect(() => {
    activeSeqRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    attachmentsRef.current = []
    nameDirtyRef.current = false
    draftOwnerKeyRef.current = null
    restoredDraftForOpenRef.current = false
    wasGuestModeRef.current = false
    setRating(5)
    setName('')
    setEmail('')
    setCompany('')
    setContent('')
    setAttachments([])
    setDraftRestored(false)
    setUploading(false)
    setSubmitting(false)
    setError(null)
    setSessionExpired(false)
    setPendingReceipt(null)
    setLockedToAuthenticated(false)
  }, [open, lifecycleKey])

  // Lock modal to authenticated mode once authenticated; if upgrading from guest (e.g. login in another tab),
  // abort in-flight guest work and clear guest-only fields so identities never mix.
  useEffect(() => {
    if (!open) return
    if (authState === 'authenticated') {
      if (wasGuestModeRef.current) {
        activeSeqRef.current += 1
        uploadAbortRef.current?.abort()
        uploadAbortRef.current = null
        submitAbortRef.current?.abort()
        submitAbortRef.current = null
        attachmentsRef.current = []
        setAttachments([])
        setEmail('')
        setCompany('')
        setUploading(false)
        setSubmitting(false)
        setError(null)
      }
      wasGuestModeRef.current = false
      setLockedToAuthenticated(true)
    } else if (isGuestMode) {
      wasGuestModeRef.current = true
    }
  }, [open, authState, isGuestMode])

  // Abort in-flight work if an authenticated session logs out while modal remains open
  useEffect(() => {
    if (!open || authState !== 'unauthenticated' || isGuestMode) return
    activeSeqRef.current += 1
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    setUploading(false)
    setSubmitting(false)
  }, [open, authState, isGuestMode])

  // Clear auto-prefilled identity on logout/account switch while preserving manual edits
  useEffect(() => {
    if (lastSessionEpochRef.current === sessionEpoch) return
    lastSessionEpochRef.current = sessionEpoch
    if (!nameDirtyRef.current) setName('')
  }, [sessionEpoch])

  // Bind open modal draft strictly to the originating account; purge all in-memory & storage state on account switch
  useEffect(() => {
    if (!open || authState !== 'authenticated' || !accountKey) return

    const previousOwner = draftOwnerKeyRef.current
    if (previousOwner && previousOwner !== accountKey) {
      activeSeqRef.current += 1
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
      submitAbortRef.current?.abort()
      submitAbortRef.current = null
      attachmentsRef.current = []
      draftOwnerKeyRef.current = accountKey
      lastAccountKeyRef.current = accountKey
      nameDirtyRef.current = false
      restoredDraftForOpenRef.current = true

      clearSavedFeedbackDraft('review')
      setRating(5)
      setName(prefill?.name ?? '')
      setEmail('')
      setCompany('')
      setContent('')
      setAttachments([])
      setDraftRestored(false)
      setUploading(false)
      setSubmitting(false)
      setError(null)
      setSessionExpired(false)
      setPendingReceipt(null)
      return
    }

    if (previousOwner === accountKey) {
      // Same account re-authenticated (e.g. in another tab after 401): keep draft and clear stale 401 alert
      setSessionExpired(false)
    } else {
      draftOwnerKeyRef.current = accountKey
    }

    if (restoredDraftForOpenRef.current) return
    restoredDraftForOpenRef.current = true

    const saved = readFeedbackDraftForAccount({
      kind: 'review',
      accountKey,
    })
    if (!saved) return

    if (typeof saved.rating === 'number') {
      setRating(saved.rating)
    }
    if (saved.name.trim()) {
      nameDirtyRef.current = true
      setName(saved.name)
    }
    if (saved.content) {
      setContent(saved.content)
    }
    if (saved.attachments.length > 0) {
      attachmentsRef.current = saved.attachments
      setAttachments(saved.attachments)
    }
    setDraftRestored(true)
  }, [open, lifecycleKey, authState, accountKey, prefill])

  // Apply signed-in prefill only into untouched, empty fields
  useEffect(() => {
    if (!open || !prefill || isGuestMode) return
    if (!nameDirtyRef.current && prefill.name) {
      setName((prev) => (prev.trim() ? prev : prefill.name))
    }
  }, [open, lifecycleKey, prefill, isGuestMode])

  useEffect(() => {
    return () => {
      activeSeqRef.current += 1
      uploadAbortRef.current?.abort()
      submitAbortRef.current?.abort()
    }
  }, [])

  const hasAccountName = !isGuestMode && Boolean(prefill?.name?.trim())
  const displayIdentity = name.trim() || prefill?.name?.trim() || ''
  const canInteractWithForm = authState === 'authenticated' || isGuestMode

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0 || !canInteractWithForm) return

    const remaining = Math.max(0, MAX_REVIEW_ATTACHMENTS - attachmentsRef.current.length)
    if (remaining === 0) {
      setError(
        `You can attach up to ${MAX_REVIEW_ATTACHMENTS} photos or videos per review.`
      )
      return
    }

    const skippedCount = Math.max(0, files.length - remaining)
    const limitNotice =
      skippedCount > 0
        ? `Only ${remaining} more ${remaining === 1 ? 'file' : 'files'} could be added (maximum ${MAX_REVIEW_ATTACHMENTS} per review); ${skippedCount} extra ${skippedCount === 1 ? 'file was' : 'files were'} skipped.`
        : null

    const requestSeq = activeSeqRef.current
    const uploadAsGuest = isGuestMode
    const uploadController = new AbortController()
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = uploadController
    setError(null)
    setSessionExpired(false)
    setUploading(true)

    const failures: string[] = []
    try {
      for (const file of files.slice(0, remaining)) {
        if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
        try {
          const res = await uploadReviewMediaFile(file, {
            signal: uploadController.signal,
            ...(uploadAsGuest ? { scope: 'store_review' as const } : {}),
          })
          if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
          setAttachments((prev) => {
            const next = [...prev, res]
            attachmentsRef.current = next
            return next
          })
        } catch (err) {
          if (
            activeSeqRef.current !== requestSeq ||
            uploadController.signal.aborted ||
            (err instanceof ReviewMediaUploadError && err.code === 'UPLOAD_ABORTED')
          ) {
            return
          }
          if (!uploadAsGuest && err instanceof ReviewMediaUploadError && err.status === 401) {
            persistDraftForReauth({ attachments: attachmentsRef.current })
            setSessionExpired(true)
            setError(null)
            onSessionExpired?.()
            return
          }
          const label = file.name.trim() || 'Selected file'
          failures.push(`${label}: ${mapMediaUploadError(err)}`)
        }
      }
      if (activeSeqRef.current !== requestSeq || uploadController.signal.aborted) return
      const feedback = buildBatchUploadFeedback(limitNotice, failures)
      if (feedback) {
        setError(feedback)
      }
    } finally {
      if (uploadAbortRef.current === uploadController) {
        uploadAbortRef.current = null
      }
      if (activeSeqRef.current === requestSeq) {
        setUploading(false)
      }
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading || !canInteractWithForm) return
    setError(null)
    setSessionExpired(false)

    const submitAsGuest = isGuestMode
    const validationError = submitAsGuest
      ? validateGuestStoreReviewSubmission({
          rating,
          name,
          email,
          content,
        })
      : validateStoreReviewSubmission({
          rating,
          name,
          content,
          requireName: !hasAccountName,
        })
    if (validationError) {
      setError(validationError)
      return
    }

    const requestSeq = activeSeqRef.current
    const capturedLifecycleKey = lifecycleKey
    const controller = new AbortController()
    submitAbortRef.current?.abort()
    submitAbortRef.current = controller

    setSubmitting(true)
    try {
      const cleanName = name.trim()
      const endpoint = submitAsGuest ? '/shop/api/reviews' : '/account/api/reviews'
      const requestBody = submitAsGuest
        ? {
            type: 'review',
            name: cleanName,
            email: email.trim().toLowerCase(),
            rating,
            content: content.trim(),
            ...(company ? { company } : {}),
            media: attachments,
          }
        : {
            ...(cleanName ? { name: cleanName } : {}),
            rating,
            content: content.trim(),
            media: attachments,
          }

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify(requestBody),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        code?: string
        message?: string
        status?: string
        requires_approval?: boolean
      } | null

      if (activeSeqRef.current !== requestSeq || controller.signal.aborted) return

      if (!submitAsGuest && res.status === 401) {
        persistDraftForReauth()
        setSessionExpired(true)
        onSessionExpired?.()
        return
      }

      if (!res.ok || body?.success !== true) {
        setError(
          mapFeedbackSubmissionError(body?.code, res.status, 'review', {
            retryAfter: res.headers.get('retry-after'),
            serverMessage: body?.message,
          })
        )
        return
      }

      if (pdp) {
        trackProductReview({ ...pdp, rating, hasMedia: attachments.length > 0 })
      }

      if (!submitAsGuest) {
        clearSavedFeedbackDraft('review')
        setDraftRestored(false)
      }

      const receipt = resolveFeedbackSubmissionReceipt(body, 'review')

      activeSeqRef.current += 1
      setContent('')
      setEmail('')
      setCompany('')
      setRating(5)
      setAttachments([])
      attachmentsRef.current = []
      if (receipt.status === 'pending' || receipt.requiresApproval) {
        setPendingReceipt(receipt)
      }
      onSubmitted(receipt, capturedLifecycleKey)
    } catch {
      if (activeSeqRef.current !== requestSeq) return
      setError('We could not submit your review right now. Please try again.')
    } finally {
      if (activeSeqRef.current === requestSeq) {
        setSubmitting(false)
      }
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleModalOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-pdp-modal-overlay="write-review"
          className="fixed inset-0 z-50 bg-black/60 d4u-overlay-animate"
        />
        <Dialog.Content
          aria-modal="true"
          data-pdp-write-review-modal="true"
          data-review-submission-mode={isGuestMode ? 'guest' : 'authenticated'}
          data-clarity-mask="true"
          onCloseAutoFocus={(event) => {
            const target = returnFocusRef?.current
            if (target && target.isConnected) {
              event.preventDefault()
              target.focus()
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[560px] max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white shadow-2xl focus:outline-none d4u-overlay-animate"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E5E2DC] px-6 py-5">
            <div className="min-w-0 space-y-1">
              <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
                {isGuestMode ? '365D4U CUSTOMER REVIEWS' : '365D4U VERIFIED REVIEWS'}
              </p>
              <Dialog.Title className="m-0 text-[18px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
                Write a Store Review
              </Dialog.Title>
              <Dialog.Description className="m-0 text-[13px] leading-[1.5] text-[#595959]">
                Share your experience with 365D4U craftsmanship, packaging, and service.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close Write a Store Review"
                data-pdp-write-review-modal-close="true"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </Dialog.Close>
          </div>

          {pendingReceipt ? (
            <PendingModerationReceiptPanel
              receipt={pendingReceipt}
              onDone={() => handleModalOpenChange(false)}
            />
          ) : !canInteractWithForm ? (
            <FeedbackAuthGatePanel
              authState={authState}
              kind="review"
              loginHref={loginHref}
              onCancel={() => handleModalOpenChange(false)}
              onRetryAuth={onRetryAuth}
            />
          ) : (
            <form
              onSubmit={handleSubmit}
              data-clarity-mask="true"
              className="overflow-y-auto px-6 py-5 space-y-4"
            >
              {!isGuestMode && draftRestored ? (
                <p
                  data-feedback-draft-restored="true"
                  className="m-0 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2 text-[12.5px] font-medium text-[#0B0B0B]"
                >
                  Your unsent draft has been restored.
                </p>
              ) : null}

              {!isGuestMode ? (
                <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                  <span className="font-medium text-[#0B0B0B]">
                    {displayIdentity
                      ? `Posting as ${displayIdentity}`
                      : 'Signed in with your 365D4U account'}
                  </span>
                  <span className="text-[#595959]">
                    {prefill?.email
                      ? `${prefill.email} · Private`
                      : 'Account verified · Email stays private'}
                  </span>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <span className="block text-[12.5px] font-medium text-[#0B0B0B]">
                  Overall Rating *
                </span>
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRating(star)}
                      aria-label={`Rate ${star} out of 5 stars`}
                      aria-pressed={rating === star}
                      className="p-1 cursor-pointer bg-transparent border-0"
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        className={`h-6 w-6 transition-colors ${
                          star <= rating ? 'text-[#0B0B0B]' : 'text-[#D9D4CA]'
                        }`}
                      >
                        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                      </svg>
                    </button>
                  ))}
                  <span className="ml-2 text-[13px] font-medium text-[#595959] tabular-nums">
                    {rating} / 5
                  </span>
                </div>
              </div>

              <div>
                <label
                  htmlFor="pdp-review-name"
                  className="block text-[12.5px] font-medium text-[#0B0B0B] mb-1.5"
                >
                  {isGuestMode ? (
                    'Name *'
                  ) : hasAccountName ? (
                    <>
                      Display Name{' '}
                      <span className="font-normal text-[#737373]">(optional)</span>
                    </>
                  ) : (
                    'Display Name *'
                  )}
                </label>
                <input
                  id="pdp-review-name"
                  type="text"
                  required={isGuestMode || !hasAccountName}
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    nameDirtyRef.current = true
                    setName(e.target.value)
                  }}
                  placeholder={(!isGuestMode && prefill?.name) || 'e.g. Marcus'}
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8C8C8C] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>

              {isGuestMode ? (
                <div>
                  <label
                    htmlFor="pdp-review-email"
                    className="block text-[12.5px] font-medium text-[#0B0B0B] mb-1.5"
                  >
                    Email *
                  </label>
                  <input
                    id="pdp-review-email"
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8C8C8C] focus:border-[#0B0B0B] focus:outline-none"
                  />
                  <p className="m-0 mt-1.5 text-[12px] text-[#737373]">
                    For verification &amp; moderation only — never published.
                  </p>
                </div>
              ) : null}

              {isGuestMode ? (
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    width: '1px',
                    height: '1px',
                    padding: 0,
                    margin: '-1px',
                    overflow: 'hidden',
                    clip: 'rect(0, 0, 0, 0)',
                    whiteSpace: 'nowrap',
                    border: 0,
                  }}
                >
                  <label htmlFor="pdp-review-company">Company</label>
                  <input
                    id="pdp-review-company"
                    name="company"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    maxLength={200}
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                  />
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="pdp-review-content"
                  className="block text-[12.5px] font-medium text-[#0B0B0B] mb-1.5"
                >
                  Your Review *
                </label>
                <textarea
                  id="pdp-review-content"
                  required
                  rows={4}
                  minLength={3}
                  maxLength={5000}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Tell us about your piece, stone fire, packaging, and atelier communication..."
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8C8C8C] focus:border-[#0B0B0B] focus:outline-none resize-y"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2 text-[12.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer">
                    <Paperclip className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>
                      {uploading
                        ? 'Uploading...'
                        : `Add Photos / MP4 (${attachments.length}/${MAX_REVIEW_ATTACHMENTS})`}
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                      multiple
                      disabled={uploading || attachments.length >= MAX_REVIEW_ATTACHMENTS}
                      onChange={handleFileChange}
                      className="sr-only"
                    />
                  </label>
                  <span className="text-[12px] text-[#737373]">
                    Up to {MAX_REVIEW_ATTACHMENTS} files · max 10 MB each
                  </span>
                </div>

                {attachments.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((att, idx) => (
                      <div
                        key={`${att.url}-${idx}`}
                        className="relative h-16 w-16 overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3]"
                      >
                        {att.type === 'video' ? (
                          <div className="flex h-full w-full items-center justify-center bg-[#0B0B0B] text-[11px] font-medium text-white">
                            MP4
                          </div>
                        ) : (
                          <SafeMediaImage
                            src={att.url}
                            alt="Uploaded review photo"
                            className="h-full w-full object-cover block"
                          />
                        )}
                        <button
                          type="button"
                          aria-label="Remove attachment"
                          onClick={() =>
                            setAttachments((prev) => {
                              const next = prev.filter((_, i) => i !== idx)
                              attachmentsRef.current = next
                              return next
                            })
                          }
                          className="absolute top-0.5 right-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0B0B0B] text-white cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              <p className="m-0 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 text-[12px] leading-[1.5] text-[#595959]">
                All reviews are reviewed by our team before appearing publicly.
              </p>

              {!isGuestMode && sessionExpired ? (
                <SessionExpiredInlineAlert
                  loginHref={loginHref}
                  onBeforeSignIn={() => persistDraftForReauth()}
                />
              ) : null}

              {error ? (
                <p role="alert" className="m-0 text-[13px] font-medium text-[#b91c1c]">
                  {error}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E2DC] pt-4">
                <button
                  type="button"
                  onClick={() => handleModalOpenChange(false)}
                  className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || uploading}
                  className="rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-medium text-white hover:bg-[#262626] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {submitting ? 'Submitting...' : 'Submit Review'}
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export interface SolidMediaLightboxState {
  items: PublicMediaAttachment[]
  index: number
  authorName: string
  dateLabel?: string
  rating?: number | null
  title?: string | null
  content: string
  badgeLabel: string
}

export interface SolidMediaLightboxProps {
  state: SolidMediaLightboxState | null
  onClose: () => void
  onIndexChange: (nextIndex: number) => void
}

export function SolidMediaLightbox({
  state,
  onClose,
  onIndexChange,
}: SolidMediaLightboxProps) {
  const itemCount = state?.items.length ?? 0
  const safeIndex =
    state && itemCount > 0
      ? Math.max(0, Math.min(itemCount - 1, state.index))
      : 0
  const activeMedia = state?.items[safeIndex] ?? null

  useEffect(() => {
    if (!state || itemCount <= 1) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onIndexChange((safeIndex - 1 + itemCount) % itemCount)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        onIndexChange((safeIndex + 1) % itemCount)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [state, itemCount, safeIndex, onIndexChange])

  return (
    <Dialog.Root
      open={state !== null && activeMedia !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-pdp-lightbox-overlay="true"
          className="fixed inset-0 z-50 bg-black/85 d4u-overlay-animate"
        />
        <Dialog.Content
          aria-modal="true"
          data-pdp-media-lightbox="true"
          className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-[960px] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-[#262626] bg-[#0B0B0B] shadow-2xl focus:outline-none d4u-overlay-animate"
        >
          <Dialog.Title className="sr-only">
            {state ? `${state.badgeLabel} · ${state.authorName}` : 'Client Media'}
          </Dialog.Title>
          <Dialog.Description className="sr-only">
            Inspect verified customer photo or video attachment
          </Dialog.Description>

          <Dialog.Close asChild>
            <button
              type="button"
              aria-label="Close media lightbox"
              data-pdp-lightbox-close="true"
              className="absolute top-3.5 right-3.5 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#E5E5E5] bg-white text-[#0B0B0B] hover:bg-[#F6F6F6] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.8} />
            </button>
          </Dialog.Close>

          {state && activeMedia ? (
            <div className="grid grid-cols-1 md:grid-cols-12 max-h-[86vh] overflow-y-auto">
              {/* Pure Black Media Stage */}
              <div className="md:col-span-7 relative bg-[#0B0B0B] flex flex-col justify-between min-h-[300px] sm:min-h-[440px]">
                <div className="relative flex-1 flex items-center justify-center p-4 sm:p-6">
                  {activeMedia.type === 'video' ? (
                    <video
                      preload="none"
                      key={activeMedia.url}
                      src={activeMedia.url}
                      poster={activeMedia.previewUrl || undefined}
                      controls
                      autoPlay
                      playsInline
                      className="max-h-[64vh] w-full object-contain block bg-black"
                    />
                  ) : (
                    <SafeMediaImage
                      src={activeMedia.url}
                      alt={`${state.badgeLabel} media by ${state.authorName}`}
                      loading="lazy"
                      className="max-h-[64vh] w-auto max-w-full object-contain block"
                    />
                  )}

                  {itemCount > 1 ? (
                    <>
                      <button
                        type="button"
                        aria-label="Previous media"
                        onClick={() =>
                          onIndexChange((safeIndex - 1 + itemCount) % itemCount)
                        }
                        className="absolute left-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-[#111111] text-white hover:bg-[#262626] transition-colors cursor-pointer"
                      >
                        <ChevronLeft className="h-5 w-5" strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        aria-label="Next media"
                        onClick={() =>
                          onIndexChange((safeIndex + 1) % itemCount)
                        }
                        className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-[#111111] text-white hover:bg-[#262626] transition-colors cursor-pointer"
                      >
                        <ChevronRight className="h-5 w-5" strokeWidth={1.8} />
                      </button>
                      <span className="absolute top-3.5 left-3.5 rounded-full border border-white/20 bg-[#111111] px-3 py-1 text-[11.5px] font-medium text-white tabular-nums">
                        {safeIndex + 1} / {itemCount}
                      </span>
                    </>
                  ) : null}
                </div>

                {itemCount > 1 ? (
                  <div className="flex items-center justify-center gap-2 border-t border-white/10 bg-[#111111] px-4 py-3 overflow-x-auto">
                    {state.items.map((item, idx) => {
                      const active = idx === safeIndex
                      return (
                        <button
                          key={`${item.url}-${idx}`}
                          type="button"
                          onClick={() => onIndexChange(idx)}
                          aria-label={`View attachment ${idx + 1} of ${itemCount}`}
                          aria-current={active ? 'true' : undefined}
                          className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border-2 p-0 bg-[#1A1A1A] cursor-pointer ${
                            active ? 'border-white' : 'border-transparent opacity-65 hover:opacity-100'
                          }`}
                        >
                          {item.type === 'video' ? (
                            item.previewUrl ? (
                              <>
                                <SafeMediaImage
                                  src={item.previewUrl}
                                  alt=""
                                  className="h-full w-full object-cover block"
                                />
                                <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">
                                  <Play className="h-3.5 w-3.5 fill-white" />
                                </span>
                              </>
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-white">
                                MP4
                              </span>
                            )
                          ) : (
                            <SafeMediaImage
                              src={item.url}
                              alt=""
                              className="h-full w-full object-cover block"
                            />
                          )}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>

              {/* Pure White Details Column */}
              <div className="md:col-span-5 bg-white p-6 sm:p-7 md:pt-14 flex flex-col justify-between gap-6">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {typeof state.rating === 'number' && state.rating >= 1 && state.rating <= 5 ? (
                      <ObsidianStars rating={state.rating} sizeClass="h-4 w-4" />
                    ) : null}
                    <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                      {state.badgeLabel}
                    </span>
                  </div>

                  {state.title ? (
                    <h3 className="m-0 text-[16px] font-semibold text-[#0B0B0B] leading-snug">
                      {state.title}
                    </h3>
                  ) : null}

                  <p className="m-0 text-[14px] leading-[1.65] text-[#333333] whitespace-pre-line">
                    {state.content}
                  </p>
                </div>

                <div className="border-t border-[#E5E5E5] pt-4 flex items-center justify-between gap-3">
                  <span className="text-[13.5px] font-semibold text-[#0B0B0B] truncate">
                    {state.authorName}
                  </span>
                  {state.dateLabel ? (
                    <span className="text-[12px] text-[#737373] shrink-0 tabular-nums">
                      {state.dateLabel}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
