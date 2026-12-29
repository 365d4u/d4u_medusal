'use client'

import dynamic from 'next/dynamic'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ArrowUp,
  FileText,
  Headphones,
  ImageIcon,
  Mail,
  MessageCircle,
  MessagesSquare,
  PlayCircle,
  RefreshCw,
  Share2,
  Video,
  X,
} from 'lucide-react'
import {
  fetchChatHistory,
  type ChatChannel,
  type ChatEntry,
  type ChatHistory,
  type ChatThread,
} from '@/lib/account-api'
import { ChatReadError } from '@/lib/chat-retry'
import {
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import { StoreApiError } from '@/lib/store-api'
import { trackOpenContactWidget } from '@/lib/tracking'
import { ChannelGlyph, ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import { isLiveChatFeatureEnabled } from '@/lib/live-chat'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'

const OmniLiveChat = dynamic(
  () => import('@/components/live-chat/OmniLiveChat').then((mod) => mod.OmniLiveChat),
  { ssr: false }
)

const channels: Record<ChatChannel, string> = {
  all: 'All channels',
  live_chat: 'Live Chat',
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
  imessage: 'iMessage',
  email: 'Email',
  facebook: 'Facebook',
  apple_messages: 'Apple Messages',
}

const attachments = {
  image: [ImageIcon, 'Photo'],
  video: [Video, 'Video'],
  audio: [Headphones, 'Audio'],
  file: [FileText, 'File'],
  share: [Share2, 'Shared post'],
} as const

const date = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})
const time = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
})

function businessName(thread: ChatThread) {
  if (thread.channel === 'instagram') {
    const handle = thread.instagram_handle
    return handle && /^[a-zA-Z0-9._]{1,30}$/.test(handle) ? `@${handle}` : null
  }
  return thread.account_label || null
}

function threadLabel(thread: ChatThread, index?: number) {
  if (!thread.last_at) return channels[thread.channel]
  const day = date.format(new Date(thread.last_at))
  const name = businessName(thread)
  if (name || thread.channel === 'instagram') return `${name ?? channels.instagram} · ${day}`
  return index === undefined
    ? channels[thread.channel]
    : `Chat ${index + 1} · ${day}`
}

function BusinessAvatar({ channel, name }: { channel: ChatChannel; name: string }) {
  const [failed, setFailed] = useState(false)
  // Use the original inbox artwork only for the confirmed Instagram account.
  // Never resolve an avatar from a customer, employee or the current contact menu.
  if (channel === 'instagram' && name === '@custom365d' && !failed) {
    return (
      <img
        src="/images/chat-custom365d.jpg"
        alt=""
        width={24}
        height={24}
        className="size-6 shrink-0 rounded-full object-cover"
        decoding="async"
        onError={() => setFailed(true)}
      />
    )
  }
  const background = {
    all: 'bg-[#0b0b0b]',
    live_chat: 'bg-[#0b0b0b]',
    instagram: 'bg-[#AD326C]',
    whatsapp: 'bg-[#128C65]',
    facebook: 'bg-[#1877F2]',
    imessage: 'bg-[#1877D4]',
    apple_messages: 'bg-[#247C48]',
    email: 'bg-[#5B615F]',
  }[channel]
  return (
    <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full text-white ${background}`}>
      {channel === 'instagram' ? (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="1" y="1" width="14" height="14" rx="4" />
          <circle cx="8" cy="8" r="3.25" />
          <circle cx="12.25" cy="3.75" r="1" fill="currentColor" stroke="none" />
        </svg>
      ) : channel === 'whatsapp' ? <ChannelGlyph id="whatsapp" />
        : channel === 'email' ? <Mail size={14} />
        : channel === 'facebook' ? <span className="text-base font-bold leading-none">f</span>
        : <MessageCircle size={14} fill="currentColor" />}
    </span>
  )
}

function ChatMediaItem({
  file,
  mediaUrl,
}: {
  file: NonNullable<ChatEntry['media']>[number]
  mediaUrl: string | null
}) {
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [nearView, setNearView] = useState(false)
  const photo = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const { readOnlyPreview, onChatMediaError } = useOrderReadContext()
  useEffect(() => {
    const node = photo.current
    if (!node || nearView) return
    if (typeof IntersectionObserver === 'undefined') {
      setNearView(true)
      return
    }
    // Each private image requires a separate authenticated round trip. Don't
    // let a multi-photo message occupy every connection before it is in view.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(item => item.isIntersecting)) {
        setNearView(true)
        observer.disconnect()
      }
    }, { root: node.closest('[role="region"]'), rootMargin: '160px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [nearView, mediaUrl])
  const handleError = () => {
    setFailed(true)
    if (readOnlyPreview) onChatMediaError?.(file.key)
  }
  if (!mediaUrl) {
    const FallbackIcon = file.type === 'video' ? Video : ImageIcon
    return (
      <div
        data-testid="chat-media-unavailable"
        className="flex items-center gap-2 text-xs font-medium opacity-80"
      >
        <FallbackIcon size={16} aria-hidden />
        {file.type === 'video' ? 'Video unavailable' : 'Photo unavailable'}
      </div>
    )
  }
  if (failed) return (
    <button type="button" onClick={() => setFailed(false)} className="text-xs underline underline-offset-2 cursor-pointer">
      Retry {file.type === 'video' ? 'video' : 'photo'}
    </button>
  )
  if (file.type === 'video') return playing ? (
    <video
      preload="none"
      aria-label="Chat video"
      data-testid="chat-media-video"
      className="block w-64 max-w-full rounded-lg bg-black aspect-video object-contain"
      src={mediaUrl}
      controls
      playsInline
      autoPlay
      onError={handleError}
    />
  ) : (
    <button
      type="button"
      aria-label="Play video"
      data-testid="chat-media-video-play"
      onClick={() => setPlaying(true)}
      className="flex w-64 max-w-full aspect-video items-center justify-center gap-2 rounded-lg bg-[#262626] text-white cursor-pointer"
    >
      <PlayCircle size={24} aria-hidden />Play video
    </button>
  )
  return (
    <>
      <button
        ref={photo}
        type="button"
        aria-label="View photo"
        data-testid="chat-media-photo-btn"
        onClick={() => { setExpanded(true); dialog.current?.showModal() }}
        className="block cursor-zoom-in rounded-lg overflow-hidden bg-black/5"
      >
        {/* Private media must go through the authenticated route without the public image cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {nearView ? (
          <img
            decoding="async"
            src={mediaUrl}
            alt="Chat photo"
            loading="lazy"
            fetchPriority="low"
            width={224}
            height={168}
            referrerPolicy="no-referrer"
            data-testid="chat-media-photo"
            className="block w-56 max-w-full aspect-[4/3] object-contain"
            onError={handleError}
          />
        ) : <span className="block w-56 max-w-full aspect-[4/3]" aria-hidden />}
      </button>
      <dialog
        ref={dialog}
        aria-label="Full-size photo"
        data-testid="chat-media-lightbox"
        className="m-auto min-h-14 min-w-14 bg-transparent p-0 backdrop:bg-black/85"
        onClose={() => setExpanded(false)}
        onClick={() => dialog.current?.close()}
      >
        <button
          type="button"
          className="absolute right-2 top-2 rounded-full bg-black/75 p-2 text-white cursor-pointer"
          aria-label="Close photo"
          data-testid="chat-media-lightbox-close"
        >
          <X size={20} aria-hidden />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {expanded && (
          <img
            loading="lazy"
            decoding="async"
            src={mediaUrl}
            alt="Full-size photo"
            referrerPolicy="no-referrer"
            data-testid="chat-media-lightbox-img"
            onError={handleError}
            className="block max-w-[90vw] max-h-[88dvh] cursor-zoom-out object-contain"
          />
        )}
      </dialog>
    </>
  )
}

const Message = memo(function Message({
  message,
  threadKey,
  channel,
  business,
  isPreview,
  resolveMediaUrl,
}: {
  message: ChatEntry
  threadKey: string
  channel: ChatChannel
  business: string
  isPreview: boolean
  resolveMediaUrl: (key: string) => string | null
}) {
  const mine = message.side === 'customer'
  const attachment = message.attachment && attachments[message.attachment]
  const Icon = attachment && attachment[0]
  return (
    <div
      data-testid="chat-history-message"
      data-side={message.side}
      className={`flex flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}
    >
      <div className={`flex max-w-full items-center gap-2 text-[11px] text-[#656565] ${isPreview ? '' : 'max-md:px-1 max-md:text-[#78746C]'}`}>
        {!mine && !isPreview && <BusinessAvatar channel={channel} name={business} />}
        <span className={mine ? 'font-medium max-md:text-[#59554E]' : 'min-w-0 text-xs font-semibold text-[#333] [overflow-wrap:anywhere]'}>
          {mine ? (isPreview ? 'Customer' : 'You') : business}
        </span>
        {isPreview && message.channel && (
          <span data-testid="chat-message-channel" className="rounded border border-black/20 px-1.5 py-0.5 font-medium text-[#0b0b0b]">
            {channels[message.channel]}
          </span>
        )}
        <time dateTime={message.at} className="shrink-0 tabular-nums">
          {time.format(new Date(message.at))}
        </time>
      </div>
      <div
        className={isPreview
          ? `max-w-[90%] sm:max-w-[78%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed space-y-1.5 ${
              mine ? 'bg-[#0b0b0b] text-white rounded-tr-sm' : 'border border-black/15 bg-[#ffffff] text-[#0b0b0b] rounded-tl-sm'
            }`
          : `max-md:max-w-[88%] md:max-w-[78%] rounded-2xl px-4 py-2.5 max-md:text-[14px] max-md:leading-[1.5] md:text-sm md:leading-relaxed space-y-1.5 ${
              mine
                ? 'max-md:bg-[#0B0B0B] md:bg-[#111] text-white max-md:rounded-tr-[4px] md:rounded-tr-sm'
                : 'max-md:bg-[#F4F2EE] max-md:border max-md:border-[#EAE6DF] max-md:text-[#0B0B0B] max-md:rounded-tl-[4px] md:bg-[#F4F4F4] md:border-0 md:text-[#111] md:rounded-tl-sm'
            }`
        }
      >
        {message.media?.map((file) => (
          <ChatMediaItem
            key={`${threadKey}-${file.key}`}
            file={file}
            mediaUrl={resolveMediaUrl(file.key)}
          />
        ))}
        {!message.media?.length && Icon && attachment && (
          <div className="flex items-center gap-2 font-medium">
            <Icon size={16} aria-hidden />
            {attachment[1]}
            {(message.attachment === 'image' ||
              message.attachment === 'video') &&
              ' unavailable'}
          </div>
        )}
        {message.text && (
          <p dir="auto" className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {message.text}
          </p>
        )}
      </div>
    </div>
  )
})

const pageSize = 30
const windowSize = pageSize * 3
type Anchor = { node: HTMLElement; top: number }

// Keep a bubble in place when older rows are prepended or the opposite edge is trimmed.
function visibleAnchor(box: HTMLDivElement | null): Anchor | null {
  if (!box) return null
  const bounds = box.getBoundingClientRect()
  for (const node of box.querySelectorAll<HTMLElement>('[data-chat-row] > [data-side]')) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
      return { node, top: rect.top - bounds.top }
    }
  }
  return null
}

function MobileChatContactModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: (restoreFocus?: boolean) => void
}) {
  const panelId = useId()
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const opening = open && !wasOpenRef.current
    wasOpenRef.current = open
    if (opening) {
      trackOpenContactWidget('widget_open')
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onClose(true)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <>
      <div
        aria-hidden="true"
        data-testid="mobile-chat-contact-backdrop"
        onClick={() => onClose(true)}
        className="fixed inset-0 z-[54] bg-[#0B0B0B]/45 md:hidden d4u-overlay-animate"
      />
      <div
        data-testid="mobile-chat-contact-sheet"
        className="pointer-events-none fixed inset-x-0 z-[55] px-3 md:hidden"
        style={{ bottom: 'calc(88px + env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="pointer-events-auto relative mx-auto w-full max-w-[388px]">
          <button
            type="button"
            onClick={() => onClose(true)}
            aria-label="Close contact menu"
            data-testid="mobile-chat-contact-close"
            className="absolute top-3.5 right-3.5 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] transition-colors hover:bg-[#EFECE6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={2.1} aria-hidden="true" />
          </button>
          <ContactChannelMenuPanel
            id={panelId}
            heading="Contact us"
            trackingPlacement="floating_contact_widget"
            pageType="account"
            testIdPrefix="mobile-chat-contact"
            className="max-h-[min(72dvh,540px)] shadow-[0_18px_42px_rgba(11,11,11,0.22)]"
            onChannelSelect={() => onClose(false)}
            onMoreOptionsClick={() => trackOpenContactWidget('more_options')}
            onNavigateLinkClick={() => onClose(false)}
          />
        </div>
      </div>
    </>
  )
}

export function ChatContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const previewBuildMediaUrl = readCtx.buildChatMediaUrl
  const onPreviewAuthError = readCtx.onPreviewAuthError

  const [data, setData] = useState<ChatHistory | null>(null)
  const [windowStart, setWindowStart] = useState(0)
  const [busy, setBusy] = useState(true)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [contactOpen, setContactOpen] = useState(false)

  const contactTriggerRef = useRef<HTMLButtonElement | null>(null)
  const current = useRef<AbortController | null>(null)
  const requestSeq = useRef(0)
  const selectedRef = useRef<string | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const anchor = useRef<Anchor | null>(null)
  const lastScrollTop = useRef(0)
  const checkScroll = useRef<() => void>(() => {})

  selectedRef.current = data?.selected ?? null

  const resolveMediaUrl = useCallback(
    (key: string): string | null => {
      if (isPreview) {
        return previewBuildMediaUrl ? previewBuildMediaUrl(key) : null
      }
      return '/account/api/chat-history/media?key=' + encodeURIComponent(key)
    },
    [isPreview, previewBuildMediaUrl]
  )

  const closeContactSheet = useCallback((restoreFocus = false) => {
    setContactOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        contactTriggerRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  const openContactSheet = useCallback(() => {
    notifyContactMenuOpened('mobile_chat_history_contact')
    setContactOpen(true)
  }, [])

  useEffect(() => {
    if (isPreview) return
    return subscribeContactMenuOpened('mobile_chat_history_contact', () => {
      setContactOpen(false)
    })
  }, [isPreview])

  const load = useCallback(async (thread: string | null = null, earlier: string | null = null) => {
    if (earlier && current.current) return
    current.current?.abort()
    const request = new AbortController()
    current.current = request
    const seq = ++requestSeq.current

    // Clear old thread messages/media immediately when switching threads so stale data never lingers.
    if (earlier === null && thread !== null && thread !== selectedRef.current) {
      setWindowStart(0)
      setData(old =>
        old && old.threads.some(t => t.key === thread)
          ? { ...old, selected: thread, messages: [], earlier: null }
          : null
      )
    }

    setBusy(true)
    setRetry(0)
    setError('')
    setErrorCode(null)
    try {
      // Never let an incomplete preview context fall back to the customer endpoint.
      if (isPreview && !previewFetchImpl) {
        setData(null)
        onPreviewAuthError?.(403)
        return
      }
      const page = await fetchChatHistory(
        thread,
        earlier,
        request.signal,
        setRetry,
        previewFetchImpl
      )
      if (request.signal.aborted || seq !== requestSeq.current) return
      const previous = earlier && page.selected === thread ? visibleAnchor(transcript.current) : null
      anchor.current = previous
      // If the reader reversed direction during the request, keep the visible
      // bubble in the window even when the oldest page arrives late.
      const box = transcript.current
      const rows = previous && box ? box.querySelectorAll<HTMLElement>('[data-chat-row]') : null
      const keepTail = rows && rows.length === windowSize &&
        Number(rows[0].dataset.chatRow) - Number(previous?.node.parentElement?.dataset.chatRow) >= windowSize / 2
      setWindowStart(keepTail ? page.messages.length : 0)
      setData(old =>
        earlier && old && old.selected === page.selected && page.selected === thread
          ? { ...page, partial: old.partial || page.partial, messages: [...page.messages, ...old.messages] }
          : page
      )
    } catch (err) {
      if (request.signal.aborted || seq !== requestSeq.current) return
      const isAuthOrTerminal =
        err instanceof StoreApiError &&
        (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 409)
      if (isAuthOrTerminal || !(err instanceof ChatReadError && err.transient)) {
        setData(null)
      }
      if (
        err instanceof StoreApiError &&
        (err.status === 401 || (isPreview && err.status === 403))
      ) {
        if (isPreview) {
          onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
          return
        }
        return redirectToLogin('expired')
      }
      const code = err instanceof StoreApiError ? err.code : null
      setErrorCode(code)
      const reference = err instanceof ChatReadError ? ` Reference ${err.reference}.` : ''
      if (err instanceof StoreApiError && err.status === 403) {
        setError('Sign in with a verified email to view your chats.')
      } else if (err instanceof StoreApiError && err.status === 409) {
        setError(
          isPreview
            ? 'Multiple customer records share this email address, so chat history cannot be uniquely matched. No conversations are shown.'
            : 'We couldn’t match your chat history. Please contact support.'
        )
      } else if (err instanceof StoreApiError && err.status === 404 && code === 'CUSTOMER_NOT_FOUND') {
        setError('Customer record is no longer available.')
      } else if (err instanceof StoreApiError && err.status === 404 && code === 'CHAT_UNAVAILABLE') {
        setError('This conversation is no longer available. Select Refresh to reload chat history.')
      } else if (err instanceof StoreApiError && err.status === 429) {
        setError(
          isPreview
            ? 'Chat history is temporarily rate-limited. Please wait a moment before refreshing.'
            : 'Please wait a moment before refreshing your chats.'
        )
      } else {
        setError(
          (isPreview
            ? 'We couldn’t load chat history. Please try again shortly.'
            : 'We couldn’t load your chats. Please try again shortly.') + reference
        )
      }
    } finally {
      if (current.current === request) current.current = null
      if (!request.signal.aborted && seq === requestSeq.current) setBusy(false)
    }
  }, [isPreview, onPreviewAuthError, previewFetchImpl, redirectToLogin])

  useEffect(() => {
    setData(null)
    setError('')
    setErrorCode(null)
    void load()
    return () => {
      current.current?.abort()
    }
  }, [customer.id, load])
  useLayoutEffect(() => {
    const box = transcript.current
    const previous = anchor.current
    anchor.current = null
    if (!box || !data) return
    if (previous && box.contains(previous.node)) {
      box.scrollTop += previous.node.getBoundingClientRect().top - box.getBoundingClientRect().top - previous.top
    } else {
      box.scrollTop = box.scrollHeight
    }
    lastScrollTop.current = box.scrollTop
    // Browsers can coalesce fast scrolls to the same edge into one event. Check
    // once against the restored position, including during keyboard scrolling.
    if (previous) {
      const frame = window.requestAnimationFrame(() => checkScroll.current())
      return () => window.cancelAnimationFrame(frame)
    }
  }, [data, windowStart])

  const selected = data?.threads.find((t) => t.key === data.selected)
  const business = selected ? businessName(selected) ?? channels[selected.channel] : ''
  const threads = data?.threads.filter((t) => t.channel === selected?.channel) ?? []
  const available = useMemo(
    () => [...new Set(data?.threads.map((t) => t.channel) ?? [])],
    [data]
  )
  const channelCounts = useMemo(() => {
    const map = new Map<ChatChannel, number>()
    for (const thread of data?.threads ?? []) {
      map.set(thread.channel, (map.get(thread.channel) ?? 0) + 1)
    }
    return map
  }, [data])

  const hasEarlier = windowStart > 0 || !!data?.earlier
  const lastStart = Math.max(0, (data?.messages.length ?? 0) - windowSize)
  const hasNewer = windowStart < lastStart
  function movePage(older: boolean) {
    if (!data || !selected || busy || current.current || anchor.current) return
    if (older && windowStart === 0) {
      if (data.earlier) void load(selected.key, data.earlier)
      return
    }
    const next = older ? Math.max(0, windowStart - pageSize) : Math.min(lastStart, windowStart + pageSize)
    if (next === windowStart) return
    anchor.current = visibleAnchor(transcript.current)
    setWindowStart(next)
  }
  function onTranscriptScroll() {
    const box = transcript.current
    if (!box) return
    const delta = box.scrollTop - lastScrollTop.current
    lastScrollTop.current = box.scrollTop
    // Do not page on initial layout, on a failed request, or in a hidden view.
    if (error || !box.clientHeight || box.scrollHeight <= box.clientHeight) return
    if (delta < 0 && box.scrollTop <= Math.max(240, box.clientHeight) && hasEarlier) movePage(true)
    if (delta > 0 && box.scrollHeight - box.clientHeight - box.scrollTop <= 240 && hasNewer) movePage(false)
  }
  useLayoutEffect(() => { checkScroll.current = onTranscriptScroll })
  const newerButton = hasNewer && (
    <button
      type="button"
      disabled={busy}
      onClick={() => movePage(false)}
      className="mx-auto flex items-center gap-1 py-2 text-xs font-medium underline underline-offset-4 cursor-pointer"
    >
      Newer messages
    </button>
  )
  const messages = data && selected && data.messages.slice(windowStart, windowStart + windowSize).map((m, i) => {
    const index = windowStart + i
    // Count from the newest end so prepending never remounts an existing photo or video.
    const position = data.messages.length - index
    const day = date.format(new Date(m.at))
    return (
      <div key={`${selected.key}-${m.at}-${position}`} data-chat-row={position}>
        {(!i || date.format(new Date(data.messages[index - 1].at)) !== day) && (
          <>
            {!isPreview && (
              <div className="mb-3.5 max-md:[@media(max-height:480px)]:mb-2 flex justify-center md:hidden">
                <span className="rounded-full border border-[#ECE8E1] bg-[#F7F6F3] px-3 py-0.5 text-[11px] font-medium text-[#6E6A63]">
                  {day}
                </span>
              </div>
            )}
            <p className={isPreview
              ? 'mb-4 text-center text-xs text-[#666]'
              : 'hidden md:block mb-4 text-center text-xs text-[#666]'
            }>
              {day}
            </p>
          </>
        )}
        <Message
          message={m}
          threadKey={selected.key}
          channel={selected.channel}
          business={isPreview && m.channel ? '365D4U Support' : business}
          isPreview={isPreview}
          resolveMediaUrl={resolveMediaUrl}
        />
      </div>
    )
  })

  // Keep the read-only layout independent of storefront contact actions and mobile navigation.
  if (isPreview) {
    return (
      <div className="space-y-5 min-w-0 bg-[#ffffff] text-[#0b0b0b]" aria-busy={busy} data-testid="account-chat-history">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold">Chat History</h1>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            data-testid="chat-refresh-btn"
            onClick={() => void load(data?.selected ?? null)}
          >
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} aria-hidden />Refresh
          </Button>
        </div>
        {error && (
          <div data-testid="chat-error-alert" data-error-code={errorCode ?? ''}>
            <Alert variant="warning">{error}</Alert>
          </div>
        )}
        {busy && retry > 0 && <p role="status" className="text-sm text-[#595959]">Reconnecting to chats…</p>}
        {!data ? (
          busy && !retry && <p role="status" className="text-sm text-[#595959]">Loading chats…</p>
        ) : data.empty_reason === 'chat_not_configured' ? (
          <p role="status" className="py-12 text-center text-sm">Chat history is unavailable because Live Chat is not configured.</p>
        ) : data.empty_reason === 'missing_customer_email' ? (
          <div
            data-testid="preview-chat-missing-email"
            className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-5 py-10 text-center space-y-2"
          >
            <MessagesSquare size={26} className="mx-auto text-[#595959]" aria-hidden />
            <p className="text-sm font-semibold text-[#0B0B0B]">No customer email on file</p>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[#595959]">
              Chat history is matched by customer email. This customer does not have a valid email address, so no conversations were queried.
            </p>
          </div>
        ) : !selected ? (
          <div
            data-testid="chat-empty-state"
            className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] px-4 py-12 text-center text-sm"
          >
            <MessagesSquare size={26} className="mx-auto mb-3" aria-hidden />
            No conversations yet.
          </div>
        ) : (
          <>
            {data.partial && <p role="status" className="text-sm">Some channel history is unavailable. Refresh to try again.</p>}
            <div className="flex flex-wrap gap-2" role="group" aria-label="Chat channels" data-testid="chat-channels">
              {available.map(channel => (
                <button
                  key={channel}
                  type="button"
                  aria-pressed={selected.channel === channel}
                  data-testid={`chat-channel-${channel}`}
                  disabled={busy}
                  onClick={() => void load(data.threads.find(t => t.channel === channel)?.key ?? null)}
                  className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors cursor-pointer ${
                    channel === selected.channel ? 'border-[#0b0b0b] bg-[#0b0b0b] text-white' : 'border-[#DDD] bg-[#FFFFFF] hover:border-black'
                  }`}
                >
                  {channels[channel]}
                </button>
              ))}
            </div>
            <div className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#E5E2DC]">
                {threads.length > 1 ? (
                  <select
                    className="max-w-full rounded-md border border-[#DDD] bg-[#FFFFFF] px-2 py-1.5 text-sm"
                    aria-label="Conversation"
                    data-testid="chat-thread-select"
                    disabled={busy}
                    value={selected.key}
                    onChange={event => void load(event.target.value)}
                  >
                    {threads.map((t, index) => <option key={t.key} value={t.key}>
                      {threadLabel(t, index)}
                    </option>)}
                  </select>
                ) : <span className="text-sm font-semibold">{threadLabel(selected)}</span>}
                <span className="text-xs text-[#666]" data-testid="chat-readonly-indicator">Read only</span>
              </div>
              <div
                ref={transcript}
                style={{overflowAnchor:'none'}}
                onScroll={onTranscriptScroll}
                tabIndex={0}
                role="region"
                aria-label="Messages"
                data-testid="chat-transcript"
                className="h-[min(58dvh,560px)] min-h-64 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6"
              >
                {hasEarlier && (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="chat-earlier-btn"
                    onClick={() => movePage(true)}
                    className="mx-auto flex items-center gap-1 py-2 text-xs font-medium underline underline-offset-4 cursor-pointer"
                  >
                    <ArrowUp size={13} aria-hidden />{busy ? 'Loading…' : 'Earlier messages'}
                  </button>
                )}
                {!busy && !data.messages.length && !data.partial && (
                  <p data-testid="chat-empty-state" className="py-8 text-center text-sm">
                    {data.earlier ? 'No matches in this page. Check earlier messages.' :
                      selected.channel === 'all' ? 'No conversations yet.' : 'No messages on this channel.'}
                  </p>
                )}
                {busy && data.messages.length === 0 ? (
                  <p role="status" className="text-center text-sm text-[#595959] py-8">
                    Loading messages…
                  </p>
                ) : (
                  messages
                )}
                {newerButton}
              </div>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="account-chat-history-root"
      className="min-w-0 max-md:bg-white md:space-y-5"
      aria-busy={busy}
    >
      {/* Mobile (< 768px) Compact Solid Message Header | Desktop (>= 768px) Exact Baseline Heading (36px) */}
      <div
        data-testid="chat-history-header"
        className="flex items-center justify-between gap-2 max-md:gap-2.5 max-md:border-b max-md:border-[#E5E2DC] max-md:bg-white max-md:px-4 max-md:py-3 max-md:[@media(max-height:480px)]:py-1.5"
      >
        <div className="min-w-0">
          <h1 className="m-0 max-md:text-[18px] max-md:[@media(max-height:480px)]:text-[16px] max-md:font-bold max-md:leading-tight max-md:tracking-[-0.02em] max-md:text-[#0B0B0B] md:font-serif-luxury md:text-4xl md:font-semibold">
            Chat History
          </h1>
          <p
            data-testid="mobile-chat-header-subtitle"
            className="m-0 mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] leading-tight text-[#6E6A63] md:hidden max-md:[@media(max-height:480px)]:hidden"
          >
            <span
              aria-hidden="true"
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[#C5A059]"
            />
            <span className="truncate">
              Synced · Read only{customer.email ? ` · ${customer.email}` : ''}
            </span>
          </p>
        </div>

        {/* Mobile compact Refresh icon + Contact us pill */}
        <div className="flex shrink-0 items-center gap-2 md:hidden">
          <button
            type="button"
            disabled={busy}
            onClick={() => void load(data?.selected)}
            aria-label="Refresh"
            data-testid="mobile-chat-refresh-button"
            className="inline-flex h-[34px] w-[34px] max-md:[@media(max-height:480px)]:h-[30px] max-md:[@media(max-height:480px)]:w-[30px] items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F7F6F3] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
          >
            <RefreshCw
              size={15}
              className={busy ? 'animate-spin' : ''}
              aria-hidden
            />
          </button>
          <button
            ref={contactTriggerRef}
            type="button"
            onClick={openContactSheet}
            aria-expanded={contactOpen}
            aria-haspopup="dialog"
            data-testid="mobile-chat-contact-trigger"
            className="inline-flex h-[34px] max-md:[@media(max-height:480px)]:h-[30px] items-center gap-1.5 rounded-full bg-[#0B0B0B] px-3.5 max-md:[@media(max-height:480px)]:px-3 text-[12px] font-semibold text-white transition-colors hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-1 cursor-pointer"
          >
            <MessageCircle size={13.5} strokeWidth={2.1} aria-hidden />
            <span>Contact us</span>
          </button>
        </div>

        {/* Desktop exact baseline Refresh button */}
        <div className="hidden md:block">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => void load(data?.selected)}
          >
            <RefreshCw
              size={14}
              className={busy ? 'animate-spin' : ''}
              aria-hidden
            />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="max-md:px-4 max-md:pt-3">
          <Alert variant="warning">{error}</Alert>
        </div>
      )}

      {busy && retry > 0 && (
        <p
          role="status"
          className="text-sm text-[#595959] max-md:px-4 max-md:pt-3"
        >
          Reconnecting to your chats…
        </p>
      )}

      {!data ? (
        busy &&
        !retry && (
          <p
            role="status"
            className="text-sm text-[#595959] max-md:px-4 max-md:py-8"
          >
            Loading chats…
          </p>
        )
      ) : !selected ? (
        <>
          {/* Mobile (< 768px) Warm-Stone Empty State + Contact CTA */}
          <div className="px-4 py-6 pb-[calc(116px+env(safe-area-inset-bottom,0px))] md:hidden">
            <div
              data-testid="chat-history-empty-state"
              className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-5 py-10 text-center"
            >
              <span className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B]">
                <MessagesSquare size={20} aria-hidden />
              </span>
              <p className="m-0 text-[15px] font-semibold text-[#0B0B0B]">
                No conversations yet.
              </p>
              <p className="mx-auto mt-1.5 mb-0 max-w-xs text-[13px] leading-relaxed text-[#6E6A63]">
                Start a conversation with our concierge on Instagram, WhatsApp,
                iMessage, or Email.
              </p>
              <div className="mt-5">
                <button
                  type="button"
                  onClick={openContactSheet}
                  data-testid="mobile-chat-empty-contact-cta"
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#222222] cursor-pointer"
                >
                  <MessageCircle size={15} strokeWidth={2} aria-hidden />
                  <span>Contact us</span>
                </button>
              </div>
            </div>
          </div>

          {/* Desktop (>= 768px) Verbatim Baseline Empty State */}
          <div className="hidden md:block rounded-xl border border-[#E5E5E5] px-4 py-12 text-center text-sm">
            <MessagesSquare size={26} className="mx-auto mb-3" aria-hidden />
            No conversations yet.
          </div>
        </>
      ) : (
        <>
          {/* Compact Channel Switcher Pill Strip (mobile counts) | Desktop Baseline Pills */}
          <div
            data-testid="chat-history-channels-bar"
            className="flex gap-2 max-md:items-center max-md:overflow-x-auto max-md:border-b max-md:border-[#EFECE6] max-md:bg-white max-md:px-4 max-md:py-2.5 max-md:[@media(max-height:480px)]:py-1.5 md:flex-wrap"
            role="group"
            aria-label="Chat channels"
          >
            {available.map((channel) => {
              const isSelected = channel === selected.channel
              const count = channelCounts.get(channel) ?? 0
              return (
                <button
                  key={channel}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={busy}
                  onClick={() =>
                    void load(
                      data.threads.find((t) => t.channel === channel)?.key
                    )
                  }
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border max-md:px-3.5 max-md:py-1.5 max-md:text-[13px] max-md:[@media(max-height:480px)]:px-3 max-md:[@media(max-height:480px)]:py-1 max-md:[@media(max-height:480px)]:text-[12px] md:px-4 md:py-2 md:text-sm font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'max-md:border-[#0B0B0B] max-md:bg-[#0B0B0B] md:border-[#111] md:bg-[#111] text-white'
                      : 'max-md:border-[#E5E2DC] max-md:bg-white max-md:text-[#4A463F] max-md:hover:border-[#0B0B0B] max-md:hover:text-[#0B0B0B] md:border-[#DDD] md:hover:border-black'
                  }`}
                >
                  <span>{channels[channel]}</span>
                  {count > 0 ? (
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 text-[10.5px] font-semibold leading-none tabular-nums md:hidden ${
                        isSelected
                          ? 'bg-white/20 text-white'
                          : 'bg-[#F4F2EE] text-[#59554E]'
                      }`}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>

          {/* Conversation Container: Edge-to-edge native message stream on mobile, exact baseline card on desktop */}
          <div className="max-md:bg-white md:rounded-xl md:border md:border-[#E5E5E5] md:overflow-hidden">
            {/* Slim Thread Context Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 max-md:py-2 max-md:[@media(max-height:480px)]:py-1 max-md:bg-[#FAF9F7] border-b max-md:border-[#EFECE6] md:py-3 md:border-[#E5E5E5]">
              {threads.length > 1 ? (
                <select
                  className="max-w-full rounded-md border max-md:border-[#E5E2DC] max-md:bg-white max-md:px-2.5 max-md:py-1 max-md:text-[13px] max-md:[@media(max-height:480px)]:py-0.5 max-md:[@media(max-height:480px)]:text-[12px] max-md:font-medium max-md:text-[#0B0B0B] md:border-[#DDD] md:px-2 md:py-1.5 md:text-sm"
                  aria-label="Conversation"
                  disabled={busy}
                  value={selected.key}
                  onChange={(event) => void load(event.target.value)}
                >
                  {threads.map((t, index) => (
                    <option key={t.key} value={t.key}>
                      {threadLabel(t, index)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="max-md:text-[12.5px] max-md:[@media(max-height:480px)]:text-[11.5px] md:text-sm font-semibold max-md:text-[#0B0B0B]">
                  {threadLabel(selected)}
                </span>
              )}
              <span className="max-md:text-[11px] max-md:font-medium max-md:text-[#78746C] md:text-xs md:text-[#666]">
                Read only
              </span>
            </div>

            {/* Maximized Scrollable Message Stream: Adapts to portrait (390x844) & short landscape (667x375) cleanly above 5-tab bar */}
            <div
              ref={transcript}
              style={{overflowAnchor:'none'}}
              onScroll={onTranscriptScroll}
              tabIndex={0}
              role="region"
              aria-label="Messages"
              data-testid="chat-history-transcript"
              className="max-md:h-[max(148px,calc(100dvh-var(--d4u-header-height,57px)-138px))] max-md:[@media(max-height:480px)]:h-[max(96px,calc(100dvh-var(--d4u-header-height,57px)-192px-env(safe-area-inset-bottom,0px)))] max-md:min-h-0 max-md:bg-white max-md:px-4 max-md:pt-4 max-md:pb-[calc(104px+env(safe-area-inset-bottom,0px))] max-md:[@media(max-height:480px)]:pt-2.5 max-md:[@media(max-height:480px)]:pb-3 max-md:[@media(max-height:480px)]:space-y-2.5 md:h-[min(58dvh,560px)] md:min-h-64 md:p-6 space-y-4 overflow-y-auto overscroll-contain"
            >
              {hasEarlier && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => movePage(true)}
                  className="mx-auto flex items-center gap-1 max-md:gap-1.5 max-md:rounded-full max-md:border max-md:border-[#E5E2DC] max-md:bg-[#F7F6F3] max-md:px-3.5 max-md:py-1.5 max-md:text-[#0B0B0B] max-md:hover:bg-[#EFECE6] md:py-2 md:underline md:underline-offset-4 text-xs font-medium cursor-pointer"
                >
                  <ArrowUp size={13} aria-hidden />
                  {busy ? 'Loading…' : 'Earlier messages'}
                </button>
              )}

              {messages}
              {newerButton}

              {/* End-of-archive indicator cleanly visible above mobile 5-tab bar (hidden on short landscape to protect last-bubble visibility) */}
              <div hidden={hasNewer}
                data-testid="mobile-chat-end-note"
                className="pt-2 text-center md:hidden max-md:[@media(max-height:480px)]:hidden"
              >
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#EFECE6] bg-[#FAF9F7] px-3 py-1 text-[11px] text-[#78746C]">
                  Synced {channels[selected.channel]} archive · Tap Contact us to message
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      <MobileChatContactModal open={contactOpen} onClose={closeContactSheet} />
    </div>
  )
}

export function AccountChatHistory({ ctx }: { ctx?: AccountShellContext } = {}) {
  const readCtx = useOrderReadContext()
  const rawLiveChat = useOptionalLiveChat()
  const liveChat = isLiveChatFeatureEnabled() ? rawLiveChat : null

  // Strictly isolate read-only staff preview and default-off feature flag from Live Chat.
  const renderLiveOrHistory = (shellCtx: AccountShellContext) => {
    if (!readCtx.readOnlyPreview && liveChat?.enabled) {
      return (
        <div data-testid="account-chat-history-live" className="min-w-0 md:space-y-4">
          <div className="hidden md:flex items-center justify-between gap-2">
            <h1 className="m-0 font-serif-luxury text-4xl font-semibold text-[#0B0B0B]">
              Messages
            </h1>
          </div>
          <OmniLiveChat
            variant="page"
            tokenManager={liveChat.tokenManager}
            enabled={liveChat.enabled}
            initialProductContext={liveChat.pendingProductContext}
            onProductContextConsumed={liveChat.clearPendingProductContext}
            onUnreadCountChange={liveChat.setUnreadCount}
            onSessionInvalid={() => {
              liveChat.markSessionExpired()
              shellCtx.redirectToLogin('expired')
            }}
          />
        </div>
      )
    }
    return <ChatContent ctx={shellCtx} />
  }

  if (ctx) {
    return renderLiveOrHistory(ctx)
  }
  return (
    <AccountShell activeTab="chat-history" hideMobileChrome>
      {(shellCtx) => renderLiveOrHistory(shellCtx)}
    </AccountShell>
  )
}
