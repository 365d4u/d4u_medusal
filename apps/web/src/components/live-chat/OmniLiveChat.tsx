'use client'

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import { ChatEmojiPicker } from '@/components/live-chat/ChatEmojiPicker'
import { LiveChatMessageSkeleton } from '@/components/live-chat/LiveChatMessageSkeleton'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  AudioIcon,
  BagIcon,
  BellIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EditPencilIcon,
  EmojiIcon,
  ExpandIcon,
  ExternalLinkIcon,
  FileIcon,
  MessageBubbleIcon,
  MoreHorizontalIcon,
  PhotoIcon,
  PlusIcon,
  RefreshIcon,
  ReplyIcon,
  RetryIcon,
  SendArrowIcon,
  SpinnerIcon,
  StatusDeliveredIcon,
  StatusFailedIcon,
  StatusSendingIcon,
  StatusSentIcon,
  UnsendIcon,
  UserAvatarIcon,
  VideoIcon,
  VolumeIcon,
  VolumeMutedIcon,
} from '@/components/live-chat/ChatIcons'
import {
  ChannelGlyph,
  getChannelDisplayLabel,
} from '@/components/storefront/ContactChannelMenuPanel'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { useOmniChat } from '@/hooks/useOmniChat'
import {
  getResolvedChannelDefinition,
  type ContactChannelId,
} from '@/lib/contact-channels'
import {
  CHAT_VIDEO_BOX_HEIGHT,
  CHAT_VIDEO_BOX_WIDTH,
  DEFAULT_EDIT_RECALL_CONFIG,
  LIVE_CHAT_FILE_INPUT_ACCEPT,
  LiveChatTokenManager,
  QUICK_REACTION_EMOJIS,
  aggregateMessageReactions,
  buildReplyToPreview,
  canEditChatMessage,
  canReactToMessage,
  canRecallChatMessage,
  clearChatMediaUrlCache,
  clearChatPlaybackUrlCache,
  computeChatImageBox,
  extractCustomerMonogram,
  formatChannelFilterLabel,
  formatChannelHeaderTag,
  formatChatFileSize,
  formatDateDivider,
  formatMessageTime,
  formatReplyPreviewText,
  formatReplySenderLabel,
  getCachedChatMediaUrl,
  getCachedChatPlaybackUrl,
  getCustomerReactionEmoji,
  getDateKey,
  invalidateCachedChatPlaybackUrl,
  lookupCachedProductContext,
  readCustomerIdentityFromChatToken,
  sanitizeLiveChatUrl,
  sanitizeProductContext,
  shouldGroupChatMessages,
  type ChatReplyTo,
  type ClientChatMessage,
  type DesktopNotificationUiState,
  type LiveChatAttachment,
  type LiveChatChannel,
  type LiveChatChannelFilter,
  type LiveChatProductContext,
} from '@/lib/live-chat'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import { subscribeSessionChanges } from '@/lib/store-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'

export interface OmniLiveChatProps {
  variant: 'drawer' | 'page'
  tokenManager: LiveChatTokenManager
  enabled: boolean
  customerDisplayName?: string | null
  customerEmail?: string | null
  initialProductContext?: LiveChatProductContext | null
  onProductContextConsumed?: () => void
  onUnreadCountChange?: (count: number, version?: string | null) => void
  onSessionInvalid?: () => void
  onClose?: () => void
}

function QuickChannelsPopover({
  open,
  popoverRef,
  onClose,
  desktopNotificationsState,
  messageSoundEnabled,
  onToggleDesktopNotifications,
  onToggleMessageSound,
}: {
  open: boolean
  popoverRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  desktopNotificationsState: DesktopNotificationUiState
  messageSoundEnabled: boolean
  onToggleDesktopNotifications: () => void
  onToggleMessageSound: () => void
}) {
  const contactChannels = useContactChannels()
  const entries = useMemo(() => {
    const list: Array<{
      id: 'sms' | 'whatsapp' | 'phone' | 'email'
      def: NonNullable<ReturnType<typeof getResolvedChannelDefinition>>
    }> = []
    for (const rawId of contactChannels.surfaces.quick) {
      const channelId = rawId as ContactChannelId
      if (
        channelId === 'sms' ||
        channelId === 'whatsapp' ||
        channelId === 'phone' ||
        channelId === 'email'
      ) {
        const def = getResolvedChannelDefinition(contactChannels, channelId)
        if (def) list.push({ id: channelId, def })
      }
    }
    return list
  }, [contactChannels])

  if (!open) return null

  const desktopNotifLabel =
    desktopNotificationsState === 'on'
      ? 'On'
      : desktopNotificationsState === 'blocked'
        ? 'Blocked'
        : desktopNotificationsState === 'unsupported'
          ? 'Unavailable'
          : 'Off'
  const desktopNotifDisabled =
    desktopNotificationsState === 'blocked' ||
    desktopNotificationsState === 'unsupported'

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Other ways to reach us and notifications"
      data-testid="live-chat-external-channels"
      className="absolute right-3 top-full z-30 mt-1.5 w-[296px] max-w-[calc(100%-24px)] rounded-[14px] border border-[#dfd9cf] bg-white p-3 shadow-[0_14px_34px_rgba(11,11,11,0.12)]"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-[#8a8278]">
          Other ways to reach us
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide menu"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="grid grid-cols-1 gap-1.5">
        {entries.map(({ id, def }) => (
          <TrackedContactLink
            key={id}
            href={def.href}
            placement="live_chat_switch_channel"
            channel={id}
            pageType="account"
            target={def.external ? '_blank' : undefined}
            rel={def.external ? 'noopener noreferrer' : undefined}
            onClick={onClose}
            className="flex items-center gap-2.5 rounded-[10px] border border-[#ebe6de] bg-[#fcfbf9] px-2.5 py-2 text-left no-underline transition-colors hover:border-[#dfd9cf] hover:bg-[#f4f2ee]"
          >
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] text-white">
              <ChannelGlyph id={id} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-[#0b0b0b]">
                {getChannelDisplayLabel(def)}
              </span>
              <span className="block truncate text-[10.5px] text-[#7c756b]">
                {def.displayValue}
              </span>
            </span>
            <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-[#9a9389]" />
          </TrackedContactLink>
        ))}
      </div>

      {/* Optional Notification Preferences (strictly user-initiated, zero auto permission prompt) */}
      <div className="mt-3 border-t border-[#ebe6de] pt-2.5">
        <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.12em] text-[#8a8278]">
          Notifications
        </span>
        <div className="space-y-1.5">
          <button
            type="button"
            disabled={desktopNotifDisabled}
            aria-pressed={desktopNotificationsState === 'on'}
            data-testid="live-chat-toggle-desktop-notif"
            data-state={desktopNotificationsState}
            onClick={onToggleDesktopNotifications}
            className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-[#ebe6de] bg-[#fcfbf9] px-2.5 py-2 text-left transition-colors hover:border-[#dfd9cf] hover:bg-[#f4f2ee] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <BellIcon className="h-[15px] w-[15px] shrink-0 text-[#4e4942]" />
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium text-[#0b0b0b]">
                  Desktop notifications
                </span>
                {desktopNotificationsState === 'blocked' ? (
                  <span className="block truncate text-[10px] text-[#8a8278]">
                    Allow in browser settings
                  </span>
                ) : null}
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium leading-tight ${
                desktopNotificationsState === 'on'
                  ? 'bg-[#0b0b0b] text-white'
                  : 'border border-[#dfd9cf] bg-white text-[#5c564e]'
              }`}
            >
              {desktopNotifLabel}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={messageSoundEnabled}
            data-testid="live-chat-toggle-sound"
            data-state={messageSoundEnabled ? 'on' : 'muted'}
            onClick={onToggleMessageSound}
            className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-[#ebe6de] bg-[#fcfbf9] px-2.5 py-2 text-left transition-colors hover:border-[#dfd9cf] hover:bg-[#f4f2ee] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b]"
          >
            <span className="flex min-w-0 items-center gap-2">
              {messageSoundEnabled ? (
                <VolumeIcon className="h-[15px] w-[15px] shrink-0 text-[#4e4942]" />
              ) : (
                <VolumeMutedIcon className="h-[15px] w-[15px] shrink-0 text-[#8a8278]" />
              )}
              <span className="truncate text-[12px] font-medium text-[#0b0b0b]">
                Message sound
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium leading-tight ${
                messageSoundEnabled
                  ? 'bg-[#0b0b0b] text-white'
                  : 'border border-[#dfd9cf] bg-white text-[#5c564e]'
              }`}
            >
              {messageSoundEnabled ? 'On' : 'Muted'}
            </span>
          </button>
        </div>
      </div>
    </div>
  )
}

type AttachmentWithOptionalDimensions = LiveChatAttachment & {
  width?: number | null
  height?: number | null
}

function PrivateChatVideoItem({
  attachment,
  localPreviewUrl,
  resolveVideoPlaybackUrl,
}: {
  attachment: LiveChatAttachment
  localPreviewUrl?: string
  resolveVideoPlaybackUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ url: string; mimeType: string }>
}) {
  const initialVideoUrl = useMemo(() => {
    if (attachment.mediaState === 'pending' || attachment.mediaState === 'unavailable') {
      return null
    }
    if (localPreviewUrl) {
      return sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true })
    }
    const cached = getCachedChatPlaybackUrl(attachment.uploadId)
    if (cached) {
      return sanitizeLiveChatUrl(cached.url, { allowLoopbackHttp: true })
    }
    return null
  }, [attachment.mediaState, attachment.uploadId, localPreviewUrl])

  const [videoUrl, setVideoUrl] = useState<string | null>(initialVideoUrl)
  const [loading, setLoading] = useState(false)
  const [fetchFailed, setFetchFailed] = useState(false)
  const [decodeFailed, setDecodeFailed] = useState(false)
  const [nearView, setNearView] = useState(Boolean(initialVideoUrl))
  const refreshedOnErrorRef = useRef(false)
  const prevMediaStateRef = useRef(attachment.mediaState)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const fixedBoxStyle = {
    width: `${CHAT_VIDEO_BOX_WIDTH}px`,
    height: `${CHAT_VIDEO_BOX_HEIGHT}px`,
    maxWidth: '100%',
  } as const

  const sizeLabel = formatChatFileSize(attachment.sizeBytes)

  useEffect(() => {
    if (initialVideoUrl && initialVideoUrl !== videoUrl && !decodeFailed) {
      setVideoUrl(initialVideoUrl)
      setFetchFailed(false)
      setNearView(true)
    }
  }, [decodeFailed, initialVideoUrl, videoUrl])

  useEffect(() => {
    const node = containerRef.current
    if (
      !node ||
      nearView ||
      attachment.mediaState === 'pending' ||
      attachment.mediaState === 'unavailable'
    ) {
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      setNearView(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearView(true)
          observer.disconnect()
        }
      },
      { root: node.closest('[role="log"]'), rootMargin: '160px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [attachment.mediaState, nearView])

  const loadVideoUrl = useCallback(
    async (forceRefresh = false) => {
      if (
        attachment.mediaState === 'pending' ||
        attachment.mediaState === 'unavailable'
      ) {
        return
      }
      setLoading(true)
      setFetchFailed(false)
      if (!forceRefresh) {
        setDecodeFailed(false)
      }
      try {
        const res = await resolveVideoPlaybackUrl(attachment.uploadId, {
          forceRefresh,
        })
        const safe = sanitizeLiveChatUrl(res.url, { allowLoopbackHttp: true })
        if (safe) {
          setVideoUrl(safe)
        } else {
          setFetchFailed(true)
        }
      } catch {
        setFetchFailed(true)
      } finally {
        setLoading(false)
      }
    },
    [attachment.mediaState, attachment.uploadId, resolveVideoPlaybackUrl]
  )

  // When a transcoded video transitions `pending -> ready` (same `uploadId`, even if mime/size unchanged):
  // force-clear cached URL + reset decode/fetch error/retry flags + immediately fetch fresh `/url`.
  useEffect(() => {
    const prevState = prevMediaStateRef.current
    prevMediaStateRef.current = attachment.mediaState
    const becamePlayable =
      prevState === 'pending' &&
      attachment.mediaState !== 'pending' &&
      attachment.mediaState !== 'unavailable'
    if (!becamePlayable) return

    invalidateCachedChatPlaybackUrl(attachment.uploadId)
    refreshedOnErrorRef.current = false
    setDecodeFailed(false)
    setFetchFailed(false)
    setVideoUrl(null)
    setNearView(true)
    void loadVideoUrl(true)
  }, [attachment.mediaState, attachment.uploadId, loadVideoUrl])

  useEffect(() => {
    if (
      nearView &&
      !videoUrl &&
      !loading &&
      !fetchFailed &&
      attachment.mediaState !== 'pending' &&
      attachment.mediaState !== 'unavailable'
    ) {
      void loadVideoUrl(false)
    }
  }, [attachment.mediaState, fetchFailed, loadVideoUrl, loading, nearView, videoUrl])

  const handleVideoError = useCallback(() => {
    if (!refreshedOnErrorRef.current) {
      refreshedOnErrorRef.current = true
      invalidateCachedChatPlaybackUrl(attachment.uploadId)
      void loadVideoUrl(true)
      return
    }
    setDecodeFailed(true)
  }, [attachment.uploadId, loadVideoUrl])

  if (attachment.mediaState === 'pending') {
    return (
      <div
        data-testid="live-chat-video-pending"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-2 overflow-hidden rounded-[10px] border border-[#e5dfd6] bg-[#f4f2ee] px-3 text-center text-xs font-medium text-[#6f685e]"
      >
        <SpinnerIcon className="h-4 w-4 animate-spin text-[#9c7b43] motion-reduce:animate-none" />
        <span>Preparing video…</span>
      </div>
    )
  }

  if (attachment.mediaState === 'unavailable') {
    return (
      <div
        data-testid="live-chat-video-unavailable"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-1.5 overflow-hidden rounded-[10px] border border-[#e5dfd6] bg-[#f4f2ee] px-3 text-center text-xs font-medium text-[#7c756b]"
      >
        <VideoIcon className="h-4 w-4 shrink-0" />
        <span>Video unavailable</span>
      </div>
    )
  }

  if (decodeFailed && videoUrl) {
    return (
      <div
        data-testid="live-chat-video-fallback"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-2 overflow-hidden rounded-[10px] border border-[#dfd9cf] bg-[#faf9f6] px-3.5 text-center text-[#0b0b0b]"
      >
        <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#dfd9cf] bg-white text-[#4e4942]">
          <VideoIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0 max-w-full">
          <p className="m-0 truncate text-[12px] font-medium text-[#0b0b0b]">
            {sizeLabel ? `Video · ${sizeLabel}` : 'Video'}
          </p>
          <p className="m-0 mt-0.5 text-[10.5px] text-[#7c756b]">
            Open to play on this device
          </p>
        </div>
        <a
          href={videoUrl}
          target="_blank"
          rel="noopener noreferrer"
          download
          data-testid="live-chat-video-download-link"
          className="inline-flex items-center gap-1.5 rounded-full bg-[#0b0b0b] px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#1f1f1f]"
        >
          <span>Open video</span>
          <ExternalLinkIcon className="h-3 w-3" />
        </a>
      </div>
    )
  }

  if (fetchFailed) {
    return (
      <div
        data-testid="live-chat-video-frame"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-1.5 overflow-hidden rounded-[10px] border border-[#e5dfd6] bg-[#f4f2ee] px-3 text-center text-[#5c564e]"
      >
        <button
          type="button"
          onClick={() => {
            refreshedOnErrorRef.current = false
            void loadVideoUrl(true)
          }}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#dfd9cf] bg-white px-3 py-1 text-xs font-medium text-[#0b0b0b] transition-colors hover:bg-[#faf9f6] cursor-pointer"
        >
          <RetryIcon className="h-3.5 w-3.5" />
          Retry video
        </button>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      data-testid="live-chat-video-frame"
      style={fixedBoxStyle}
      className="relative overflow-hidden rounded-[10px] border border-[#2a2826] bg-[#141312]"
    >
      {videoUrl ? (
        <video
          src={videoUrl}
          controls
          playsInline
          preload="metadata"
          data-testid="live-chat-media-video"
          onError={handleVideoError}
          className="block h-full w-full bg-[#141312] object-contain"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[#cfc9bf]">
          <SpinnerIcon className="h-4 w-4 animate-spin text-[#c5ab7a] motion-reduce:animate-none" />
          <span className="text-[11px] text-[#b4ada2]">Loading video…</span>
        </div>
      )}
    </div>
  )
}

function PrivateChatMediaItem({
  attachment,
  localPreviewUrl,
  resolveMediaUrl,
  resolveVideoPlaybackUrl,
}: {
  attachment: LiveChatAttachment
  localPreviewUrl?: string
  resolveMediaUrl: (uploadId: string) => Promise<string>
  resolveVideoPlaybackUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ url: string; mimeType: string }>
}) {
  const initialSrc = useMemo(() => {
    if (localPreviewUrl) {
      return sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true })
    }
    if (attachment.type === 'image' && attachment.mediaState !== 'unavailable') {
      const cached = getCachedChatMediaUrl(attachment.uploadId)
      if (cached) {
        return sanitizeLiveChatUrl(cached, { allowBlob: true })
      }
    }
    return null
  }, [attachment.mediaState, attachment.type, attachment.uploadId, localPreviewUrl])

  const [src, setSrc] = useState<string | null>(initialSrc)
  const [imageLoaded, setImageLoaded] = useState<boolean>(Boolean(initialSrc))
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [nearView, setNearView] = useState(Boolean(initialSrc))
  const [expanded, setExpanded] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dialogRef = useRef<HTMLDialogElement | null>(null)

  const dims = attachment as AttachmentWithOptionalDimensions
  const box = useMemo(
    () => computeChatImageBox(dims.width, dims.height),
    [dims.width, dims.height]
  )

  useEffect(() => {
    if (initialSrc && initialSrc !== src) {
      setSrc(initialSrc)
      setImageLoaded(true)
      setFailed(false)
      setNearView(true)
    }
  }, [initialSrc, src])

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setImageLoaded(true)
    }
  }, [src])

  useEffect(() => {
    const node = buttonRef.current
    if (!node || nearView || attachment.type !== 'image') return
    if (typeof IntersectionObserver === 'undefined') {
      setNearView(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearView(true)
          observer.disconnect()
        }
      },
      { root: node.closest('[role="log"]'), rootMargin: '160px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [nearView, attachment.type])

  const loadPhoto = useCallback(async () => {
    if (attachment.mediaState === 'unavailable' || attachment.type !== 'image') return
    setLoading(true)
    setFailed(false)
    try {
      const objectUrl = await resolveMediaUrl(attachment.uploadId)
      const safe = sanitizeLiveChatUrl(objectUrl, { allowBlob: true })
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
  }, [attachment.mediaState, attachment.type, attachment.uploadId, resolveMediaUrl])

  useEffect(() => {
    if (nearView && !src && !loading && !failed && attachment.type === 'image') {
      void loadPhoto()
    }
  }, [nearView, src, loading, failed, attachment.type, loadPhoto])

  if (attachment.type === 'video') {
    return (
      <PrivateChatVideoItem
        attachment={attachment}
        localPreviewUrl={localPreviewUrl}
        resolveVideoPlaybackUrl={resolveVideoPlaybackUrl}
      />
    )
  }

  if (attachment.type !== 'image') {
    const Icon = attachment.type === 'audio' ? AudioIcon : FileIcon
    const label = attachment.type === 'audio' ? 'Audio message' : 'File attachment'
    return (
      <div className="flex items-center gap-2 text-xs font-medium opacity-85">
        <Icon className="h-4 w-4 shrink-0" />
        <span>{label}</span>
      </div>
    )
  }

  const fixedBoxStyle = {
    width: `${box.width}px`,
    height: `${box.height}px`,
    maxWidth: '100%',
  } as const

  if (attachment.mediaState === 'unavailable') {
    return (
      <div
        data-testid="live-chat-media-frame"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-1.5 overflow-hidden rounded-[10px] bg-[#f4f2ee] px-3 text-center text-xs font-medium text-[#7c756b]"
      >
        <PhotoIcon className="h-4 w-4 shrink-0" />
        <span>Photo unavailable</span>
      </div>
    )
  }

  if (failed) {
    return (
      <div
        data-testid="live-chat-media-frame"
        style={fixedBoxStyle}
        className="flex flex-col items-center justify-center gap-1.5 overflow-hidden rounded-[10px] bg-[#f4f2ee] px-3 text-center text-[#5c564e]"
      >
        <button
          type="button"
          onClick={() => void loadPhoto()}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#dfd9cf] bg-white px-3 py-1 text-xs font-medium text-[#0b0b0b] transition-colors hover:bg-[#faf9f6] cursor-pointer"
        >
          <RetryIcon className="h-3.5 w-3.5" />
          Retry photo
        </button>
      </div>
    )
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label="View photo"
        data-testid="live-chat-media-photo-btn"
        style={fixedBoxStyle}
        onClick={() => {
          if (!src) return
          setExpanded(true)
          dialogRef.current?.showModal()
        }}
        className="relative block overflow-hidden rounded-[10px] bg-[#f4f2ee] cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b89b67]"
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            src={src}
            alt="Chat photo"
            width={box.width}
            height={box.height}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            data-testid="live-chat-media-photo"
            onLoad={() => setImageLoaded(true)}
            onError={() => setFailed(true)}
            className={`block h-full w-full object-cover transition-opacity duration-200 ${
              imageLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-full w-full items-center justify-center bg-[#f4f2ee] text-[#8a8278]"
          >
            <PhotoIcon className="h-5 w-5 opacity-55" />
          </span>
        )}
      </button>

      <dialog
        ref={dialogRef}
        aria-label="Full-size photo"
        data-testid="live-chat-media-lightbox"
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
            alt="Full-size photo"
            referrerPolicy="no-referrer"
            className="block max-h-[88dvh] max-w-[92vw] cursor-zoom-out rounded-lg object-contain"
          />
        ) : null}
      </dialog>
    </>
  )
}

function ProductContextMessageCard({
  context,
  localProductCard,
  mine,
}: {
  context: ClientChatMessage['context']
  localProductCard?: LiveChatProductContext
  mine: boolean
}) {
  const cached = useMemo(
    () =>
      localProductCard ??
      (context?.productId ? lookupCachedProductContext(context.productId) : null),
    [context?.productId, localProductCard]
  )

  if (!cached && !context?.productId && !context?.orderId) return null

  const safeHref = sanitizeLiveChatUrl(cached?.href)
  const safeImage = sanitizeLiveChatUrl(cached?.imageUrl)

  if (cached) {
    const inner = (
      <div
        className={`flex items-center gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors ${
          mine
            ? 'border-white/15 bg-white/10 text-white hover:bg-white/15'
            : 'border-[#ebe6de] bg-white text-[#0b0b0b] hover:bg-[#fcfbf9]'
        }`}
      >
        {safeImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={safeImage}
            alt={cached.title || 'Product'}
            width={42}
            height={42}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-[42px] w-[42px] shrink-0 rounded-[8px] object-cover bg-[#f4f2ee]"
          />
        ) : (
          <span
            className={`inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[8px] ${
              mine ? 'bg-white/15 text-white' : 'bg-[#f4f2ee] text-[#0b0b0b]'
            }`}
          >
            <BagIcon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[12.5px] font-medium leading-snug">
            {cached.title || 'Selected piece'}
          </p>
          {cached.priceLabel ? (
            <p
              className={`m-0 mt-0.5 truncate text-[11px] ${
                mine ? 'text-white/75' : 'text-[#7c756b]'
              }`}
            >
              {cached.priceLabel}
            </p>
          ) : null}
        </div>
        {safeHref ? (
          <ExternalLinkIcon
            className={`h-3.5 w-3.5 shrink-0 ${mine ? 'text-white/70' : 'text-[#7c756b]'}`}
          />
        ) : null}
      </div>
    )

    if (safeHref) {
      return (
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          className="block no-underline"
        >
          {inner}
        </a>
      )
    }
    return inner
  }

  return (
    <div
      className={`inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[11.5px] font-medium ${
        mine
          ? 'border-white/20 bg-white/10 text-white/90'
          : 'border-[#ebe6de] bg-white text-[#4e4942]'
      }`}
    >
      <BagIcon className="h-3.5 w-3.5 shrink-0" />
      <span>
        {context?.orderId ? `Order ${context.orderId}` : 'Product inquiry'}
      </span>
    </div>
  )
}

function QuotedReplyBlock({
  replyTo,
  referencedMessage,
  mine,
  onJumpToMessage,
}: {
  replyTo: ChatReplyTo
  referencedMessage?: Pick<ClientChatMessage, 'attachments'> | null
  mine: boolean
  onJumpToMessage: (messageId: string) => void
}) {
  const senderLabel = formatReplySenderLabel(replyTo)
  const channelTag = formatChannelHeaderTag(replyTo.channel)
  const preview = formatReplyPreviewText(replyTo, referencedMessage)
  const canJump = !replyTo.deleted

  const containerClasses = mine
    ? `w-full rounded-[8px] border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        replyTo.deleted
          ? 'border-l-[#6e6a63] bg-[#181818] text-white/65'
          : 'border-l-[#c5ab7a] bg-[#1b1b1b] text-white hover:bg-[#242424] cursor-pointer'
      }`
    : `w-full rounded-[8px] border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        replyTo.deleted
          ? 'border-l-[#c2bbb0] bg-[#f3f0ea] text-[#8a8278]'
          : 'border-l-[#b89b67] bg-[#f3efe8] text-[#0b0b0b] hover:bg-[#ede7dd] cursor-pointer'
      }`

  const content = (
    <>
      <div className="flex items-center gap-1.5 text-[10.5px] leading-tight">
        <span
          className={`font-medium truncate ${
            mine ? 'text-white/90' : 'text-[#2c2824]'
          }`}
        >
          {senderLabel}
        </span>
        {channelTag ? (
          <span
            data-testid="live-chat-reply-channel-badge"
            className={`shrink-0 text-[9px] font-medium uppercase tracking-[0.09em] ${
              mine ? 'text-white/55' : 'text-[#8a8278]'
            }`}
          >
            {channelTag}
          </span>
        ) : null}
      </div>
      <p
        dir="auto"
        className={`m-0 mt-0.5 line-clamp-2 text-[12px] leading-[1.35] [overflow-wrap:anywhere] ${
          preview.isDeleted
            ? mine
              ? 'italic text-white/55'
              : 'italic text-[#8a8278]'
            : mine
              ? 'text-white/75'
              : 'text-[#5c564e]'
        }`}
      >
        {preview.text}
      </p>
    </>
  )

  if (!canJump) {
    return (
      <div
        data-testid="live-chat-quoted-reply"
        data-reply-deleted="true"
        className={containerClasses}
      >
        {content}
      </div>
    )
  }

  return (
    <button
      type="button"
      data-testid="live-chat-quoted-reply"
      data-reply-target-id={replyTo.id}
      onClick={() => onJumpToMessage(replyTo.id)}
      aria-label={`Jump to quoted message from ${senderLabel}`}
      className={`block ${containerClasses} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b89b67]`}
    >
      {content}
    </button>
  )
}

const ChatMessageRow = memo(function ChatMessageRow({
  message,
  referencedReplyMessage,
  isGroupStart,
  customerMonogram,
  isHighlighted,
  isActionBarOpen,
  isReactionPickerExpanded,
  isMoreMenuOpen,
  isConfirmingRecall,
  isRecalling,
  canEdit,
  canRecall,
  reactionPlacement,
  onToggleActionBar,
  onOpenExtendedReactionPicker,
  onToggleMoreMenu,
  onCloseActionBar,
  onToggleReaction,
  onReply,
  onStartEdit,
  onRequestRecallConfirm,
  onCancelRecallConfirm,
  onConfirmRecall,
  onJumpToMessage,
  onRetry,
  resolveMediaUrl,
  resolveVideoPlaybackUrl,
}: {
  message: ClientChatMessage
  referencedReplyMessage?: ClientChatMessage | null
  isGroupStart: boolean
  customerMonogram: string | null
  isHighlighted: boolean
  isActionBarOpen: boolean
  isReactionPickerExpanded: boolean
  isMoreMenuOpen: boolean
  isConfirmingRecall: boolean
  isRecalling: boolean
  canEdit: boolean
  canRecall: boolean
  reactionPlacement: 'top' | 'bottom'
  onToggleActionBar: (messageId: string, anchorEl: HTMLElement | null) => void
  onOpenExtendedReactionPicker: (messageId: string, anchorEl: HTMLElement | null) => void
  onToggleMoreMenu: (messageId: string, anchorEl: HTMLElement | null) => void
  onCloseActionBar: () => void
  onToggleReaction: (messageId: string, emoji: string) => void
  onReply: (message: ClientChatMessage) => void
  onStartEdit: (message: ClientChatMessage) => void
  onRequestRecallConfirm: (messageId: string, anchorEl: HTMLElement | null) => void
  onCancelRecallConfirm: () => void
  onConfirmRecall: (messageId: string) => void
  onJumpToMessage: (messageId: string) => void
  onRetry: (clientMessageId: string) => void
  resolveMediaUrl: (uploadId: string) => Promise<string>
  resolveVideoPlaybackUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ url: string; mimeType: string }>
}) {
  const mine = message.senderRole === 'customer'
  const isDeleted = Boolean(message.isDeleted)
  const channelTag = formatChannelHeaderTag(message.channel)
  const isFailed =
    !isDeleted && (message.localStatus === 'failed' || message.deliveryStatus === 'failed')
  const isSending =
    !isDeleted &&
    !isFailed &&
    (message.localStatus === 'sending' ||
      (mine && message.deliveryStatus === 'queued'))
  const canReply = !message.localStatus && !isDeleted
  const canReact = !isDeleted && canReactToMessage(message)
  const hasMutationActions = !isDeleted && (canEdit || canRecall)
  const customerReaction = useMemo(
    () => getCustomerReactionEmoji(message),
    [message]
  )
  const reactionPills = useMemo(
    () => (isDeleted ? [] : aggregateMessageReactions(message.reactions)),
    [isDeleted, message.reactions]
  )
  const previewMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const preview of message.localPreviews ?? []) {
      map.set(preview.uploadId, preview.objectUrl)
    }
    return map
  }, [message.localPreviews])

  const formattedTime = formatMessageTime(message.occurredAt)
  const editedTimeLabel = message.editedAt ? formatMessageTime(message.editedAt) : ''
  const deliveryState: 'failed' | 'sending' | 'delivered' | 'sent' | null =
    !mine || isDeleted
      ? null
      : isFailed
        ? 'failed'
        : isSending
          ? 'sending'
          : message.channel === 'live_chat'
            ? message.deliveryStatus === 'delivered'
              ? 'delivered'
              : message.deliveryStatus === 'sent'
                ? 'sent'
                : null
            : null

  const deliveryStatusIndicator = (() => {
    if (!mine || !deliveryState) return null
    if (deliveryState === 'failed') {
      const errorText = message.localError || 'Could not send'
      if (message.clientMessageId) {
        const retryLabel = `${errorText}. Retry`
        return (
          <button
            type="button"
            data-testid="live-chat-retry-btn"
            data-delivery-status="failed"
            title={retryLabel}
            aria-label={retryLabel}
            onClick={() => onRetry(message.clientMessageId!)}
            className="mb-[2px] inline-flex shrink-0 items-center gap-1 rounded-full border border-[#efc8c4] bg-[#fff5f4] px-2 py-[3px] text-[11px] font-medium leading-none text-[#b42318] transition-colors hover:border-[#d99b95] hover:bg-[#feeceb] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b42318] cursor-pointer"
          >
            <StatusFailedIcon className="h-[14px] w-[14px] shrink-0" />
            <span>Retry</span>
          </button>
        )
      }
      const failedLabel = formattedTime ? `${errorText} · ${formattedTime}` : errorText
      return (
        <span
          data-testid="live-chat-delivery-status"
          data-status="failed"
          title={failedLabel}
          aria-label={failedLabel}
          className="mb-[3px] inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center text-[#b42318]"
        >
          <StatusFailedIcon className="h-[14px] w-[14px]" />
        </span>
      )
    }
    if (deliveryState === 'sending') {
      return (
        <span
          data-testid="live-chat-delivery-status"
          data-status="sending"
          role="status"
          title="Sending…"
          aria-label="Sending…"
          className="mb-[3px] inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center text-[#9a9389]"
        >
          <StatusSendingIcon className="h-[14px] w-[14px] animate-spin motion-reduce:animate-none" />
        </span>
      )
    }
    if (deliveryState === 'delivered') {
      const label = formattedTime ? `Delivered · ${formattedTime}` : 'Delivered'
      return (
        <span
          data-testid="live-chat-delivery-status"
          data-status="delivered"
          title={label}
          aria-label={label}
          className="mb-[3px] inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center text-[#9c7b43]"
        >
          <StatusDeliveredIcon className="h-[14px] w-[14px]" />
        </span>
      )
    }
    const label = formattedTime ? `Sent · ${formattedTime}` : 'Sent'
    return (
      <span
        data-testid="live-chat-delivery-status"
        data-status="sent"
        title={label}
        aria-label={label}
        className="mb-[3px] inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center text-[#9a9389]"
      >
        <StatusSentIcon className="h-[14px] w-[14px]" />
      </span>
    )
  })()

  const handleSelectReaction = useCallback(
    (emoji: string) => {
      onToggleReaction(message.id, emoji)
      onCloseActionBar()
    },
    [message.id, onCloseActionBar, onToggleReaction]
  )

  const handleBubbleTap = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!canReply && !canReact && !hasMutationActions) return
      const target = event.target as Element | null
      if (target?.closest('a, button, dialog, input, textarea')) return
      if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
        const selection = window.getSelection()
        if (selection && selection.toString().length > 0) return
      }
      onToggleActionBar(message.id, event.currentTarget)
    },
    [canReact, canReply, hasMutationActions, message.id, onToggleActionBar]
  )

  const showFloatingCapsule =
    !isDeleted && (canReply || canReact || hasMutationActions || isConfirmingRecall)
  const flipFloatingBelow =
    reactionPlacement === 'bottom' &&
    (isActionBarOpen || isMoreMenuOpen || isConfirmingRecall)
  const capsuleVisibleClass =
    isConfirmingRecall || isActionBarOpen || isReactionPickerExpanded || isMoreMenuOpen
      ? 'opacity-100 pointer-events-auto'
      : 'opacity-0 pointer-events-none md:group-hover:opacity-100 md:group-hover:pointer-events-auto md:group-focus-within:opacity-100 md:group-focus-within:pointer-events-auto'

  const resolvedCustomerMonogram = useMemo(() => {
    if (!mine) return null
    return (
      customerMonogram ??
      extractCustomerMonogram({ displayName: message.senderDisplayName })
    )
  }, [customerMonogram, message.senderDisplayName, mine])

  const avatarSlot = isGroupStart ? (
    mine ? (
      <span
        data-testid="live-chat-customer-avatar"
        aria-hidden="true"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#ddd5c8] bg-[#faf9f7] text-[10.5px] font-medium leading-none tracking-[0.04em] text-[#0b0b0b] select-none"
      >
        {resolvedCustomerMonogram ? (
          <span>{resolvedCustomerMonogram}</span>
        ) : (
          <UserAvatarIcon className="h-[14px] w-[14px] text-[#5c564e]" />
        )}
      </span>
    ) : (
      <span
        data-testid="live-chat-support-avatar"
        aria-hidden="true"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] select-none"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={SITE_BRAND_ASSETS.logoLight}
          alt=""
          aria-hidden="true"
          draggable={false}
          width={BRAND_LOGO_INTRINSIC_SIZE.width}
          height={BRAND_LOGO_INTRINSIC_SIZE.height}
          className="block h-[13px] w-[15px] object-contain select-none pointer-events-none"
        />
      </span>
    )
  ) : (
    <span
      data-testid="live-chat-avatar-spacer"
      aria-hidden="true"
      className="w-7 shrink-0"
    />
  )

  return (
    <div
      data-testid="live-chat-message"
      data-message-id={message.id}
      data-side={mine ? 'customer' : 'support'}
      data-channel={message.channel}
      data-group-start={isGroupStart ? 'true' : 'false'}
      data-highlighted={isHighlighted ? 'true' : undefined}
      className={`group flex flex-col rounded-[16px] transition-colors duration-300 ${
        mine ? 'items-end' : 'items-start'
      } ${
        isHighlighted
          ? 'bg-[#faf6ee] ring-1 ring-[#b89b67]/60 p-1.5 -m-1.5'
          : ''
      }`}
    >
      {/* Compact Group Header Metadata (aligned cleanly with bubble edge, first message in group only) */}
      {isGroupStart ? (
        <div
          data-testid="live-chat-message-meta"
          className={`mb-1 flex max-w-full items-center gap-1.5 text-[11px] leading-none text-[#8f877d] ${
            mine ? 'pr-9' : 'pl-9'
          }`}
        >
          <span className={mine ? 'font-medium text-[#5c564e]' : 'font-medium text-[#2c2824]'}>
            {mine ? 'You' : '365D4U Support'}
          </span>
          {channelTag ? (
            <>
              <span aria-hidden="true" className="text-[#ccc5ba]">·</span>
              <span
                data-testid="live-chat-channel-badge"
                className="text-[9.5px] font-medium uppercase tracking-[0.1em] text-[#8f877d]"
              >
                {channelTag}
              </span>
            </>
          ) : null}
          <span aria-hidden="true" className="text-[#ccc5ba]">·</span>
          <time dateTime={message.occurredAt} className="shrink-0 tabular-nums text-[#8f877d]">
            {formattedTime}
          </time>
        </div>
      ) : null}

      {/* Architectural Row: [Avatar/Spacer (top-aligned)] + [Status Micro-Icon (bottom-aligned) + Bubble + Floating Capsule] */}
      <div
        className={`flex w-full max-w-full items-start gap-2 ${
          mine ? 'justify-end' : 'justify-start'
        }`}
      >
        {!mine ? avatarSlot : null}

        <div
          className={`relative flex min-w-0 flex-1 items-end gap-1.5 ${
            mine ? 'justify-end' : 'justify-start'
          }`}
        >
          {showFloatingCapsule ? (
            <div
              data-reaction-popover-root="true"
              className={`absolute z-30 flex max-w-[calc(100vw-32px)] flex-col transition-opacity duration-150 ${
                mine ? 'right-0 items-end' : 'left-0 items-start'
              } ${flipFloatingBelow ? 'top-full pt-1.5' : 'bottom-full pb-1.5'} ${capsuleVisibleClass}`}
            >
              {isConfirmingRecall ? (
                <div
                  role="alertdialog"
                  aria-label="Confirm unsend message"
                  data-testid="live-chat-unsend-confirm"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#e6e0d6] bg-white px-2.5 py-1 text-[11.5px] shadow-[0_8px_22px_rgba(11,11,11,0.11)]"
                >
                  <span className="font-medium text-[#4e4942]">Unsend?</span>
                  <button
                    type="button"
                    data-testid="live-chat-unsend-cancel-btn"
                    disabled={isRecalling}
                    onClick={onCancelRecallConfirm}
                    className="rounded-full border border-[#dfd9cf] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#4e4942] transition-colors hover:bg-[#f4f2ee] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="live-chat-unsend-confirm-btn"
                    disabled={isRecalling}
                    onClick={() => onConfirmRecall(message.id)}
                    className="rounded-full bg-[#b42318] px-2.5 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-[#991b1b] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b42318] cursor-pointer"
                  >
                    {isRecalling ? 'Unsending…' : 'Unsend'}
                  </button>
                </div>
              ) : (
                <>
                  {canReact && isReactionPickerExpanded && !flipFloatingBelow ? (
                    <div className="mb-1.5">
                      <ChatEmojiPicker
                        mode="reaction"
                        selectedEmoji={customerReaction}
                        onSelect={handleSelectReaction}
                      />
                    </div>
                  ) : null}

                  {hasMutationActions && isMoreMenuOpen && !flipFloatingBelow ? (
                    <div
                      role="menu"
                      aria-label="Message options"
                      data-testid="live-chat-msg-more-menu"
                      className="mb-1.5 min-w-[132px] rounded-[12px] border border-[#e6e0d6] bg-white p-1 shadow-[0_10px_28px_rgba(11,11,11,0.12)]"
                    >
                      {canEdit ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="live-chat-msg-edit-btn"
                          onClick={() => {
                            onCloseActionBar()
                            onStartEdit(message)
                          }}
                          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium text-[#0b0b0b] transition-colors hover:bg-[#f4f2ee] cursor-pointer"
                        >
                          <EditPencilIcon className="h-3.5 w-3.5 shrink-0 text-[#5c564e]" />
                          <span>Edit</span>
                        </button>
                      ) : null}
                      {canRecall ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="live-chat-msg-unsend-btn"
                          onClick={(e) => {
                            onRequestRecallConfirm(message.id, e.currentTarget)
                          }}
                          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium text-[#b42318] transition-colors hover:bg-[#fff5f4] cursor-pointer"
                        >
                          <UnsendIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>Unsend</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  <div
                    role="toolbar"
                    aria-label="Message actions"
                    data-testid="live-chat-message-actions"
                    className="inline-flex items-center gap-0.5 rounded-full border border-[#dfd9cf] bg-white px-1.5 py-0.5 shadow-[0_8px_22px_rgba(11,11,11,0.09)]"
                  >
                    {canReact ? (
                      <>
                        {QUICK_REACTION_EMOJIS.map((emoji) => {
                          const selected = customerReaction === emoji
                          return (
                            <button
                              key={emoji}
                              type="button"
                              aria-pressed={selected}
                              aria-label={
                                selected
                                  ? `Remove ${emoji} reaction`
                                  : `React with ${emoji}`
                              }
                              data-testid={`live-chat-quick-reaction-${emoji}`}
                              data-selected={selected ? 'true' : 'false'}
                              onClick={() => handleSelectReaction(emoji)}
                              className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[14px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${
                                selected
                                  ? 'bg-[#faf6ee] ring-1 ring-[#0b0b0b]'
                                  : 'hover:bg-[#f4f2ee]'
                              }`}
                            >
                              <span aria-hidden="true">{emoji}</span>
                            </button>
                          )
                        })}
                        <button
                          type="button"
                          aria-label="More reactions"
                          aria-expanded={isReactionPickerExpanded}
                          aria-haspopup="dialog"
                          data-testid="live-chat-react-btn"
                          onClick={(e) => onOpenExtendedReactionPicker(message.id, e.currentTarget)}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${
                            isReactionPickerExpanded
                              ? 'bg-[#0b0b0b] text-white'
                              : 'text-[#7c756b] hover:bg-[#f4f2ee] hover:text-[#0b0b0b]'
                          }`}
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                        </button>
                        {canReply ? (
                          <span className="mx-0.5 h-3.5 w-px bg-[#ebe6de]" aria-hidden="true" />
                        ) : null}
                      </>
                    ) : null}

                    {canReply ? (
                      <button
                        type="button"
                        aria-label="Reply to message"
                        data-testid="live-chat-reply-btn"
                        onClick={() => {
                          onCloseActionBar()
                          onReply(message)
                        }}
                        className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[#4e4942] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer"
                      >
                        <ReplyIcon className="h-3.5 w-3.5" />
                        <span>Reply</span>
                      </button>
                    ) : null}

                    {hasMutationActions ? (
                      <>
                        {canReact || canReply ? (
                          <span className="mx-0.5 h-3.5 w-px bg-[#ebe6de]" aria-hidden="true" />
                        ) : null}
                        <button
                          type="button"
                          aria-label="More message actions"
                          aria-expanded={isMoreMenuOpen}
                          aria-haspopup="menu"
                          data-testid="live-chat-msg-more-btn"
                          onClick={(e) => onToggleMoreMenu(message.id, e.currentTarget)}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${
                            isMoreMenuOpen
                              ? 'bg-[#0b0b0b] text-white'
                              : 'text-[#7c756b] hover:bg-[#f4f2ee] hover:text-[#0b0b0b]'
                          }`}
                        >
                          <MoreHorizontalIcon className="h-3.5 w-3.5" />
                        </button>
                      </>
                    ) : null}
                  </div>

                  {hasMutationActions && isMoreMenuOpen && flipFloatingBelow ? (
                    <div
                      role="menu"
                      aria-label="Message options"
                      data-testid="live-chat-msg-more-menu"
                      className="mt-1.5 min-w-[132px] rounded-[12px] border border-[#e6e0d6] bg-white p-1 shadow-[0_10px_28px_rgba(11,11,11,0.12)]"
                    >
                      {canEdit ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="live-chat-msg-edit-btn"
                          onClick={() => {
                            onCloseActionBar()
                            onStartEdit(message)
                          }}
                          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium text-[#0b0b0b] transition-colors hover:bg-[#f4f2ee] cursor-pointer"
                        >
                          <EditPencilIcon className="h-3.5 w-3.5 shrink-0 text-[#5c564e]" />
                          <span>Edit</span>
                        </button>
                      ) : null}
                      {canRecall ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="live-chat-msg-unsend-btn"
                          onClick={(e) => {
                            onRequestRecallConfirm(message.id, e.currentTarget)
                          }}
                          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium text-[#b42318] transition-colors hover:bg-[#fff5f4] cursor-pointer"
                        >
                          <UnsendIcon className="h-3.5 w-3.5 shrink-0" />
                          <span>Unsend</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {canReact && isReactionPickerExpanded && flipFloatingBelow ? (
                    <div className="mt-1.5">
                      <ChatEmojiPicker
                        mode="reaction"
                        selectedEmoji={customerReaction}
                        onSelect={handleSelectReaction}
                      />
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {mine ? deliveryStatusIndicator : null}

          {/* Recalled Tombstone Capsule OR Architectural Message Bubble */}
          {isDeleted ? (
            <div
              data-testid="live-chat-recalled-message"
              data-recalled-by={mine ? 'customer' : 'support'}
              className="max-w-[85%] rounded-[14px] border border-[#ebe6de] bg-[#faf9f6] px-3.5 py-2 text-[12.5px] italic leading-[1.45] text-[#8a8278] select-none"
            >
              {mine ? 'You unsent a message' : '365D4U Support unsent a message'}
            </div>
          ) : (
            <div
              onClick={handleBubbleTap}
              className={`min-w-0 px-3.5 py-2.5 text-[13.5px] leading-[1.52] space-y-2 ${
                mine
                  ? `${
                      deliveryState === 'failed'
                        ? 'max-w-[calc(100%-74px)]'
                        : 'max-w-[calc(100%-24px)]'
                    } rounded-[14px] rounded-br-[4px] bg-[#0b0b0b] text-white`
                  : 'max-w-[88%] rounded-[14px] rounded-bl-[4px] border border-[#ebe6de] bg-[#faf9f6] text-[#0b0b0b]'
              } ${isSending ? 'opacity-80' : ''}`}
            >
              {message.replyTo ? (
                <QuotedReplyBlock
                  replyTo={message.replyTo}
                  referencedMessage={referencedReplyMessage}
                  mine={mine}
                  onJumpToMessage={onJumpToMessage}
                />
              ) : null}

              {message.context || message.localProductCard ? (
                <ProductContextMessageCard
                  context={message.context}
                  localProductCard={message.localProductCard}
                  mine={mine}
                />
              ) : null}

              {message.cards?.map((card, idx) => (
                <div
                  key={`${message.id}-card-${idx}`}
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

              {message.attachments.length > 0 ? (
                <div className="space-y-2">
                  {message.attachments.map((att) => (
                    <PrivateChatMediaItem
                      key={`${message.id}-${att.uploadId}`}
                      attachment={att}
                      localPreviewUrl={previewMap.get(att.uploadId)}
                      resolveMediaUrl={resolveMediaUrl}
                      resolveVideoPlaybackUrl={resolveVideoPlaybackUrl}
                    />
                  ))}
                </div>
              ) : null}

              {message.text ? (
                <p dir="auto" className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {message.text}
                </p>
              ) : null}
            </div>
          )}
        </div>

        {mine ? avatarSlot : null}
      </div>

      {/* Overlapping Reaction Pills Along Bubble Bottom Edge (aligned with bubble column) */}
      {reactionPills.length > 0 ? (
        <div
          data-testid="live-chat-reaction-pills"
          className={`relative z-10 -mt-1.5 mb-1 flex max-w-[85%] flex-wrap items-center gap-1 ${
            mine ? 'justify-end pr-10' : 'justify-start pl-10'
          }`}
        >
          {reactionPills.map((pill) => {
            const pillClasses = pill.reactedByCustomer
              ? 'border-[#0b0b0b] bg-white text-[#0b0b0b]'
              : 'border-[#dfd9cf] bg-white text-[#4e4942]'
            const label =
              pill.count > 1 ? `${pill.emoji} ${pill.count}` : pill.emoji
            if (canReact) {
              return (
                <button
                  key={pill.emoji}
                  type="button"
                  data-testid="live-chat-reaction-pill"
                  data-emoji={pill.emoji}
                  data-mine={pill.reactedByCustomer ? 'true' : 'false'}
                  aria-pressed={pill.reactedByCustomer}
                  aria-label={
                    pill.reactedByCustomer
                      ? `Remove ${pill.emoji} reaction`
                      : `React with ${pill.emoji}`
                  }
                  onClick={() => onToggleReaction(message.id, pill.emoji)}
                  className={`inline-flex h-[22px] items-center gap-1 rounded-full border px-1.5 text-[12px] leading-none shadow-[0_2px_6px_rgba(11,11,11,0.06)] transition-colors hover:border-[#0b0b0b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] cursor-pointer ${pillClasses}`}
                >
                  <span aria-hidden="true">{pill.emoji}</span>
                  {pill.count > 1 ? (
                    <span className="text-[10.5px] font-medium tabular-nums">
                      {pill.count}
                    </span>
                  ) : null}
                </button>
              )
            }
            return (
              <span
                key={pill.emoji}
                data-testid="live-chat-reaction-pill"
                data-emoji={pill.emoji}
                data-mine={pill.reactedByCustomer ? 'true' : 'false'}
                data-readonly="true"
                aria-label={`Reaction ${label}`}
                className={`inline-flex h-[22px] items-center gap-1 rounded-full border px-1.5 text-[12px] leading-none shadow-[0_2px_6px_rgba(11,11,11,0.06)] select-none ${pillClasses}`}
              >
                <span aria-hidden="true">{pill.emoji}</span>
                {pill.count > 1 ? (
                  <span className="text-[10.5px] font-medium tabular-nums">
                    {pill.count}
                  </span>
                ) : null}
              </span>
            )
          })}
        </div>
      ) : null}

      {/* Restrained Edited Label (outside bubble so Option B icon & 28px avatars never shift) */}
      {message.isEdited && !isDeleted ? (
        <span
          data-testid="live-chat-edited-badge"
          title={editedTimeLabel ? `Edited · ${editedTimeLabel}` : 'Edited'}
          className={`mt-0.5 text-[10px] leading-none text-[#9a9389] ${
            mine ? 'pr-9' : 'pl-9'
          }`}
        >
          Edited
        </span>
      ) : null}
    </div>
  )
})

export function OmniLiveChat({
  variant,
  tokenManager,
  enabled,
  customerDisplayName,
  customerEmail,
  initialProductContext,
  onProductContextConsumed,
  onUnreadCountChange,
  onSessionInvalid,
  onClose,
}: OmniLiveChatProps) {
  const router = useRouter()
  const pathname = typeof usePathname === 'function' ? usePathname() : ''
  const isLegacyChatHistoryRoute = pathname === '/account/chat-history'
  const liveChatCtx = useOptionalLiveChat()

  const [draft, setDraft] = useState('')
  const [attachedProduct, setAttachedProduct] =
    useState<LiveChatProductContext | null>(() =>
      sanitizeProductContext(initialProductContext)
    )
  const [replyingTo, setReplyingTo] = useState<ChatReplyTo | null>(null)
  const [editingMessage, setEditingMessage] = useState<ClientChatMessage | null>(null)
  const [confirmRecallMessageId, setConfirmRecallMessageId] = useState<string | null>(null)
  const [moreMenuMessageId, setMoreMenuMessageId] = useState<string | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [isMutating, setIsMutating] = useState(false)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null)
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false)
  const [activeActionMessageId, setActiveActionMessageId] = useState<string | null>(null)
  const [reactionPickerExpanded, setReactionPickerExpanded] = useState(false)
  const [reactionPlacement, setReactionPlacement] = useState<'top' | 'bottom'>('top')
  const [showExternalChannels, setShowExternalChannels] = useState(false)
  const [channelMenuOpen, setChannelMenuOpen] = useState(false)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const [unseenBelowCount, setUnseenBelowCount] = useState(0)

  const handleMessageDeletedCleanup = useCallback((deletedId: string) => {
    setReplyingTo((curr) => (curr?.id === deletedId ? null : curr))
    setEditingMessage((curr) => {
      if (curr?.id === deletedId) {
        setDraft('')
        return null
      }
      return curr
    })
    setConfirmRecallMessageId((curr) => (curr === deletedId ? null : curr))
    setMoreMenuMessageId((curr) => (curr === deletedId ? null : curr))
    setActiveActionMessageId((curr) => {
      if (curr === deletedId) {
        setReactionPickerExpanded(false)
        return null
      }
      return curr
    })
  }, [])

  const chat = useOmniChat({
    enabled,
    tokenManager,
    onUnreadCountChange,
    onSessionInvalid,
    onIncomingSupportMessage: liveChatCtx?.notifyIncomingSupportMessage,
    onKnownMessagesLoaded: liveChatCtx?.seedKnownMessageIds,
    onMessageDeleted: handleMessageDeletedCleanup,
  })
  const editRecallConfig = chat.editRecall ?? DEFAULT_EDIT_RECALL_CONFIG

  const activeToken = tokenManager?.current?.token
  const customerMonogram = useMemo(() => {
    const tokenIdentity = readCustomerIdentityFromChatToken(activeToken)
    return extractCustomerMonogram({
      displayName: customerDisplayName || tokenIdentity.displayName,
      email: customerEmail || tokenIdentity.email,
    })
  }, [activeToken, customerDisplayName, customerEmail])

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const composerEmojiPopoverRef = useRef<HTMLDivElement | null>(null)
  const composerEmojiTriggerRef = useRef<HTMLButtonElement | null>(null)
  const channelMenuPopoverRef = useRef<HTMLDivElement | null>(null)
  const channelMenuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const externalChannelsPopoverRef = useRef<HTMLDivElement | null>(null)
  const externalChannelsTriggerRef = useRef<HTMLButtonElement | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const readDwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visibleMessageIdsRef = useRef<Set<string>>(new Set())
  const messagesListRef = useRef<ClientChatMessage[]>(chat.messages)
  messagesListRef.current = chat.messages
  const prevScrollHeightRef = useRef<number | null>(null)
  const prevMessageCountRef = useRef(0)
  const isAtBottomRef = useRef(true)
  isAtBottomRef.current = isAtBottom

  // Periodically refresh edit/recall time-window state so options hide cleanly 5s before expiry.
  useEffect(() => {
    if (!enabled || !editRecallConfig.enabled) return
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 10_000)
    return () => clearInterval(timer)
  }, [editRecallConfig.enabled, enabled])

  useEffect(() => {
    const safe = sanitizeProductContext(initialProductContext)
    if (safe) {
      setAttachedProduct(safe)
    }
  }, [initialProductContext])

  // Clear reply/edit targets and open overlays when chat is disabled or session changes.
  useEffect(() => {
    if (!enabled) {
      setReplyingTo(null)
      setEditingMessage(null)
      setConfirmRecallMessageId(null)
      setMoreMenuMessageId(null)
      setMutationError(null)
      setComposerEmojiOpen(false)
      setActiveActionMessageId(null)
      setReactionPickerExpanded(false)
      setChannelMenuOpen(false)
      setShowExternalChannels(false)
    }
  }, [enabled])

  useEffect(() => {
    return subscribeSessionChanges(() => {
      clearChatMediaUrlCache()
      clearChatPlaybackUrlCache()
      setReplyingTo(null)
      setEditingMessage(null)
      setConfirmRecallMessageId(null)
      setMoreMenuMessageId(null)
      setMutationError(null)
      setComposerEmojiOpen(false)
      setActiveActionMessageId(null)
      setReactionPickerExpanded(false)
      setChannelMenuOpen(false)
      setShowExternalChannels(false)
    })
  }, [])

  // Close open overlays on Escape (before desktop drawer's Escape listener).
  useEffect(() => {
    const hasOpenOverlay =
      showExternalChannels ||
      channelMenuOpen ||
      composerEmojiOpen ||
      moreMenuMessageId !== null ||
      confirmRecallMessageId !== null ||
      activeActionMessageId !== null ||
      editingMessage !== null ||
      replyingTo !== null
    if (!hasOpenOverlay || typeof window === 'undefined') return
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (showExternalChannels) {
        setShowExternalChannels(false)
      } else if (channelMenuOpen) {
        setChannelMenuOpen(false)
      } else if (composerEmojiOpen) {
        setComposerEmojiOpen(false)
      } else if (moreMenuMessageId !== null) {
        setMoreMenuMessageId(null)
      } else if (confirmRecallMessageId !== null) {
        setConfirmRecallMessageId(null)
      } else if (activeActionMessageId !== null) {
        setActiveActionMessageId(null)
        setReactionPickerExpanded(false)
      } else if (editingMessage) {
        setEditingMessage(null)
        setDraft('')
        setMutationError(null)
      } else if (replyingTo) {
        setReplyingTo(null)
      }
    }
    window.addEventListener('keydown', handleEscape, true)
    return () => window.removeEventListener('keydown', handleEscape, true)
  }, [
    activeActionMessageId,
    channelMenuOpen,
    composerEmojiOpen,
    confirmRecallMessageId,
    editingMessage,
    moreMenuMessageId,
    replyingTo,
    showExternalChannels,
  ])

  // Close popovers when clicking outside.
  useEffect(() => {
    if (
      (!showExternalChannels &&
        !channelMenuOpen &&
        !composerEmojiOpen &&
        moreMenuMessageId === null &&
        confirmRecallMessageId === null &&
        activeActionMessageId === null) ||
      typeof document === 'undefined'
    ) {
      return
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (showExternalChannels) {
        const inMenu = externalChannelsPopoverRef.current?.contains(target) ?? false
        const inTrigger = externalChannelsTriggerRef.current?.contains(target) ?? false
        if (!inMenu && !inTrigger) {
          setShowExternalChannels(false)
        }
      }
      if (channelMenuOpen) {
        const inMenu = channelMenuPopoverRef.current?.contains(target) ?? false
        const inTrigger = channelMenuTriggerRef.current?.contains(target) ?? false
        if (!inMenu && !inTrigger) {
          setChannelMenuOpen(false)
        }
      }
      if (composerEmojiOpen) {
        const inPopover = composerEmojiPopoverRef.current?.contains(target) ?? false
        const inTrigger = composerEmojiTriggerRef.current?.contains(target) ?? false
        if (!inPopover && !inTrigger) {
          setComposerEmojiOpen(false)
        }
      }
      if (
        activeActionMessageId !== null ||
        moreMenuMessageId !== null ||
        confirmRecallMessageId !== null
      ) {
        const el = target instanceof Element ? target : target.parentElement
        if (!el?.closest('[data-reaction-popover-root="true"]')) {
          setActiveActionMessageId(null)
          setReactionPickerExpanded(false)
          setMoreMenuMessageId(null)
          setConfirmRecallMessageId(null)
        }
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [
    activeActionMessageId,
    channelMenuOpen,
    composerEmojiOpen,
    confirmRecallMessageId,
    moreMenuMessageId,
    showExternalChannels,
  ])

  const computePlacementForAnchor = useCallback(
    (anchorEl: HTMLElement | null, requiredTopPx = 230) => {
      const scroller = scrollerRef.current
      if (scroller && anchorEl) {
        const scrollerRect = scroller.getBoundingClientRect()
        const anchorRect = anchorEl.getBoundingClientRect()
        const spaceAbove = anchorRect.top - scrollerRect.top
        const spaceBelow = scrollerRect.bottom - anchorRect.bottom
        return spaceAbove >= requiredTopPx || spaceAbove >= spaceBelow ? 'top' : 'bottom'
      }
      return 'top'
    },
    []
  )

  const handleToggleActionBar = useCallback(
    (messageId: string, anchorEl: HTMLElement | null) => {
      setNowMs(Date.now())
      setComposerEmojiOpen(false)
      setChannelMenuOpen(false)
      setMoreMenuMessageId(null)
      setConfirmRecallMessageId((curr) => (curr === messageId ? curr : null))
      setActiveActionMessageId((current) => {
        if (current === messageId) {
          setReactionPickerExpanded(false)
          return null
        }
        setReactionPickerExpanded(false)
        setReactionPlacement(computePlacementForAnchor(anchorEl, 72))
        return messageId
      })
    },
    [computePlacementForAnchor]
  )

  const handleOpenExtendedReactionPicker = useCallback(
    (messageId: string, anchorEl: HTMLElement | null) => {
      setComposerEmojiOpen(false)
      setChannelMenuOpen(false)
      setMoreMenuMessageId(null)
      setConfirmRecallMessageId(null)
      setReactionPlacement(computePlacementForAnchor(anchorEl, 230))
      if (activeActionMessageId === messageId && reactionPickerExpanded) {
        setReactionPickerExpanded(false)
        setActiveActionMessageId(null)
      } else {
        setActiveActionMessageId(messageId)
        setReactionPickerExpanded(true)
      }
    },
    [activeActionMessageId, computePlacementForAnchor, reactionPickerExpanded]
  )

  const handleToggleMoreMenu = useCallback(
    (messageId: string, anchorEl: HTMLElement | null) => {
      setNowMs(Date.now())
      setComposerEmojiOpen(false)
      setChannelMenuOpen(false)
      setReactionPickerExpanded(false)
      setConfirmRecallMessageId(null)
      setReactionPlacement(computePlacementForAnchor(anchorEl, 112))
      setMoreMenuMessageId((current) => {
        if (current === messageId) {
          return null
        }
        setActiveActionMessageId(messageId)
        return messageId
      })
    },
    [computePlacementForAnchor]
  )

  const handleCloseActionBar = useCallback(() => {
    setActiveActionMessageId(null)
    setReactionPickerExpanded(false)
    setMoreMenuMessageId(null)
  }, [])

  const handleStartEdit = useCallback((target: ClientChatMessage) => {
    setNowMs(Date.now())
    setReplyingTo(null)
    setConfirmRecallMessageId(null)
    setMutationError(null)
    setEditingMessage(target)
    setDraft(target.text ?? '')
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const input = textareaRef.current
        if (!input) return
        input.focus({ preventScroll: true })
        try {
          const end = input.value.length
          input.setSelectionRange(end, end)
        } catch {
          // Ignore selection errors.
        }
      })
    }
  }, [])

  const handleCancelEdit = useCallback(() => {
    setEditingMessage(null)
    setDraft('')
    setMutationError(null)
  }, [])

  const handleRequestRecallConfirm = useCallback(
    (messageId: string, anchorEl: HTMLElement | null) => {
      setNowMs(Date.now())
      setMutationError(null)
      setActiveActionMessageId(null)
      setReactionPickerExpanded(false)
      setMoreMenuMessageId(null)
      setReactionPlacement(computePlacementForAnchor(anchorEl, 64))
      setConfirmRecallMessageId(messageId)
    },
    [computePlacementForAnchor]
  )

  const handleCancelRecallConfirm = useCallback(() => {
    setConfirmRecallMessageId(null)
  }, [])

  const handleConfirmRecall = useCallback(
    async (messageId: string) => {
      if (isMutating) return
      setIsMutating(true)
      setMutationError(null)
      try {
        const res = await chat.recallMessage(messageId)
        if (!res.ok && res.error) {
          setMutationError(res.error)
        }
      } finally {
        setIsMutating(false)
        setConfirmRecallMessageId(null)
      }
    },
    [chat, isMutating]
  )

  const handleToggleMessageReaction = useCallback(
    (messageId: string, emoji: string) => {
      void chat.toggleReaction(messageId, emoji)
    },
    [chat]
  )

  const handleInsertComposerEmoji = useCallback((emoji: string) => {
    const el = textareaRef.current
    if (!el) {
      setDraft((prev) => `${prev}${emoji}`)
      return
    }
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    setDraft((prev) => {
      const safeStart = Math.min(start, prev.length)
      const safeEnd = Math.min(end, prev.length)
      return `${prev.slice(0, safeStart)}${emoji}${prev.slice(safeEnd)}`
    })
    const nextPos = start + emoji.length
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const input = textareaRef.current
        if (!input) return
        input.focus({ preventScroll: true })
        try {
          input.setSelectionRange(nextPos, nextPos)
        } catch {
          // Ignore selection errors in unsupported environments.
        }
      })
    }
  }, [])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current)
      }
    }
  }, [])

  const handleSelectReply = useCallback((target: ClientChatMessage) => {
    const preview = buildReplyToPreview(target)
    if (!preview) return
    setEditingMessage(null)
    setMutationError(null)
    setReplyingTo(preview)
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  const handleJumpToMessage = useCallback((targetId: string) => {
    const box = scrollerRef.current
    if (!box) return
    const safeSelectorId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(targetId)
        : targetId.replace(/[^A-Za-z0-9_-]/g, '\\$&')
    const targetEl = box.querySelector<HTMLElement>(
      `[data-message-id="${safeSelectorId}"]`
    )
    if (!targetEl) return
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedMessageId(targetId)
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null
      setHighlightedMessageId((current) => (current === targetId ? null : current))
    }, 1200)
  }, [])

  // Auto-resize composer textarea smoothly up to 5 rows while anchored cleanly to bottom icons.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(120, Math.max(32, el.scrollHeight))}px`
  }, [draft])

  const scrollToBottom = useCallback((smooth = false) => {
    const box = scrollerRef.current
    if (!box) return
    box.scrollTo({
      top: box.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    })
    setIsAtBottom(true)
    setUnseenBelowCount(0)
  }, [])

  // Preserve scroll position when older history is prepended; otherwise follow bottom when user is near bottom.
  useLayoutEffect(() => {
    const box = scrollerRef.current
    if (!box) return

    if (prevScrollHeightRef.current !== null) {
      const delta = box.scrollHeight - prevScrollHeightRef.current
      if (delta > 0) {
        box.scrollTop += delta
      }
      prevScrollHeightRef.current = null
      prevMessageCountRef.current = chat.messages.length
      return
    }

    const prevCount = prevMessageCountRef.current
    const nextCount = chat.messages.length
    prevMessageCountRef.current = nextCount

    if (prevCount === 0 && nextCount > 0) {
      box.scrollTop = box.scrollHeight
      setIsAtBottom(true)
      setUnseenBelowCount(0)
      return
    }

    if (nextCount > prevCount) {
      const newest = chat.messages[nextCount - 1]
      if (isAtBottomRef.current || newest?.senderRole === 'customer') {
        box.scrollTop = box.scrollHeight
        setIsAtBottom(true)
        setUnseenBelowCount(0)
      } else {
        setUnseenBelowCount((c) => c + (nextCount - prevCount))
      }
    }
  }, [chat.messages])

  // Item 839 True-Read Visibility Gate:
  // Only submit POST /v1/chat/read after rendered messages are genuinely intersecting the
  // foreground viewport for ~300ms (never in background, drawer closed, legacy /account/chat-history,
  // during customer self-send, or while smooth scrolling has not settled).
  const cancelPendingReadDwell = useCallback(() => {
    if (readDwellTimerRef.current !== null) {
      clearTimeout(readDwellTimerRef.current)
      readDwellTimerRef.current = null
    }
  }, [])

  const scheduleVisibleReadFlush = useCallback(() => {
    cancelPendingReadDwell()
    if (!enabled || isLegacyChatHistoryRoute) return
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return
    }
    if (visibleMessageIdsRef.current.size === 0) return

    readDwellTimerRef.current = setTimeout(() => {
      readDwellTimerRef.current = null
      if (!enabled || isLegacyChatHistoryRoute) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return
      }
      const visibleIds = visibleMessageIdsRef.current
      if (visibleIds.size === 0) return
      const visibleMessages = messagesListRef.current.filter((m) =>
        visibleIds.has(m.id)
      )
      if (visibleMessages.length > 0) {
        void chat.markVisibleRead(visibleMessages)
      }
    }, 300)
  }, [cancelPendingReadDwell, chat, enabled, isLegacyChatHistoryRoute])

  useEffect(() => {
    const box = scrollerRef.current
    if (!enabled || isLegacyChatHistoryRoute || !box) {
      cancelPendingReadDwell()
      visibleMessageIdsRef.current.clear()
      return
    }

    const visibleIds = visibleMessageIdsRef.current
    visibleIds.clear()

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const msgId = entry.target.getAttribute('data-message-id')
            if (!msgId) continue
            if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
              visibleIds.add(msgId)
            } else {
              visibleIds.delete(msgId)
            }
          }
          if (visibleIds.size > 0) {
            scheduleVisibleReadFlush()
          } else {
            cancelPendingReadDwell()
          }
        },
        { root: box, threshold: [0, 0.5] }
      )

      const nodes = box.querySelectorAll<HTMLElement>('[data-message-id]')
      nodes.forEach((node) => observer.observe(node))

      const handleVisibility = () => {
        if (document.visibilityState === 'visible') {
          scheduleVisibleReadFlush()
        } else {
          cancelPendingReadDwell()
        }
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibility)
      }

      return () => {
        observer.disconnect()
        cancelPendingReadDwell()
        visibleIds.clear()
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibility)
        }
      }
    }

    return () => {
      cancelPendingReadDwell()
      visibleIds.clear()
    }
  }, [
    cancelPendingReadDwell,
    chat.messages,
    enabled,
    isLegacyChatHistoryRoute,
    scheduleVisibleReadFlush,
  ])

  const handleLoadOlder = useCallback(async () => {
    const box = scrollerRef.current
    if (box) {
      prevScrollHeightRef.current = box.scrollHeight
    }
    const added = await chat.loadOlder()
    if (added === 0) {
      prevScrollHeightRef.current = null
    }
  }, [chat])

  const handleScroll = useCallback(() => {
    const box = scrollerRef.current
    if (!box) return
    const distanceFromBottom = box.scrollHeight - box.clientHeight - box.scrollTop
    const nearBottom = distanceFromBottom <= 96
    setIsAtBottom(nearBottom)
    if (nearBottom) {
      setUnseenBelowCount(0)
    }
    if (box.scrollTop <= 120 && chat.hasMore && !chat.loadingOlder && !chat.loading) {
      void handleLoadOlder()
    }
  }, [chat, handleLoadOlder])

  const messageById = useMemo(() => {
    const map = new Map<string, ClientChatMessage>()
    for (const msg of chat.messages) {
      map.set(msg.id, msg)
    }
    return map
  }, [chat.messages])

  const hasPendingVideo = chat.pendingUploads.some(
    (u) => u.mediaType === 'video' && u.status !== 'error'
  )

  const isUploading = chat.pendingUploads.some(
    (u) => u.status === 'preparing' || u.status === 'uploading' || u.status === 'completing'
  )

  const handleSend = useCallback(async () => {
    if (editingMessage) {
      if (isMutating) return
      const trimmed = draft.trim()
      if (!trimmed) return
      if (trimmed.length > editRecallConfig.maxEditChars) {
        setMutationError(
          `Messages can be up to ${editRecallConfig.maxEditChars} characters.`
        )
        return
      }
      // Exit silently if text is unchanged.
      if (trimmed === (editingMessage.text ?? '').trim()) {
        setEditingMessage(null)
        setDraft('')
        setMutationError(null)
        return
      }
      setIsMutating(true)
      setMutationError(null)
      try {
        const res = await chat.editMessage(editingMessage.id, trimmed)
        if (res.ok) {
          setEditingMessage(null)
          setDraft('')
          setComposerEmojiOpen(false)
        } else if (res.error) {
          setMutationError(res.error)
        }
      } finally {
        setIsMutating(false)
      }
      return
    }

    if (isUploading) return

    const hasReadyUploads = chat.pendingUploads.some((u) => u.status === 'ready')
    if (!draft.trim() && !hasReadyUploads && !attachedProduct) return

    const textToSend = draft
    const productToSend = attachedProduct
    const replyToSend = replyingTo
    setDraft('')
    setAttachedProduct(null)
    setReplyingTo(null)
    setComposerEmojiOpen(false)
    onProductContextConsumed?.()

    await chat.sendMessage({
      text: textToSend,
      productContext: productToSend,
      replyTo: replyToSend,
      replyToMessageId: replyToSend?.id,
    })
  }, [
    attachedProduct,
    chat,
    draft,
    editRecallConfig.maxEditChars,
    editingMessage,
    isMutating,
    isUploading,
    onProductContextConsumed,
    replyingTo,
  ])

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && editingMessage) {
      event.preventDefault()
      event.stopPropagation()
      handleCancelEdit()
      return
    }
    if (event.key === 'Escape' && replyingTo) {
      event.preventDefault()
      event.stopPropagation()
      setReplyingTo(null)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      const isTouch =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 767px)').matches
      if (!isTouch) {
        event.preventDefault()
        void handleSend()
      }
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      void chat.addUploadFiles(event.target.files)
    }
    event.target.value = ''
  }

  const filterOptions = useMemo<LiveChatChannelFilter[]>(() => {
    const ordered: LiveChatChannel[] = [
      'live_chat',
      'whatsapp',
      'instagram',
      'imessage',
      'email',
      'facebook',
      'apple_messages',
    ]
    const allowed = new Set(chat.availableChannels)
    return ['all', ...ordered.filter((c) => allowed.has(c))]
  }, [chat.availableChannels])

  const activeFilterLabel =
    chat.channel === 'all' ? 'All Channels' : formatChannelFilterLabel(chat.channel)

  const isEditOverLimit =
    Boolean(editingMessage) && draft.trim().length > editRecallConfig.maxEditChars
  const canSend = editingMessage
    ? draft.trim().length > 0 && !isEditOverLimit && !isMutating
    : (draft.trim().length > 0 ||
        chat.pendingUploads.some((u) => u.status === 'ready') ||
        Boolean(attachedProduct)) &&
      !isUploading

  const isDrawer = variant === 'drawer'

  return (
    <div
      data-testid={isDrawer ? 'omni-live-chat-drawer' : 'omni-live-chat-page'}
      data-clarity-mask="true"
      className={
        isDrawer
          ? 'flex h-full w-full flex-col overflow-hidden bg-white text-[#0b0b0b]'
          : 'flex h-[max(340px,calc(100dvh-var(--d4u-header-height,57px)-82px-env(safe-area-inset-bottom,0px)))] md:h-[min(74dvh,720px)] w-full flex-col overflow-hidden bg-white text-[#0b0b0b] md:rounded-[18px] md:border md:border-[#dfd9cf]'
      }
    >
      {/* Haute Atelier Header (relative anchor for floating QuickChannelsPopover) */}
      <div
        className={`relative shrink-0 border-b border-[#ebe6de] bg-white px-4 pb-3 ${
          isDrawer ? 'pt-[max(0.75rem,env(safe-area-inset-top,0px))]' : 'pt-3'
        }`}
      >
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
                  aria-label={
                    chat.connectionState === 'live' ? 'Online' : 'Reconnecting'
                  }
                  className={`inline-block h-[6px] w-[6px] shrink-0 rounded-full ${
                    chat.connectionState === 'live'
                      ? 'bg-[#15803d]'
                      : 'bg-[#b89b67]'
                  }`}
                />
                <p className="m-0 truncate text-[11px] leading-tight tracking-[0.01em] text-[#7c756b]">
                  {chat.connectionState === 'reconnecting'
                    ? 'Reconnecting…'
                    : 'Private Client Messaging'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              ref={externalChannelsTriggerRef}
              type="button"
              onClick={() => {
                setChannelMenuOpen(false)
                setComposerEmojiOpen(false)
                setActiveActionMessageId(null)
                setReactionPickerExpanded(false)
                setShowExternalChannels((v) => !v)
              }}
              aria-label="Other contact channels"
              aria-expanded={showExternalChannels}
              aria-haspopup="dialog"
              data-testid="live-chat-external-toggle"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors cursor-pointer ${
                showExternalChannels
                  ? 'bg-[#0b0b0b] text-white'
                  : 'text-[#5c564e] hover:bg-[#f4f2ee] hover:text-[#0b0b0b]'
              }`}
            >
              <MoreHorizontalIcon className="h-[17px] w-[17px]" />
            </button>

            {isDrawer ? (
              <button
                type="button"
                aria-label="Open full-screen messages"
                data-testid="live-chat-open-fullscreen"
                onClick={() => {
                  onClose?.()
                  navigateRespectingPrivacyBoundary('/account/messages', (href) => {
                    router.push(href)
                  })
                }}
                className="hidden md:inline-flex h-8 w-8 items-center justify-center rounded-full text-[#5c564e] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
              >
                <ExpandIcon className="h-[15px] w-[15px]" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Refresh messages"
                disabled={chat.loading}
                onClick={() => void chat.refresh()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#5c564e] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] disabled:opacity-45 cursor-pointer"
              >
                <RefreshIcon
                  className={`h-[15px] w-[15px] ${chat.loading ? 'animate-spin' : ''}`}
                />
              </button>
            )}

            {isDrawer && onClose ? (
              <button
                type="button"
                aria-label="Close live chat"
                data-testid="live-chat-drawer-close"
                onClick={onClose}
                className="inline-flex h-9 w-9 md:h-8 md:w-8 items-center justify-center rounded-full text-[#5c564e] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
              >
                <CloseIcon className="h-[16px] w-[16px]" />
              </button>
            ) : null}
          </div>
        </div>
        {/* Floating External Quick Contact Channels + Notification Toggles Popover */}
        <QuickChannelsPopover
          open={showExternalChannels}
          popoverRef={externalChannelsPopoverRef}
          onClose={() => setShowExternalChannels(false)}
          desktopNotificationsState={liveChatCtx?.desktopNotificationsState ?? 'off'}
          messageSoundEnabled={liveChatCtx?.messageSoundEnabled ?? true}
          onToggleDesktopNotifications={() => {
            void liveChatCtx?.toggleDesktopNotifications()
          }}
          onToggleMessageSound={() => {
            liveChatCtx?.toggleMessageSound()
          }}
        />
      </div>

      {/* Minimalist Slim Channel Filter Sub-Bar */}
      <div className="relative shrink-0 border-b border-[#ebe6de] bg-[#fcfbf9] px-4 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] tracking-[0.01em] text-[#8a8278]">
            Unified history across all channels
          </span>

          <div
            data-testid="live-chat-channel-filters"
            className="relative shrink-0"
          >
            <button
              ref={channelMenuTriggerRef}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={channelMenuOpen}
              aria-label="Filter messages by channel"
              data-testid="live-chat-channel-filter-trigger"
              onClick={() => {
                setShowExternalChannels(false)
                setComposerEmojiOpen(false)
                setActiveActionMessageId(null)
                setReactionPickerExpanded(false)
                setChannelMenuOpen((open) => !open)
              }}
              className={`inline-flex h-6 items-center gap-1 rounded-full border bg-white px-2.5 text-[11px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] ${
                chat.channel !== 'all'
                  ? 'border-[#0b0b0b] font-medium text-[#0b0b0b]'
                  : 'border-[#dfd9cf] text-[#4e4942] hover:border-[#b8b0a4] hover:text-[#0b0b0b]'
              }`}
            >
              <span>{activeFilterLabel}</span>
              <ChevronDownIcon
                className={`h-3 w-3 transition-transform duration-150 ${
                  channelMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {channelMenuOpen ? (
              <div
                ref={channelMenuPopoverRef}
                role="listbox"
                aria-label="Filter messages by channel"
                data-testid="live-chat-channel-menu"
                className="absolute right-0 top-full z-30 mt-1.5 min-w-[168px] overflow-hidden rounded-[12px] border border-[#dfd9cf] bg-white py-1 shadow-[0_12px_28px_rgba(11,11,11,0.10)]"
              >
                {filterOptions.map((item) => {
                  const active = chat.channel === item
                  const label =
                    item === 'all' ? 'All Channels' : formatChannelFilterLabel(item)
                  return (
                    <button
                      key={item}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-testid={`live-chat-filter-${item}`}
                      onClick={() => {
                        setActiveActionMessageId(null)
                        setReactionPickerExpanded(false)
                        setChannelMenuOpen(false)
                        chat.setChannel(item)
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#faf9f6] font-medium text-[#0b0b0b]'
                          : 'text-[#4e4942] hover:bg-[#faf9f6] hover:text-[#0b0b0b]'
                      }`}
                    >
                      <span className="truncate">{label}</span>
                      {active ? (
                        <CheckIcon className="h-3.5 w-3.5 shrink-0 text-[#0b0b0b]" />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Message Stream */}
      <div className="relative min-h-0 flex-1 bg-white">
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-label="Conversation messages"
          data-testid="live-chat-transcript"
          style={{ overflowAnchor: 'none' }}
          className={`h-full overscroll-contain px-4 py-4 ${
            chat.loading && chat.messages.length === 0
              ? 'overflow-hidden'
              : 'overflow-y-auto'
          }`}
        >
          {chat.hasMore ? (
            chat.loadingOlder ? (
              <LiveChatMessageSkeleton variant="older" />
            ) : (
              <div className="flex justify-center pb-3">
                <button
                  type="button"
                  data-testid="live-chat-load-older"
                  onClick={() => void handleLoadOlder()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#ebe6de] bg-[#faf9f6] px-3.5 py-1 text-[11px] font-medium text-[#4e4942] transition-colors hover:border-[#dfd9cf] hover:text-[#0b0b0b] cursor-pointer"
                >
                  <ArrowUpIcon className="h-3 w-3" />
                  Earlier messages
                </button>
              </div>
            )
          ) : null}

          {chat.error ? (
            <div
              role="alert"
              className="mb-3 rounded-[12px] border border-[#ebe6de] bg-[#faf9f6] px-3.5 py-2.5 text-[12px] text-[#5c564e]"
            >
              {chat.error}
            </div>
          ) : null}

          {chat.loading && chat.messages.length === 0 ? (
            <LiveChatMessageSkeleton variant="initial" />
          ) : chat.messages.length === 0 ? (
            <div
              data-testid="live-chat-empty"
              className="mx-auto my-10 max-w-[272px] rounded-[16px] border border-[#ebe6de] bg-[#faf9f6] px-5 py-7 text-center"
            >
              <span className="mx-auto mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#dfd9cf] bg-white text-[#0b0b0b]">
                <MessageBubbleIcon className="h-[19px] w-[19px]" />
              </span>
              <p className="m-0 font-serif text-[16px] font-normal text-[#0b0b0b]">
                How can we help today?
              </p>
              <p className="m-0 mt-1.5 text-[12px] leading-relaxed text-[#7c756b]">
                Ask about custom designs, sizing, pricing, or your order updates.
              </p>
            </div>
          ) : (
            chat.messages.map((msg, index) => {
              const prevMsg = index > 0 ? chat.messages[index - 1] : null
              const showDateDivider =
                !prevMsg || getDateKey(prevMsg.occurredAt) !== getDateKey(msg.occurredAt)
              const isGroupStart =
                showDateDivider || !shouldGroupChatMessages(prevMsg, msg)
              const rowSpacingClass =
                index === 0
                  ? ''
                  : showDateDivider
                    ? 'mt-4'
                    : isGroupStart
                      ? 'mt-[18px]'
                      : 'mt-1'

              return (
                <div key={msg.clientMessageId ?? msg.id} className={rowSpacingClass}>
                  {showDateDivider ? (
                    <div
                      data-testid="live-chat-date-divider"
                      className="mb-3.5 flex items-center gap-3 py-1"
                    >
                      <span className="h-px flex-1 bg-[#ece8e1]" aria-hidden="true" />
                      <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.14em] text-[#8a8278]">
                        {formatDateDivider(msg.occurredAt)}
                      </span>
                      <span className="h-px flex-1 bg-[#ece8e1]" aria-hidden="true" />
                    </div>
                  ) : null}
                  <ChatMessageRow
                    message={msg}
                    referencedReplyMessage={
                      msg.replyTo ? messageById.get(msg.replyTo.id) ?? null : null
                    }
                    isGroupStart={isGroupStart}
                    customerMonogram={customerMonogram}
                    isHighlighted={highlightedMessageId === msg.id}
                    isActionBarOpen={activeActionMessageId === msg.id}
                    isReactionPickerExpanded={
                      activeActionMessageId === msg.id && reactionPickerExpanded
                    }
                    isMoreMenuOpen={moreMenuMessageId === msg.id}
                    isConfirmingRecall={confirmRecallMessageId === msg.id}
                    isRecalling={isMutating && confirmRecallMessageId === msg.id}
                    canEdit={canEditChatMessage(msg, editRecallConfig, nowMs)}
                    canRecall={canRecallChatMessage(msg, editRecallConfig, nowMs)}
                    reactionPlacement={reactionPlacement}
                    onToggleActionBar={handleToggleActionBar}
                    onOpenExtendedReactionPicker={handleOpenExtendedReactionPicker}
                    onToggleMoreMenu={handleToggleMoreMenu}
                    onCloseActionBar={handleCloseActionBar}
                    onToggleReaction={handleToggleMessageReaction}
                    onReply={handleSelectReply}
                    onStartEdit={handleStartEdit}
                    onRequestRecallConfirm={handleRequestRecallConfirm}
                    onCancelRecallConfirm={handleCancelRecallConfirm}
                    onConfirmRecall={(msgId) => void handleConfirmRecall(msgId)}
                    onJumpToMessage={handleJumpToMessage}
                    onRetry={(clientId) => void chat.retryMessage(clientId)}
                    resolveMediaUrl={chat.resolveMediaUrl}
                    resolveVideoPlaybackUrl={chat.resolveVideoPlaybackUrl}
                  />
                </div>
              )
            })
          )}
        </div>

        {/* Floating Jump-to-Bottom Unread Indicator */}
        {!isAtBottom && unseenBelowCount > 0 ? (
          <button
            type="button"
            data-testid="live-chat-jump-bottom"
            onClick={() => {
              scrollToBottom(true)
            }}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full border border-[#0b0b0b] bg-[#0b0b0b] px-3.5 py-1.5 text-[11.5px] font-medium text-white shadow-[0_6px_18px_rgba(11,11,11,0.18)] hover:bg-[#1f1f1f] cursor-pointer"
          >
            <ArrowDownIcon className="h-3.5 w-3.5" />
            <span>
              {unseenBelowCount === 1
                ? '1 new message'
                : `${unseenBelowCount} new messages`}
            </span>
          </button>
        ) : null}
      </div>

      {/* Unified Precision Bottom Composer */}
      <div className="relative shrink-0 border-t border-[#ebe6de] bg-white px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
        {/* Solid Upward Composer Emoji Picker */}
        {composerEmojiOpen ? (
          <div
            ref={composerEmojiPopoverRef}
            className="absolute bottom-full left-3.5 z-30 mb-2 w-[min(324px,calc(100%-28px))]"
          >
            <ChatEmojiPicker
              mode="composer"
              onSelect={handleInsertComposerEmoji}
            />
          </div>
        ) : null}

        {/* Gentle Reaction Error Notice */}
        {chat.reactionError ? (
          <div
            role="status"
            data-testid="live-chat-reaction-error"
            className="mb-2 flex items-center justify-between gap-2 rounded-[10px] border border-[#ebe6de] bg-[#faf9f6] px-3 py-1.5 text-[11.5px] text-[#5c564e]"
          >
            <span>{chat.reactionError}</span>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={chat.clearReactionError}
              className="shrink-0 text-[#7c756b] transition-colors hover:text-[#0b0b0b] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Gentle Mutation Error Notice */}
        {mutationError ? (
          <div
            role="alert"
            data-testid="live-chat-mutation-error"
            className="mb-2 flex items-center justify-between gap-2 rounded-[10px] border border-[#efc8c4] bg-[#fff5f4] px-3 py-1.5 text-[11.5px] text-[#b42318]"
          >
            <span>{mutationError}</span>
            <button
              type="button"
              aria-label="Dismiss message notice"
              onClick={() => setMutationError(null)}
              className="shrink-0 text-[#b42318] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Editing Message Strip (2px Warm Gold Left Bar) */}
        {editingMessage ? (
          <div
            data-testid="live-chat-edit-strip"
            className="mb-2 flex items-center gap-2.5 rounded-[10px] border border-[#ebe6de] border-l-2 border-l-[#b89b67] bg-[#faf9f6] px-3 py-1.5"
          >
            <EditPencilIcon className="h-3.5 w-3.5 shrink-0 text-[#9c7b43]" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2 text-[11px] leading-tight">
                <span className="font-medium text-[#0b0b0b]">
                  Editing message
                </span>
                {draft.trim().length > editRecallConfig.maxEditChars - 200 ? (
                  <span
                    className={`tabular-nums text-[10.5px] ${
                      isEditOverLimit ? 'font-medium text-[#b42318]' : 'text-[#8a8278]'
                    }`}
                  >
                    {draft.trim().length}/{editRecallConfig.maxEditChars}
                  </span>
                ) : null}
              </div>
              <p className="m-0 mt-0.5 truncate text-[12px] text-[#5c564e]">
                {editingMessage.text}
              </p>
            </div>
            <button
              type="button"
              aria-label="Cancel edit"
              data-testid="live-chat-cancel-edit"
              onClick={handleCancelEdit}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Replying-To Preview Strip (2px Warm Gold Left Bar) */}
        {!editingMessage && replyingTo ? (
          <div
            data-testid="live-chat-reply-preview"
            className="mb-2 flex items-center gap-2.5 rounded-[10px] border border-[#ebe6de] border-l-2 border-l-[#b89b67] bg-[#faf9f6] px-3 py-1.5"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] leading-tight">
                <span className="font-medium text-[#0b0b0b]">
                  Replying to {formatReplySenderLabel(replyingTo)}
                </span>
                {formatChannelHeaderTag(replyingTo.channel) ? (
                  <span className="text-[9px] font-medium uppercase tracking-[0.09em] text-[#8a8278]">
                    {formatChannelHeaderTag(replyingTo.channel)}
                  </span>
                ) : null}
              </div>
              <p className="m-0 mt-0.5 truncate text-[12px] text-[#5c564e]">
                {formatReplyPreviewText(
                  replyingTo,
                  messageById.get(replyingTo.id) ?? null
                ).text}
              </p>
            </div>
            <button
              type="button"
              aria-label="Cancel reply"
              data-testid="live-chat-cancel-reply"
              onClick={() => setReplyingTo(null)}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Attached Product Context Preview Strip */}
        {!editingMessage && attachedProduct ? (
          <div
            data-testid="live-chat-attached-product"
            className="mb-2 flex items-center gap-2.5 rounded-[12px] border border-[#ebe6de] bg-[#faf9f6] px-2.5 py-2"
          >
            {sanitizeLiveChatUrl(attachedProduct.imageUrl) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={sanitizeLiveChatUrl(attachedProduct.imageUrl)!}
                alt={attachedProduct.title || 'Selected product'}
                width={38}
                height={38}
                referrerPolicy="no-referrer"
                className="h-[38px] w-[38px] shrink-0 rounded-[8px] object-cover bg-[#efeae1]"
              />
            ) : (
              <span className="inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[8px] bg-[#efeae1] text-[#0b0b0b]">
                <BagIcon className="h-4 w-4" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-[12.5px] font-medium text-[#0b0b0b]">
                {attachedProduct.title || 'Selected piece'}
              </p>
              {attachedProduct.priceLabel ? (
                <p className="m-0 truncate text-[11px] text-[#7c756b]">
                  {attachedProduct.priceLabel}
                </p>
              ) : (
                <p className="m-0 truncate text-[11px] text-[#7c756b]">
                  Ready to include with your message
                </p>
              )}
            </div>
            <button
              type="button"
              aria-label="Remove product attachment"
              data-testid="live-chat-remove-product"
              onClick={() => {
                setAttachedProduct(null)
                onProductContextConsumed?.()
              }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#f4f2ee] hover:text-[#0b0b0b] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Upload Error Notice */}
        {chat.uploadError ? (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-[10px] border border-[#fecaca] bg-[#fef2f2] px-3 py-1.5 text-[11.5px] text-[#b91c1c]"
          >
            <span>{chat.uploadError}</span>
            <button
              type="button"
              aria-label="Dismiss upload error"
              onClick={chat.clearUploadError}
              className="shrink-0 text-[#b91c1c] cursor-pointer"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Pending Photo & Video Upload Previews */}
        {!editingMessage && chat.pendingUploads.length > 0 ? (
          <div
            data-testid="live-chat-pending-uploads"
            className="mb-2 flex items-center gap-2 overflow-x-auto pb-0.5"
          >
            {chat.pendingUploads.map((item) =>
              item.mediaType === 'video' ? (
                <div
                  key={item.localId}
                  data-testid="live-chat-pending-video"
                  className="flex min-w-[220px] max-w-full flex-1 items-center gap-2.5 rounded-[10px] border border-[#dfd9cf] bg-[#faf9f6] px-2.5 py-2"
                >
                  <div className="relative flex h-10 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[7px] bg-[#141312] text-white">
                    {item.previewUrl ? (
                      <video
                        src={item.previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className={`h-full w-full object-cover ${
                          item.status === 'ready' ? 'opacity-90' : 'opacity-50'
                        }`}
                      />
                    ) : null}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center text-white"
                    >
                      <VideoIcon className="h-4 w-4" />
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[12px] font-medium text-[#0b0b0b]">
                      {item.fileName}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[#7c756b]">
                      {formatChatFileSize(item.sizeBytes) ? (
                        <span>{formatChatFileSize(item.sizeBytes)}</span>
                      ) : null}
                      {item.status === 'preparing' ? (
                        <span>· Preparing…</span>
                      ) : item.status === 'uploading' ? (
                        <span>· Uploading {item.progress}%</span>
                      ) : item.status === 'completing' ? (
                        <span>· Finalizing…</span>
                      ) : item.status === 'ready' ? (
                        <span className="text-[#4e4942]">· Ready</span>
                      ) : (
                        <span className="text-[#b42318]">· Failed</span>
                      )}
                    </div>
                    {item.status !== 'ready' && item.status !== 'error' ? (
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#e6e0d6]">
                        <div
                          style={{ width: `${item.progress}%` }}
                          className="h-full bg-[#0b0b0b] transition-[width] duration-150"
                        />
                      </div>
                    ) : null}
                  </div>
                  {item.status === 'error' ? (
                    <button
                      type="button"
                      data-testid="live-chat-retry-upload-btn"
                      onClick={() => void chat.retryPendingUpload(item.localId)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#efc8c4] bg-[#fff5f4] px-2 py-0.5 text-[10.5px] font-medium text-[#b42318] transition-colors hover:bg-[#feeceb] cursor-pointer"
                    >
                      <RetryIcon className="h-3 w-3" />
                      <span>Retry</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove ${item.fileName}`}
                    onClick={() => chat.removePendingUpload(item.localId)}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#7c756b] transition-colors hover:bg-[#ebe6de] hover:text-[#0b0b0b] cursor-pointer"
                  >
                    <CloseIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div
                  key={item.localId}
                  className="relative h-14 w-14 shrink-0 overflow-hidden rounded-[10px] border border-[#dfd9cf] bg-[#faf9f6]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.previewUrl}
                    alt={item.fileName}
                    className={`h-full w-full object-cover ${
                      item.status === 'ready' ? '' : 'opacity-60'
                    }`}
                  />
                  {item.status !== 'ready' && item.status !== 'error' ? (
                    <div className="absolute inset-x-1 bottom-1 h-1 overflow-hidden rounded-full bg-black/20">
                      <div
                        style={{ width: `${item.progress}%` }}
                        className="h-full bg-[#0b0b0b] transition-[width] duration-150"
                      />
                    </div>
                  ) : null}
                  {item.status === 'error' ? (
                    <button
                      type="button"
                      data-testid="live-chat-retry-upload-btn"
                      onClick={() => void chat.retryPendingUpload(item.localId)}
                      className="absolute inset-x-0 bottom-0 bg-[#b91c1c] py-0.5 text-center text-[9.5px] font-medium text-white cursor-pointer"
                    >
                      Retry
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove ${item.fileName}`}
                    onClick={() => chat.removePendingUpload(item.localId)}
                    className="absolute right-1 top-1 inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#0b0b0b] text-white cursor-pointer"
                  >
                    <CloseIcon className="h-2.5 w-2.5" />
                  </button>
                </div>
              )
            )}
          </div>
        ) : null}

        {/* Precision Single-Box Composer */}
        <div
          data-testid="live-chat-composer-box"
          className="flex items-end gap-1 rounded-[14px] border border-[#dfd9cf] bg-white pl-2 pr-1.5 py-1.5 transition-colors duration-150 focus-within:border-[#0b0b0b]"
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={LIVE_CHAT_FILE_INPUT_ACCEPT}
            multiple
            onChange={handleFileChange}
            className="hidden"
            data-testid="live-chat-file-input"
          />

          {/* Refined Left Icon Cluster (bottom-aligned) */}
          <div className="flex shrink-0 items-center gap-0.5">
            {!editingMessage ? (
              <button
                type="button"
                aria-label="Attach photo or video"
                title="Attach photo or video"
                data-testid="live-chat-attach-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={hasPendingVideo || chat.pendingUploads.length >= chat.maxAttachments}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#7c756b] transition-colors duration-150 hover:bg-[#f4f2ee] hover:text-[#0b0b0b] disabled:opacity-40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b]"
              >
                {isUploading ? (
                  <SpinnerIcon className="h-[17px] w-[17px] animate-spin text-[#0b0b0b]" />
                ) : (
                  <PhotoIcon className="h-[18px] w-[18px]" />
                )}
              </button>
            ) : null}

            <button
              ref={composerEmojiTriggerRef}
              type="button"
              aria-label="Add emoji"
              aria-expanded={composerEmojiOpen}
              aria-haspopup="dialog"
              data-testid="live-chat-emoji-btn"
              onClick={() => {
                setChannelMenuOpen(false)
                setActiveActionMessageId(null)
                setReactionPickerExpanded(false)
                setMoreMenuMessageId(null)
                setComposerEmojiOpen((open) => !open)
              }}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] ${
                composerEmojiOpen
                  ? 'bg-[#f4f2ee] text-[#0b0b0b]'
                  : 'text-[#7c756b] hover:bg-[#f4f2ee] hover:text-[#0b0b0b]'
              }`}
            >
              <EmojiIcon className="h-[18px] w-[18px]" />
            </button>
          </div>

          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={editingMessage ? 'Edit your message…' : 'Write a message…'}
            aria-label={editingMessage ? 'Edit message' : 'Message'}
            data-testid="live-chat-input"
            className="max-h-[120px] min-h-[32px] flex-1 resize-none border-0 bg-transparent px-1.5 py-[5px] text-[13.5px] leading-[1.48] text-[#0b0b0b] placeholder:text-[#9a9389] focus:outline-none"
          />

          {/* Precision Circular Send / Save Button (32x32px, warm stone idle -> obsidian active) */}
          <button
            type="button"
            aria-label={editingMessage ? 'Save edited message' : 'Send message'}
            data-testid={editingMessage ? 'live-chat-save-edit-btn' : 'live-chat-send-btn'}
            disabled={!canSend}
            onClick={() => void handleSend()}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] ${
              canSend
                ? 'bg-[#0b0b0b] text-white hover:bg-[#1f1f1f] active:scale-[0.94] cursor-pointer'
                : 'bg-[#eae6df] text-[#9a9389] cursor-default'
            }`}
          >
            {editingMessage ? (
              isMutating ? (
                <SpinnerIcon className="h-[15px] w-[15px] animate-spin" />
              ) : (
                <CheckIcon className="h-[15px] w-[15px]" />
              )
            ) : (
              <SendArrowIcon className="h-[15px] w-[15px]" />
            )}
          </button>
        </div>

        {/* Keep subtle privacy-safe link for desktop page visitors */}
        {!isDrawer ? (
          <div className="sr-only">
            <Link href="/contact" prefetch={false}>
              Contact support
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  )
}
