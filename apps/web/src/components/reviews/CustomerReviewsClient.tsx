'use client'

import { useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Paperclip,
  PenLine,
  Play,
  X,
} from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  uploadReviewMediaFile,
  type UploadedReviewMedia,
} from './MediaUploadHelper'
import type {
  PublicMediaAttachment,
  PublicReviewsPage,
  PublicStoreReview,
} from '@/lib/catalog-api'

export interface CustomerReviewsClientProps {
  pageData: PublicReviewsPage
  activeRating: number | null
  activeSort: 'date_desc' | 'rating_desc' | 'rating_asc'
}

function buildReviewsHref(params: {
  page?: number
  rating?: number | null
  sort?: string
}): string {
  const qs = new URLSearchParams()
  if (params.rating && params.rating >= 1 && params.rating <= 5) {
    qs.set('rating', String(params.rating))
  }
  if (params.sort && params.sort !== 'date_desc') {
    qs.set('sort', params.sort)
  }
  if (params.page && params.page > 1) {
    qs.set('page', String(params.page))
  }
  const s = qs.toString()
  return s ? `/customer-says?${s}` : '/customer-says'
}

function formatReviewDate(raw: string | null): string {
  if (!raw) return ''
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const ts = Date.parse(normalized)
  if (!Number.isFinite(ts)) return ''
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ts))
  } catch {
    return ''
  }
}

function GoldStars({ rating }: { rating: number | null }) {
  if (rating === null) {
    return (
      <span className="inline-flex items-center text-[11px] font-semibold uppercase tracking-[0.08em] text-[#737373]">
        Verified Client
      </span>
    )
  }
  return (
    <div
      role="img"
      aria-label={`${rating} out of 5 stars`}
      className="flex items-center gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <svg
          key={star}
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`h-4 w-4 ${star <= rating ? 'text-[#c89b3c]' : 'text-[#e5e7eb]'}`}
        >
          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
        </svg>
      ))}
    </div>
  )
}

export function CustomerReviewsClient({
  pageData,
  activeRating,
  activeSort,
}: CustomerReviewsClientProps) {
  const router = useRouter()

  const [writeOpen, setWriteOpen] = useState(false)
  const [lightboxState, setLightboxState] = useState<{
    review: PublicStoreReview
    media: PublicMediaAttachment
  } | null>(null)

  // Write review form state
  const [rating, setRating] = useState(5)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [submittedNotice, setSubmittedNotice] = useState<string | null>(null)

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return

    const remaining = Math.max(0, 5 - attachments.length)
    if (remaining === 0) {
      setFormError('You can attach up to 5 photos or videos per review.')
      return
    }

    setFormError(null)
    setUploading(true)
    try {
      const uploaded: UploadedReviewMedia[] = []
      for (const file of files.slice(0, remaining)) {
        const res = await uploadReviewMediaFile(file)
        uploaded.push(res)
      }
      setAttachments((prev) => [...prev, ...uploaded])
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to upload attachment.'
      )
    } finally {
      setUploading(false)
    }
  }

  const handleReviewSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading) return
    setFormError(null)
    setSubmittedNotice(null)

    const cleanName = name.trim()
    const cleanEmail = email.trim()
    const cleanContent = content.trim()
    if (!cleanName || !cleanEmail || cleanContent.length < 3) {
      setFormError('Please enter your name, email, rating, and review (at least 3 characters).')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch('/shop/api/reviews', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          name: cleanName,
          email: cleanEmail,
          rating,
          content: cleanContent,
          media: attachments,
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        requires_approval?: boolean
        message?: string
      } | null

      if (!res.ok || !body?.success) {
        setFormError(body?.message || 'Unable to submit your review right now.')
        return
      }

      setSubmittedNotice(
        body.requires_approval
          ? 'Thank you! Your review has been received and is pending moderation.'
          : 'Thank you! Your review has been published.'
      )
      setName('')
      setEmail('')
      setContent('')
      setRating(5)
      setAttachments([])
      setWriteOpen(false)
      router.refresh()
    } catch {
      setFormError('Network error while submitting your review. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-8">
      {/* Submission confirmation banner */}
      {submittedNotice ? (
        <div
          role="status"
          className="rounded-[12px] border border-[#bbf7d0] bg-[#f0fdf4] px-4 py-3 text-[13.5px] font-medium text-[#166534] flex items-center justify-between gap-3"
        >
          <span>{submittedNotice}</span>
          <button
            type="button"
            onClick={() => setSubmittedNotice(null)}
            aria-label="Dismiss notice"
            className="text-[#166534] hover:opacity-75 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Filter Pills + Sort + Write Review CTA */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-y border-[#e5e5e5] py-4">
        <div className="flex flex-wrap items-center gap-2">
          {[null, 5, 4, 3, 2, 1].map((star) => {
            const active = activeRating === star
            return (
              <Link
                key={star === null ? 'all' : String(star)}
                href={buildReviewsHref({
                  rating: star,
                  sort: activeSort,
                })}
                prefetch={false}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium no-underline border transition-colors ${
                  active
                    ? 'bg-[#111111] text-white border-[#111111]'
                    : 'bg-white text-[#333333] border-[#e5e5e5] hover:border-[#111111]'
                }`}
              >
                {star === null ? 'All Ratings' : `${star} ★`}
              </Link>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <select
              aria-label="Sort reviews"
              value={activeSort}
              onChange={(e) =>
                router.push(
                  buildReviewsHref({
                    rating: activeRating,
                    sort: e.target.value,
                  })
                )
              }
              className="appearance-none rounded-full border border-[#d4d4d4] bg-white pl-3.5 pr-9 py-2 text-[13px] font-medium text-[#111111] hover:border-[#111111] focus:border-[#111111] focus:outline-none cursor-pointer"
            >
              <option value="date_desc">Newest</option>
              <option value="rating_desc">Highest Rated</option>
              <option value="rating_asc">Lowest Rated</option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#555555]"
              strokeWidth={1.75}
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setFormError(null)
              setWriteOpen(true)
            }}
            className="inline-flex items-center gap-2 rounded-full bg-[#111111] px-5 py-2 text-[13.5px] font-medium text-white hover:bg-[#333333] transition-colors cursor-pointer"
          >
            <PenLine className="h-3.5 w-3.5" strokeWidth={1.8} />
            <span>Write a Review</span>
          </button>
        </div>
      </div>

      {/* Reviews Grid */}
      {pageData.reviews.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {pageData.reviews.map((review) => {
            const dateLabel = formatReviewDate(review.reviewDate)
            return (
              <article
                key={review.id}
                className="flex flex-col rounded-[14px] border border-[#ebebeb] bg-white p-5 shadow-[0_2px_12px_rgba(0,0,0,0.04)] transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.08)]"
              >
                {review.media.length > 0 ? (
                  <div
                    className={`mb-4 grid gap-2 ${
                      review.media.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                    }`}
                  >
                    {review.media.slice(0, 4).map((m, idx) => (
                      <button
                        key={`${review.id}-m-${idx}`}
                        type="button"
                        data-testid="review-media-trigger"
                        onClick={() => setLightboxState({ review, media: m })}
                        aria-label={`Inspect review media by ${review.reviewerName}`}
                        className="relative aspect-square w-full overflow-hidden rounded-[10px] bg-[#f5f5f5] border-0 p-0 cursor-pointer block"
                      >
                        {m.type === 'video' ? (
                          <>
                            <video
                              src={m.url}
                              poster={m.previewUrl || undefined}
                              muted
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover block bg-black"
                            />
                            <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">
                              <Play className="h-6 w-6 fill-white" />
                            </span>
                          </>
                        ) : (
                          <SafeMediaImage
                            src={m.url}
                            alt={`Verified customer review photo by ${review.reviewerName}`}
                            className="h-full w-full object-cover block transition-transform duration-200 hover:scale-[1.03]"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <GoldStars rating={review.rating} />
                  {dateLabel ? (
                    <span className="text-[11.5px] text-[#8c8c8c] tabular-nums">
                      {dateLabel}
                    </span>
                  ) : null}
                </div>

                {review.title ? (
                  <h3 className="m-0 mb-1.5 text-[15px] font-semibold text-[#111111] leading-[1.35]">
                    {review.title}
                  </h3>
                ) : null}

                <p className="m-0 mb-4 flex-1 text-[14px] leading-[1.65] text-[#404040] whitespace-pre-line">
                  {review.content}
                </p>

                <div className="mt-auto border-t border-[#f0f0f0] pt-3 flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-semibold text-[#111111] truncate">
                    {review.reviewerName}
                  </span>
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#737373]">
                    365D4U Client
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="rounded-[16px] border border-[#e5e5e5] bg-[#f8f9fa] px-6 py-14 text-center space-y-3">
          <h2 className="m-0 text-[18px] font-semibold text-[#111111]">
            No reviews match this filter yet
          </h2>
          <p className="m-0 text-[14px] text-[#595959]">
            Try viewing all ratings or be the first to share your experience.
          </p>
          <div className="pt-2">
            <Link
              href="/customer-says"
              prefetch={false}
              className="rounded-full bg-[#111111] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#333333]"
            >
              Show All Reviews
            </Link>
          </div>
        </div>
      )}

      {/* Pagination */}
      {pageData.maxPages > 1 ? (
        <nav
          aria-label="Reviews pagination"
          className="pt-6 border-t border-[#e5e5e5] flex items-center justify-between gap-4"
        >
          {pageData.currentPage > 1 ? (
            <Link
              href={buildReviewsHref({
                page: pageData.currentPage - 1,
                rating: activeRating,
                sort: activeSort,
              })}
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111]"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3]">
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </span>
          )}

          <span className="text-[13px] text-[#595959] tabular-nums">
            Page {pageData.currentPage} of {pageData.maxPages}
          </span>

          {pageData.currentPage < pageData.maxPages ? (
            <Link
              href={buildReviewsHref({
                page: pageData.currentPage + 1,
                rating: activeRating,
                sort: activeSort,
              })}
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111]"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#eeeeee] bg-[#fafafa] px-4 py-2 text-[13px] font-medium text-[#a3a3a3]">
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </span>
          )}
        </nav>
      ) : null}

      {/* Review Media Lightbox Modal */}
      <Drawer
        open={lightboxState !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxState(null)
        }}
        side="center"
        title={
          lightboxState
            ? `Customer Review · ${lightboxState.review.reviewerName}`
            : 'Customer Review'
        }
      >
        {lightboxState ? (
          <div className="grid grid-cols-1 md:grid-cols-12 max-h-[82vh] overflow-y-auto">
            <div className="md:col-span-7 bg-black flex items-center justify-center min-h-[280px] sm:min-h-[380px]">
              {lightboxState.media.type === 'video' ? (
                <video
                  src={lightboxState.media.url}
                  poster={lightboxState.media.previewUrl || undefined}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[70vh] w-full object-contain"
                />
              ) : (
                <SafeMediaImage
                  src={lightboxState.media.url}
                  alt={`Review photo by ${lightboxState.review.reviewerName}`}
                  loading="eager"
                  className="max-h-[70vh] w-full object-contain"
                />
              )}
            </div>
            <div className="md:col-span-5 p-6 flex flex-col justify-between gap-5 bg-white">
              <div className="space-y-3">
                <GoldStars rating={lightboxState.review.rating} />
                {lightboxState.review.title ? (
                  <h3 className="m-0 text-[16px] font-semibold text-[#111111]">
                    {lightboxState.review.title}
                  </h3>
                ) : null}
                <p className="m-0 text-[14px] leading-[1.65] text-[#404040] whitespace-pre-line">
                  {lightboxState.review.content}
                </p>
              </div>
              <div className="border-t border-[#f0f0f0] pt-4 flex items-center justify-between text-[12.5px] text-[#737373]">
                <span className="font-semibold text-[#111111]">
                  {lightboxState.review.reviewerName}
                </span>
                <span>{formatReviewDate(lightboxState.review.reviewDate)}</span>
              </div>
            </div>
          </div>
        ) : null}
      </Drawer>

      {/* Write a Review Modal */}
      <Drawer
        open={writeOpen}
        onOpenChange={setWriteOpen}
        side="center"
        title="Write a Store Review"
        description="Share your experience with 365D4U craftsmanship and service."
      >
        <form
          onSubmit={handleReviewSubmit}
          className="p-6 space-y-4 max-h-[82vh] overflow-y-auto"
        >
          {/* Star Rating Selector */}
          <div className="space-y-1.5">
            <span className="block text-[12.5px] font-medium text-[#333333]">
              Overall Rating *
            </span>
            <div className="flex items-center gap-1.5">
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
                    className={`h-7 w-7 transition-colors ${
                      star <= rating ? 'text-[#c89b3c]' : 'text-[#e5e7eb]'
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
                htmlFor="review-name"
                className="block text-[12.5px] font-medium text-[#333333] mb-1"
              >
                Your Name *
              </label>
              <input
                id="review-name"
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Marcus"
                className="w-full rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] focus:border-[#111111] focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="review-email"
                className="block text-[12.5px] font-medium text-[#333333] mb-1"
              >
                Email Address * <span className="font-normal text-[#737373]">(never published)</span>
              </label>
              <input
                id="review-email"
                type="email"
                required
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] focus:border-[#111111] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="review-content"
              className="block text-[12.5px] font-medium text-[#333333] mb-1"
            >
              Your Review *
            </label>
            <textarea
              id="review-content"
              required
              rows={4}
              minLength={3}
              maxLength={5000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Tell us about your custom piece, shine, packaging, and customer support..."
              className="w-full rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] focus:border-[#111111] focus:outline-none resize-y"
            />
          </div>

          {/* Optional <=5 Photo/Video Uploads */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[12.5px] font-medium text-[#111111] hover:border-[#111111] transition-colors cursor-pointer">
                <Paperclip className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {uploading
                    ? 'Uploading...'
                    : `Add Photos / MP4 (${attachments.length}/5)`}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                  multiple
                  disabled={uploading || attachments.length >= 5}
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>
              <span className="text-[12px] text-[#737373]">
                Up to 5 files · max 10 MB each
              </span>
            </div>

            {attachments.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att, idx) => (
                  <div
                    key={`${att.url}-${idx}`}
                    className="relative h-16 w-16 overflow-hidden rounded-[8px] border border-[#d4d4d4]"
                  >
                    {att.type === 'video' ? (
                      <div className="flex h-full w-full items-center justify-center bg-[#111111] text-[11px] font-medium text-white">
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
                      className="absolute top-0.5 right-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {formError ? (
            <p role="alert" className="m-0 text-[13px] font-medium text-[#b91c1c]">
              {formError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setWriteOpen(false)}
              className="rounded-full border border-[#d4d4d4] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#333333] hover:border-[#111111] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || uploading}
              className="rounded-full bg-[#111111] px-6 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#333333] disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Submitting...' : 'Submit Review'}
            </button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
