import { useState, type SyntheticEvent } from 'react'
import { MessageSquare, Play, Star, X } from 'lucide-react'
import {
  submitProductQuestion,
  submitProductReview,
  type ProductDiscussionPage,
  type PublicMediaAttachment,
  type PublicReviewsPage,
} from '../../kit/pdp-shared'
import { useStorefrontClientSession } from '../../kit/storefront-session'

export interface ProductCommunitySectionProps {
  productId: string
  productHandle: string
  productTitle: string
  initialReviews: PublicReviewsPage
  initialDiscussion: ProductDiscussionPage
}

function formatDate(raw: string | null): string | null {
  if (!raw) return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return raw
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ms))
  } catch {
    return raw
  }
}

export function ProductCommunitySection({
  productId,
  productHandle,
  productTitle,
  initialReviews,
  initialDiscussion,
}: ProductCommunitySectionProps) {
  const session = useStorefrontClientSession()
  const [activeTab, setActiveTab] = useState<'reviews' | 'qa'>('reviews')
  const [ratingFilter, setRatingFilter] = useState<number | null>(null)
  const [activeMedia, setActiveMedia] = useState<PublicMediaAttachment | null>(null)

  // Write Review Form State
  const [reviewFormOpen, setReviewFormOpen] = useState(false)
  const [reviewName, setReviewName] = useState('')
  const [reviewEmail, setReviewEmail] = useState('')
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewContent, setReviewContent] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewFeedback, setReviewFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  // Ask Question Form State
  const [qaFormOpen, setQaFormOpen] = useState(false)
  const [qaName, setQaName] = useState('')
  const [qaContent, setQaContent] = useState('')
  const [qaBusy, setQaBusy] = useState(false)
  const [qaFeedback, setQaFeedback] = useState<{
    ok: boolean
    requiresAuth?: boolean
    text: string
  } | null>(null)

  const filteredReviews = ratingFilter
    ? initialReviews.reviews.filter((r) => r.rating === ratingFilter)
    : initialReviews.reviews

  const loginNextHref = `/account/login?next=${encodeURIComponent(`/product/${productHandle}#questions-discussion`)}`

  const handleReviewSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (reviewBusy) return
    if (!reviewContent.trim() || reviewContent.trim().length < 6) {
      setReviewFeedback({ ok: false, text: 'Please share at least a few words about your piece.' })
      return
    }
    if (!session.authenticated && (!reviewName.trim() || !reviewEmail.trim())) {
      setReviewFeedback({ ok: false, text: 'Please enter your name and email address.' })
      return
    }
    setReviewBusy(true)
    setReviewFeedback(null)
    const res = await submitProductReview({
      authenticated: session.authenticated,
      name: reviewName,
      email: reviewEmail,
      rating: reviewRating,
      content: reviewContent,
    })
    setReviewBusy(false)
    setReviewFeedback({ ok: res.ok, text: res.message })
    if (res.ok) {
      setReviewContent('')
      setReviewFormOpen(false)
    }
  }

  const handleQaSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (qaBusy) return
    if (!qaContent.trim() || qaContent.trim().length < 4) {
      setQaFeedback({ ok: false, text: 'Please enter your question.' })
      return
    }
    setQaBusy(true)
    setQaFeedback(null)
    const res = await submitProductQuestion({
      productId,
      name: qaName,
      content: qaContent,
    })
    setQaBusy(false)
    setQaFeedback({ ok: res.ok, requiresAuth: res.requiresAuth, text: res.message })
    if (res.ok) {
      setQaContent('')
      setQaFormOpen(false)
    }
  }

  return (
    <section
      id="questions-discussion"
      aria-label="Verified client reviews and questions"
      data-testid="pdp-community-section"
      className="mt-14 border-t border-[#ece9e2] pt-10"
    >
      {/* Tab Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div role="tablist" className="inline-flex items-center gap-2 rounded-full border border-[#e5e2dc] bg-[#f7f6f3] p-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'reviews'}
            data-testid="pdp-tab-reviews"
            onClick={() => setActiveTab('reviews')}
            className={`rounded-full px-4 py-2 text-[13px] font-semibold transition-colors cursor-pointer tabular-nums ${
              activeTab === 'reviews'
                ? 'bg-[#0B0B0B] text-white'
                : 'bg-transparent text-[#555555] hover:text-[#0B0B0B]'
            }`}
          >
            Verified Reviews ({initialReviews.total || initialReviews.reviews.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'qa'}
            data-testid="pdp-tab-qa"
            onClick={() => setActiveTab('qa')}
            className={`rounded-full px-4 py-2 text-[13px] font-semibold transition-colors cursor-pointer tabular-nums ${
              activeTab === 'qa'
                ? 'bg-[#0B0B0B] text-white'
                : 'bg-transparent text-[#555555] hover:text-[#0B0B0B]'
            }`}
          >
            Questions &amp; Answers ({initialDiscussion.total || initialDiscussion.threads.length})
          </button>
        </div>

        {activeTab === 'reviews' ? (
          <button
            type="button"
            onClick={() => {
              setReviewFormOpen((v) => !v)
              setReviewFeedback(null)
            }}
            className="rounded-full border border-[#0B0B0B] bg-white px-4 py-2 text-[13px] font-semibold text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-colors cursor-pointer"
          >
            {reviewFormOpen ? 'Close Form' : 'Write a Review'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setQaFormOpen((v) => !v)
              setQaFeedback(null)
            }}
            className="rounded-full border border-[#0B0B0B] bg-white px-4 py-2 text-[13px] font-semibold text-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white transition-colors cursor-pointer"
          >
            {qaFormOpen ? 'Close Form' : 'Ask a Question'}
          </button>
        )}
      </div>

      {/* Reviews Panel */}
      {activeTab === 'reviews' ? (
        <div className="space-y-6">
          {reviewFeedback ? (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-[13px] font-medium ${
                reviewFeedback.ok
                  ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#166534]'
                  : 'border-[#fecaca] bg-[#fef2f2] text-[#991b1b]'
              }`}
            >
              {reviewFeedback.text}
            </div>
          ) : null}

          {reviewFormOpen ? (
            <form
              onSubmit={handleReviewSubmit}
              className="rounded-2xl border border-[#e5e2dc] bg-[#f7f6f3] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  Share your experience with {productTitle}
                </h3>
                <div className="flex items-center gap-1" role="group" aria-label="Rating">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setReviewRating(star)}
                      aria-label={`${star} stars`}
                      className="p-0.5 bg-transparent border-0 cursor-pointer"
                    >
                      <Star
                        className={`h-5 w-5 ${
                          star <= reviewRating
                            ? 'fill-[#0B0B0B] text-[#0B0B0B]'
                            : 'text-[#cccccc]'
                        }`}
                      />
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={reviewName}
                  onChange={(e) => setReviewName(e.target.value)}
                  placeholder={session.authenticated ? 'Display name (optional)' : 'Your name *'}
                  className="rounded-xl border border-[#d4cdc2] bg-white px-3.5 py-2.5 text-[13.5px] text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
                />
                {!session.authenticated ? (
                  <input
                    type="email"
                    value={reviewEmail}
                    onChange={(e) => setReviewEmail(e.target.value)}
                    placeholder="Your email *"
                    className="rounded-xl border border-[#d4cdc2] bg-white px-3.5 py-2.5 text-[13.5px] text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
                  />
                ) : null}
              </div>

              <textarea
                rows={3}
                value={reviewContent}
                onChange={(e) => setReviewContent(e.target.value)}
                placeholder="Tell other clients about the craftsmanship, stone brilliance, and fit..."
                className="w-full rounded-xl border border-[#d4cdc2] bg-white px-3.5 py-2.5 text-[13.5px] text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
              />

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={reviewBusy}
                  className="rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#222222] disabled:opacity-50 cursor-pointer"
                >
                  {reviewBusy ? 'Submitting…' : 'Submit Review'}
                </button>
              </div>
            </form>
          ) : null}

          {/* Rating Filter Pills */}
          {initialReviews.reviews.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRatingFilter(null)}
                className={`rounded-full px-3 py-1 text-[12px] font-medium border cursor-pointer ${
                  ratingFilter === null
                    ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                    : 'border-[#e5e2dc] bg-white text-[#444444] hover:border-[#0B0B0B]'
                }`}
              >
                All Ratings
              </button>
              {[5, 4].map((stars) => (
                <button
                  key={stars}
                  type="button"
                  onClick={() => setRatingFilter(ratingFilter === stars ? null : stars)}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium border cursor-pointer tabular-nums ${
                    ratingFilter === stars
                      ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                      : 'border-[#e5e2dc] bg-white text-[#444444] hover:border-[#0B0B0B]'
                  }`}
                >
                  {stars} ★
                </button>
              ))}
            </div>
          ) : null}

          {filteredReviews.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredReviews.slice(0, 9).map((rev) => (
                <article
                  key={rev.id}
                  className="flex flex-col justify-between rounded-2xl border border-[#ece9e2] bg-white p-5 space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-[#0B0B0B] truncate">
                        {rev.reviewerName}
                      </span>
                      {rev.rating ? (
                        <span
                          aria-label={`${rev.rating} out of 5 stars`}
                          className="inline-flex items-center gap-0.5 text-[#0B0B0B] shrink-0"
                        >
                          {Array.from({ length: rev.rating }).map((_, idx) => (
                            <Star key={idx} className="h-3.5 w-3.5 fill-[#0B0B0B] text-[#0B0B0B]" />
                          ))}
                        </span>
                      ) : null}
                    </div>
                    {rev.title ? (
                      <h4 className="m-0 text-[14px] font-semibold text-[#111111]">{rev.title}</h4>
                    ) : null}
                    <p className="m-0 text-[13.5px] leading-[1.6] text-[#444444] line-clamp-5">
                      {rev.content}
                    </p>
                  </div>

                  {rev.media.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {rev.media
                        .filter((m) => Boolean(m.url && m.url.trim()))
                        .slice(0, 3)
                        .map((m, mIdx) => {
                          const thumbUrl =
                            m.type === 'video'
                              ? (m.previewUrl || '').trim()
                              : (m.url || '').trim()
                          return (
                            <button
                              key={`${rev.id}-m-${mIdx}`}
                              type="button"
                              onClick={() => setActiveMedia(m)}
                              aria-label="Inspect buyer review photo or video"
                              className={`relative h-16 w-16 overflow-hidden rounded-xl border border-[#ece9e2] p-0 cursor-pointer ${
                                thumbUrl ? 'bg-[#f7f6f3]' : 'bg-[#141414]'
                              }`}
                            >
                              {thumbUrl ? (
                                <img
                                  src={thumbUrl}
                                  alt=""
                                  loading="lazy"
                                  className="h-full w-full object-cover block"
                                />
                              ) : null}
                              {m.type === 'video' ? (
                                <span
                                  className={`absolute inset-0 flex items-center justify-center ${
                                    thumbUrl ? 'bg-black/35' : 'bg-[#141414]'
                                  }`}
                                >
                                  <Play className="h-4 w-4 fill-white text-white" />
                                </span>
                              ) : null}
                            </button>
                          )
                        })}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between text-[11.5px] text-[#737373] pt-1 border-t border-[#f2efe9]">
                    <span>Verified Client</span>
                    {rev.reviewDate ? <span>{formatDate(rev.reviewDate)}</span> : null}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] px-6 py-10 text-center text-[14px] text-[#555555]">
              No reviews match this filter yet. Be the first to share your experience.
            </div>
          )}
        </div>
      ) : (
        /* Q&A Panel */
        <div className="space-y-6">
          {qaFeedback ? (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-[13px] font-medium flex flex-wrap items-center justify-between gap-2 ${
                qaFeedback.ok
                  ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#166534]'
                  : 'border-[#e5e2dc] bg-[#f7f6f3] text-[#111111]'
              }`}
            >
              <span>{qaFeedback.text}</span>
              {qaFeedback.requiresAuth ? (
                <a
                  href={loginNextHref}
                  className="rounded-full bg-[#0B0B0B] px-4 py-1.5 text-[12px] font-semibold text-white no-underline"
                >
                  Sign In
                </a>
              ) : null}
            </div>
          ) : null}

          {qaFormOpen ? (
            session.authenticated ? (
              <form
                onSubmit={handleQaSubmit}
                className="rounded-2xl border border-[#e5e2dc] bg-[#f7f6f3] p-5 space-y-3"
              >
                <h3 className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                  Ask our jewelers about {productTitle}
                </h3>
                <input
                  type="text"
                  value={qaName}
                  onChange={(e) => setQaName(e.target.value)}
                  placeholder="Display name (optional)"
                  className="w-full sm:w-72 rounded-xl border border-[#d4cdc2] bg-white px-3.5 py-2 text-[13.5px] text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
                />
                <textarea
                  rows={3}
                  value={qaContent}
                  onChange={(e) => setQaContent(e.target.value)}
                  placeholder="Ask about sizing, karat options, custom engraving, or turnaround time..."
                  className="w-full rounded-xl border border-[#d4cdc2] bg-white px-3.5 py-2.5 text-[13.5px] text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={qaBusy}
                    className="rounded-full bg-[#0B0B0B] px-6 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#222222] disabled:opacity-50 cursor-pointer"
                  >
                    {qaBusy ? 'Posting…' : 'Post Question'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="rounded-2xl border border-[#e5e2dc] bg-[#f7f6f3] p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="m-0 text-[14px] font-semibold text-[#0B0B0B]">
                    Sign in to ask a question
                  </p>
                  <p className="m-0 mt-0.5 text-[13px] text-[#555555]">
                    Our bench jewelers reply directly to member questions and notify you by email.
                  </p>
                </div>
                <a
                  href={loginNextHref}
                  className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13px] font-semibold text-white no-underline hover:bg-[#222222]"
                >
                  Sign In to Ask
                </a>
              </div>
            )
          ) : null}

          {initialDiscussion.threads.length > 0 ? (
            <div className="space-y-4">
              {initialDiscussion.threads.map((thread) => (
                <article
                  key={thread.id}
                  className="rounded-2xl border border-[#ece9e2] bg-white p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="font-semibold text-[#0B0B0B]">{thread.reviewerName}</span>
                    {thread.reviewDate ? (
                      <span className="text-[#737373]">{formatDate(thread.reviewDate)}</span>
                    ) : null}
                  </div>
                  <p className="m-0 text-[14px] leading-[1.6] text-[#222222]">{thread.content}</p>

                  {thread.children.length > 0 ? (
                    <div className="mt-3 space-y-2.5 border-l-2 border-[#e5e2dc] pl-4">
                      {thread.children.map((reply) => (
                        <div key={reply.id} className="space-y-1">
                          <div className="flex items-center gap-2 text-[12px]">
                            <span className="font-semibold text-[#0B0B0B]">
                              {reply.isOfficial ? '365D4U Atelier' : reply.reviewerName}
                            </span>
                            {reply.isOfficial ? (
                              <span className="rounded-full bg-[#0B0B0B] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-white">
                                Official
                              </span>
                            ) : null}
                          </div>
                          <p className="m-0 text-[13.5px] leading-[1.55] text-[#444444]">
                            {reply.content}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] px-6 py-10 text-center space-y-2">
              <MessageSquare className="mx-auto h-6 w-6 text-[#737373]" strokeWidth={1.6} />
              <p className="m-0 text-[14px] font-medium text-[#111111]">No questions yet</p>
              <p className="m-0 text-[13px] text-[#555555]">
                Have a question about sizing, stone quality, or customization? Ask our jewelers anytime.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Solid Media Lightbox for Review Photos/Videos (zero blur) */}
      {activeMedia ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Client review media"
          onClick={() => setActiveMedia(null)}
          className="fixed inset-0 z-[75] flex items-center justify-center bg-[#0B0B0B]/90 p-4"
        >
          <button
            type="button"
            onClick={() => setActiveMedia(null)}
            aria-label="Close media viewer"
            className="absolute top-4 right-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#1a1a1a] text-white hover:bg-[#333333] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
          <div onClick={(e) => e.stopPropagation()} className="max-h-[85dvh] max-w-[92vw]">
            {activeMedia.type === 'video' ? (
              <video
                src={activeMedia.url}
                poster={activeMedia.previewUrl ?? undefined}
                controls
                autoPlay
                playsInline
                className="max-h-[85dvh] max-w-[92vw] rounded-xl bg-black"
              />
            ) : (
              <img
                src={activeMedia.url}
                alt="Verified client photo"
                className="max-h-[85dvh] max-w-[92vw] rounded-xl object-contain"
              />
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
}
