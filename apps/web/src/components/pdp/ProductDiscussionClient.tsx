'use client'

import { useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { MessageSquare, Paperclip, Play, Reply, X } from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  uploadReviewMediaFile,
  type UploadedReviewMedia,
} from '@/components/reviews/MediaUploadHelper'
import type {
  ProductDiscussionComment,
  ProductDiscussionPage,
  PublicMediaAttachment,
} from '@/lib/catalog-api'

export interface ProductDiscussionClientProps {
  productId: string
  productHandle: string
  initialPage: ProductDiscussionPage
  loadError?: boolean
}

function formatDateLabel(raw: string | null): string {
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

export function ProductDiscussionClient({
  productId,
  productHandle,
  initialPage,
  loadError = false,
}: ProductDiscussionClientProps) {
  const [replyTarget, setReplyTarget] = useState<{
    id: string
    name: string
  } | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [content, setContent] = useState('')
  const [attachments, setAttachments] = useState<UploadedReviewMedia[]>([])
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successNotice, setSuccessNotice] = useState<string | null>(null)
  const [lightboxMedia, setLightboxMedia] = useState<PublicMediaAttachment | null>(
    null
  )

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return

    const remaining = Math.max(0, 20 - attachments.length)
    if (remaining === 0) {
      setError('You can attach up to 20 photos or videos per message.')
      return
    }

    setError(null)
    setUploading(true)
    try {
      const uploaded: UploadedReviewMedia[] = []
      for (const file of files.slice(0, remaining)) {
        const res = await uploadReviewMediaFile(file)
        uploaded.push(res)
      }
      setAttachments((prev) => [...prev, ...uploaded])
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to upload attachment.'
      )
    } finally {
      setUploading(false)
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting || uploading) return
    setError(null)
    setSuccessNotice(null)

    const cleanName = name.trim()
    const cleanEmail = email.trim()
    const cleanContent = content.trim()
    if (!cleanName || !cleanEmail || cleanContent.length < 3) {
      setError('Please enter your name, email, and a message (at least 3 characters).')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch('/shop/api/discussion', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          product_id: productId,
          name: cleanName,
          email: cleanEmail,
          content: cleanContent,
          ...(replyTarget ? { parent_id: replyTarget.id } : {}),
          media: attachments,
        }),
      })
      const body = (await res.json().catch(() => null)) as {
        success?: boolean
        message?: string
        requires_approval?: boolean
      } | null

      if (!res.ok || !body?.success) {
        setError(body?.message || 'Unable to post your message right now.')
        return
      }

      setSuccessNotice(
        body.requires_approval
          ? 'Your question has been submitted and is awaiting moderation.'
          : 'Your message has been posted! Refresh to see it in the thread.'
      )
      setContent('')
      setAttachments([])
      setReplyTarget(null)
    } catch {
      setError('Network error while posting. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const renderComment = (comment: ProductDiscussionComment, depth = 0) => {
    const dateStr = formatDateLabel(comment.reviewDate)
    return (
      <article
        key={comment.id}
        className={
          depth === 0
            ? 'rounded-[14px] border border-[#ece9e2] bg-white p-5 space-y-3'
            : 'mt-3 ml-4 sm:ml-7 pl-4 border-l-2 border-[#ece9e2] space-y-2'
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-semibold text-[#111111]">
              {comment.reviewerName}
            </span>
            {dateStr ? (
              <span className="text-[12px] text-[#8c8c8c]">{dateStr}</span>
            ) : null}
          </div>
          {depth < 9 ? (
            <button
              type="button"
              onClick={() => {
                setReplyTarget({ id: comment.id, name: comment.reviewerName })
                setSuccessNotice(null)
              }}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#595959] hover:text-[#111111] cursor-pointer"
            >
              <Reply className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Reply</span>
            </button>
          ) : null}
        </div>

        <p className="m-0 text-[14px] leading-[1.65] text-[#333333] whitespace-pre-line">
          {comment.content}
        </p>

        {comment.media.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {comment.media.map((m, idx) => (
              <button
                key={`${comment.id}-m-${idx}`}
                type="button"
                onClick={() => setLightboxMedia(m)}
                aria-label="Inspect attached media"
                className="relative h-16 w-16 overflow-hidden rounded-[8px] border border-[#e5e5e5] bg-[#f5f5f5] p-0 cursor-pointer"
              >
                {m.type === 'video' ? (
                  <>
                    <SafeMediaImage
                      src={m.previewUrl}
                      alt="Discussion video thumbnail"
                      className="h-full w-full object-cover block"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                      <Play className="h-4 w-4 fill-white" />
                    </span>
                  </>
                ) : (
                  <SafeMediaImage
                    src={m.url}
                    alt="Discussion photo"
                    className="h-full w-full object-cover block"
                  />
                )}
              </button>
            ))}
          </div>
        ) : null}

        {comment.children.length > 0 ? (
          <div className="pt-1">
            {comment.children.map((child) => renderComment(child, depth + 1))}
          </div>
        ) : null}
      </article>
    )
  }

  return (
    <section
      id="questions-discussion"
      aria-labelledby="pdp-discussion-heading"
      className="mt-16 border-t border-[#ece9e2] pt-12 space-y-8"
    >
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
            PRODUCT Q&amp;A
          </p>
          <h2
            id="pdp-discussion-heading"
            className="m-0 text-[24px] sm:text-[28px] font-semibold text-[#111111]"
          >
            Questions &amp; Discussion
          </h2>
          <p className="m-0 text-[13.5px] text-[#595959]">
            Ask our jewelers about sizing, chain pairings, custom engraving, or metal
            options.
          </p>
        </div>
        {!loadError ? (
          <p className="m-0 text-[13px] text-[#666666] tabular-nums">
            {initialPage.total}{' '}
            {initialPage.total === 1 ? 'message' : 'messages'}
          </p>
        ) : null}
      </div>

      {/* Existing Discussion Threads */}
      {loadError ? (
        <div
          role="status"
          data-pdp-discussion-degraded="true"
          className="rounded-[14px] border border-[#ece9e2] bg-[#f7f6f3] px-6 py-7 text-center"
        >
          <MessageSquare
            className="mx-auto h-6 w-6 text-[#737373] mb-2"
            strokeWidth={1.6}
          />
          <p className="m-0 text-[14px] font-medium text-[#111111]">
            Questions &amp; discussion threads are temporarily unavailable.
          </p>
          <p className="m-0 mt-1 text-[13px] text-[#666666]">
            Please refresh to retry loading previous messages, or submit a new question
            below.
          </p>
        </div>
      ) : initialPage.threads.length > 0 ? (
        <div className="space-y-4">
          {initialPage.threads.map((thread) => renderComment(thread, 0))}

          {initialPage.maxPages > 1 ? (
            <nav
              aria-label="Discussion pagination"
              className="flex items-center justify-between pt-4"
            >
              {initialPage.currentPage > 1 ? (
                <Link
                  href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage - 1}#questions-discussion`}
                  prefetch={false}
                  className="rounded-full border border-[#d4d4d4] px-4 py-1.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111]"
                >
                  ← Newer
                </Link>
              ) : (
                <span />
              )}
              <span className="text-[12.5px] text-[#666666] tabular-nums">
                Page {initialPage.currentPage} of {initialPage.maxPages}
              </span>
              {initialPage.currentPage < initialPage.maxPages ? (
                <Link
                  href={`/product/${encodeURIComponent(productHandle)}?discussion_page=${initialPage.currentPage + 1}#questions-discussion`}
                  prefetch={false}
                  className="rounded-full border border-[#d4d4d4] px-4 py-1.5 text-[13px] font-medium text-[#111111] no-underline hover:border-[#111111]"
                >
                  Older →
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </div>
      ) : (
        <div className="rounded-[14px] border border-[#ece9e2] bg-[#f7f6f3] px-6 py-8 text-center">
          <MessageSquare
            className="mx-auto h-6 w-6 text-[#737373] mb-2"
            strokeWidth={1.6}
          />
          <p className="m-0 text-[14px] font-medium text-[#111111]">
            No questions yet on this piece.
          </p>
          <p className="m-0 mt-1 text-[13px] text-[#666666]">
            Start a discussion below and our studio team will reply.
          </p>
        </div>
      )}

      {/* Ask a Question / Reply Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-[16px] border border-[#ece9e2] bg-[#faf9f6] p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-[16px] font-semibold text-[#111111]">
            {replyTarget ? `Reply to ${replyTarget.name}` : 'Ask a Question'}
          </h3>
          {replyTarget ? (
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#666666] hover:text-[#111111] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>Cancel reply</span>
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              htmlFor="discussion-name"
              className="block text-[12.5px] font-medium text-[#333333] mb-1"
            >
              Your Name *
            </label>
            <input
              id="discussion-name"
              type="text"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Jordan"
              className="w-full rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] focus:border-[#111111] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="discussion-email"
              className="block text-[12.5px] font-medium text-[#333333] mb-1"
            >
              Email Address * <span className="font-normal text-[#737373]">(kept private)</span>
            </label>
            <input
              id="discussion-email"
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
            htmlFor="discussion-content"
            className="block text-[12.5px] font-medium text-[#333333] mb-1"
          >
            {replyTarget ? 'Your Reply *' : 'Your Question or Comment *'}
          </label>
          <textarea
            id="discussion-content"
            required
            rows={4}
            minLength={3}
            maxLength={5000}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Ask about stone clarity, sizing, solid gold upgrades, or shipping timing..."
            className="w-full rounded-[10px] border border-[#d4d4d4] bg-white px-3.5 py-2.5 text-[14px] text-[#111111] focus:border-[#111111] focus:outline-none resize-y"
          />
        </div>

        {/* Media Attachments */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 rounded-full border border-[#d4d4d4] bg-white px-4 py-2 text-[12.5px] font-medium text-[#111111] hover:border-[#111111] transition-colors cursor-pointer">
              <Paperclip className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{uploading ? 'Uploading...' : 'Attach Photo / MP4'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,video/mp4"
                multiple
                disabled={uploading}
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
            <span className="text-[12px] text-[#737373]">
              JPG, PNG, WebP, GIF, or MP4 · max 10 MB per file
            </span>
          </div>

          {attachments.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {attachments.map((att, idx) => (
                <div
                  key={`${att.url}-${idx}`}
                  className="relative h-16 w-16 overflow-hidden rounded-[8px] border border-[#d4d4d4] bg-white"
                >
                  {att.type === 'video' ? (
                    <div className="flex h-full w-full items-center justify-center bg-[#111111] text-[11px] font-medium text-white">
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
                    className="absolute top-0.5 right-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white cursor-pointer"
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

        {successNotice ? (
          <p role="status" className="m-0 text-[13px] font-medium text-[#15803d]">
            {successNotice}
          </p>
        ) : null}

        <div className="pt-1">
          <button
            type="submit"
            disabled={submitting || uploading}
            className="rounded-full bg-[#111111] px-6 py-2.5 text-[14px] font-medium text-white hover:bg-[#333333] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {submitting
              ? 'Posting...'
              : replyTarget
                ? 'Post Reply'
                : 'Post Question'}
          </button>
        </div>
      </form>

      {/* Media Lightbox */}
      <Drawer
        open={lightboxMedia !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxMedia(null)
        }}
        side="center"
        title="Discussion Media"
      >
        {lightboxMedia ? (
          <div className="bg-black flex items-center justify-center p-3 max-h-[80vh]">
            {lightboxMedia.type === 'video' ? (
              <video
                src={lightboxMedia.url}
                poster={lightboxMedia.previewUrl || undefined}
                controls
                autoPlay
                playsInline
                className="max-h-[72vh] w-full object-contain"
              />
            ) : (
              <SafeMediaImage
                src={lightboxMedia.url}
                alt="Discussion attachment"
                loading="eager"
                className="max-h-[72vh] w-auto max-w-full object-contain"
              />
            )}
          </div>
        ) : null}
      </Drawer>
    </section>
  )
}
