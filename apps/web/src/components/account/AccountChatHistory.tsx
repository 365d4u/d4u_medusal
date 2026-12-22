'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp, FileText, Headphones, ImageIcon, MessagesSquare, RefreshCw, Share2, Video, PlayCircle, X,
} from 'lucide-react'
import { fetchChatHistory, type ChatChannel, type ChatEntry, type ChatHistory, type ChatThread } from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { ChatReadError } from '@/lib/chat-retry'
import { AccountShell, type AccountShellContext } from './AccountShell'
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

function ChatMediaItem({ file }: { file: NonNullable<ChatEntry['media']>[number] }) {
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const src = '/account/api/chat-history/media?key=' + encodeURIComponent(file.key)
  if (failed) return (
    <button type="button" onClick={() => setFailed(false)} className="text-xs underline underline-offset-2">
      Retry {file.type === 'video' ? 'video' : 'photo'}
    </button>
  )
  if (file.type === 'video') return playing ? (
    <video preload="none" aria-label="Chat video" className="block w-64 max-w-full rounded-lg bg-black aspect-video object-contain"
      src={src} controls playsInline autoPlay onError={() => setFailed(true)} />
  ) : (
    <button type="button" aria-label="Play video" onClick={() => setPlaying(true)}
      className="flex w-64 max-w-full aspect-video items-center justify-center gap-2 rounded-lg bg-[#262626] text-white">
      <PlayCircle size={24} aria-hidden />Play video
    </button>
  )
  return (
    <>
      <button type="button" aria-label="View photo" onClick={() => { setExpanded(true); dialog.current?.showModal() }}
        className="block cursor-zoom-in rounded-lg overflow-hidden bg-black/5">
        {/* Private media must go through the authenticated route without the public image cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img decoding="async" src={src} alt="Chat photo" loading="lazy" width={224} height={168} referrerPolicy="no-referrer"
          className="block w-56 max-w-full aspect-[4/3] object-contain" onError={() => setFailed(true)} />
      </button>
      <dialog ref={dialog} aria-label="Full-size photo" className="m-auto bg-transparent p-0 backdrop:bg-black/85"
        onClose={() => setExpanded(false)} onClick={() => dialog.current?.close()}>
        <button type="button" className="absolute right-2 top-2 rounded-full bg-black/75 p-2 text-white" aria-label="Close photo">
          <X size={20} aria-hidden />
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {expanded && <img loading="lazy" decoding="async" src={src} alt="Full-size photo" referrerPolicy="no-referrer" onError={() => setFailed(true)}
          className="block max-w-[90vw] max-h-[88dvh] cursor-zoom-out object-contain" />}
      </dialog>
    </>
  )
}

function Message({ message }: { message: ChatEntry }) {
  const mine = message.side === 'customer'
  const attachment = message.attachment && attachments[message.attachment]
  const Icon = attachment && attachment[0]
  return (
    <div className={`flex flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
      <div className="flex gap-2 text-[11px] text-[#656565]">
        <span className="font-medium">{mine ? 'You' : '365D4U Support'}</span>
        <time dateTime={message.at}>{time.format(new Date(message.at))}</time>
      </div>
      <div className={`max-w-[90%] sm:max-w-[78%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed space-y-1.5 ${
        mine ? 'bg-[#111] text-white rounded-tr-sm' : 'bg-[#F4F4F4] text-[#111] rounded-tl-sm'
      }`}>
        {message.media?.map(file => <ChatMediaItem key={file.key} file={file} />)}
        {!message.media?.length && Icon && attachment && (
          <div className="flex items-center gap-2 font-medium"><Icon size={16} aria-hidden />{attachment[1]}{(message.attachment === 'image' || message.attachment === 'video') && ' unavailable'}</div>
        )}
        {message.text && <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>}
      </div>
    </div>
  )
}

function ChatContent({ ctx: { redirectToLogin } }: { ctx: AccountShellContext }) {
  const [data, setData] = useState<ChatHistory | null>(null)
  const [busy, setBusy] = useState(true)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const current = useRef<AbortController | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const previousPosition = useRef<number | null>(null)
  const load = useCallback(async (thread: string | null = null, earlier: string | null = null) => {
    current.current?.abort()
    const request = new AbortController()
    current.current = request
    setBusy(true)
    setRetry(0)
    setError('')
    try {
      const page = await fetchChatHistory(thread, earlier, request.signal, setRetry)
      if (request.signal.aborted) return
      const box = transcript.current
      previousPosition.current = earlier && box ? box.scrollHeight - box.scrollTop : null
      setData(old => earlier && old && old.selected === page.selected && page.selected === thread
        ? { ...page, messages: [...page.messages, ...old.messages] } : page)
    } catch (err) {
      if (request.signal.aborted) return
      if (!(err instanceof ChatReadError && err.transient)) setData(null)
      if (err instanceof StoreApiError && err.status === 401) return redirectToLogin('expired')
      const reference = err instanceof ChatReadError ? ` Reference ${err.reference}.` : ''
      setError(err instanceof StoreApiError && err.status === 403
        ? 'Sign in with a verified email to view your chats.'
        : err instanceof StoreApiError && err.status === 409
          ? 'We couldn’t match your chat history. Please contact support.'
          : err instanceof StoreApiError && err.status === 429
            ? 'Please wait a moment before refreshing your chats.'
            : 'We couldn’t load your chats. Please try again shortly.' + reference)
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }, [redirectToLogin])

  useEffect(() => {
    void load()
    return () => current.current?.abort()
  }, [load])
  useLayoutEffect(() => {
    const box = transcript.current
    if (box && data) box.scrollTop = box.scrollHeight - (previousPosition.current ?? 0)
  }, [data])

  const selected = data?.threads.find(t => t.key === data.selected)
  const threads = data?.threads.filter(t => t.channel === selected?.channel) ?? []
  const available = [...new Set(data?.threads.map(t => t.channel))]
  return (
    <div className="space-y-5 min-w-0" aria-busy={busy}>
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold">Chat History</h1>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void load(data?.selected)}>
          <RefreshCw size={14} className={busy ? 'animate-spin' : ''} aria-hidden />Refresh
        </Button>
      </div>
      {error && <Alert variant="warning">{error}</Alert>}
      {busy && retry > 0 && <p role="status" className="text-sm text-[#595959]">Reconnecting to your chats…</p>}
      {!data ? (
        busy && !retry && <p role="status" className="text-sm text-[#595959]">Loading chats…</p>
      ) : !selected ? (
        <div className="rounded-xl border border-[#E5E5E5] px-4 py-12 text-center text-sm">
          <MessagesSquare size={26} className="mx-auto mb-3" aria-hidden />
          No conversations yet.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Chat channels">
            {available.map(channel => (
              <button key={channel} type="button" aria-pressed={selected.channel === channel}
                disabled={busy} onClick={() => void load(data.threads.find(t => t.channel === channel)?.key)}
                className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors ${
                  channel === selected.channel ? 'border-[#111] bg-[#111] text-white' : 'border-[#DDD] hover:border-black'
                }`}>
                {channels[channel]}
              </button>
            ))}
          </div>
          <div className="rounded-xl border border-[#E5E5E5] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#E5E5E5]">
              {threads.length > 1 ? (
                <select className="max-w-full rounded-md border border-[#DDD] px-2 py-1.5 text-sm" aria-label="Conversation"
                  disabled={busy} value={selected.key} onChange={event => void load(event.target.value)}>
                  {threads.map((t, index) => <option key={t.key} value={t.key}>
                    {threadLabel(t, index)}
                  </option>)}
                </select>
              ) : <span className="text-sm font-semibold">{threadLabel(selected)}</span>}
              <span className="text-xs text-[#666]">Read only</span>
            </div>
            <div ref={transcript} tabIndex={0} role="region" aria-label="Messages"
              className="h-[min(58dvh,560px)] min-h-64 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6">
              {data.earlier && <button type="button" disabled={busy} onClick={() => void load(selected.key, data.earlier)}
                className="mx-auto flex items-center gap-1 py-2 text-xs font-medium underline underline-offset-4">
                <ArrowUp size={13} aria-hidden />Earlier messages
              </button>}
              {data.messages.map((m, i) => {
                const day = date.format(new Date(m.at))
                return (
                  <div key={m.at + '-' + i}>
                    {(!i || date.format(new Date(data.messages[i-1].at)) !== day) &&
                      <p className="mb-4 text-center text-xs text-[#666]">{day}</p>}
                    <Message message={m} />
                  </div>
                )
              })}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export function AccountChatHistory() {
  return <AccountShell activeTab="chat-history">{ctx => <ChatContent ctx={ctx} />}</AccountShell>
}
