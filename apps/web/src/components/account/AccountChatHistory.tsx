'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp, FileText, Headphones, ImageIcon, MessagesSquare, RefreshCw, Share2, Video, PlayCircle, X,
} from 'lucide-react'
import { fetchChatHistory, type ChatChannel, type ChatEntry, type ChatHistory, type ChatThread } from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { ChatReadError } from '@/lib/chat-retry'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'
import { Button } from '@/components/ui/Button'
import { Alert } from '@/components/ui/Alert'

const channels: Record<ChatChannel, string> = {
  instagram: 'Instagram', whatsapp: 'WhatsApp', imessage: 'iMessage', email: 'Email',
  facebook: 'Facebook', apple_messages: 'Apple Messages',
}
const attachments = {
  image: [ImageIcon, 'Photo'], video: [Video, 'Video'], audio: [Headphones, 'Audio'],
  file: [FileText, 'File'], share: [Share2, 'Shared post'],
} as const
const date = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

function threadLabel(thread: ChatThread, index?: number) {
  const day = date.format(new Date(thread.last_at))
  if (thread.channel === 'instagram') {
    const name = thread.instagram_handle ? `@${thread.instagram_handle}` : channels.instagram
    return `${name} · ${day}`
  }
  return index === undefined ? channels[thread.channel] : `Chat ${index + 1} · ${day}`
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
  const dialog = useRef<HTMLDialogElement>(null)
  const { readOnlyPreview, onChatMediaError } = useOrderReadContext()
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
        type="button"
        aria-label="View photo"
        data-testid="chat-media-photo-btn"
        onClick={() => { setExpanded(true); dialog.current?.showModal() }}
        className="block cursor-zoom-in rounded-lg overflow-hidden bg-black/5"
      >
        {/* Private media must go through the authenticated route without the public image cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          decoding="async"
          src={mediaUrl}
          alt="Chat photo"
          loading="lazy"
          width={224}
          height={168}
          referrerPolicy="no-referrer"
          data-testid="chat-media-photo"
          className="block w-56 max-w-full aspect-[4/3] object-contain"
          onError={handleError}
        />
      </button>
      <dialog
        ref={dialog}
        aria-label="Full-size photo"
        data-testid="chat-media-lightbox"
        className="m-auto bg-transparent p-0 backdrop:bg-black/85"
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

function Message({
  message,
  threadKey,
  isPreview,
  resolveMediaUrl,
}: {
  message: ChatEntry
  threadKey: string
  isPreview: boolean
  resolveMediaUrl: (key: string) => string | null
}) {
  const mine = message.side === 'customer'
  const attachment = message.attachment && attachments[message.attachment]
  const Icon = attachment && attachment[0]
  return (
    <div className={`flex flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
      <div className="flex gap-2 text-[11px] text-[#656565]">
        <span className="font-medium">
          {mine ? (isPreview ? 'Customer' : 'You') : '365D4U Support'}
        </span>
        <time dateTime={message.at}>{time.format(new Date(message.at))}</time>
      </div>
      <div className={`max-w-[90%] sm:max-w-[78%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed space-y-1.5 ${
        mine ? 'bg-[#111] text-white rounded-tr-sm' : 'bg-[#F4F4F4] text-[#111] rounded-tl-sm'
      }`}>
        {message.media?.map(file => (
          <ChatMediaItem
            key={`${threadKey}-${file.key}`}
            file={file}
            mediaUrl={resolveMediaUrl(file.key)}
          />
        ))}
        {!message.media?.length && Icon && attachment && (
          <div className="flex items-center gap-2 font-medium"><Icon size={16} aria-hidden />{attachment[1]}{(message.attachment === 'image' || message.attachment === 'video') && ' unavailable'}</div>
        )}
        {message.text && <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>}
      </div>
    </div>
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
  const [busy, setBusy] = useState(true)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const current = useRef<AbortController | null>(null)
  const requestSeq = useRef(0)
  const selectedRef = useRef<string | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const previousPosition = useRef<number | null>(null)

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

  const load = useCallback(async (thread: string | null = null, earlier: string | null = null) => {
    current.current?.abort()
    const request = new AbortController()
    current.current = request
    const seq = ++requestSeq.current

    // Clear old thread messages/media immediately when switching threads so stale data never lingers.
    if (earlier === null && thread !== null && thread !== selectedRef.current) {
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
      const page = await fetchChatHistory(
        thread,
        earlier,
        request.signal,
        setRetry,
        previewFetchImpl
      )
      if (request.signal.aborted || seq !== requestSeq.current) return
      const box = transcript.current
      previousPosition.current = earlier && box ? box.scrollHeight - box.scrollTop : null
      setData(old =>
        earlier && old && old.selected === page.selected && page.selected === thread
          ? { ...page, messages: [...page.messages, ...old.messages] }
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
    if (box && data) box.scrollTop = box.scrollHeight - (previousPosition.current ?? 0)
  }, [data])

  const selected = data?.threads.find(t => t.key === data.selected)
  const threads = data?.threads.filter(t => t.channel === selected?.channel) ?? []
  const available = [...new Set(data?.threads.map(t => t.channel))]
  return (
    <div className="space-y-5 min-w-0" aria-busy={busy} data-testid="account-chat-history">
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
      ) : isPreview && data.empty_reason === 'missing_customer_email' ? (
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
                  channel === selected.channel ? 'border-[#111] bg-[#111] text-white' : 'border-[#DDD] bg-[#FFFFFF] hover:border-black'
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
              tabIndex={0}
              role="region"
              aria-label="Messages"
              data-testid="chat-transcript"
              className="h-[min(58dvh,560px)] min-h-64 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6"
            >
              {data.earlier && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="chat-earlier-btn"
                  onClick={() => void load(selected.key, data.earlier)}
                  className="mx-auto flex items-center gap-1 py-2 text-xs font-medium underline underline-offset-4 cursor-pointer"
                >
                  <ArrowUp size={13} aria-hidden />Earlier messages
                </button>
              )}
              {busy && data.messages.length === 0 ? (
                <p role="status" className="text-center text-sm text-[#595959] py-8">
                  Loading messages…
                </p>
              ) : (
                data.messages.map((m, i) => {
                  const day = date.format(new Date(m.at))
                  return (
                    <div key={`${selected.key}-${m.at}-${i}`}>
                      {(!i || date.format(new Date(data.messages[i-1].at)) !== day) &&
                        <p className="mb-4 text-center text-xs text-[#666]">{day}</p>}
                      <Message
                        message={m}
                        threadKey={selected.key}
                        isPreview={isPreview}
                        resolveMediaUrl={resolveMediaUrl}
                      />
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export function AccountChatHistory({ ctx }: { ctx?: AccountShellContext } = {}) {
  if (ctx) {
    return <ChatContent ctx={ctx} />
  }
  return <AccountShell activeTab="chat-history">{shellCtx => <ChatContent ctx={shellCtx} />}</AccountShell>
}
