'use client'

import { useEffect, useState } from 'react'
import type { ChatNoticeResponse } from '@d4u/contracts/live-chat-outbound'
import { logoutAccount, requestChatNoticeCode, verifyChatNoticeCode } from '@/lib/account-api'
import { readChatNotice, rememberChatFocus, rememberNoticeHandoff } from '@/lib/chat-notice'
import { isLiveChatFeatureEnabled } from '@/lib/live-chat'

const action = 'inline-block rounded-full bg-[#0b0b0b] px-6 py-3 text-sm font-medium text-white disabled:opacity-50'

export function ChatNoticeClient({ token }: { token: string }) {
  const liveChatEnabled = isLiveChatFeatureEnabled()
  const [handoffFallback, setHandoffFallback] = useState(!liveChatEnabled)
  const [notice, setNotice] = useState<ChatNoticeResponse | null>(null)
  const [sent, setSent] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  // Seamless homepage entry: write one-shot handoff strictly to sessionStorage
  // (never localStorage, never URL query params, never SSR/GET exchange) and replace to clean `/`.
  useEffect(() => {
    if (!liveChatEnabled) {
      setHandoffFallback(true)
      return
    }
    const stored = rememberNoticeHandoff(token)
    if (stored) {
      window.location.replace('/')
    } else {
      setHandoffFallback(true)
    }
  }, [liveChatEnabled, token])

  useEffect(() => {
    if (!handoffFallback) return
    const controller = new AbortController()
    setNotice(null)
    setError('')
    setCode('')
    setSent(false)
    void readChatNotice(token, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.state === 'matched') {
        rememberChatFocus(result.message_id)
        window.location.replace('/account/messages')
      } else setNotice(result)
    }).catch(() => {
      if (!controller.signal.aborted) setError('We couldn’t open your message. Please try again.')
    })
    return () => controller.abort()
  }, [handoffFallback, token, revision])

  async function submit(step: 'switch' | 'send' | 'verify') {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (step === 'send') {
        await requestChatNoticeCode(token)
        setSent(true)
        setCode('')
      } else {
        if (step === 'switch') {
          const result = await logoutAccount()
          if (!result.ok && !result.local_cleared) throw Error()
        } else await verifyChatNoticeCode(token, code)
        setRevision(n => n + 1)
      }
    } catch {
      setError(step === 'verify' ? 'Check your code or request a new one.' : 'Please wait a moment and try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!handoffFallback) {
    return (
      <main className="grid min-h-[65dvh] place-items-center bg-[#ffffff] px-5 py-12 text-[#0b0b0b]">
        <section className="w-full max-w-sm space-y-4 rounded-2xl border border-[#dfd9cf] bg-[#ffffff] p-8 text-center text-sm leading-relaxed">
          <h1 className="font-serif-luxury text-3xl text-[#0b0b0b]">Your order update</h1>
          <p role="status" className="text-[#5c564e]">Opening your conversation…</p>
        </section>
      </main>
    )
  }

  return (
    <main className="grid min-h-[65dvh] place-items-center bg-[#ffffff] px-5 py-12 text-[#0b0b0b]">
      <section className="w-full max-w-sm space-y-5 rounded-2xl border border-[#dfd9cf] p-8 text-center text-sm leading-relaxed">
        <h1 className="font-serif-luxury text-3xl">
          {notice?.state === 'invalid' ? 'This link has expired'
            : notice?.state === 'wrong_account' ? 'Switch accounts'
              : notice?.state === 'unauthenticated' ? 'Sign in to read your message' : 'Your message'}
        </h1>
        {!notice && !error && <p role="status">Opening your message…</p>}
        {!notice && error && <button className={action} onClick={() => setRevision(n => n + 1)}>Try again</button>}
        {notice?.state === 'invalid' && <>
          <p>Visit your account to see your latest messages.</p>
          <a className={action} href="/account">My account</a>
        </>}
        {notice?.state === 'wrong_account' && <>
          <p>This message is for <bdi>{notice.masked_email}</bdi>. You’re signed in with a different account.</p>
          <button className={action} disabled={busy} onClick={() => submit('switch')}>Switch accounts</button>
        </>}
        {notice?.state === 'unauthenticated' && <>
          <p>{sent ? 'Enter the code we sent to ' : 'We’ll send a sign-in code to '}<bdi>{notice.masked_email}</bdi>.</p>
          {sent ? (
            <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit('verify') }}>
              <input aria-label="Six-digit code" autoComplete="one-time-code" inputMode="numeric" maxLength={6}
                className="w-full rounded-lg border border-[#dfd9cf] py-3 text-center text-lg tracking-[.35em]"
                value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
              <button className={action} disabled={busy || code.length !== 6}>Read my message</button>
            </form>
          ) : null}
          <button className={sent ? 'underline underline-offset-4' : action} disabled={busy} onClick={() => submit('send')}>
            {sent ? 'Send a new code' : 'Send code'}
          </button>
        </>}
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  )
}
