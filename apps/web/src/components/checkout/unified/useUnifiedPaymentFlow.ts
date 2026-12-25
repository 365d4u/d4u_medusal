'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { UnifiedCreate, UnifiedResolve, UnifiedResolveResponse } from '@d4u/contracts/unified-payment'
import {
  confirmPayment, dispatchPayment, failedPayment, paymentMessage, paymentRequest, PaymentRequestError, takeDeparture, unavailable, type PaymentView,
} from '@/lib/unified-payment'
import type { InlineCardControl } from '../OceanEmbeddedPanel'

type Submission = Pick<UnifiedCreate, 'channel' | 'contact' | 'cancel_path'> & {
  brief?: Extract<UnifiedCreate['target'], {kind:'self_serve_deposit'}>['brief']
}
const message = (error: unknown) => error instanceof PaymentRequestError ? error.message : unavailable

// One authoritative view per target. A poll that began before a submit, switch or
// return can never overwrite that operation. Errors survive refreshes and edits.
export function useUnifiedPaymentFlow(input: UnifiedResolve) {
  const lookup = JSON.stringify(input)
  const [quote, setQuote] = useState<UnifiedResolveResponse>()
  const [resolvedTarget, setResolvedTarget] = useState('')
  const targetKey = JSON.stringify(input.target)
  const [current, setCurrent] = useState<PaymentView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const active = useRef<PaymentView | null>(null)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const retry = useRef<{ body: string; key: string } | null>(null)
  const generation = useRef(0)
  const pendingCancel = useRef<Promise<void> | null>(null)

  const invalidate = useCallback(() => {
    ++generation.current
    ++sequence.current
    retry.current = null
    setInlineCard(null)
  }, [])

  const apply = useCallback((next: PaymentView | null) => {
    active.current = next
    setCurrent(next)
    if (next?.status === 'failed') setError(failedPayment)
    else if (next?.error && next.safe_to_retry) setError(paymentMessage(next.error.code))
  }, [])

  const refresh = useCallback(async () => {
    if (submitting.current) return
    const seq = ++sequence.current
    try {
      const next = await paymentRequest<UnifiedResolveResponse>('resolve', JSON.parse(lookup))
      if (seq !== sequence.current) return
      setQuote(next)
      setResolvedTarget(targetKey)
      apply(next.current)
    } catch (e) {
      if (seq === sequence.current) setError(previous => previous || message(e))
    }
  }, [lookup, targetKey, apply])

  useEffect(() => {
    void refresh()
    return () => { ++sequence.current }
  }, [refresh])

  const confirm = useCallback(async () => {
    const ref = active.current?.ref
    if (!ref) return refresh()
    const seq = ++sequence.current
    try {
      const result = await confirmPayment({ version: 1, intent_id: ref })
      if (seq === sequence.current) apply(result)
    } catch {
      if (seq === sequence.current) setError(previous => previous || unavailable)
    } finally {
      if (seq === sequence.current) {
        submitting.current = false
        setBusy(false)
        void refresh()
      }
    }
  }, [apply, refresh])

  const confirmRef = useRef(confirm)
  confirmRef.current = confirm
  useEffect(() => {
    const prior = quote?.current
    if (prior?.status === 'awaiting_customer' && prior.ref === active.current?.ref && takeDeparture(prior.ref))
      void confirm()
  }, [quote, confirm])

  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (event.persisted && active.current && takeDeparture(active.current.ref)) void confirm()
      else if (event.persisted) void refresh()
    }
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [confirm, refresh])

  useEffect(() => {
    if (!current || ['failed', 'expired', 'cancelled', 'manual_review_required'].includes(current.status)) return
    if (current.status === 'settled') {
      if (quote?.current?.status !== 'settled') void refresh()
      return
    }
    let running = false
    let probes = 0
    const poll = async () => {
      if (running || document.hidden || submitting.current || active.current?.ref !== current.ref) return
      running = true
      const seq = sequence.current
      try {
        const next = await paymentRequest<PaymentView>('intents/' + current.ref)
        if (sequence.current !== seq) return
        // A missing iframe callback is not a decline. Probe without closing
        // a pending trade, then converge only on a server observation.
        if (next.channel === 'ocean_card' && next.status === 'awaiting_customer' && ++probes % 4 === 0) {
          const checked = await paymentRequest<PaymentView>('intents/' + current.ref + '/verify', {})
          if (seq === sequence.current && ['captured', 'pending', 'declined'].includes(checked.verification ?? '')) {
            await confirmRef.current()
          }
          return
        }
        if (next.status !== current.status || next.safe_to_retry !== current.safe_to_retry) {
          apply(next)
          if (next.status === 'failed' || next.status === 'settled') void refresh()
        }
      } catch {
        // A freshly opened link has no creator cookie. Resolve through its own target credential.
        if (sequence.current === seq) void refresh()
      } finally { running = false }
    }
    const timer = window.setInterval(poll, current.status === 'awaiting_clearing' ? 8000 : 2500)
    return () => window.clearInterval(timer)
  }, [apply, current, refresh, quote])

  const switchMethod = useCallback(() => {
    const prior = active.current
    if (submitting.current || pendingCancel.current || !prior?.safe_to_retry || prior.status !== 'awaiting_customer') return
    const seq = ++sequence.current
    pendingCancel.current = paymentRequest<PaymentView>('intents/' + prior.ref + '/cancel', {})
      .then(view => { if (sequence.current === seq) apply(view) })
      .catch(() => { /* Creation also verifies any outstanding payment under the shared target lock. */ })
      .finally(() => { pendingCancel.current = null })
  }, [apply])

  async function submit(submission: Submission, beforeDispatch?: () => Promise<unknown>) {
    if (!quote || resolvedTarget !== targetKey || submitting.current || active.current?.safe_to_retry === false) return
    const started = generation.current
    submitting.current = true
    setBusy(true)
    try {
      await pendingCancel.current
      if (started !== generation.current || (active.current && !active.current.safe_to_retry)) return
      const seq = ++sequence.current
      const { brief, ...fields } = submission
      const target = input.target.kind === 'self_serve_deposit' && brief ? { ...input.target, brief } : input.target
      const request: UnifiedCreate = {
        version: 1, platform: 'web', target, target_revision: quote.target_revision,
        currency_code: quote.currency_code, amount_cents: quote.amount_cents, ...fields,
      }
      const body = JSON.stringify(request)
      if (retry.current?.body !== body) retry.current = { body, key: crypto.randomUUID() }
      const key = retry.current.key
      await beforeDispatch?.()
      if (sequence.current !== seq) return
      const next = await paymentRequest<PaymentView>('intents', request, key)
      if (sequence.current !== seq) return
      retry.current = null
      apply(next)
      if (next.status === 'created') setError('We’re preparing your payment. Please try again in a moment.')
      if (next.status === 'awaiting_customer') {
        if (next.channel !== submission.channel) throw new Error(unavailable)
        dispatchPayment(next, inlineCard)
      }
    } catch (e) {
      if (started === generation.current) setError(message(e))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const decline = useCallback(() => {
    setError(failedPayment)
    void confirmRef.current()
  }, [])

  return { quote, current, ready: resolvedTarget === targetKey, busy, error, inlineCard, setInlineCard, submit, switchMethod,
    refresh, confirm, decline, invalidate, setError }
}
