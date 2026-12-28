'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { UnifiedCreate, UnifiedPaymentChannel, UnifiedResolve, UnifiedResolveResponse } from '@d4u/contracts/unified-payment'
import {
  confirmPayment, dispatchPayment, failedPayment, paymentMessage, paymentRequest, PaymentRequestError, sanitizeCardFrameMessage, takeDeparture, unavailable, type PaymentView,
} from '@/lib/unified-payment'
import type { InlineCardControl } from '../OceanEmbeddedPanel'

type Submission = Pick<UnifiedCreate, 'channel' | 'contact' | 'cancel_path' | 'order_notification_consent'> & {
  brief?: Extract<UnifiedCreate['target'], {kind:'self_serve_deposit'}>['brief']
  sandbox?: boolean
}
type SubmitErrorInfo = {
  channel: UnifiedPaymentChannel
  error?: unknown
  view?: PaymentView
}
type FlowOptions = {
  onSubmitError?: (info: SubmitErrorInfo) => void
}
type CartSnapshot = { id: string; cart_revision: string; currency_code: string; amount_cents: number; valid: () => boolean; refresh: () => Promise<unknown> }
const message = (error: unknown) => error instanceof PaymentRequestError ? error.message : unavailable

// One authoritative view per target. A poll that began before a submit, switch or
// return can never overwrite that operation. Errors survive refreshes and edits.
export function useUnifiedPaymentFlow(input: UnifiedResolve, options?: FlowOptions) {
  const onSubmitErrorRef = useRef(options?.onSubmitError)
  onSubmitErrorRef.current = options?.onSubmitError
  const lookup = JSON.stringify(input)
  const cart = input.target.kind === 'cart'
  const cartId = input.target.kind === 'cart' ? input.target.cart_id : null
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
  const [restoredRef, setRestoredRef] = useState<string | null>(null)
  const pendingCancel = useRef<Promise<void> | null>(null)

  const invalidate = useCallback(() => {
    ++generation.current
    ++sequence.current
    retry.current = null
    setInlineCard(null)
  }, [])

  const apply = useCallback((next: PaymentView | null, options?: { silent?: boolean; fromSubmit?: boolean }) => {
    active.current = next
    setCurrent(next)
    if (options?.silent || !next) return
    if (next.channel !== 'ocean_card') {
      if (options?.fromSubmit && next.error && next.safe_to_retry && next.error.code !== 'PAYMENT_FAILED') {
        setError(paymentMessage(next.error.code))
      }
      return
    }
    if (next.error && next.safe_to_retry) setError(paymentMessage(next.error.code))
    else if (next.status === 'failed') setError(failedPayment)
  }, [])

  const refresh = useCallback(async () => {
    if (submitting.current) return false
    const seq = ++sequence.current
    try {
      if (cartId !== null) {
        if (!cartId) return false
        const { current: state } = await paymentRequest<{ current: PaymentView | null }>('cart-status', undefined, undefined, true)
        if (seq !== sequence.current) return false
        setResolvedTarget(targetKey)
        apply(state, { silent: true })
        setRestoredRef(state?.ref ?? null)
        return true
      }
      const next = await paymentRequest<UnifiedResolveResponse>('resolve', JSON.parse(lookup))
      if (seq !== sequence.current) return false
      setQuote(next)
      setResolvedTarget(targetKey)
      apply(next.current, { silent: true })
      return true
    } catch (e) {
      if (seq === sequence.current && cartId === null) setError(previous => previous || message(e))
      return false
    }
  }, [lookup, targetKey, apply, cartId])

  useEffect(() => {
    if (cartId === null) return
    ++generation.current
    ++sequence.current
    active.current = null
    retry.current = null
    pendingCancel.current = null
    submitting.current = false
    setBusy(false)
    setCurrent(null)
    setRestoredRef(null)
  }, [cartId])

  useEffect(() => {
    void refresh()
    return () => { ++sequence.current }
  }, [refresh])

  const confirm = useCallback(async (cancelled = false) => {
    const ref = active.current?.ref
    if (!ref) return refresh()
    const seq = ++sequence.current
    try {
      const result = await confirmPayment({ version: 1, intent_id: ref, ...(cancelled && { cancelled: true }) })
      if (seq === sequence.current) apply(result, { silent: cancelled })
    } catch {
      if (seq === sequence.current && !cancelled) setError(previous => previous || unavailable)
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
    const prior = cart ? (current?.ref === restoredRef ? current : null) : quote?.current
    if (prior?.status === 'awaiting_customer' && prior.ref === active.current?.ref && takeDeparture(prior.ref))
      void confirm(true)
  }, [quote, confirm, cart, current, restoredRef])

  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (event.persisted && active.current && takeDeparture(active.current.ref)) void confirm(true)
      else if (event.persisted) void refresh()
    }
    window.addEventListener('pageshow', back)
    return () => window.removeEventListener('pageshow', back)
  }, [confirm, refresh])

  useEffect(() => {
    if (!current || ['failed', 'expired', 'cancelled', 'manual_review_required'].includes(current.status)) return
    if (current.status === 'settled') {
      if (!cart && quote?.current?.status !== 'settled') void refresh()
      return
    }
    let running = false
    let probes = 0
    const poll = async () => {
      if (running || document.hidden || submitting.current || active.current?.ref !== current.ref) return
      running = true
      const seq = sequence.current
      try {
        const next = await paymentRequest<PaymentView>('intents/' + current.ref, undefined, undefined, cart)
        if (sequence.current !== seq) return
        // A missing iframe callback is not a decline. Probe without closing
        // a pending trade, then converge only on a server observation.
        if (next.channel === 'ocean_card' && next.status === 'awaiting_customer' && ++probes % 4 === 0) {
          const checked = await paymentRequest<PaymentView>('intents/' + current.ref + '/verify', {}, undefined, cart)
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
  }, [apply, current, refresh, quote, cart])

  const switchMethod = useCallback(() => {
    setError('')
    const prior = active.current
    if (submitting.current || pendingCancel.current || !prior?.safe_to_retry || prior.status !== 'awaiting_customer') return
    const seq = ++sequence.current
    pendingCancel.current = paymentRequest<PaymentView>('intents/' + prior.ref + '/cancel', {}, undefined, cart)
      .then(view => { if (sequence.current === seq) apply(view, { silent: true }) })
      .catch(() => { /* Creation also verifies any outstanding payment under the shared target lock. */ })
      .finally(() => { pendingCancel.current = null })
  }, [apply, cart])

  async function submit(submission: Submission, beforeDispatch?: () => Promise<unknown>, snapshot?: CartSnapshot) {
    if ((!cart && (!quote || resolvedTarget !== targetKey)) || submitting.current || active.current?.safe_to_retry === false) return
    const started = generation.current
    submitting.current = true
    setBusy(true)
    setError('')
    let shouldRefreshTarget = false
    try {
      await pendingCancel.current
      if (started !== generation.current || (active.current && !active.current.safe_to_retry)) return
      const seq = ++sequence.current
      const { brief, sandbox, ...fields } = submission
      const target = input.target.kind === 'self_serve_deposit' && brief ? { ...input.target, brief } : input.target
      let pricing = quote
      if (cart) {
        if (!snapshot || snapshot.id !== cartId || !snapshot.valid()) throw new PaymentRequestError(paymentMessage('CART_CHANGED'), { code: 'CART_CHANGED' })
        pricing = await paymentRequest<UnifiedResolveResponse>('resolve', input)
        if (sequence.current !== seq || started !== generation.current || !snapshot.valid()) return
        if (pricing.current && !pricing.current.safe_to_retry) { apply(pricing.current); return }
        if (pricing.target_revision !== snapshot.cart_revision || pricing.amount_cents !== snapshot.amount_cents ||
            pricing.currency_code !== snapshot.currency_code.toLowerCase()) throw new PaymentRequestError(paymentMessage('CART_CHANGED'), { code: 'CART_CHANGED' })
      }
      if (!pricing) return
      const oceanSandbox = sandbox ?? pricing.card?.ocean_sandbox ?? pricing.invoice?.ocean_sandbox ?? false
      const request: UnifiedCreate = {
        version: 1, platform: 'web', target, target_revision: pricing.target_revision,
        currency_code: pricing.currency_code, amount_cents: pricing.amount_cents, ...fields,
      }
      const body = JSON.stringify(request)
      if (retry.current?.body !== body) retry.current = { body, key: crypto.randomUUID() }
      let key = retry.current.key
      await beforeDispatch?.()
      if (sequence.current !== seq) return
      let next = await paymentRequest<PaymentView>('intents', request, key)
      if (sequence.current !== seq || (snapshot && !snapshot.valid())) return
      if (next.status === 'awaiting_customer' && next.safe_to_retry &&
          (next.next_action.type === 'none' || next.channel !== submission.channel)) {
        await paymentRequest<PaymentView>('intents/' + next.ref + '/cancel', {}, undefined, cart).catch(() => {})
        if (sequence.current !== seq || (snapshot && !snapshot.valid())) return
        key = crypto.randomUUID()
        retry.current = { body, key }
        next = await paymentRequest<PaymentView>('intents', request, key)
        if (sequence.current !== seq || (snapshot && !snapshot.valid())) return
      } else if ((next.status === 'expired' || next.status === 'cancelled') &&
          next.next_action.type === 'none' && !next.error && next.safe_to_retry) {
        key = crypto.randomUUID()
        retry.current = { body, key }
        next = await paymentRequest<PaymentView>('intents', request, key)
        if (sequence.current !== seq || (snapshot && !snapshot.valid())) return
      }
      retry.current = null
      apply(next, { fromSubmit: true })
      if (next.status === 'failed' || (next.error && next.status !== 'settled' && next.status !== 'awaiting_clearing')) {
        try { onSubmitErrorRef.current?.({ channel: submission.channel, view: next }) } catch {}
      }
      if (next.status === 'created') setError('We’re preparing your payment. Please try again in a moment.')
      if ((next.status === 'expired' || next.status === 'cancelled') && next.next_action.type === 'none' && !next.error) {
        setError('Your previous payment attempt expired. Please try again.')
      }
      if (next.status === 'awaiting_customer') {
        if (next.channel !== submission.channel || next.next_action.type === 'none') {
          throw new PaymentRequestError(paymentMessage('PAYMENT_IN_PROGRESS'), { code: 'PAYMENT_IN_PROGRESS' })
        }
        dispatchPayment(next, inlineCard, oceanSandbox)
      }
    } catch (e) {
      if (started === generation.current) {
        try { onSubmitErrorRef.current?.({ channel: submission.channel, error: e }) } catch {}
        const msg = message(e)
        setError(msg)
        const amountChanged =
          (e instanceof PaymentRequestError && (e.code === 'TARGET_AMOUNT_CHANGED' || e.code === 'CART_CHANGED')) ||
          msg === paymentMessage('TARGET_AMOUNT_CHANGED')
        if (amountChanged) {
          if (snapshot) await snapshot.refresh().catch(() => {})
          else if (!cart) shouldRefreshTarget = true
        }
      }
    } finally {
      if (!cart || started === generation.current) {
        submitting.current = false
        setBusy(false)
      }
      if (shouldRefreshTarget && started === generation.current) {
        void refresh()
      }
    }
  }

  const decline = useCallback((msg?: string) => {
    const trimmed = (msg ?? '').trim()
    setError(trimmed ? sanitizeCardFrameMessage(trimmed) : failedPayment)
    void confirmRef.current(true)
  }, [])

  return { quote, current, ready: resolvedTarget === targetKey, busy, error, inlineCard, setInlineCard, submit, switchMethod,
    refresh, confirm, decline, invalidate, setError }
}
