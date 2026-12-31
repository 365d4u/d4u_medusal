'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import {
  CloseIcon,
  PhotoIcon,
  RetryIcon,
  SendArrowIcon,
  SpinnerIcon,
  StatusDeliveredIcon,
  StatusFailedIcon,
  StatusSendingIcon,
  StatusSentIcon,
  VideoIcon,
} from '@/components/live-chat/ChatIcons'
import { LiveChatMessageSkeleton } from '@/components/live-chat/LiveChatMessageSkeleton'
import { useLiveChat } from '@/components/live-chat/LiveChatProvider'
import { useLiveChatDrawerMotion } from '@/components/live-chat/useLiveChatDrawerMotion'
import {
  logoutAccount,
  requestChatNoticeCode,
  verifyChatNoticeCode,
} from '@/lib/account-api'
import {
  readChatNoticeGuest,
  type NoticeHandoffPayload,
} from '@/lib/chat-notice'
import {
  LIVE_CHAT_DEFAULT_MAX_IMAGE_BYTES,
  LIVE_CHAT_FILE_INPUT_ACCEPT,
  computeMaxSequenceId,
  createClientMessageId,
  formatChatFileSize,
  formatDateDivider,
  formatMessageTime,
  getDateKey,
  markOptimisticFailed,
  mergeMessages,
  resolveOptimisticMessage,
  sanitizeLiveChatUrl,
  uploadBlobToPresignedUrl,
  upsertOptimisticMessage,
  validateChatUploadBatch,
  type ChatMediaPlaybackUrlResult,
  type ClientChatMessage,
  type LiveChatAttachment,
  type LiveChatPendingUpload,
} from '@/lib/live-chat'
import {
  NoticeGuestSessionManager,
  completeNoticeGuestUpload,
  consumeNoticeGuestStream,
  fetchNoticeGuestMediaUrl,
  fetchNoticeGuestMessages,
  isTerminalNoticeGuestError,
  mapNoticeGuestUiError,
  prepareNoticeGuestUpload,
  resolveNoticeDrawerHeaderSubtitle,
  resolveNoticeDrawerViewFromInfo,
  resolveNoticeGuestAnchorState,
  resolveNoticeTranscriptScrollAction,
  sendNoticeGuestMessage,
  type NoticeDrawerViewState,
  type NoticeTranscriptScrollTrigger,
} from '@/lib/live-chat/notice-guest-client'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'

function compareSeqStrings(a: string | null | undefined, b: string | null | undefined): number {
  const safeBigInt = (val: string | null | undefined): bigint => {
    if (!val || !/^\d+$/.test(val)) return 0n
    try {
      return BigInt(val)
    } catch {
      return 0n
    }
  }
  const ba = safeBigInt(a)
  const bb = safeBigInt(b)
  return ba === bb ? 0 : ba < bb ? -1 : 1
}

function NoticeGuestImageTile({
  attachment,
  localPreviewUrl,
  resolveMediaUrl,
}: {
  attachment: LiveChatAttachment
  localPreviewUrl?: string
  resolveMediaUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<ChatMediaPlaybackUrlResult>
}) {
  const [src, setSrc] = useState<string | null>(() =>
    localPreviewUrl ? sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true }) : null
  )
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const retriedRef = useRef(false)
  const dialogRef = useRef<HTMLDialogElement | null>(null)

  const loadMedia = useCallback(
    async (forceRefresh = false) => {
      if (attachment.mediaState === 'unavailable') return
      setLoading(true)
      setFailed(false)
      try {
        const res = await resolveMediaUrl(attachment.uploadId, { forceRefresh })
        const safe = sanitizeLiveChatUrl(res.url, { allowLoopbackHttp: true })
        if (safe) {
          setSrc(safe)
        } else {
          setFailed(true)
        }
      } catch {
        setFailed(true)
      } finally {
        setLoading(false)
      }
    },
    [attachment.mediaState, attachment.uploadId, resolveMediaUrl]
  )

  useEffect(() => {
    if (localPreviewUrl) {
      const safe = sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true })
      if (safe) {
        setSrc(safe)
        setFailed(false)
        return
      }
    }
    if (!src && !loading && !failed && attachment.mediaState !== 'unavailable') {
      void loadMedia(false)
    }
  }, [attachment.mediaState, failed, loadMedia, loading, localPreviewUrl, src])

  if (attachment.mediaState === 'unavailable') {
    return (
      <div className="flex aspect-[4/3] w-full min-w-[216px] items-center justify-center rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] text-[11px] text-[#7c756b]">
        Photo unavailable
      </div>
    )
  }

  if (failed) {
    return (
      <div className="flex aspect-[4/3] w-full min-w-[216px] flex-col items-center justify-center gap-1.5 rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] p-2 text-center">
        <button
          type="button"
          onClick={() => {
            retriedRef.current = false
            void loadMedia(true)
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[#dfd9cf] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0b0b0b] hover:bg-[#faf9f6] cursor-pointer"
        >
          <RetryIcon className="h-3 w-3" />
          Retry
        </button>
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        aria-label="View order photo"
        data-testid="notice-guest-media-photo-btn"
        onClick={() => {
          if (!src) return
          setExpanded(true)
          dialogRef.current?.showModal()
        }}
        className={`group relative block w-full overflow-hidden rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] ${
          src ? '' : 'aspect-[4/3] min-w-[216px]'
        }`}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt="Order update photo"
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            data-testid="notice-guest-media-photo"
            onError={() => {
              if (!localPreviewUrl && !retriedRef.current) {
                retriedRef.current = true
                void loadMedia(true)
              } else {
                setFailed(true)
              }
            }}
            className="block h-auto w-full transition-transform duration-300 group-hover:scale-[1.01]"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-[#8a8278]">
            <PhotoIcon className="h-5 w-5 opacity-55" />
          </span>
        )}
      </button>

      <dialog
        ref={dialogRef}
        aria-label="Full-size photo"
        data-testid="notice-guest-media-lightbox"
        className="m-auto bg-transparent p-0 backdrop:bg-black/85"
        onClose={() => setExpanded(false)}
        onClick={() => dialogRef.current?.close()}
      >
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close photo"
          className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#0b0b0b] text-white cursor-pointer"
        >
          <CloseIcon className="h-[18px] w-[18px]" />
        </button>
        {expanded && src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt="Full-size order photo"
            referrerPolicy="no-referrer"
            className="block max-h-[88dvh] max-w-[92vw] cursor-zoom-out rounded-lg object-contain"
          />
        ) : null}
      </dialog>
    </>
  )
}

function NoticeGuestVideoTile({
  attachment,
  localPreviewUrl,
  resolveMediaUrl,
}: {
  attachment: LiveChatAttachment
  localPreviewUrl?: string
  resolveMediaUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<ChatMediaPlaybackUrlResult>
}) {
  const [src, setSrc] = useState<string | null>(() =>
    localPreviewUrl ? sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true }) : null
  )
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const retriedRef = useRef(false)

  const loadVideo = useCallback(
    async (forceRefresh = false) => {
      if (attachment.mediaState === 'pending' || attachment.mediaState === 'unavailable') {
        return
      }
      setLoading(true)
      setFailed(false)
      try {
        const res = await resolveMediaUrl(attachment.uploadId, { forceRefresh })
        const safe = sanitizeLiveChatUrl(res.url, { allowLoopbackHttp: true })
        if (safe) setSrc(safe)
        else setFailed(true)
      } catch {
        setFailed(true)
      } finally {
        setLoading(false)
      }
    },
    [attachment.mediaState, attachment.uploadId, resolveMediaUrl]
  )

  useEffect(() => {
    if (localPreviewUrl) {
      const safe = sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true })
      if (safe) {
        setSrc(safe)
        return
      }
    }
    if (
      !src &&
      !loading &&
      !failed &&
      attachment.mediaState !== 'pending' &&
      attachment.mediaState !== 'unavailable'
    ) {
      void loadVideo(false)
    }
  }, [attachment.mediaState, failed, loadVideo, loading, localPreviewUrl, src])

  if (attachment.mediaState === 'pending') {
    return (
      <div className="flex h-[152px] w-full max-w-[260px] flex-col items-center justify-center gap-1.5 rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] px-3 text-center text-[11.5px] text-[#5c564e]">
        <SpinnerIcon className="h-4 w-4 animate-spin text-[#0b0b0b]" />
        <span>Preparing video preview…</span>
      </div>
    )
  }

  if (attachment.mediaState === 'unavailable') {
    return (
      <div className="flex h-[152px] w-full max-w-[260px] flex-col items-center justify-center gap-1.5 rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] px-3 text-center text-[11.5px] text-[#7c756b]">
        <VideoIcon className="h-4 w-4" />
        <span>Video unavailable</span>
      </div>
    )
  }

  if (failed) {
    return (
      <div className="flex h-[152px] w-full max-w-[260px] flex-col items-center justify-center gap-2 rounded-[10px] border border-[#ebe6de] bg-[#f4f2ee] px-3 text-center">
        <span className="text-[11.5px] text-[#5c564e]">Could not load video</span>
        <button
          type="button"
          onClick={() => {
            retriedRef.current = false
            void loadVideo(true)
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[#dfd9cf] bg-white px-3 py-1 text-[11px] font-medium text-[#0b0b0b] cursor-pointer"
        >
          <RetryIcon className="h-3 w-3" />
          Retry
        </button>
      </div>
    )
  }

  return (
    <div className="w-full max-w-[260px] overflow-hidden rounded-[10px] border border-[#ebe6de] bg-[#0b0b0b]">
      {src ? (
        <video
          src={src}
          controls
          playsInline
          preload="metadata"
          data-testid="notice-guest-media-video"
          onError={() => {
            if (!localPreviewUrl && !retriedRef.current) {
              retriedRef.current = true
              void loadVideo(true)
            } else {
              setFailed(true)
            }
          }}
          className="block max-h-[220px] w-full bg-[#0b0b0b] object-contain"
        />
      ) : (
        <div className="flex h-[152px] items-center justify-center text-white/70">
          <SpinnerIcon className="h-4 w-4 animate-spin" />
        </div>
      )}
    </div>
  )
}

function NoticeGuestMediaGallery({
  attachments,
  previewMap,
  resolveMediaUrl,
}: {
  attachments: readonly LiveChatAttachment[]
  previewMap: ReadonlyMap<string, string>
  resolveMediaUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<ChatMediaPlaybackUrlResult>
}) {
  const images = attachments.filter((att) => att.type === 'image')
  const videos = attachments.filter((att) => att.type === 'video')

  return (
    <div data-testid="notice-guest-media-list" className="space-y-2">
      {images.map((img) => (
        <NoticeGuestImageTile
          key={img.uploadId}
          attachment={img}
          localPreviewUrl={previewMap.get(img.uploadId)}
          resolveMediaUrl={resolveMediaUrl}
        />
      ))}

      {videos.map((vid) => (
        <NoticeGuestVideoTile
          key={vid.uploadId}
          attachment={vid}
          localPreviewUrl={previewMap.get(vid.uploadId)}
          resolveMediaUrl={resolveMediaUrl}
        />
      ))}
    </div>
  )
}

function NoticeOtpStepForm({
  token,
  maskedEmail,
  compact = false,
  onVerified,
  onCancel,
}: {
  token: string
  maskedEmail: string
  compact?: boolean
  onVerified: () => Promise<void>
  onCancel?: () => void
}) {
  const [sent, setSent] = useState(false)
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSendCode = async () => {
    if (sending || verifying) return
    setSending(true)
    setError(null)
    try {
      await requestChatNoticeCode(token)
      setSent(true)
    } catch {
      setError('Could not send a verification code right now. Please try again in a moment.')
    } finally {
      setSending(false)
    }
  }

  const handleVerify = async (event: FormEvent) => {
    event.preventDefault()
    if (verifying || code.length !== 6) return
    setVerifying(true)
    setError(null)
    try {
      await verifyChatNoticeCode(token, code)
      await onVerified()
    } catch {
      setError('That code did not match or has expired. Please check it or request a new one.')
    } finally {
      setVerifying(false)
    }
  }

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[#dfd9cf] bg-white px-3.5 py-2.5">
        <span className="text-[11px] uppercase tracking-[0.1em] text-[#8a8278]">
          Account
        </span>
        <bdi
          data-testid="notice-otp-masked-email"
          className="truncate text-[13px] font-medium text-[#0b0b0b]"
        >
          {maskedEmail}
        </bdi>
      </div>

      <button
        type="button"
        disabled={sending || verifying}
        data-testid="notice-otp-send-btn"
        onClick={() => void handleSendCode()}
        className={`w-full rounded-full px-4 py-2.5 text-[12.5px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          sent
            ? 'border border-[#dfd9cf] bg-white text-[#0b0b0b] hover:border-[#0b0b0b]'
            : 'bg-[#0b0b0b] text-white hover:bg-[#1f1f1f]'
        }`}
      >
        {sending
          ? 'Sending code…'
          : sent
            ? 'Send a new verification code'
            : 'Send Verification Code'}
      </button>

      {sent ? (
        <p
          role="status"
          data-testid="notice-otp-sent-status"
          className="m-0 text-center text-[12px] text-[#5c564e]"
        >
          We sent a 6-digit code to <bdi className="font-medium text-[#0b0b0b]">{maskedEmail}</bdi>.
        </p>
      ) : null}

      <form
        data-testid="notice-otp-form"
        onSubmit={(e) => void handleVerify(e)}
        className="space-y-2.5"
      >
        <label className="block">
          <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-[#7c756b]">
            6-Digit Verification Code
          </span>
          <input
            type="text"
            aria-label="6-digit verification code"
            data-testid="notice-otp-code-input"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
            placeholder="000000"
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
              if (error) setError(null)
            }}
            className="w-full rounded-[10px] border border-[#dfd9cf] bg-white px-3 py-2.5 text-center text-[17px] font-medium tracking-[0.38em] text-[#0b0b0b] placeholder:text-[#c7c0b6] focus:border-[#0b0b0b] focus:outline-none"
          />
        </label>

        <button
          type="submit"
          disabled={verifying || code.length !== 6}
          data-testid="notice-otp-verify-btn"
          className="w-full rounded-full bg-[#0b0b0b] px-4 py-2.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#1f1f1f] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {verifying ? 'Verifying…' : 'Verify & Open Live Chat'}
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          data-testid="notice-otp-error"
          className="m-0 rounded-[10px] border border-[#e7d6d2] bg-[#fff8f6] px-3 py-2 text-[12px] text-[#8a2c1c]"
        >
          {error}
        </p>
      ) : null}

      {onCancel ? (
        <button
          type="button"
          onClick={onCancel}
          className="w-full py-1 text-center text-[11.5px] font-medium text-[#7c756b] underline underline-offset-4 hover:text-[#0b0b0b] cursor-pointer"
        >
          Return to quick reply
        </button>
      ) : null}
    </div>
  )
}

function NoticeGuestChatSessionBody({
  token,
  maskedEmail,
  anchorMessageId,
  onBatchDetected,
  onDegradeToOtp,
  onDegradeToUnavailable,
  onWrongAccount,
  onRecheckNotice,
  onVerifiedUpgrade,
}: {
  token: string
  maskedEmail: string
  anchorMessageId: string | null
  onBatchDetected: (isBatch: boolean) => void
  onDegradeToOtp: () => void
  onDegradeToUnavailable: () => void
  onWrongAccount: () => void
  onRecheckNotice: () => void
  onVerifiedUpgrade: () => Promise<void>
}) {
  const managerRef = useRef<NoticeGuestSessionManager | null>(null)
  if (!managerRef.current) {
    managerRef.current = new NoticeGuestSessionManager(token)
  }

  const [sessionReady, setSessionReady] = useState(false)
  const [sessionTick, setSessionTick] = useState(0)
  const [resolvedAnchorId, setResolvedAnchorId] = useState<string | null>(
    anchorMessageId
  )
  const [loadingMessages, setLoadingMessages] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [messages, setMessages] = useState<ClientChatMessage[]>([])
  const [connectionState, setConnectionState] = useState<
    'connecting' | 'live' | 'reconnecting'
  >('connecting')
  const [inlineSignInOpen, setInlineSignInOpen] = useState(false)
  const [composerText, setComposerText] = useState('')
  const [pendingUploads, setPendingUploads] = useState<LiveChatPendingUpload[]>([])
  const [composerError, setComposerError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const lastEventIdRef = useRef<string | null>(null)
  const mediaUrlCacheRef = useRef<Map<string, ChatMediaPlaybackUrlResult>>(new Map())
  const pendingFilesRef = useRef<Map<string, File>>(new Map())
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const previewUrlsRef = useRef<Set<string>>(new Set())
  const knownMessageIdsRef = useRef<Set<string>>(new Set())
  const scrollTriggerRef = useRef<NoticeTranscriptScrollTrigger | null>('initial')

  const wipeLocalGuestState = useCallback(() => {
    managerRef.current?.clear()
    mediaUrlCacheRef.current.clear()
    lastEventIdRef.current = null
    for (const url of previewUrlsRef.current) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // Ignore revoke errors.
      }
    }
    previewUrlsRef.current.clear()
    pendingFilesRef.current.clear()
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      wipeLocalGuestState()
    }
  }, [wipeLocalGuestState])

  const handleTerminalError = useCallback(
    (err: unknown): boolean => {
      const terminal = isTerminalNoticeGuestError(err)
      if (terminal === 'otp') {
        wipeLocalGuestState()
        onDegradeToOtp()
        return true
      }
      if (terminal === 'unavailable') {
        wipeLocalGuestState()
        onDegradeToUnavailable()
        return true
      }
      return false
    },
    [onDegradeToOtp, onDegradeToUnavailable, wipeLocalGuestState]
  )

  // Step 1: Actively exchange scoped guest session via POST {} from client JS.
  const bootstrapGuestSession = useCallback(async () => {
    const manager = managerRef.current
    if (!manager) return
    setSessionError(null)
    setLoadingMessages(true)
    const exchanged = await manager.ensureSession(false)
    if (!mountedRef.current) return

    if (exchanged.status === 'guest_window_expired') {
      wipeLocalGuestState()
      onDegradeToOtp()
      return
    }
    if (exchanged.status === 'wrong_account') {
      wipeLocalGuestState()
      onWrongAccount()
      return
    }
    if (exchanged.status === 'unavailable') {
      wipeLocalGuestState()
      onDegradeToUnavailable()
      return
    }
    if (exchanged.status === 'recheck_needed') {
      wipeLocalGuestState()
      onRecheckNotice()
      return
    }
    if (exchanged.status !== 'ready') {
      setLoadingMessages(false)
      setSessionError(
        exchanged.status === 'rate_limited'
          ? 'Too many requests right now. Please pause a moment and try again.'
          : 'We could not open quick reply right now. Please try again.'
      )
      return
    }

    setResolvedAnchorId(exchanged.session.anchorMessageId)
    setSessionReady(true)
    setSessionTick((t) => t + 1)

    try {
      const page = await fetchNoticeGuestMessages(manager, { limit: 50 })
      if (!mountedRef.current) return
      knownMessageIdsRef.current = new Set(page.messages.map((m) => m.id))
      scrollTriggerRef.current = 'initial'
      setMessages(page.messages)
      setHasMore(page.hasMore)
      const maxSeq = computeMaxSequenceId(page.messages)
      if (maxSeq !== '0') {
        lastEventIdRef.current = maxSeq
      }
      setLoadingMessages(false)
    } catch (err) {
      if (!mountedRef.current) return
      if (handleTerminalError(err)) return
      setLoadingMessages(false)
      setSessionError(mapNoticeGuestUiError(err))
    }
  }, [
    handleTerminalError,
    onDegradeToOtp,
    onDegradeToUnavailable,
    onRecheckNotice,
    onWrongAccount,
    wipeLocalGuestState,
  ])

  useEffect(() => {
    void bootstrapGuestSession()
  }, [bootstrapGuestSession])

  // Step 2: Proactive single-flight renewal (~30s before JWT exp, no loop near guest_expires_at)
  // AND hard cutoff timer at guest_expires_at.
  useEffect(() => {
    if (!sessionReady) return
    const manager = managerRef.current
    if (!manager?.current) return

    let disposed = false
    const renewalDelay = manager.computeNextRenewalDelayMs()
    const expiryDelay = manager.computeWindowExpiryDelayMs()

    const renewalTimer =
      renewalDelay !== null
        ? setTimeout(() => {
            if (disposed) return
            void manager.ensureSession(true).then((res) => {
              if (disposed || !mountedRef.current) return
              if (res.status === 'ready') {
                setSessionTick((t) => t + 1)
              } else if (res.status === 'guest_window_expired') {
                wipeLocalGuestState()
                onDegradeToOtp()
              } else if (res.status === 'unavailable') {
                wipeLocalGuestState()
                onDegradeToUnavailable()
              } else if (res.status === 'wrong_account') {
                wipeLocalGuestState()
                onWrongAccount()
              }
            })
          }, renewalDelay)
        : null

    const expiryTimer =
      expiryDelay !== null
        ? setTimeout(() => {
            if (disposed || !mountedRef.current) return
            wipeLocalGuestState()
            onDegradeToOtp()
          }, expiryDelay + 150)
        : null

    return () => {
      disposed = true
      if (renewalTimer !== null) clearTimeout(renewalTimer)
      if (expiryTimer !== null) clearTimeout(expiryTimer)
    }
  }, [
    onDegradeToOtp,
    onDegradeToUnavailable,
    onWrongAccount,
    sessionReady,
    sessionTick,
    wipeLocalGuestState,
  ])

  // Step 3: Fetch SSE stream with Bearer + Last-Event-ID, resync.required handling,
  // and renew-before-reconnect lifecycle.
  useEffect(() => {
    if (!sessionReady) return
    const manager = managerRef.current
    if (!manager) return

    let disposed = false
    let controller: AbortController | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let backoffMs = 2_000

    const performResync = async () => {
      if (disposed || !mountedRef.current) return
      // Clear visible list before refetching so recalled/deleted items are removed cleanly.
      setMessages([])
      mediaUrlCacheRef.current.clear()
      lastEventIdRef.current = null
      try {
        const page = await fetchNoticeGuestMessages(manager, { limit: 50 })
        if (disposed || !mountedRef.current) return
        knownMessageIdsRef.current = new Set(page.messages.map((m) => m.id))
        scrollTriggerRef.current = 'resync'
        setMessages(page.messages)
        setHasMore(page.hasMore)
        const maxSeq = computeMaxSequenceId(page.messages)
        if (maxSeq !== '0') {
          lastEventIdRef.current = maxSeq
        }
      } catch (err) {
        if (!disposed && mountedRef.current) {
          handleTerminalError(err)
        }
      }
    }

    const connect = async () => {
      if (disposed || !mountedRef.current) return
      const ensured = await manager.ensureSession(false)
      if (disposed || !mountedRef.current) return
      if (ensured.status === 'guest_window_expired') {
        wipeLocalGuestState()
        onDegradeToOtp()
        return
      }
      if (ensured.status === 'unavailable') {
        wipeLocalGuestState()
        onDegradeToUnavailable()
        return
      }
      if (ensured.status === 'wrong_account') {
        wipeLocalGuestState()
        onWrongAccount()
        return
      }
      if (ensured.status !== 'ready') {
        setConnectionState('reconnecting')
        const delay =
          ensured.status === 'rate_limited'
            ? ensured.retryAfterSeconds * 1000
            : backoffMs
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          backoffMs = Math.min(20_000, backoffMs * 2)
          void connect()
        }, delay)
        return
      }

      controller?.abort()
      const nextController = new AbortController()
      controller = nextController

      try {
        await consumeNoticeGuestStream(manager, {
          lastEventId: lastEventIdRef.current ?? undefined,
          signal: nextController.signal,
          onOpen: () => {
            if (!disposed && mountedRef.current) {
              backoffMs = 2_000
              setConnectionState('live')
            }
          },
          onEvent: (event, eventId) => {
            if (disposed || !mountedRef.current) return
            if (event.type === 'message.upserted') {
              const candidateSeq = eventId ?? event.message.sequenceId
              if (compareSeqStrings(candidateSeq, lastEventIdRef.current) > 0) {
                lastEventIdRef.current = candidateSeq
              }
              if (!knownMessageIdsRef.current.has(event.message.id)) {
                knownMessageIdsRef.current.add(event.message.id)
                scrollTriggerRef.current = 'live_reply'
              }
              setMessages((prev) => mergeMessages(prev, [event.message]))
            } else if (event.type === 'resync.required') {
              void performResync()
            }
          },
        })
      } catch (err) {
        if (disposed || !mountedRef.current || nextController.signal.aborted) return
        if (handleTerminalError(err)) return
        setConnectionState('reconnecting')
      }

      if (!disposed && mountedRef.current && !nextController.signal.aborted) {
        setConnectionState('reconnecting')
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          backoffMs = Math.min(20_000, backoffMs * 2)
          void connect()
        }, backoffMs)
      }
    }

    void connect()

    return () => {
      disposed = true
      controller?.abort()
      if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    }
  }, [
    handleTerminalError,
    onDegradeToOtp,
    onDegradeToUnavailable,
    onWrongAccount,
    sessionReady,
    wipeLocalGuestState,
  ])

  const anchorState = useMemo(
    () => resolveNoticeGuestAnchorState(messages, resolvedAnchorId),
    [messages, resolvedAnchorId]
  )

  useEffect(() => {
    onBatchDetected(anchorState.isBatch)
  }, [anchorState.isBatch, onBatchDetected])

  // Pin initial load & resync to top (scrollTop = 0) so the first order update card
  // is framed cleanly even when a batch delivers 2–5 cards; only scroll to bottom
  // when the customer sends a reply or a new live reply arrives.
  useEffect(() => {
    const box = scrollerRef.current
    const trigger = scrollTriggerRef.current
    if (!box || !trigger) return
    const action = resolveNoticeTranscriptScrollAction(trigger)
    if (action === 'top') {
      box.scrollTop = 0
    } else if (action === 'bottom') {
      box.scrollTop = box.scrollHeight
    }
    scrollTriggerRef.current = null
  }, [messages])

  const resolveMediaUrl = useCallback(
    async (
      uploadId: string,
      options?: { forceRefresh?: boolean }
    ): Promise<ChatMediaPlaybackUrlResult> => {
      const manager = managerRef.current
      if (!manager) {
        throw new Error('Session closed')
      }
      const cached = mediaUrlCacheRef.current.get(uploadId)
      if (
        !options?.forceRefresh &&
        cached &&
        cached.expiresAtMs - Date.now() > 15_000
      ) {
        return cached
      }
      try {
        const fresh = await fetchNoticeGuestMediaUrl(manager, uploadId)
        mediaUrlCacheRef.current.set(uploadId, fresh)
        return fresh
      } catch (err) {
        handleTerminalError(err)
        throw err
      }
    },
    [handleTerminalError]
  )

  const handleLoadOlder = useCallback(async () => {
    const manager = managerRef.current
    if (!manager || loadingOlder || !hasMore) return
    const firstServerMsg = messages.find((m) => !m.localStatus && m.sequenceId !== '0')
    if (!firstServerMsg) return
    setLoadingOlder(true)
    try {
      const page = await fetchNoticeGuestMessages(manager, {
        beforeSeq: firstServerMsg.sequenceId,
        limit: 30,
      })
      if (!mountedRef.current) return
      for (const m of page.messages) {
        knownMessageIdsRef.current.add(m.id)
      }
      scrollTriggerRef.current = 'load_older'
      setMessages((prev) => mergeMessages(prev, page.messages))
      setHasMore(page.hasMore)
    } catch (err) {
      if (!mountedRef.current) return
      if (!handleTerminalError(err)) {
        setComposerError(mapNoticeGuestUiError(err))
      }
    } finally {
      if (mountedRef.current) setLoadingOlder(false)
    }
  }, [handleTerminalError, hasMore, loadingOlder, messages])

  const uploadSingleFile = useCallback(
    async (
      localId: string,
      file: File,
      mimeType: LiveChatPendingUpload['mimeType']
    ) => {
      const manager = managerRef.current
      if (!manager) return

      setPendingUploads((prev) =>
        prev.map((u) =>
          u.localId === localId
            ? { ...u, status: 'preparing', progress: 0, error: undefined }
            : u
        )
      )

      try {
        const prepared = await prepareNoticeGuestUpload(manager, {
          mime_type: mimeType,
          file_name: file.name || 'attachment',
          size_bytes: file.size,
        })
        if (!mountedRef.current) return

        setPendingUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? { ...u, status: 'uploading', uploadId: prepared.uploadId, progress: 10 }
              : u
          )
        )

        await uploadBlobToPresignedUrl(prepared.putUrl, prepared.headers, file, {
          onProgress: (percent) => {
            if (!mountedRef.current) return
            setPendingUploads((prev) =>
              prev.map((u) =>
                u.localId === localId ? { ...u, progress: percent } : u
              )
            )
          },
        })
        if (!mountedRef.current) return

        setPendingUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? { ...u, status: 'completing', progress: 100 }
              : u
          )
        )

        await completeNoticeGuestUpload(manager, prepared.uploadId)
        if (!mountedRef.current) return

        setPendingUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? { ...u, status: 'ready', uploadId: prepared.uploadId, progress: 100 }
              : u
          )
        )
      } catch (err) {
        if (!mountedRef.current) return
        if (handleTerminalError(err)) return
        setPendingUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? { ...u, status: 'error', error: mapNoticeGuestUiError(err) }
              : u
          )
        )
      }
    },
    [handleTerminalError]
  )

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files
    if (!fileList || fileList.length === 0) return
    const incomingFiles = Array.from(fileList)
    event.target.value = ''

    const validated = validateChatUploadBatch({
      incomingFiles,
      existingUploads: pendingUploads,
      maxImages: 5,
    })

    const sizeChecked: typeof validated.accepted = []
    let sizeError = validated.error
    for (const item of validated.accepted) {
      if (
        item.mediaType === 'image' &&
        item.file.size > LIVE_CHAT_DEFAULT_MAX_IMAGE_BYTES
      ) {
        sizeError = 'Photos must be 10 MB or smaller.'
        continue
      }
      if (item.file.size <= 0) {
        sizeError = 'Selected file appears to be empty.'
        continue
      }
      sizeChecked.push(item)
    }

    setComposerError(sizeError)
    if (sizeChecked.length === 0) return

    const created: LiveChatPendingUpload[] = sizeChecked.map((item) => {
      const localId = createClientMessageId()
      const previewUrl = URL.createObjectURL(item.file)
      previewUrlsRef.current.add(previewUrl)
      pendingFilesRef.current.set(localId, item.file)
      return {
        localId,
        fileName: item.file.name || 'attachment',
        mimeType: item.mimeType,
        mediaType: item.mediaType,
        sizeBytes: item.file.size,
        previewUrl,
        status: 'preparing',
        progress: 0,
      }
    })

    setPendingUploads((prev) => [...prev, ...created])
    for (let i = 0; i < created.length; i += 1) {
      void uploadSingleFile(
        created[i]!.localId,
        sizeChecked[i]!.file,
        sizeChecked[i]!.mimeType
      )
    }
  }

  const removePendingUpload = (localId: string) => {
    pendingFilesRef.current.delete(localId)
    setPendingUploads((prev) => {
      const match = prev.find((u) => u.localId === localId)
      if (match?.previewUrl) {
        previewUrlsRef.current.delete(match.previewUrl)
        try {
          URL.revokeObjectURL(match.previewUrl)
        } catch {
          // Ignore revoke error.
        }
      }
      return prev.filter((u) => u.localId !== localId)
    })
  }

  const hasUploading = pendingUploads.some(
    (u) =>
      u.status === 'preparing' ||
      u.status === 'uploading' ||
      u.status === 'completing'
  )
  const readyUploads = useMemo(
    () => pendingUploads.filter((u) => u.status === 'ready' && u.uploadId),
    [pendingUploads]
  )

  const submitMessage = async () => {
    const manager = managerRef.current
    if (!manager || sending || hasUploading) return
    const trimmed = composerText.trim()
    if (!trimmed && readyUploads.length === 0) return

    const clientMessageId = createClientMessageId()
    const uploadIds = readyUploads.map((u) => u.uploadId!)
    const localPreviews = readyUploads.map((u) => ({
      uploadId: u.uploadId!,
      objectUrl: u.previewUrl,
    }))
    const optimistic: ClientChatMessage = {
      id: `local_${clientMessageId}`,
      clientMessageId,
      channel: 'live_chat',
      direction: 'inbound',
      senderRole: 'customer',
      senderDisplayName: 'You',
      kind: uploadIds.length > 0 ? 'media' : 'text',
      text: trimmed || null,
      attachments: readyUploads.map((u) => ({
        uploadId: u.uploadId!,
        type: u.mediaType,
        mimeType: u.mimeType,
        sizeBytes: u.sizeBytes,
        mediaState: u.mediaType === 'video' ? 'pending' : 'ready',
      })),
      reactions: [],
      isEdited: false,
      editedAt: null,
      isDeleted: false,
      recalledAt: null,
      context: null,
      deliveryStatus: 'queued',
      occurredAt: new Date().toISOString(),
      sequenceId: '0',
      localStatus: 'sending',
      localPreviews,
    }

    setSending(true)
    setComposerError(null)
    setComposerText('')
    setPendingUploads((prev) => prev.filter((u) => u.status !== 'ready'))
    for (const u of readyUploads) {
      pendingFilesRef.current.delete(u.localId)
    }
    scrollTriggerRef.current = 'customer_send'
    setMessages((prev) => upsertOptimisticMessage(prev, optimistic))

    try {
      const serverMsg = await sendNoticeGuestMessage(manager, {
        client_message_id: clientMessageId,
        ...(trimmed ? { text: trimmed } : {}),
        ...(uploadIds.length > 0 ? { upload_ids: uploadIds } : {}),
      })
      if (!mountedRef.current) return
      knownMessageIdsRef.current.add(serverMsg.id)
      if (compareSeqStrings(serverMsg.sequenceId, lastEventIdRef.current) > 0) {
        lastEventIdRef.current = serverMsg.sequenceId
      }
      scrollTriggerRef.current = 'customer_send'
      setMessages((prev) =>
        resolveOptimisticMessage(prev, clientMessageId, serverMsg)
      )
    } catch (err) {
      if (!mountedRef.current) return
      if (handleTerminalError(err)) return
      setMessages((prev) =>
        markOptimisticFailed(prev, clientMessageId, mapNoticeGuestUiError(err))
      )
    } finally {
      if (mountedRef.current) setSending(false)
    }
  }

  const retryFailedMessage = async (msg: ClientChatMessage) => {
    const manager = managerRef.current
    if (!manager || !msg.clientMessageId) return
    const clientMessageId = msg.clientMessageId
    const uploadIds = msg.attachments.map((a) => a.uploadId)

    setMessages((prev) =>
      prev.map((m) =>
        m.clientMessageId === clientMessageId
          ? { ...m, localStatus: 'sending', localError: undefined }
          : m
      )
    )

    try {
      const serverMsg = await sendNoticeGuestMessage(manager, {
        client_message_id: clientMessageId,
        ...(msg.text ? { text: msg.text } : {}),
        ...(uploadIds.length > 0 ? { upload_ids: uploadIds } : {}),
      })
      if (!mountedRef.current) return
      knownMessageIdsRef.current.add(serverMsg.id)
      if (compareSeqStrings(serverMsg.sequenceId, lastEventIdRef.current) > 0) {
        lastEventIdRef.current = serverMsg.sequenceId
      }
      scrollTriggerRef.current = 'customer_send'
      setMessages((prev) =>
        resolveOptimisticMessage(prev, clientMessageId, serverMsg)
      )
    } catch (err) {
      if (!mountedRef.current) return
      if (handleTerminalError(err)) return
      setMessages((prev) =>
        markOptimisticFailed(prev, clientMessageId, mapNoticeGuestUiError(err))
      )
    }
  }

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submitMessage()
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      {/* Haute Atelier Obsidian Guest Quick Reply Sign-In Bar */}
      <div
        data-testid="notice-guest-signin-bar"
        data-connection-state={connectionState}
        className="shrink-0 border-b border-[#1f1d1a] bg-[#0b0b0b] px-4 py-2.5 text-white"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2f2a22] bg-[#161513] text-[#d4b475]"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
              >
                <rect
                  x="4"
                  y="9"
                  width="12"
                  height="8"
                  rx="2"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path
                  d="M7 9V6.5C7 4.84315 8.34315 3.5 10 3.5C11.6569 3.5 13 4.84315 13 6.5V9"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </span>
            <div className="min-w-0">
              <p className="m-0 text-[12.5px] font-semibold leading-tight tracking-[0.005em] text-white">
                Guest Preview · Unlock Full History
              </p>
              <p className="m-0 mt-0.5 text-[11px] leading-snug text-[#c7c2b8]">
                View past messages, orders &amp; live updates
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="notice-guest-signin-toggle"
            aria-expanded={inlineSignInOpen}
            onClick={() => setInlineSignInOpen((open) => !open)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-[11.5px] font-semibold leading-none transition-colors cursor-pointer ${
              inlineSignInOpen
                ? 'border border-white/25 bg-[#1a1917] text-white hover:bg-[#262421]'
                : 'bg-white text-[#0b0b0b] hover:bg-[#f3ede2]'
            }`}
          >
            <span>{inlineSignInOpen ? 'Close' : 'Sign in'}</span>
            {!inlineSignInOpen ? (
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="shrink-0"
              >
                <path
                  d="M3.5 8H12.5M9 4.5L12.5 8L9 11.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : null}
          </button>
        </div>

        {/* Inline 1-step Email Verification Unlock inside the drawer (never leaves homepage) */}
        {inlineSignInOpen ? (
          <div
            data-testid="notice-guest-inline-otp"
            className="mt-2.5 rounded-[14px] border border-[#dfd9cf] bg-white p-3.5 text-[#0b0b0b]"
          >
            <p className="m-0 mb-2.5 text-[12px] leading-relaxed text-[#5c564e]">
              Verify your email to unlock your full conversation history and order details right here.
            </p>
            <NoticeOtpStepForm
              token={token}
              maskedEmail={maskedEmail}
              compact
              onVerified={async () => {
                wipeLocalGuestState()
                await onVerifiedUpgrade()
              }}
              onCancel={() => setInlineSignInOpen(false)}
            />
          </div>
        ) : null}
      </div>

      {/* Transcript */}
      <div
        ref={scrollerRef}
        role="log"
        aria-live="polite"
        aria-label="Order update conversation"
        data-testid="notice-guest-transcript"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white px-4 py-4"
      >
        {hasMore ? (
          <div className="mb-3 flex justify-center">
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void handleLoadOlder()}
              className="rounded-full border border-[#ebe6de] bg-[#faf9f6] px-3.5 py-1 text-[11px] font-medium text-[#4e4942] hover:border-[#dfd9cf] hover:text-[#0b0b0b] cursor-pointer disabled:opacity-50"
            >
              {loadingOlder ? 'Loading…' : 'Earlier messages'}
            </button>
          </div>
        ) : null}

        {sessionError ? (
          <div className="mx-auto my-8 max-w-[290px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5 text-center">
            <p className="m-0 text-[13px] leading-relaxed text-[#4e4942]">
              {sessionError}
            </p>
            <button
              type="button"
              onClick={() => void bootstrapGuestSession()}
              className="mt-3.5 rounded-full bg-[#0b0b0b] px-5 py-2 text-[12px] font-medium text-white hover:bg-[#1f1f1f] cursor-pointer"
            >
              Try again
            </button>
          </div>
        ) : loadingMessages ? (
          <LiveChatMessageSkeleton variant="initial" />
        ) : messages.length === 0 ? (
          <div className="mx-auto my-8 max-w-[272px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] px-5 py-6 text-center">
            <p className="m-0 font-serif text-[16px] text-[#0b0b0b]">
              Your order update
            </p>
            <p className="m-0 mt-1.5 text-[12px] leading-relaxed text-[#7c756b]">
              Reply below to message our support team directly about this order stage.
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {messages.map((msg, index) => {
              const prev = index > 0 ? messages[index - 1] : null
              const showDateDivider =
                !prev || getDateKey(prev.occurredAt) !== getDateKey(msg.occurredAt)
              const mine = msg.senderRole === 'customer'
              const anchorIndex = anchorState.anchorIds.indexOf(msg.id)
              const isAnchor = anchorIndex >= 0
              const previewMap = new Map<string, string>(
                (msg.localPreviews ?? []).map((p) => [p.uploadId, p.objectUrl])
              )

              return (
                <div
                  key={msg.clientMessageId ?? msg.id}
                  data-message-id={msg.id}
                  data-anchor-index={isAnchor ? anchorIndex + 1 : undefined}
                  data-batch-anchor={isAnchor && anchorState.isBatch ? 'true' : undefined}
                >
                  {showDateDivider ? (
                    <div className="mb-3 flex items-center gap-3 py-1">
                      <span className="h-px flex-1 bg-[#ece8e1]" aria-hidden="true" />
                      <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.14em] text-[#8a8278]">
                        {formatDateDivider(msg.occurredAt)}
                      </span>
                      <span className="h-px flex-1 bg-[#ece8e1]" aria-hidden="true" />
                    </div>
                  ) : null}

                  <div
                    className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}
                  >
                    {!mine ? (
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] self-start mt-0.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={SITE_BRAND_ASSETS.logoLight}
                          alt=""
                          aria-hidden="true"
                          width={BRAND_LOGO_INTRINSIC_SIZE.width}
                          height={BRAND_LOGO_INTRINSIC_SIZE.height}
                          className="block h-[13px] w-[15px] object-contain pointer-events-none select-none"
                        />
                      </span>
                    ) : null}

                    <div
                      className={`min-w-0 max-w-[86%] ${mine ? 'flex flex-col items-end' : 'flex-1'}`}
                    >
                      {!mine ? (
                        <div className="mb-1 flex items-center gap-1.5">
                          <span className="text-[11px] font-medium text-[#4e4942]">
                            365D4U Support
                          </span>
                          {isAnchor ? (
                            <span
                              data-testid={
                                anchorState.isBatch
                                  ? `notice-batch-anchor-badge-${anchorIndex + 1}`
                                  : 'notice-anchor-badge'
                              }
                              className="rounded-full border border-[#dfd9cf] bg-[#faf9f6] px-2 py-0.5 text-[9.5px] font-medium uppercase tracking-[0.1em] text-[#7c756b]"
                            >
                              {anchorState.isBatch
                                ? `Order Update · ${anchorIndex + 1}/${anchorState.anchorIds.length}`
                                : 'Order Update'}
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      <div
                        className={`space-y-2.5 px-3.5 py-2.5 text-[13.5px] leading-[1.52] ${
                          mine
                            ? 'rounded-[14px] rounded-br-[4px] bg-[#0b0b0b] text-white'
                            : isAnchor
                              ? 'rounded-[14px] rounded-bl-[4px] border border-[#dfd9cf] bg-[#faf9f6] text-[#0b0b0b]'
                              : 'rounded-[14px] rounded-bl-[4px] border border-[#ebe6de] bg-[#faf9f6] text-[#0b0b0b]'
                        } ${msg.localStatus === 'sending' ? 'opacity-80' : ''}`}
                      >
                        {msg.cards?.map((card, idx) => (
                          <div
                            key={`${msg.id}-card-${idx}`}
                            className={`rounded-[10px] border px-3 py-2 text-left ${
                              mine
                                ? 'border-white/15 bg-white/10 text-white'
                                : 'border-[#ebe6de] bg-white text-[#0b0b0b]'
                            }`}
                          >
                            {card.title ? (
                              <p className="m-0 text-[12.5px] font-medium leading-snug">
                                {card.title}
                              </p>
                            ) : null}
                            {card.description ? (
                              <p
                                className={`m-0 mt-0.5 text-[11.5px] leading-relaxed ${
                                  mine ? 'text-white/80' : 'text-[#5c564e]'
                                }`}
                              >
                                {card.description}
                              </p>
                            ) : null}
                          </div>
                        ))}

                        {msg.attachments.length > 0 ? (
                          <NoticeGuestMediaGallery
                            attachments={msg.attachments}
                            previewMap={previewMap}
                            resolveMediaUrl={resolveMediaUrl}
                          />
                        ) : null}

                        {msg.text ? (
                          <p
                            dir="auto"
                            className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]"
                          >
                            {msg.text}
                          </p>
                        ) : null}
                      </div>

                      <div
                        className={`mt-1 flex items-center gap-1.5 text-[10.5px] text-[#8a8278] ${
                          mine ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        <span>{formatMessageTime(msg.occurredAt)}</span>
                        {mine ? (
                          msg.localStatus === 'sending' ? (
                            <StatusSendingIcon className="h-3 w-3 text-[#8a8278]" />
                          ) : msg.localStatus === 'failed' ? (
                            <button
                              type="button"
                              onClick={() => void retryFailedMessage(msg)}
                              className="inline-flex items-center gap-1 font-medium text-[#b42318] hover:underline cursor-pointer"
                            >
                              <StatusFailedIcon className="h-3 w-3" />
                              Retry
                            </button>
                          ) : msg.deliveryStatus === 'delivered' ? (
                            <StatusDeliveredIcon className="h-3 w-3 text-[#7c756b]" />
                          ) : (
                            <StatusSentIcon className="h-3 w-3 text-[#7c756b]" />
                          )
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Bottom Composer */}
      <div
        data-testid="notice-guest-composer"
        className="shrink-0 border-t border-[#ebe6de] bg-white px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]"
      >
        {composerError ? (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-[10px] border border-[#ebe6de] bg-[#faf9f6] px-3 py-1.5 text-[11.5px] text-[#5c564e]"
          >
            <span>{composerError}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setComposerError(null)}
              className="text-[#8a8278] hover:text-[#0b0b0b] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {pendingUploads.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-2">
            {pendingUploads.map((item) => (
              <div
                key={item.localId}
                className="relative flex items-center gap-2 rounded-[10px] border border-[#dfd9cf] bg-[#faf9f6] p-1.5 pr-7"
              >
                {item.mediaType === 'image' ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.previewUrl}
                    alt={item.fileName}
                    className="h-10 w-10 rounded-[7px] object-cover bg-white"
                  />
                ) : (
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-[7px] bg-[#0b0b0b] text-white">
                    <VideoIcon className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0 max-w-[120px]">
                  <p className="m-0 truncate text-[11px] font-medium text-[#0b0b0b]">
                    {item.fileName}
                  </p>
                  <p className="m-0 text-[10px] text-[#7c756b]">
                    {item.status === 'error' ? (
                      <button
                        type="button"
                        onClick={() => {
                          const file = pendingFilesRef.current.get(item.localId)
                          if (file) {
                            void uploadSingleFile(item.localId, file, item.mimeType)
                          }
                        }}
                        className="font-medium text-[#b42318] underline underline-offset-2 cursor-pointer"
                      >
                        Retry upload
                      </button>
                    ) : item.status === 'ready' ? (
                      formatChatFileSize(item.sizeBytes)
                    ) : (
                      `${item.progress}%`
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Remove attachment"
                  onClick={() => removePendingUpload(item.localId)}
                  className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-white text-[#5c564e] border border-[#ebe6de] hover:text-[#0b0b0b] cursor-pointer"
                >
                  <CloseIcon className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex items-end gap-2 rounded-[14px] border border-[#dfd9cf] bg-white px-2.5 py-2 transition-colors focus-within:border-[#0b0b0b]">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={LIVE_CHAT_FILE_INPUT_ACCEPT}
            onChange={handleFileChange}
            className="hidden"
            aria-label="Attach photo or video"
          />
          <button
            type="button"
            aria-label="Attach photo or video"
            data-testid="notice-guest-attach-btn"
            disabled={hasUploading || sending}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#5c564e] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer disabled:opacity-45"
          >
            <PhotoIcon className="h-[18px] w-[18px]" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            maxLength={8000}
            value={composerText}
            onChange={(e) => setComposerText(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder="Reply about your order update…"
            aria-label="Reply about your order update"
            data-testid="notice-guest-input"
            className="max-h-28 min-h-[32px] flex-1 resize-none border-0 bg-transparent py-1.5 text-[13.5px] leading-[1.4] text-[#0b0b0b] placeholder:text-[#9a9389] focus:outline-none"
          />

          <button
            type="button"
            aria-label="Send reply"
            data-testid="notice-guest-send-btn"
            disabled={
              sending ||
              hasUploading ||
              (!composerText.trim() && readyUploads.length === 0)
            }
            onClick={() => void submitMessage()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] text-white transition-colors hover:bg-[#222222] cursor-pointer disabled:bg-[#dfd9cf] disabled:text-white disabled:cursor-not-allowed"
          >
            {sending ? (
              <SpinnerIcon className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SendArrowIcon className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface NoticeLiveChatDrawerProps {
  handoff: NoticeHandoffPayload
  onClose: () => void
  onUpgradeToAuthenticated: (focusMessageId: string | null) => void
}

/**
 * Five-state homepage Live Chat drawer for order stage notice links:
 * 1. `account_match === true` -> seamlessly opens full `<OmniLiveChat />` focused on anchor message
 * 2. `guest_ready` -> isolated memory-only Guest Quick Reply with media & inline 1-step sign-in upgrade
 * 3. `otp_required_guest_expired` / runtime `GUEST_WINDOW_EXPIRED` -> in-drawer 1-step masked-email verification card
 * 4. `account_match === false` -> preserves current login, offers explicit switch
 * 5. `expired` / `revoked` / `not_found` / `unavailable` -> clean unavailable state
 */
export function NoticeLiveChatDrawer({
  handoff,
  onClose,
  onUpgradeToAuthenticated,
}: NoticeLiveChatDrawerProps) {
  const liveChat = useLiveChat()
  const [view, setView] = useState<NoticeDrawerViewState>(() =>
    handoff.kind === 'invalid'
      ? { kind: 'unavailable', reason: 'invalid' }
      : { kind: 'loading' }
  )
  const [lookupRevision, setLookupRevision] = useState(0)
  const [isBatchNotice, setIsBatchNotice] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false
  )

  const { drawerRef, motionState, transformOrigin, motionClassName, requestClose } =
    useLiveChatDrawerMotion({
      isMobileViewport,
      source: 'notice-chat',
      onClose,
    })

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mql = window.matchMedia('(max-width: 767px)')
    const syncViewport = () => setIsMobileViewport(mql.matches)
    syncViewport()
    mql.addEventListener('change', syncViewport)
    return () => mql.removeEventListener('change', syncViewport)
  }, [])

  // Lock body scroll on mobile full-screen drawer and restore cleanly on close/unmount.
  useEffect(() => {
    if (!isMobileViewport || typeof document === 'undefined') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [isMobileViewport])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        requestClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [requestClose])

  const upgradeToFullChat = useCallback(
    async (anchorMessageId: string | null) => {
      setView({ kind: 'upgrading' })
      let nextAvailability = liveChat.availability
      if (nextAvailability !== 'enabled') {
        nextAvailability = await liveChat.refreshAvailability({ force: true })
      }
      if (!mountedRef.current) return
      if (nextAvailability === 'enabled') {
        onUpgradeToAuthenticated(anchorMessageId)
      } else {
        window.location.assign('/account/messages')
      }
    },
    [liveChat, onUpgradeToAuthenticated]
  )

  const handleOtpVerifiedRecheck = useCallback(
    async (token: string, fallbackAnchorId: string | null) => {
      const lookup = await readChatNoticeGuest(token)
      if (!mountedRef.current) return
      if (lookup.ok && lookup.info.status === 'valid' && lookup.info.account_match === true) {
        await upgradeToFullChat(lookup.info.anchor_message_id ?? fallbackAnchorId)
        return
      }
      if (lookup.ok) {
        const next = resolveNoticeDrawerViewFromInfo(token, lookup.info)
        if (next.kind === 'matched_account') {
          await upgradeToFullChat(next.anchorMessageId)
        } else {
          setView(next)
        }
        return
      }
      await upgradeToFullChat(fallbackAnchorId)
    },
    [upgradeToFullChat]
  )

  // Wait for LiveChatProvider's initial auth-hint probe (0ms for unauthenticated visitors)
  // before issuing GET /account/api/chat-notice/:token/guest so existing logged-in sessions
  // with refreshed access cookies match seamlessly on State 1.
  const waitingForInitialAuthProbe =
    liveChat.availability === 'idle' || liveChat.availability === 'loading'

  useEffect(() => {
    if (handoff.kind !== 'token') {
      setView({ kind: 'unavailable', reason: 'invalid' })
      return
    }
    if (waitingForInitialAuthProbe) return

    const controller = new AbortController()
    const token = handoff.token
    setIsBatchNotice(false)
    setView({ kind: 'loading' })

    void readChatNoticeGuest(token, { signal: controller.signal })
      .then(async (result) => {
        if (controller.signal.aborted || !mountedRef.current) return
        if (!result.ok) {
          if (result.kind === 'auth_error') {
            setView({ kind: 'auth_error', token })
            return
          }
          setView({
            kind: 'temporary_error',
            token,
            message:
              result.kind === 'rate_limited'
                ? 'Too many requests right now. Please pause a moment and try again.'
                : 'We could not load your order update right now. Please try again.',
          })
          return
        }

        const resolved = resolveNoticeDrawerViewFromInfo(token, result.info)
        if (resolved.kind === 'matched_account') {
          await upgradeToFullChat(resolved.anchorMessageId)
        } else {
          setView(resolved)
        }
      })
      .catch((err) => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return
        }
        setView({
          kind: 'temporary_error',
          token,
          message: 'We could not load your order update right now. Please try again.',
        })
      })

    return () => controller.abort()
  }, [handoff, lookupRevision, upgradeToFullChat, waitingForInitialAuthProbe])

  const handleExplicitSwitchAccount = async () => {
    if (switchingAccount) return
    setSwitchingAccount(true)
    setSwitchError(null)
    try {
      const res = await logoutAccount()
      if (!res.ok && !res.local_cleared) {
        throw new Error('Could not sign out')
      }
      if (mountedRef.current) {
        setLookupRevision((n) => n + 1)
      }
    } catch {
      if (mountedRef.current) {
        setSwitchError('Could not sign out right now. Please try again.')
      }
    } finally {
      if (mountedRef.current) setSwitchingAccount(false)
    }
  }

  const headerSubtitle = resolveNoticeDrawerHeaderSubtitle(view.kind, isBatchNotice)

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-modal={isMobileViewport ? 'true' : 'false'}
      aria-label="365D4U Support Live Chat"
      data-testid="live-chat-notice-drawer"
      data-notice-state={view.kind}
      data-notice-scope={isBatchNotice ? 'batch' : 'single'}
      data-motion-state={motionState}
      data-clarity-mask="true"
      style={transformOrigin ? { transformOrigin } : undefined}
      className={`fixed inset-0 z-[55] flex h-[100dvh] w-full flex-col overflow-hidden bg-white text-[#0b0b0b] md:inset-auto md:right-6 md:bottom-6 lg:right-[32px] lg:bottom-[28px] xl:right-[36px] xl:bottom-[28px] md:z-[45] md:h-[min(680px,calc(100dvh-100px))] lg:h-[min(680px,calc(100dvh-96px))] md:w-[412px] md:max-w-[calc(100vw-32px)] md:rounded-[18px] md:border md:border-[#dfd9cf] md:shadow-[0_20px_54px_rgba(11,11,11,0.14)] ${motionClassName}`}
    >
      {/* Haute Atelier Header */}
      <div className="shrink-0 border-b border-[#ebe6de] bg-white px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top,0px))]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={SITE_BRAND_ASSETS.logoLight}
                alt=""
                aria-hidden="true"
                draggable={false}
                width={BRAND_LOGO_INTRINSIC_SIZE.width}
                height={BRAND_LOGO_INTRINSIC_SIZE.height}
                className="block h-[17px] w-[19px] object-contain select-none pointer-events-none"
              />
            </span>
            <div className="min-w-0">
              <h2 className="m-0 truncate font-serif text-[16px] font-normal leading-tight tracking-[0.01em] text-[#0b0b0b]">
                365D4U Support
              </h2>
              <div className="mt-0.5 flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`inline-block h-[7px] w-[7px] shrink-0 rounded-full ${
                    view.kind === 'guest_ready'
                      ? 'bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.8)]'
                      : 'bg-[#b89b67]'
                  }`}
                />
                <p className="m-0 truncate text-[11px] leading-tight tracking-[0.01em] text-[#7c756b]">
                  {headerSubtitle}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close live chat"
            data-testid="notice-chat-drawer-close"
            onClick={requestClose}
            className="inline-flex h-9 w-9 md:h-8 md:w-8 items-center justify-center rounded-full text-[#5c564e] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
          >
            <CloseIcon className="h-[16px] w-[16px]" />
          </button>
        </div>
      </div>

      {/* State Body */}
      {view.kind === 'loading' || view.kind === 'upgrading' ? (
        <div className="min-h-0 flex-1 overflow-hidden bg-white px-4 py-4">
          <LiveChatMessageSkeleton variant="initial" />
        </div>
      ) : view.kind === 'guest_ready' ? (
        <NoticeGuestChatSessionBody
          key={view.token}
          token={view.token}
          maskedEmail={view.maskedEmail}
          anchorMessageId={view.anchorMessageId}
          onBatchDetected={setIsBatchNotice}
          onDegradeToOtp={() =>
            setView({
              kind: 'otp_required',
              token: view.token,
              maskedEmail: view.maskedEmail,
              anchorMessageId: view.anchorMessageId,
              reason: 'runtime_expired',
            })
          }
          onDegradeToUnavailable={() =>
            setView({
              kind: 'unavailable',
              token: view.token,
              canRecheck: false,
              reason: 'expired',
            })
          }
          onWrongAccount={() =>
            setView({
              kind: 'wrong_account',
              token: view.token,
              maskedEmail: view.maskedEmail,
            })
          }
          onRecheckNotice={() => setLookupRevision((n) => n + 1)}
          onVerifiedUpgrade={() =>
            handleOtpVerifiedRecheck(view.token, view.anchorMessageId)
          }
        />
      ) : view.kind === 'otp_required' ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto bg-white px-5 py-6">
          <div
            data-testid="notice-otp-degraded-card"
            className="mx-auto w-full max-w-[340px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5"
          >
            <p className="m-0 text-[10px] font-medium uppercase tracking-[0.16em] text-[#8a8278]">
              Verification Required
            </p>
            <h3 className="m-0 mt-1.5 font-serif text-[21px] font-normal leading-snug text-[#0b0b0b]">
              Verify your email to view this update
            </h3>
            <p className="m-0 mt-2 mb-4 text-[12.5px] leading-relaxed text-[#5c564e]">
              {view.reason === 'runtime_expired'
                ? 'Your quick reply window has ended. Verify your email below to unlock your full conversation right here.'
                : 'Quick reply access for this notification has ended. Verify your email below to open your order update and full history.'}
            </p>

            <NoticeOtpStepForm
              token={view.token}
              maskedEmail={view.maskedEmail}
              onVerified={() =>
                handleOtpVerifiedRecheck(view.token, view.anchorMessageId)
              }
            />

            <p className="m-0 mt-3.5 text-center text-[11px] text-[#8a8278]">
              Unlocks your conversation directly inside this drawer.
            </p>
          </div>
        </div>
      ) : view.kind === 'wrong_account' ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto bg-white px-5 py-6">
          <div
            data-testid="notice-wrong-account-card"
            className="mx-auto w-full max-w-[340px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5 text-center"
          >
            <p className="m-0 text-[10px] font-medium uppercase tracking-[0.16em] text-[#8a8278]">
              Account Mismatch
            </p>
            <h3 className="m-0 mt-1.5 font-serif text-[21px] font-normal leading-snug text-[#0b0b0b]">
              Signed in to a different account
            </h3>
            <p className="m-0 mt-2.5 text-[12.5px] leading-relaxed text-[#5c564e]">
              This order update belongs to{' '}
              <bdi className="font-medium text-[#0b0b0b]">{view.maskedEmail}</bdi>.
              Your current sign-in has been kept active.
            </p>

            {switchError ? (
              <p
                role="alert"
                className="m-0 mt-3 rounded-[10px] border border-[#e7d6d2] bg-[#fff8f6] px-3 py-2 text-[12px] text-[#8a2c1c]"
              >
                {switchError}
              </p>
            ) : null}

            <div className="mt-5 space-y-2">
              <button
                type="button"
                disabled={switchingAccount}
                data-testid="notice-switch-account-btn"
                onClick={() => void handleExplicitSwitchAccount()}
                className="w-full rounded-full bg-[#0b0b0b] px-4 py-2.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#1f1f1f] cursor-pointer disabled:opacity-50"
              >
                {switchingAccount ? 'Signing out…' : 'Sign out & switch account'}
              </button>
              <button
                type="button"
                onClick={requestClose}
                className="w-full rounded-full border border-[#dfd9cf] bg-white px-4 py-2.5 text-[12.5px] font-medium text-[#0b0b0b] transition-colors hover:border-[#0b0b0b] cursor-pointer"
              >
                Keep current account
              </button>
            </div>
          </div>
        </div>
      ) : view.kind === 'auth_error' ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto bg-white px-5 py-6">
          <div
            data-testid="notice-auth-error-card"
            className="mx-auto w-full max-w-[340px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5 text-center"
          >
            <p className="m-0 text-[10px] font-medium uppercase tracking-[0.16em] text-[#8a8278]">
              Sign In Required
            </p>
            <h3 className="m-0 mt-1.5 font-serif text-[21px] font-normal leading-snug text-[#0b0b0b]">
              Please confirm your account
            </h3>
            <p className="m-0 mt-2.5 text-[12.5px] leading-relaxed text-[#5c564e]">
              Your existing sign-in could not be verified automatically. Sign in to view your order update and messages.
            </p>
            <div className="mt-5 space-y-2">
              <a
                href="/account/login?next=%2Faccount%2Fmessages"
                className="block w-full rounded-full bg-[#0b0b0b] px-4 py-2.5 text-[12.5px] font-medium text-white no-underline transition-colors hover:bg-[#1f1f1f]"
              >
                Sign in to Account
              </a>
              <button
                type="button"
                onClick={() => setLookupRevision((n) => n + 1)}
                className="w-full rounded-full border border-[#dfd9cf] bg-white px-4 py-2.5 text-[12.5px] font-medium text-[#0b0b0b] transition-colors hover:border-[#0b0b0b] cursor-pointer"
              >
                Try again
              </button>
            </div>
          </div>
        </div>
      ) : view.kind === 'temporary_error' ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto bg-white px-5 py-6">
          <div className="mx-auto w-full max-w-[340px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5 text-center">
            <p className="m-0 text-[10px] font-medium uppercase tracking-[0.16em] text-[#8a8278]">
              Temporarily Unavailable
            </p>
            <h3 className="m-0 mt-1.5 font-serif text-[21px] font-normal leading-snug text-[#0b0b0b]">
              Unable to open order update
            </h3>
            <p className="m-0 mt-2.5 text-[12.5px] leading-relaxed text-[#5c564e]">
              {view.message}
            </p>
            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => setLookupRevision((n) => n + 1)}
                className="w-full rounded-full bg-[#0b0b0b] px-4 py-2.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#1f1f1f] cursor-pointer"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={requestClose}
                className="w-full rounded-full border border-[#dfd9cf] bg-white px-4 py-2.5 text-[12.5px] font-medium text-[#0b0b0b] transition-colors hover:border-[#0b0b0b] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto bg-white px-5 py-6">
          <div
            data-testid="notice-unavailable-card"
            className="mx-auto w-full max-w-[340px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] p-5 text-center"
          >
            <p className="m-0 text-[10px] font-medium uppercase tracking-[0.16em] text-[#8a8278]">
              Link Unavailable
            </p>
            <h3 className="m-0 mt-1.5 font-serif text-[21px] font-normal leading-snug text-[#0b0b0b]">
              This link is no longer available
            </h3>
            <p className="m-0 mt-2.5 text-[12.5px] leading-relaxed text-[#5c564e]">
              {view.reason === 'anchor_pending'
                ? 'Your order update is still being prepared. Please try again shortly or sign in to view your messages.'
                : 'This notification link has expired or is no longer active. Sign in to your account to view your orders and messages.'}
            </p>
            <div className="mt-5 space-y-2">
              {view.canRecheck ? (
                <button
                  type="button"
                  onClick={() => setLookupRevision((n) => n + 1)}
                  className="w-full rounded-full bg-[#0b0b0b] px-4 py-2.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#1f1f1f] cursor-pointer"
                >
                  Check again
                </button>
              ) : null}
              <a
                href="/account/login?next=%2Faccount%2Fmessages"
                className={`block w-full rounded-full px-4 py-2.5 text-[12.5px] font-medium no-underline transition-colors ${
                  view.canRecheck
                    ? 'border border-[#dfd9cf] bg-white text-[#0b0b0b] hover:border-[#0b0b0b]'
                    : 'bg-[#0b0b0b] text-white hover:bg-[#1f1f1f]'
                }`}
              >
                Sign in to Account
              </a>
              <button
                type="button"
                onClick={requestClose}
                className="w-full rounded-full border border-[#dfd9cf] bg-white px-4 py-2.5 text-[12.5px] font-medium text-[#0b0b0b] transition-colors hover:border-[#0b0b0b] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
