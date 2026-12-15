'use client'

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ChevronLeft,
  ChevronRight,
  Paperclip,
  Play,
  X,
} from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  uploadReviewMediaFile,
  type UploadedReviewMedia,
} from '@/components/reviews/MediaUploadHelper'
import type { PublicMediaAttachment } from '@/lib/catalog-api'
import { trackLead } from '@/lib/tracking'
import {
  mapFeedbackSubmissionError,
  mapMediaUploadError,
  validateQaSubmission,
  validateStoreReviewSubmission,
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

export interface AskQuestionModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  lifecycleKey: string
  sessionEpoch: number
  productId: string
  replyTarget: { id: string; name: string } | null
  prefill: SessionPrefillResult | null
  onSubmitted: (notice: string, lifecycleKey: string) => void
}

export function AskQuestionModal({
  open,
  onOpenChange,
  lifecycleKey,
  sessionEpoch,
  productId,
  replyTarget,
  prefill,
  onSubmitted,
}: AskQuestionModalProps) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeSeqRef = useRef(0)
  const submitAbortRef = useRef<AbortController | null>(null)
  const nameDirtyRef = useRef(false)
  const emailDirtyRef = useRef(false)
  const lastSessionEpochRef = useRef(sessionEpoch)

  // Isolate every open / target / product / page lifecycle cleanly
  useEffect(() => {
    activeSeqRef.current += 1
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    nameDirtyRef.current = false
    emailDirtyRef.current = false
    setName('')
    setEmail('')
    setContent('')
    setAttachments([])
    setUploading(false)
    setSubmitting(false)
    setError(null)
  }, [open, lifecycleKey])

  // Clear auto-prefilled identity on logout/account switch while preserving manual edits
  useEffect(() => {
    if (lastSessionEpochRef.current === sessionEpoch) return
    lastSessionEpochRef.current = sessionEpoch
    if (!nameDirtyRef.current) setName('')
    if (!emailDirtyRef.current) setEmail('')
  }, [sessionEpoch])

  // Apply signed-in prefill only into untouched, empty fields
  useEffect(() => {
    if (!open || !prefill) return
    if (!nameDirtyRef.current && prefill.name) {
      setName((prev) => (prev.trim() ? prev : prefill.name))
    }
    if (!emailDirtyRef.current && prefill.email) {
      setEmail((prev) => (prev.trim() ? prev : prefill.email))
    }
  }, [open, lifecycleKey, prefill])

  // Abort any in-flight request on unmount
  useEffect(() => {
    return () => {
      activeSeqRef.current += 1
      submitAbortRef.current?.abort()
    }
  }, [])

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return

    const remaining = Math.max(0, MAX_QA_ATTACHMENTS - attachments.length)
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
    setError(null)
    setUploading(true)

    const failures: string[] = []
    try {
      for (const file of files.slice(0, remaining)) {
        if (activeSeqRef.current !== requestSeq) return
        try {
          const res = await uploadReviewMediaFile(file)
          if (activeSeqRef.current !== requestSeq) return
          setAttachments((prev) => [...prev, res])
        } catch (err) {
          if (activeSeqRef.current !== requestSeq) return
          const label = file.name.trim() || 'Selected file'
          failures.push(`${label}: ${mapMediaUploadError(err)}`)
        }
      }
      if (activeSeqRef.current !== requestSeq) return
      const feedback = buildBatchUploadFeedback(limitNotice, failures)
      if (feedback) {
        setError(feedback)
      }
    } finally {
      if (activeSeqRef.current === requestSeq) {
        setUploading(false)
      }
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading) return
    setError(null)

    const validationError = validateQaSubmission({ name, email, content })
    if (validationError) {
      setError(validationError)
      return
    }

    const requestSeq = activeSeqRef.current
    const capturedLifecycleKey = lifecycleKey
    const capturedProductId = productId
    const capturedReplyTarget = replyTarget
    const controller = new AbortController()
    submitAbortRef.current?.abort()
    submitAbortRef.current = controller

    setSubmitting(true)
    try {
      const res = await fetch('/shop/api/discussion', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          product_id: capturedProductId,
          name: name.trim(),
          email: email.trim(),
          content: content.trim(),
          ...(capturedReplyTarget ? { parent_id: capturedReplyTarget.id } : {}),
          media: attachments,
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        code?: string
        requires_approval?: boolean
      } | null

      if (activeSeqRef.current !== requestSeq) return

      if (!res.ok || !body?.success) {
        setError(mapFeedbackSubmissionError(body?.code, res.status, 'qa'))
        return
      }

      if (!capturedReplyTarget) {
        trackLead({
          leadType: 'product_question',
          channel: 'qa_modal',
          productId: capturedProductId,
          pageType: 'pdp',
        })
      }

      const notice = body.requires_approval
        ? capturedReplyTarget
          ? 'Your reply has been submitted and is awaiting moderation.'
          : 'Your question has been submitted and is awaiting moderation.'
        : capturedReplyTarget
          ? 'Your reply has been posted.'
          : 'Your question has been posted.'

      activeSeqRef.current += 1
      setContent('')
      setAttachments([])
      onSubmitted(notice, capturedLifecycleKey)
    } catch {
      if (activeSeqRef.current !== requestSeq) return
      setError('We could not post your message right now. Please try again.')
    } finally {
      if (activeSeqRef.current === requestSeq) {
        setSubmitting(false)
      }
    }
  }

  const title = replyTarget ? `Reply to ${replyTarget.name}` : 'Ask a Question'
  const description = replyTarget
    ? 'Share an answer or follow-up note with the studio thread.'
    : 'Ask our jewelers about sizing, chain pairings, solid gold upgrades, or custom engraving.'

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-pdp-modal-overlay="qa"
          className="fixed inset-0 z-50 bg-black/60 d4u-overlay-animate"
        />
        <Dialog.Content
          aria-modal="true"
          data-pdp-qa-modal="true"
          data-clarity-mask="true"
          className="fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[560px] max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white shadow-2xl focus:outline-none d4u-overlay-animate"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E5E2DC] px-6 py-5">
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
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </Dialog.Close>
          </div>

          <form
            onSubmit={handleSubmit}
            data-clarity-mask="true"
            className="overflow-y-auto px-6 py-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label
                  htmlFor="pdp-qa-name"
                  className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
                >
                  Your Name *
                </label>
                <input
                  id="pdp-qa-name"
                  type="text"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    nameDirtyRef.current = true
                    setName(e.target.value)
                  }}
                  placeholder="e.g. Jordan"
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="pdp-qa-email"
                  className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
                >
                  Email Address *{' '}
                  <span className="font-normal text-[#737373]">(kept private)</span>
                </label>
                <input
                  id="pdp-qa-email"
                  type="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => {
                    emailDirtyRef.current = true
                    setEmail(e.target.value)
                  }}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="pdp-qa-content"
                className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
              >
                {replyTarget ? 'Your Reply *' : 'Your Question *'}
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
                  replyTarget
                    ? 'Write your reply...'
                    : 'Ask about stone clarity, sizing, solid gold upgrades, or shipping timing...'
                }
                className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none resize-y"
              />
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2 text-[12.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer">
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
                      className="relative h-16 w-16 overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F7F6F3]"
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
                          setAttachments((prev) => prev.filter((_, i) => i !== idx))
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

            {error ? (
              <p role="alert" className="m-0 text-[13px] font-medium text-[#b91c1c]">
                {error}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E2DC] pt-4">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer"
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
                  : replyTarget
                    ? 'Post Reply'
                    : 'Post Question'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export interface WriteStoreReviewModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  lifecycleKey: string
  sessionEpoch: number
  prefill: SessionPrefillResult | null
  onSubmitted: (notice: string, lifecycleKey: string) => void
}

export function WriteStoreReviewModal({
  open,
  onOpenChange,
  lifecycleKey,
  sessionEpoch,
  prefill,
  onSubmitted,
}: WriteStoreReviewModalProps) {
  const [rating, setRating] = useState(5)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeSeqRef = useRef(0)
  const submitAbortRef = useRef<AbortController | null>(null)
  const nameDirtyRef = useRef(false)
  const emailDirtyRef = useRef(false)
  const lastSessionEpochRef = useRef(sessionEpoch)

  // Isolate every modal open lifecycle cleanly
  useEffect(() => {
    activeSeqRef.current += 1
    submitAbortRef.current?.abort()
    submitAbortRef.current = null
    nameDirtyRef.current = false
    emailDirtyRef.current = false
    setRating(5)
    setName('')
    setEmail('')
    setContent('')
    setAttachments([])
    setUploading(false)
    setSubmitting(false)
    setError(null)
  }, [open, lifecycleKey])

  // Clear auto-prefilled identity on logout/account switch while preserving manual edits
  useEffect(() => {
    if (lastSessionEpochRef.current === sessionEpoch) return
    lastSessionEpochRef.current = sessionEpoch
    if (!nameDirtyRef.current) setName('')
    if (!emailDirtyRef.current) setEmail('')
  }, [sessionEpoch])

  // Apply signed-in prefill only into untouched, empty fields
  useEffect(() => {
    if (!open || !prefill) return
    if (!nameDirtyRef.current && prefill.name) {
      setName((prev) => (prev.trim() ? prev : prefill.name))
    }
    if (!emailDirtyRef.current && prefill.email) {
      setEmail((prev) => (prev.trim() ? prev : prefill.email))
    }
  }, [open, lifecycleKey, prefill])

  useEffect(() => {
    return () => {
      activeSeqRef.current += 1
      submitAbortRef.current?.abort()
    }
  }, [])

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return

    const remaining = Math.max(0, MAX_REVIEW_ATTACHMENTS - attachments.length)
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
    setError(null)
    setUploading(true)

    const failures: string[] = []
    try {
      for (const file of files.slice(0, remaining)) {
        if (activeSeqRef.current !== requestSeq) return
        try {
          const res = await uploadReviewMediaFile(file)
          if (activeSeqRef.current !== requestSeq) return
          setAttachments((prev) => [...prev, res])
        } catch (err) {
          if (activeSeqRef.current !== requestSeq) return
          const label = file.name.trim() || 'Selected file'
          failures.push(`${label}: ${mapMediaUploadError(err)}`)
        }
      }
      if (activeSeqRef.current !== requestSeq) return
      const feedback = buildBatchUploadFeedback(limitNotice, failures)
      if (feedback) {
        setError(feedback)
      }
    } finally {
      if (activeSeqRef.current === requestSeq) {
        setUploading(false)
      }
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading) return
    setError(null)

    const validationError = validateStoreReviewSubmission({
      rating,
      name,
      email,
      content,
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
      const res = await fetch('/shop/api/reviews', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          rating,
          content: content.trim(),
          media: attachments,
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        code?: string
        requires_approval?: boolean
      } | null

      if (activeSeqRef.current !== requestSeq) return

      if (!res.ok || !body?.success) {
        setError(mapFeedbackSubmissionError(body?.code, res.status, 'review'))
        return
      }

      const notice = body.requires_approval
        ? 'Thank you. Your 365D4U store review has been received and is pending moderation.'
        : 'Thank you. Your 365D4U store review has been published.'

      activeSeqRef.current += 1
      setContent('')
      setRating(5)
      setAttachments([])
      onSubmitted(notice, capturedLifecycleKey)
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
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-pdp-modal-overlay="write-review"
          className="fixed inset-0 z-50 bg-black/60 d4u-overlay-animate"
        />
        <Dialog.Content
          aria-modal="true"
          data-pdp-write-review-modal="true"
          data-clarity-mask="true"
          className="fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[560px] max-h-[88vh] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white shadow-2xl focus:outline-none d4u-overlay-animate"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[#E5E2DC] px-6 py-5">
            <div className="min-w-0 space-y-1">
              <p className="m-0 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
                365D4U VERIFIED REVIEWS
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
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </Dialog.Close>
          </div>

          <form
            onSubmit={handleSubmit}
            data-clarity-mask="true"
            className="overflow-y-auto px-6 py-5 space-y-4"
          >
            <div className="space-y-1.5">
              <span className="block text-[12.5px] font-medium text-[#111111]">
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label
                  htmlFor="pdp-review-name"
                  className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
                >
                  Your Name *
                </label>
                <input
                  id="pdp-review-name"
                  type="text"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    nameDirtyRef.current = true
                    setName(e.target.value)
                  }}
                  placeholder="e.g. Marcus"
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="pdp-review-email"
                  className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
                >
                  Email Address *{' '}
                  <span className="font-normal text-[#737373]">(never published)</span>
                </label>
                <input
                  id="pdp-review-email"
                  type="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => {
                    emailDirtyRef.current = true
                    setEmail(e.target.value)
                  }}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="pdp-review-content"
                className="block text-[12.5px] font-medium text-[#111111] mb-1.5"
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
                className="w-full rounded-xl border border-[#E5E2DC] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] placeholder:text-[#9A968E] focus:border-[#0B0B0B] focus:outline-none resize-y"
              />
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2 text-[12.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer">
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
                          setAttachments((prev) => prev.filter((_, i) => i !== idx))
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

            {error ? (
              <p role="alert" className="m-0 text-[13px] font-medium text-[#b91c1c]">
                {error}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E2DC] pt-4">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] hover:border-[#0B0B0B] transition-colors cursor-pointer"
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
              className="absolute top-3.5 right-3.5 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] hover:bg-[#F7F6F3] transition-colors cursor-pointer"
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
                      loading="eager"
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

                <div className="border-t border-[#E5E2DC] pt-4 flex items-center justify-between gap-3">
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
