'use client'

import {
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
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { AccountShell, type AccountShellContext } from './AccountShell'

const channels: Record<ChatChannel, string> = {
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

function threadLabel(thread: ChatThread, index?: number) {
  const day = date.format(new Date(thread.last_at))
  if (thread.channel === 'instagram') {
    const name = thread.instagram_handle
      ? `@${thread.instagram_handle}`
      : channels.instagram
    return `${name} · ${day}`
  }
  return index === undefined
    ? channels[thread.channel]
    : `Chat ${index + 1} · ${day}`
}

function ChatMediaItem({
  file,
}: {
  file: NonNullable<ChatEntry['media']>[number]
}) {
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const src = '/account/api/chat-history/media?key=' + encodeURIComponent(file.key)
  if (failed)
    return (
      <button
        type="button"
        onClick={() => setFailed(false)}
        className="text-xs underline underline-offset-2"
      >
        Retry {file.type === 'video' ? 'video' : 'photo'}
      </button>
    )
  if (file.type === 'video')
    return playing ? (
      <video
        aria-label="Chat video"
        className="block w-64 max-w-full rounded-lg bg-black aspect-video object-contain"
        src={src}
        controls
        playsInline
        autoPlay
        onError={() => setFailed(true)}
      />
    ) : (
      <button
        type="button"
        aria-label="Play video"
        onClick={() => setPlaying(true)}
        className="flex w-64 max-w-full aspect-video items-center justify-center gap-2 rounded-lg bg-[#262626] text-white"
      >
        <PlayCircle size={24} aria-hidden />
        Play video
      </button>
    )
  return (
    <>
      <button
        type="button"
        aria-label="View photo"
        onClick={() => {
          setExpanded(true)
          dialog.current?.showModal()
        }}
        className="block cursor-zoom-in rounded-lg overflow-hidden bg-black/5"
      >
        {/* Private media must go through the authenticated route without the public image cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt="Chat photo"
          loading="lazy"
          width={224}
          height={168}
          referrerPolicy="no-referrer"
          className="block w-56 max-w-full aspect-[4/3] object-contain"
          onError={() => setFailed(true)}
        />
      </button>
      <dialog
        ref={dialog}
        aria-label="Full-size photo"
        className="m-auto bg-transparent p-0 backdrop:bg-black/85"
        onClose={() => setExpanded(false)}
        onClick={() => dialog.current?.close()}
      >
        <button
          type="button"
          className="absolute right-2 top-2 rounded-full bg-black/75 p-2 text-white"
          aria-label="Close photo"
        >
          <X size={20} aria-hidden />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {expanded && (
          <img
            src={src}
            alt="Full-size photo"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="block max-w-[90vw] max-h-[88dvh] cursor-zoom-out object-contain"
          />
        )}
      </dialog>
    </>
  )
}

function Message({ message }: { message: ChatEntry }) {
  const mine = message.side === 'customer'
  const attachment = message.attachment && attachments[message.attachment]
  const Icon = attachment && attachment[0]
  return (
    <div
      data-testid="chat-history-message"
      data-side={message.side}
      className={`flex flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}
    >
      <div className="flex items-center gap-2 px-1 text-[11px] text-[#78746C]">
        <span className="font-medium text-[#59554E]">
          {mine ? 'You' : '365D4U Support'}
        </span>
        <time dateTime={message.at} className="tabular-nums">
          {time.format(new Date(message.at))}
        </time>
      </div>
      <div
        className={`max-w-[88%] sm:max-w-[78%] rounded-2xl px-4 py-2.5 text-[14px] leading-[1.5] space-y-1.5 ${
          mine
            ? 'bg-[#0B0B0B] text-white rounded-tr-[4px]'
            : 'bg-[#F4F2EE] border border-[#EAE6DF] text-[#0B0B0B] rounded-tl-[4px]'
        }`}
      >
        {message.media?.map((file) => (
          <ChatMediaItem key={file.key} file={file} />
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

function ChatContent({ ctx: { customer, redirectToLogin } }: { ctx: AccountShellContext }) {
  const [data, setData] = useState<ChatHistory | null>(null)
  const [busy, setBusy] = useState(true)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [contactOpen, setContactOpen] = useState(false)

  const current = useRef<AbortController | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const previousPosition = useRef<number | null>(null)
  const contactTriggerRef = useRef<HTMLButtonElement | null>(null)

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
    return subscribeContactMenuOpened('mobile_chat_history_contact', () => {
      setContactOpen(false)
    })
  }, [])

  const load = useCallback(
    async (thread: string | null = null, earlier: string | null = null) => {
      current.current?.abort()
      const request = new AbortController()
      current.current = request
      setBusy(true)
      setRetry(0)
      setError('')
      try {
        const page = await fetchChatHistory(
          thread,
          earlier,
          request.signal,
          setRetry
        )
        if (request.signal.aborted) return
        const box = transcript.current
        previousPosition.current =
          earlier && box ? box.scrollHeight - box.scrollTop : null
        setData((old) =>
          earlier && old && old.selected === page.selected && page.selected === thread
            ? { ...page, messages: [...page.messages, ...old.messages] }
            : page
        )
      } catch (err) {
        if (request.signal.aborted) return
        if (!(err instanceof ChatReadError && err.transient)) setData(null)
        if (err instanceof StoreApiError && err.status === 401)
          return redirectToLogin('expired')
        const reference = err instanceof ChatReadError ? ` Reference ${err.reference}.` : ''
        setError(
          err instanceof StoreApiError && err.status === 403
            ? 'Sign in with a verified email to view your chats.'
            : err instanceof StoreApiError && err.status === 409
              ? 'We couldn’t match your chat history. Please contact support.'
              : err instanceof StoreApiError && err.status === 429
                ? 'Please wait a moment before refreshing your chats.'
                : 'We couldn’t load your chats. Please try again shortly.' + reference
        )
      } finally {
        if (!request.signal.aborted) setBusy(false)
      }
    },
    [redirectToLogin]
  )

  useEffect(() => {
    void load()
    return () => current.current?.abort()
  }, [load])

  useLayoutEffect(() => {
    const box = transcript.current
    if (box && data) {
      box.scrollTop = box.scrollHeight - (previousPosition.current ?? 0)
    }
  }, [data])

  const selected = data?.threads.find((t) => t.key === data.selected)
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

  return (
    <div
      data-testid="account-chat-history-root"
      className="min-w-0 bg-white md:space-y-5"
      aria-busy={busy}
    >
      {/* Mobile (< 768px) Compact Solid Message Header | Desktop (>= 768px) Classic Heading */}
      <div
        data-testid="chat-history-header"
        className="flex items-center justify-between gap-2.5 border-b border-[#E5E2DC] bg-white px-4 py-3 md:border-b-0 md:px-0 md:py-0"
      >
        <div className="min-w-0">
          <h1 className="m-0 text-[18px] font-bold leading-tight tracking-[-0.02em] text-[#0B0B0B] md:font-serif-luxury md:text-3xl lg:text-4xl md:font-semibold">
            Chat History
          </h1>
          <p
            data-testid="mobile-chat-header-subtitle"
            className="m-0 mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] leading-tight text-[#6E6A63] md:hidden"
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
            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F7F6F3] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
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
            className="inline-flex h-[34px] items-center gap-1.5 rounded-full bg-[#0B0B0B] px-3.5 text-[12px] font-semibold text-white transition-colors hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-1 cursor-pointer"
          >
            <MessageCircle size={13.5} strokeWidth={2.1} aria-hidden />
            <span>Contact us</span>
          </button>
        </div>

        {/* Desktop classic Refresh button */}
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
        <div className="px-4 pt-3 md:px-0 md:pt-0">
          <Alert variant="warning">{error}</Alert>
        </div>
      )}

      {busy && retry > 0 && (
        <p
          role="status"
          className="px-4 pt-3 text-sm text-[#595959] md:px-0 md:pt-0"
        >
          Reconnecting to your chats…
        </p>
      )}

      {!data ? (
        busy &&
        !retry && (
          <p
            role="status"
            className="px-4 py-8 text-sm text-[#595959] md:px-0 md:py-0"
          >
            Loading chats…
          </p>
        )
      ) : !selected ? (
        <div className="px-4 py-6 pb-[calc(116px+env(safe-area-inset-bottom,0px))] md:px-0 md:py-0 md:pb-0">
          <div
            data-testid="chat-history-empty-state"
            className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] px-5 py-10 text-center md:rounded-xl md:border-[#E5E5E5] md:bg-white md:py-12"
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
            <div className="mt-5 md:hidden">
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
      ) : (
        <>
          {/* Compact Channel Switcher Pill Strip (with subtle count badges on mobile) */}
          <div
            data-testid="chat-history-channels-bar"
            className="flex items-center gap-2 overflow-x-auto border-b border-[#EFECE6] bg-white px-4 py-2.5 md:flex-wrap md:overflow-visible md:border-b-0 md:px-0 md:py-0"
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
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer md:px-4 md:py-2 md:text-sm ${
                    isSelected
                      ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                      : 'border-[#E5E2DC] bg-white text-[#4A463F] hover:border-[#0B0B0B] hover:text-[#0B0B0B] md:border-[#DDD] md:text-[#111]'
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

          {/* Conversation Container: Edge-to-edge native message stream on mobile, classic bordered card on desktop */}
          <div className="bg-white md:rounded-xl md:border md:border-[#E5E5E5] md:overflow-hidden">
            {/* Slim Thread Context Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE6] bg-[#FAF9F7] px-4 py-2 md:border-[#E5E5E5] md:bg-white md:py-3">
              {threads.length > 1 ? (
                <select
                  className="max-w-full rounded-lg border border-[#E5E2DC] bg-white px-2.5 py-1 text-[13px] font-medium text-[#0B0B0B] md:rounded-md md:border-[#DDD] md:px-2 md:py-1.5 md:text-sm"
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
                <span className="text-[12.5px] font-semibold text-[#0B0B0B] md:text-sm">
                  {threadLabel(selected)}
                </span>
              )}
              <span className="text-[11px] font-medium text-[#78746C] md:text-xs md:text-[#666]">
                Read only
              </span>
            </div>

            {/* Maximized Scrollable Message Stream with Safe Bottom Clearance Above Mobile 5-Tab Bar */}
            <div
              ref={transcript}
              tabIndex={0}
              role="region"
              aria-label="Messages"
              data-testid="chat-history-transcript"
              className="h-[calc(100dvh-204px)] min-h-[360px] space-y-4 overflow-y-auto overscroll-contain bg-white px-4 pt-4 pb-[calc(116px+env(safe-area-inset-bottom,0px))] md:h-[min(58dvh,560px)] md:min-h-64 md:p-6 md:pb-6"
            >
              {data.earlier && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void load(selected.key, data.earlier)}
                  className="mx-auto flex items-center gap-1.5 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-1.5 text-xs font-medium text-[#0B0B0B] transition-colors hover:bg-[#EFECE6] md:border-0 md:bg-transparent md:px-0 md:py-2 md:underline md:underline-offset-4 cursor-pointer"
                >
                  <ArrowUp size={13} aria-hidden />
                  Earlier messages
                </button>
              )}

              {data.messages.map((m, i) => {
                const day = date.format(new Date(m.at))
                return (
                  <div key={m.at + '-' + i}>
                    {(!i ||
                      date.format(new Date(data.messages[i - 1].at)) !== day) && (
                      <div className="mb-3.5 flex justify-center">
                        <span className="rounded-full border border-[#ECE8E1] bg-[#F7F6F3] px-3 py-0.5 text-[11px] font-medium text-[#6E6A63] md:border-0 md:bg-transparent md:px-0 md:py-0 md:text-xs md:text-[#666]">
                          {day}
                        </span>
                      </div>
                    )}
                    <Message message={m} />
                  </div>
                )
              })}

              {/* End-of-archive indicator cleanly visible above mobile 5-tab bar */}
              <div
                data-testid="mobile-chat-end-note"
                className="pt-2 text-center md:hidden"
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

export function AccountChatHistory() {
  return (
    <AccountShell activeTab="chat-history" hideMobileChrome>
      {(ctx) => <ChatContent ctx={ctx} />}
    </AccountShell>
  )
}
