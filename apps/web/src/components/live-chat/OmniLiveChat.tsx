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
} from 'react'
import Link from 'next/link'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ExternalLink,
  FileText,
  Headphones,
  ImageIcon,
  ImagePlus,
  Loader2,
  Maximize2,
  MessageCircle,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Reply,
  RotateCcw,
  ShoppingBag,
  Smile,
  SmilePlus,
  Video,
  X,
} from 'lucide-react'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { BRAND_LOGO_INTRINSIC_SIZE } from '@/components/layout/BrandLogo'
import { ChatEmojiPicker } from '@/components/live-chat/ChatEmojiPicker'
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
  LiveChatTokenManager,
  QUICK_REACTION_EMOJIS,
  aggregateMessageReactions,
  buildReplyToPreview,
  canReactToMessage,
  formatChannelFilterLabel,
  formatDateDivider,
  formatExternalChannelBadge,
  formatMessageTime,
  formatReplyChannelBadge,
  formatReplyPreviewText,
  formatReplySenderLabel,
  getCustomerReactionEmoji,
  getDateKey,
  lookupCachedProductContext,
  sanitizeLiveChatUrl,
  sanitizeProductContext,
  type ChatReplyTo,
  type ClientChatMessage,
  type LiveChatAttachment,
  type LiveChatChannel,
  type LiveChatChannelFilter,
  type LiveChatProductContext,
} from '@/lib/live-chat'
import { SITE_BRAND_ASSETS } from '@/lib/site-assets'
import { subscribeSessionChanges } from '@/lib/store-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'
import { useRouter } from 'next/navigation'

export interface OmniLiveChatProps {
  variant: 'drawer' | 'page'
  tokenManager: LiveChatTokenManager
  enabled: boolean
  initialProductContext?: LiveChatProductContext | null
  onProductContextConsumed?: () => void
  onUnreadCountChange?: (count: number) => void
  onSessionInvalid?: () => void
  onClose?: () => void
}

function QuickChannelsPopover({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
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

  return (
    <div
      data-testid="live-chat-external-channels"
      className="border-b border-[#EFECE6] bg-[#FAF9F7] px-3.5 py-2.5"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6E6A63]">
          Other ways to reach us
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide other channels"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#6E6A63] hover:bg-[#EFECE6] hover:text-[#0B0B0B] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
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
            className="flex items-center gap-2 rounded-xl border border-[#E5E2DC] bg-white px-2.5 py-2 text-left no-underline transition-colors hover:bg-[#F4F2EE]"
          >
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
              <ChannelGlyph id={id} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-semibold text-[#0B0B0B]">
                {getChannelDisplayLabel(def)}
              </span>
              <span className="block truncate text-[10.5px] text-[#6E6A63]">
                {def.displayValue}
              </span>
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8A867E]" aria-hidden="true" />
          </TrackedContactLink>
        ))}
      </div>
    </div>
  )
}

function PrivateChatMediaItem({
  attachment,
  localPreviewUrl,
  resolveMediaUrl,
}: {
  attachment: LiveChatAttachment
  localPreviewUrl?: string
  resolveMediaUrl: (uploadId: string) => Promise<string>
}) {
  const [src, setSrc] = useState<string | null>(
    localPreviewUrl ? sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true }) : null
  )
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [nearView, setNearView] = useState(Boolean(localPreviewUrl))
  const [expanded, setExpanded] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const dialogRef = useRef<HTMLDialogElement | null>(null)

  useEffect(() => {
    if (localPreviewUrl) {
      const safe = sanitizeLiveChatUrl(localPreviewUrl, { allowBlob: true })
      if (safe) {
        setSrc(safe)
        setNearView(true)
      }
    }
  }, [localPreviewUrl])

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

  if (attachment.type !== 'image') {
    const Icon =
      attachment.type === 'video'
        ? Video
        : attachment.type === 'audio'
          ? Headphones
          : FileText
    const label =
      attachment.type === 'video'
        ? 'Video attachment'
        : attachment.type === 'audio'
          ? 'Audio message'
          : 'File attachment'
    return (
      <div className="flex items-center gap-2 text-xs font-medium opacity-85">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </div>
    )
  }

  if (attachment.mediaState === 'unavailable') {
    return (
      <div className="flex items-center gap-2 text-xs font-medium opacity-80">
        <ImageIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Photo unavailable</span>
      </div>
    )
  }

  if (failed) {
    return (
      <button
        type="button"
        onClick={() => void loadPhoto()}
        className="inline-flex items-center gap-1.5 text-xs underline underline-offset-2 cursor-pointer"
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        Retry photo
      </button>
    )
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label="View photo"
        data-testid="live-chat-media-photo-btn"
        onClick={() => {
          if (!src) return
          setExpanded(true)
          dialogRef.current?.showModal()
        }}
        className="block overflow-hidden rounded-xl bg-black/5 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C5A059]"
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt="Chat photo"
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            data-testid="live-chat-media-photo"
            onError={() => setFailed(true)}
            className="block max-h-56 w-52 max-w-full rounded-xl object-cover"
          />
        ) : (
          <span className="flex h-36 w-52 max-w-full items-center justify-center rounded-xl bg-[#EAE6DF]/60 text-[#6E6A63]">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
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
          className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#0B0B0B] text-white cursor-pointer"
        >
          <X className="h-5 w-5" aria-hidden="true" />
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
        className={`flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
          mine
            ? 'border-white/15 bg-white/10 text-white hover:bg-white/15'
            : 'border-[#E5E2DC] bg-white text-[#0B0B0B] hover:bg-[#FAF9F7]'
        }`}
      >
        {safeImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={safeImage}
            alt={cached.title || 'Product'}
            width={44}
            height={44}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-11 w-11 shrink-0 rounded-lg object-cover bg-[#F4F2EE]"
          />
        ) : (
          <span
            className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${
              mine ? 'bg-white/15 text-white' : 'bg-[#F4F2EE] text-[#0B0B0B]'
            }`}
          >
            <ShoppingBag className="h-4 w-4" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-[12.5px] font-semibold leading-snug">
            {cached.title || 'Selected piece'}
          </p>
          {cached.priceLabel ? (
            <p
              className={`m-0 mt-0.5 truncate text-[11px] ${
                mine ? 'text-white/75' : 'text-[#6E6A63]'
              }`}
            >
              {cached.priceLabel}
            </p>
          ) : null}
        </div>
        {safeHref ? (
          <ExternalLink
            className={`h-3.5 w-3.5 shrink-0 ${mine ? 'text-white/70' : 'text-[#6E6A63]'}`}
            aria-hidden="true"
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
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium ${
        mine
          ? 'border-white/20 bg-white/10 text-white/90'
          : 'border-[#E5E2DC] bg-white text-[#4A463F]'
      }`}
    >
      <ShoppingBag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {context?.orderId ? `Order ${context.orderId}` : 'Product inquiry'}
      </span>
    </div>
  )
}

function QuotedReplyBlock({
  replyTo,
  mine,
  onJumpToMessage,
}: {
  replyTo: ChatReplyTo
  mine: boolean
  onJumpToMessage: (messageId: string) => void
}) {
  const senderLabel = formatReplySenderLabel(replyTo)
  const channelBadge = formatReplyChannelBadge(replyTo.channel)
  const preview = formatReplyPreviewText(replyTo)
  const canJump = !replyTo.deleted

  const containerClasses = mine
    ? `w-full rounded-xl border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        replyTo.deleted
          ? 'border-l-[#6E6A63] bg-[#1A1A1A] text-white/70'
          : 'border-l-[#C5A059] bg-[#1E1E1E] text-white hover:bg-[#282828] cursor-pointer'
      }`
    : `w-full rounded-xl border border-[#EAE6DF] border-l-2 px-2.5 py-1.5 text-left transition-colors ${
        replyTo.deleted
          ? 'border-l-[#B8B3AA] bg-white text-[#78746C]'
          : 'border-l-[#C5A059] bg-white text-[#0B0B0B] hover:bg-[#FAF9F7] cursor-pointer'
      }`

  const content = (
    <>
      <div className="flex items-center gap-1.5 text-[10.5px] leading-tight">
        <span
          className={`font-semibold truncate ${
            mine ? 'text-white/90' : 'text-[#0B0B0B]'
          }`}
        >
          {senderLabel}
        </span>
        {channelBadge ? (
          <span
            data-testid="live-chat-reply-channel-badge"
            className={`shrink-0 rounded-full px-1.5 py-[0.5px] text-[9.5px] font-medium ${
              mine
                ? 'bg-[#2C2C2C] text-white/75'
                : 'border border-[#E5E2DC] bg-[#FAF9F7] text-[#6E6A63]'
            }`}
          >
            {channelBadge}
          </span>
        ) : null}
      </div>
      <p
        dir="auto"
        className={`m-0 mt-0.5 line-clamp-2 text-[12px] leading-[1.35] [overflow-wrap:anywhere] ${
          preview.isDeleted
            ? mine
              ? 'italic text-white/60'
              : 'italic text-[#78746C]'
            : mine
              ? 'text-white/75'
              : 'text-[#59554E]'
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
      className={`block ${containerClasses} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C5A059]`}
    >
      {content}
    </button>
  )
}

const ChatMessageRow = memo(function ChatMessageRow({
  message,
  isHighlighted,
  isReactionBarOpen,
  isReactionPickerExpanded,
  reactionPlacement,
  onOpenReactionBar,
  onToggleReactionPickerExpanded,
  onCloseReactionBar,
  onToggleReaction,
  onReply,
  onJumpToMessage,
  onRetry,
  resolveMediaUrl,
}: {
  message: ClientChatMessage
  isHighlighted: boolean
  isReactionBarOpen: boolean
  isReactionPickerExpanded: boolean
  reactionPlacement: 'top' | 'bottom'
  onOpenReactionBar: (messageId: string, anchorEl: HTMLElement | null) => void
  onToggleReactionPickerExpanded: () => void
  onCloseReactionBar: () => void
  onToggleReaction: (messageId: string, emoji: string) => void
  onReply: (message: ClientChatMessage) => void
  onJumpToMessage: (messageId: string) => void
  onRetry: (clientMessageId: string) => void
  resolveMediaUrl: (uploadId: string) => Promise<string>
}) {
  const mine = message.senderRole === 'customer'
  const externalBadge = formatExternalChannelBadge(message.channel)
  const isSending = message.localStatus === 'sending'
  const isFailed = message.localStatus === 'failed' || message.deliveryStatus === 'failed'
  const canReply = !message.localStatus
  const canReact = canReactToMessage(message)
  const customerReaction = useMemo(
    () => getCustomerReactionEmoji(message),
    [message]
  )
  const reactionPills = useMemo(
    () => aggregateMessageReactions(message.reactions),
    [message.reactions]
  )
  const previewMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const preview of message.localPreviews ?? []) {
      map.set(preview.uploadId, preview.objectUrl)
    }
    return map
  }, [message.localPreviews])

  const statusLabel = isSending
    ? 'Sending…'
    : isFailed
      ? null
      : mine && message.channel === 'live_chat'
        ? message.deliveryStatus === 'delivered'
          ? 'Delivered'
          : message.deliveryStatus === 'sent'
            ? 'Sent'
            : null
        : null

  const handleSelectReaction = useCallback(
    (emoji: string) => {
      onToggleReaction(message.id, emoji)
      onCloseReactionBar()
    },
    [message.id, onCloseReactionBar, onToggleReaction]
  )

  const actionBarDesktop =
    canReply || canReact ? (
      <div
        data-testid="live-chat-message-actions"
        data-reaction-popover-root={isReactionBarOpen ? 'true' : undefined}
        className={`hidden md:inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#E5E2DC] bg-white p-0.5 shadow-[0_2px_8px_rgba(11,11,11,0.06)] transition-opacity ${
          isReactionBarOpen
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        }`}
      >
        {canReact ? (
          <button
            type="button"
            aria-label="React to message"
            aria-expanded={isReactionBarOpen}
            aria-haspopup="menu"
            data-testid="live-chat-react-btn"
            onClick={(e) => onOpenReactionBar(message.id, e.currentTarget)}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
              isReactionBarOpen
                ? 'bg-[#0B0B0B] text-white'
                : 'text-[#6E6A63] hover:bg-[#F4F2EE] hover:text-[#0B0B0B]'
            }`}
          >
            <SmilePlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
        {canReply ? (
          <button
            type="button"
            aria-label="Reply to message"
            data-testid="live-chat-reply-btn"
            onClick={() => onReply(message)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#6E6A63] transition-colors hover:bg-[#F4F2EE] hover:text-[#0B0B0B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
          >
            <Reply className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    ) : null

  return (
    <div
      data-testid="live-chat-message"
      data-message-id={message.id}
      data-side={mine ? 'customer' : 'support'}
      data-channel={message.channel}
      data-highlighted={isHighlighted ? 'true' : undefined}
      className={`group flex flex-col gap-1 rounded-2xl transition-colors duration-300 ${
        mine ? 'items-end' : 'items-start'
      } ${
        isHighlighted
          ? 'bg-[#FAF6EE] ring-2 ring-[#C5A059] p-1.5 -m-1.5'
          : ''
      }`}
    >
      <div className="flex max-w-full items-center gap-1.5 px-1 text-[11px] text-[#78746C]">
        <span className={mine ? 'font-medium text-[#59554E]' : 'font-semibold text-[#0B0B0B]'}>
          {mine ? 'You' : '365D4U Support'}
        </span>
        {externalBadge ? (
          <span
            data-testid="live-chat-channel-badge"
            className="rounded-full border border-[#E5E2DC] bg-[#FAF9F7] px-1.5 py-[1px] text-[10px] font-medium text-[#6E6A63]"
          >
            {externalBadge}
          </span>
        ) : null}
        <time dateTime={message.occurredAt} className="shrink-0 tabular-nums">
          {formatMessageTime(message.occurredAt)}
        </time>
        {canReact ? (
          <button
            type="button"
            aria-label="React to message"
            aria-expanded={isReactionBarOpen}
            aria-haspopup="menu"
            data-testid="live-chat-react-btn-mobile"
            data-reaction-popover-root={isReactionBarOpen ? 'true' : undefined}
            onClick={(e) => onOpenReactionBar(message.id, e.currentTarget)}
            className={`inline-flex md:hidden h-5 w-5 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
              isReactionBarOpen
                ? 'bg-[#0B0B0B] text-white'
                : 'text-[#78746C] hover:bg-[#F4F2EE] hover:text-[#0B0B0B]'
            }`}
          >
            <SmilePlus className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
        {canReply ? (
          <button
            type="button"
            aria-label="Reply to message"
            data-testid="live-chat-reply-btn-mobile"
            onClick={() => onReply(message)}
            className="inline-flex md:hidden h-5 w-5 items-center justify-center rounded-full text-[#78746C] hover:bg-[#F4F2EE] hover:text-[#0B0B0B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
          >
            <Reply className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div
        className={`relative flex w-full max-w-full items-center gap-1.5 ${
          mine ? 'justify-end' : 'justify-start'
        }`}
      >
        {mine ? actionBarDesktop : null}

        <div
          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[14px] leading-[1.5] space-y-2 ${
            mine
              ? 'rounded-tr-[4px] bg-[#0B0B0B] text-white'
              : 'rounded-tl-[4px] border border-[#EAE6DF] bg-[#F4F2EE] text-[#0B0B0B]'
          } ${isSending ? 'opacity-80' : ''}`}
        >
          {message.replyTo ? (
            <QuotedReplyBlock
              replyTo={message.replyTo}
              mine={mine}
              onJumpToMessage={onJumpToMessage}
            />
          ) : null}

          {(message.context || message.localProductCard) ? (
            <ProductContextMessageCard
              context={message.context}
              localProductCard={message.localProductCard}
              mine={mine}
            />
          ) : null}

          {message.cards?.map((card, idx) => (
            <div
              key={`${message.id}-card-${idx}`}
              className={`rounded-xl border px-3 py-2 text-left ${
                mine
                  ? 'border-white/15 bg-white/10 text-white'
                  : 'border-[#E5E2DC] bg-white text-[#0B0B0B]'
              }`}
            >
              {card.title ? (
                <p className="m-0 text-[12.5px] font-semibold leading-snug">
                  {card.title}
                </p>
              ) : null}
              {card.description ? (
                <p
                  className={`m-0 mt-0.5 text-[11.5px] leading-relaxed ${
                    mine ? 'text-white/80' : 'text-[#59554E]'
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

        {!mine ? actionBarDesktop : null}

        {/* Quick Reaction Popover Bar + Optional Extended Emoji Picker */}
        {canReact && isReactionBarOpen ? (
          <div
            data-reaction-popover-root="true"
            className={`absolute z-20 flex max-w-full flex-col gap-1.5 ${
              mine ? 'right-0 items-end' : 'left-0 items-start'
            } ${
              reactionPlacement === 'top'
                ? 'bottom-full mb-1.5'
                : 'top-full mt-1.5'
            }`}
          >
            {reactionPlacement === 'top' && isReactionPickerExpanded ? (
              <ChatEmojiPicker
                mode="reaction"
                selectedEmoji={customerReaction}
                onSelect={handleSelectReaction}
              />
            ) : null}

            <div
              role="menu"
              aria-label="Quick reactions"
              data-testid="live-chat-reaction-bar"
              className="inline-flex max-w-full items-center gap-0.5 rounded-full border border-[#E5E2DC] bg-white px-1.5 py-1 shadow-[0_8px_24px_rgba(11,11,11,0.12)]"
            >
              {QUICK_REACTION_EMOJIS.map((emoji) => {
                const selected = customerReaction === emoji
                return (
                  <button
                    key={emoji}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={selected}
                    aria-label={
                      selected
                        ? `Remove ${emoji} reaction`
                        : `React with ${emoji}`
                    }
                    data-testid={`live-chat-quick-reaction-${emoji}`}
                    data-selected={selected ? 'true' : 'false'}
                    onClick={() => handleSelectReaction(emoji)}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-[16px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
                      selected
                        ? 'bg-[#FAF6EE] ring-1 ring-[#0B0B0B]'
                        : 'hover:bg-[#F4F2EE]'
                    }`}
                  >
                    <span aria-hidden="true">{emoji}</span>
                  </button>
                )
              })}
              <span className="mx-0.5 h-4 w-px bg-[#EFECE6]" aria-hidden="true" />
              <button
                type="button"
                aria-label="More reactions"
                aria-expanded={isReactionPickerExpanded}
                data-testid="live-chat-reaction-more-btn"
                onClick={onToggleReactionPickerExpanded}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${
                  isReactionPickerExpanded
                    ? 'bg-[#0B0B0B] text-white'
                    : 'text-[#6E6A63] hover:bg-[#F4F2EE] hover:text-[#0B0B0B]'
                }`}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {reactionPlacement === 'bottom' && isReactionPickerExpanded ? (
              <ChatEmojiPicker
                mode="reaction"
                selectedEmoji={customerReaction}
                onSelect={handleSelectReaction}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Aggregated Reaction Pills Below Bubble */}
      {reactionPills.length > 0 ? (
        <div
          data-testid="live-chat-reaction-pills"
          className={`flex max-w-[85%] flex-wrap items-center gap-1 px-0.5 ${
            mine ? 'justify-end' : 'justify-start'
          }`}
        >
          {reactionPills.map((pill) => {
            const pillClasses = pill.reactedByCustomer
              ? 'border-[#0B0B0B] bg-[#FAF6EE] text-[#0B0B0B]'
              : 'border-[#E5E2DC] bg-white text-[#4A463F]'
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
                  className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[12px] leading-none transition-colors hover:border-[#0B0B0B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer ${pillClasses}`}
                >
                  <span aria-hidden="true">{pill.emoji}</span>
                  {pill.count > 1 ? (
                    <span className="text-[11px] font-medium tabular-nums">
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
                className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[12px] leading-none select-none ${pillClasses}`}
              >
                <span aria-hidden="true">{pill.emoji}</span>
                {pill.count > 1 ? (
                  <span className="text-[11px] font-medium tabular-nums">
                    {pill.count}
                  </span>
                ) : null}
              </span>
            )
          })}
        </div>
      ) : null}

      {isFailed && message.clientMessageId ? (
        <div className="flex items-center gap-2 px-1 text-[11.5px] text-[#B91C1C]">
          <span>{message.localError || 'Could not send'}</span>
          <button
            type="button"
            data-testid="live-chat-retry-btn"
            onClick={() => onRetry(message.clientMessageId!)}
            className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 hover:text-[#7F1D1D] cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : statusLabel ? (
        <span className="px-1 text-[10.5px] text-[#8A867E]">{statusLabel}</span>
      ) : null}
    </div>
  )
})

export function OmniLiveChat({
  variant,
  tokenManager,
  enabled,
  initialProductContext,
  onProductContextConsumed,
  onUnreadCountChange,
  onSessionInvalid,
  onClose,
}: OmniLiveChatProps) {
  const router = useRouter()
  const chat = useOmniChat({
    enabled,
    tokenManager,
    onUnreadCountChange,
    onSessionInvalid,
  })

  const [draft, setDraft] = useState('')
  const [attachedProduct, setAttachedProduct] =
    useState<LiveChatProductContext | null>(() =>
      sanitizeProductContext(initialProductContext)
    )
  const [replyingTo, setReplyingTo] = useState<ChatReplyTo | null>(null)
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null)
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false)
  const [activeReactionMessageId, setActiveReactionMessageId] = useState<string | null>(null)
  const [reactionPickerExpanded, setReactionPickerExpanded] = useState(false)
  const [reactionPlacement, setReactionPlacement] = useState<'top' | 'bottom'>('top')
  const [showExternalChannels, setShowExternalChannels] = useState(false)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const [unseenBelowCount, setUnseenBelowCount] = useState(0)

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const composerEmojiPopoverRef = useRef<HTMLDivElement | null>(null)
  const composerEmojiTriggerRef = useRef<HTMLButtonElement | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevScrollHeightRef = useRef<number | null>(null)
  const prevMessageCountRef = useRef(0)
  const isAtBottomRef = useRef(true)
  isAtBottomRef.current = isAtBottom

  useEffect(() => {
    const safe = sanitizeProductContext(initialProductContext)
    if (safe) {
      setAttachedProduct(safe)
    }
  }, [initialProductContext])

  // Clear reply target and open emoji popovers when chat is disabled or session changes.
  useEffect(() => {
    if (!enabled) {
      setReplyingTo(null)
      setComposerEmojiOpen(false)
      setActiveReactionMessageId(null)
      setReactionPickerExpanded(false)
    }
  }, [enabled])

  useEffect(() => {
    return subscribeSessionChanges(() => {
      setReplyingTo(null)
      setComposerEmojiOpen(false)
      setActiveReactionMessageId(null)
      setReactionPickerExpanded(false)
    })
  }, [])

  // Close open popovers on Escape (before desktop drawer's Escape listener).
  useEffect(() => {
    const hasOpenOverlay =
      composerEmojiOpen || activeReactionMessageId !== null || replyingTo !== null
    if (!hasOpenOverlay || typeof window === 'undefined') return
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (composerEmojiOpen) {
        setComposerEmojiOpen(false)
      } else if (activeReactionMessageId !== null) {
        setActiveReactionMessageId(null)
        setReactionPickerExpanded(false)
      } else if (replyingTo) {
        setReplyingTo(null)
      }
    }
    window.addEventListener('keydown', handleEscape, true)
    return () => window.removeEventListener('keydown', handleEscape, true)
  }, [activeReactionMessageId, composerEmojiOpen, replyingTo])

  // Close composer emoji picker or message reaction popover when clicking outside.
  useEffect(() => {
    if ((!composerEmojiOpen && activeReactionMessageId === null) || typeof document === 'undefined') {
      return
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (composerEmojiOpen) {
        const inPopover = composerEmojiPopoverRef.current?.contains(target) ?? false
        const inTrigger = composerEmojiTriggerRef.current?.contains(target) ?? false
        if (!inPopover && !inTrigger) {
          setComposerEmojiOpen(false)
        }
      }
      if (activeReactionMessageId !== null) {
        const el = target instanceof Element ? target : target.parentElement
        if (!el?.closest('[data-reaction-popover-root="true"]')) {
          setActiveReactionMessageId(null)
          setReactionPickerExpanded(false)
        }
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [activeReactionMessageId, composerEmojiOpen])

  const handleOpenReactionBar = useCallback(
    (messageId: string, anchorEl: HTMLElement | null) => {
      setComposerEmojiOpen(false)
      setActiveReactionMessageId((current) => {
        if (current === messageId) {
          setReactionPickerExpanded(false)
          return null
        }
        setReactionPickerExpanded(false)
        const scroller = scrollerRef.current
        if (scroller && anchorEl) {
          const scrollerRect = scroller.getBoundingClientRect()
          const anchorRect = anchorEl.getBoundingClientRect()
          const spaceAbove = anchorRect.top - scrollerRect.top
          const spaceBelow = scrollerRect.bottom - anchorRect.bottom
          setReactionPlacement(spaceAbove >= 240 || spaceAbove >= spaceBelow ? 'top' : 'bottom')
        } else {
          setReactionPlacement('top')
        }
        return messageId
      })
    },
    []
  )

  const handleCloseReactionBar = useCallback(() => {
    setActiveReactionMessageId(null)
    setReactionPickerExpanded(false)
  }, [])

  const handleToggleReactionPickerExpanded = useCallback(() => {
    setReactionPickerExpanded((v) => !v)
  }, [])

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

  // Auto-resize composer textarea cleanly up to 5 rows
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(120, Math.max(40, el.scrollHeight))}px`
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
      void chat.markReadToLatest()
      return
    }

    if (nextCount > prevCount) {
      const newest = chat.messages[nextCount - 1]
      if (isAtBottomRef.current || newest?.senderRole === 'customer') {
        box.scrollTop = box.scrollHeight
        setIsAtBottom(true)
        setUnseenBelowCount(0)
        void chat.markReadToLatest()
      } else {
        setUnseenBelowCount((c) => c + (nextCount - prevCount))
      }
    }
  }, [chat.messages, chat.markReadToLatest])

  // Mark read when unreadCount rises while user is actively viewing the bottom
  useEffect(() => {
    if (chat.unreadCount > 0 && isAtBottom) {
      void chat.markReadToLatest()
    }
  }, [chat.unreadCount, isAtBottom, chat.markReadToLatest])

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
      if (chat.unreadCount > 0) {
        void chat.markReadToLatest()
      }
    }
    if (box.scrollTop <= 120 && chat.hasMore && !chat.loadingOlder && !chat.loading) {
      void handleLoadOlder()
    }
  }, [chat, handleLoadOlder])

  const handleSend = useCallback(async () => {
    const hasUploading = chat.pendingUploads.some(
      (u) => u.status === 'preparing' || u.status === 'uploading' || u.status === 'completing'
    )
    if (hasUploading) return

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
  }, [attachedProduct, chat, draft, onProductContextConsumed, replyingTo])

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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

  const canSend =
    (draft.trim().length > 0 ||
      chat.pendingUploads.some((u) => u.status === 'ready') ||
      Boolean(attachedProduct)) &&
    !chat.pendingUploads.some(
      (u) => u.status === 'preparing' || u.status === 'uploading' || u.status === 'completing'
    )

  const isDrawer = variant === 'drawer'

  return (
    <div
      data-testid={isDrawer ? 'omni-live-chat-drawer' : 'omni-live-chat-page'}
      data-clarity-mask="true"
      className={
        isDrawer
          ? 'flex h-full w-full flex-col overflow-hidden bg-white text-[#0B0B0B]'
          : 'flex h-[max(340px,calc(100dvh-var(--d4u-header-height,57px)-82px-env(safe-area-inset-bottom,0px)))] md:h-[min(74dvh,720px)] w-full flex-col overflow-hidden bg-white text-[#0B0B0B] md:rounded-2xl md:border md:border-[#E5E2DC]'
      }
    >
      {/* Top Bar */}
      <div className="shrink-0 border-b border-[#E5E2DC] bg-white px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B]">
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
              <div className="flex items-center gap-1.5">
                <h2 className="m-0 truncate text-[15px] font-bold leading-tight tracking-[-0.015em] text-[#0B0B0B]">
                  365D4U Support
                </h2>
                <span
                  aria-label={
                    chat.connectionState === 'live' ? 'Online' : 'Reconnecting'
                  }
                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                    chat.connectionState === 'live'
                      ? 'bg-[#15803D]'
                      : 'bg-[#C5A059]'
                  }`}
                />
              </div>
              <p className="m-0 mt-0.5 truncate text-[11.5px] leading-tight text-[#6E6A63]">
                {chat.connectionState === 'reconnecting'
                  ? 'Reconnecting…'
                  : 'All your conversations in one place'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setShowExternalChannels((v) => !v)}
              aria-label="Other contact channels"
              aria-expanded={showExternalChannels}
              data-testid="live-chat-external-toggle"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition-colors cursor-pointer ${
                showExternalChannels
                  ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                  : 'border-[#E5E2DC] bg-white text-[#0B0B0B] hover:bg-[#F4F2EE]'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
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
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F4F2EE] cursor-pointer"
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Refresh messages"
                disabled={chat.loading}
                onClick={() => void chat.refresh()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F4F2EE] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${chat.loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}

            {isDrawer && onClose ? (
              <button
                type="button"
                aria-label="Close live chat"
                data-testid="live-chat-drawer-close"
                onClick={onClose}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] transition-colors hover:bg-[#EFECE6] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Channel Filter Pills */}
        <div
          role="group"
          aria-label="Filter messages by channel"
          data-testid="live-chat-channel-filters"
          className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {filterOptions.map((item) => {
            const active = chat.channel === item
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                data-testid={`live-chat-filter-${item}`}
                onClick={() => {
                  setActiveReactionMessageId(null)
                  setReactionPickerExpanded(false)
                  chat.setChannel(item)
                }}
                className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                    : 'border-[#E5E2DC] bg-white text-[#59554E] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                }`}
              >
                {formatChannelFilterLabel(item)}
              </button>
            )
          })}
        </div>
      </div>

      {/* Collapsible External Quick Contact Channels */}
      <QuickChannelsPopover
        open={showExternalChannels}
        onClose={() => setShowExternalChannels(false)}
      />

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
          className="h-full space-y-3.5 overflow-y-auto overscroll-contain px-4 py-4"
        >
          {chat.hasMore ? (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={chat.loadingOlder}
                data-testid="live-chat-load-older"
                onClick={() => void handleLoadOlder()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E2DC] bg-[#FAF9F7] px-3.5 py-1.5 text-[11.5px] font-medium text-[#0B0B0B] hover:bg-[#F4F2EE] disabled:opacity-50 cursor-pointer"
              >
                {chat.loadingOlder ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    Loading earlier…
                  </>
                ) : (
                  <>
                    <ArrowUp className="h-3 w-3" aria-hidden="true" />
                    Earlier messages
                  </>
                )}
              </button>
            </div>
          ) : null}

          {chat.error ? (
            <div
              role="alert"
              className="rounded-xl border border-[#E5E2DC] bg-[#FAF9F7] px-3.5 py-2.5 text-[12.5px] text-[#59554E]"
            >
              {chat.error}
            </div>
          ) : null}

          {chat.loading && chat.messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-[13px] text-[#6E6A63]">
              <Loader2 className="h-5 w-5 animate-spin text-[#0B0B0B]" aria-hidden="true" />
              <span>Loading messages…</span>
            </div>
          ) : chat.messages.length === 0 ? (
            <div
              data-testid="live-chat-empty"
              className="mx-auto my-8 max-w-xs rounded-2xl border border-[#EAE6DF] bg-[#FAF9F7] px-5 py-7 text-center"
            >
              <span className="mx-auto mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B]">
                <MessageCircle className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="m-0 text-[14px] font-semibold text-[#0B0B0B]">
                How can we help today?
              </p>
              <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-[#6E6A63]">
                Ask about custom designs, sizing, pricing, or your order updates.
              </p>
            </div>
          ) : (
            chat.messages.map((msg, index) => {
              const prevMsg = index > 0 ? chat.messages[index - 1] : null
              const showDateDivider =
                !prevMsg || getDateKey(prevMsg.occurredAt) !== getDateKey(msg.occurredAt)

              return (
                <div key={msg.clientMessageId ?? msg.id} className="space-y-3">
                  {showDateDivider ? (
                    <div className="flex justify-center py-1">
                      <span className="rounded-full border border-[#ECE8E1] bg-[#FAF9F7] px-3 py-0.5 text-[11px] font-medium text-[#6E6A63]">
                        {formatDateDivider(msg.occurredAt)}
                      </span>
                    </div>
                  ) : null}
                  <ChatMessageRow
                    message={msg}
                    isHighlighted={highlightedMessageId === msg.id}
                    isReactionBarOpen={activeReactionMessageId === msg.id}
                    isReactionPickerExpanded={
                      activeReactionMessageId === msg.id && reactionPickerExpanded
                    }
                    reactionPlacement={reactionPlacement}
                    onOpenReactionBar={handleOpenReactionBar}
                    onToggleReactionPickerExpanded={handleToggleReactionPickerExpanded}
                    onCloseReactionBar={handleCloseReactionBar}
                    onToggleReaction={handleToggleMessageReaction}
                    onReply={handleSelectReply}
                    onJumpToMessage={handleJumpToMessage}
                    onRetry={(clientId) => void chat.retryMessage(clientId)}
                    resolveMediaUrl={chat.resolveMediaUrl}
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
              void chat.markReadToLatest()
            }}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full border border-[#0B0B0B] bg-[#0B0B0B] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-[0_6px_18px_rgba(11,11,11,0.20)] hover:bg-[#222222] cursor-pointer"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {unseenBelowCount === 1
                ? '1 new message'
                : `${unseenBelowCount} new messages`}
            </span>
          </button>
        ) : null}
      </div>

      {/* Bottom Composer */}
      <div className="relative shrink-0 border-t border-[#E5E2DC] bg-white px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
        {/* Solid Upward Composer Emoji Picker */}
        {composerEmojiOpen ? (
          <div
            ref={composerEmojiPopoverRef}
            className="absolute bottom-full left-3.5 mb-2 z-30 w-[min(324px,calc(100%-28px))]"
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
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[#E5E2DC] bg-[#FAF9F7] px-3 py-1.5 text-[11.5px] text-[#59554E]"
          >
            <span>{chat.reactionError}</span>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={chat.clearReactionError}
              className="shrink-0 text-[#6E6A63] hover:text-[#0B0B0B] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {/* Replying-To Preview Strip */}
        {replyingTo ? (
          <div
            data-testid="live-chat-reply-preview"
            className="mb-2 flex items-center gap-2.5 rounded-xl border border-[#E5E2DC] border-l-[3px] border-l-[#0B0B0B] bg-[#FAF9F7] px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] leading-tight">
                <span className="font-semibold text-[#0B0B0B]">
                  Replying to {formatReplySenderLabel(replyingTo)}
                </span>
                {formatReplyChannelBadge(replyingTo.channel) ? (
                  <span className="rounded-full border border-[#E5E2DC] bg-white px-1.5 py-[0.5px] text-[9.5px] font-medium text-[#6E6A63]">
                    {formatReplyChannelBadge(replyingTo.channel)}
                  </span>
                ) : null}
              </div>
              <p className="m-0 mt-0.5 truncate text-[12px] text-[#59554E]">
                {formatReplyPreviewText(replyingTo).text}
              </p>
            </div>
            <button
              type="button"
              aria-label="Cancel reply"
              data-testid="live-chat-cancel-reply"
              onClick={() => setReplyingTo(null)}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#6E6A63] hover:bg-[#EFECE6] hover:text-[#0B0B0B] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Attached Product Context Preview Strip */}
        {attachedProduct ? (
          <div
            data-testid="live-chat-attached-product"
            className="mb-2 flex items-center gap-2.5 rounded-xl border border-[#E5E2DC] bg-[#FAF9F7] px-2.5 py-2"
          >
            {sanitizeLiveChatUrl(attachedProduct.imageUrl) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={sanitizeLiveChatUrl(attachedProduct.imageUrl)!}
                alt={attachedProduct.title || 'Selected product'}
                width={40}
                height={40}
                referrerPolicy="no-referrer"
                className="h-10 w-10 shrink-0 rounded-lg object-cover bg-[#EFECE6]"
              />
            ) : (
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFECE6] text-[#0B0B0B]">
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-[12.5px] font-semibold text-[#0B0B0B]">
                {attachedProduct.title || 'Selected piece'}
              </p>
              {attachedProduct.priceLabel ? (
                <p className="m-0 truncate text-[11px] text-[#6E6A63]">
                  {attachedProduct.priceLabel}
                </p>
              ) : (
                <p className="m-0 truncate text-[11px] text-[#6E6A63]">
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
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#6E6A63] hover:bg-[#EFECE6] hover:text-[#0B0B0B] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Upload Error Notice */}
        {chat.uploadError ? (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-[11.5px] text-[#B91C1C]"
          >
            <span>{chat.uploadError}</span>
            <button
              type="button"
              aria-label="Dismiss upload error"
              onClick={chat.clearUploadError}
              className="shrink-0 text-[#B91C1C] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Pending Image Upload Previews */}
        {chat.pendingUploads.length > 0 ? (
          <div
            data-testid="live-chat-pending-uploads"
            className="mb-2 flex items-center gap-2 overflow-x-auto pb-1"
          >
            {chat.pendingUploads.map((item) => (
              <div
                key={item.localId}
                className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#F4F2EE]"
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
                      className="h-full bg-[#0B0B0B] transition-[width] duration-150"
                    />
                  </div>
                ) : null}
                {item.status === 'error' ? (
                  <span className="absolute inset-x-0 bottom-0 bg-[#B91C1C] py-0.5 text-center text-[9.5px] font-semibold text-white">
                    Failed
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={`Remove ${item.fileName}`}
                  onClick={() => chat.removePendingUpload(item.localId)}
                  className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0B0B0B] text-white cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {/* Input Row */}
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            onChange={handleFileChange}
            className="hidden"
            data-testid="live-chat-file-input"
          />
          <button
            type="button"
            aria-label="Attach photo"
            data-testid="live-chat-attach-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={chat.pendingUploads.length >= chat.maxAttachments}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F4F2EE] disabled:opacity-45 cursor-pointer"
          >
            <ImagePlus className="h-[18px] w-[18px]" strokeWidth={1.85} aria-hidden="true" />
          </button>

          <button
            ref={composerEmojiTriggerRef}
            type="button"
            aria-label="Add emoji"
            aria-expanded={composerEmojiOpen}
            aria-haspopup="dialog"
            data-testid="live-chat-emoji-btn"
            onClick={() => {
              setActiveReactionMessageId(null)
              setReactionPickerExpanded(false)
              setComposerEmojiOpen((open) => !open)
            }}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer ${
              composerEmojiOpen
                ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                : 'border-[#E5E2DC] bg-white text-[#0B0B0B] hover:bg-[#F4F2EE]'
            }`}
          >
            <Smile className="h-[18px] w-[18px]" strokeWidth={1.85} aria-hidden="true" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write a message…"
            aria-label="Message"
            data-testid="live-chat-input"
            className="max-h-[120px] min-h-[40px] flex-1 resize-none rounded-2xl border border-[#D9D5CD] bg-[#FAF9F7] px-3.5 py-2 text-[14px] leading-[1.45] text-[#0B0B0B] placeholder:text-[#8A867E] focus:border-[#0B0B0B] focus:bg-white focus:outline-none"
          />

          <button
            type="button"
            aria-label="Send message"
            data-testid="live-chat-send-btn"
            disabled={!canSend}
            onClick={() => void handleSend()}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white transition-colors hover:bg-[#222222] disabled:opacity-35 cursor-pointer"
          >
            <ArrowUp className="h-[18px] w-[18px]" strokeWidth={2.2} aria-hidden="true" />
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
