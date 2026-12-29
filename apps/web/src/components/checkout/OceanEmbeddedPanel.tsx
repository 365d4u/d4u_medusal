'use client'

import { embeddedCheckoutReturn } from '@/lib/checkout-return'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { fitSecureCardFrame } from './secure-card-frame'
import { isAllowedOceanRedirectUrl } from '@/lib/cart-api'
import { getOceanMessageGuardForWindow, OCEAN_PROD_ORIGIN, OCEAN_SANDBOX_ORIGIN } from '@/lib/ocean-message-guard'

const OCEAN_CARD_SCRIPT_SRC = '/vendor/oceanpayment-ef25ebb6a4ca.js'
const OCEAN_APPLEPAY_SCRIPT_SRC = '/vendor/oceanpayment-applepay-3f8ed3de8b22.js'
let oceanMountSequence = 0

export { isAllowedOceanRedirectUrl }

interface OceanWindow extends Window {
  Oceanpayment?: {
    init: (
      sandbox: boolean,
      cssUrl: string,
      language: string,
      options?: Record<string, unknown>
    ) => void
    checkout: (fields: Record<string, string>) => void
  }
  onePageApplePay?: {
    init: (
      sandbox: boolean,
      options: {
        language: string
        terminal: string
        transactionInfo: {
          orderCurrency: string
          orderAmount: string
          billCountry: string
          orderNumber: string
          billAddress: string
        }
      }
    ) => void
    checkout: (fields: Record<string, string>) => void
  }
  oceanpaymentCallBack?: (result: unknown) => void
  oceanpaymentApplePayCallBack?: (result: unknown) => void
  opApplepay?: () => void
}

function loadPinnedScript(src: string): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Browser environment required.'))
  }
  const existing = document.querySelector<HTMLScriptElement>(
    `script[src="${src}"]`
  )
  if (existing && existing.dataset.loaded === '1') {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const script = existing ?? document.createElement('script')
    if (!existing) {
      script.src = src
      script.async = true
    }
    const cleanup = () => {
      clearTimeout(timer)
      script.removeEventListener('load', onLoad)
      script.removeEventListener('error', onError)
    }
    const onLoad = () => {
      cleanup()
      script.dataset.loaded = '1'
      resolve()
    }
    const onError = () => {
      cleanup()
      script.remove()
      reject(new Error('Unable to load secure payment frame. Please retry.'))
    }
    const timer = setTimeout(onError, 15_000)
    script.addEventListener('load', onLoad, { once: true })
    script.addEventListener('error', onError, { once: true })
    if (!existing) {
      document.head.appendChild(script)
    }
  })
}

export interface InlineCardControl {
  submit: (fields: Record<string, string>, sandbox: boolean) => boolean
}

// Prepare the connection and local SDK while the customer fills out the address.
// The processor receives no invoice details until the customer selects the card row.
export function CardResources({ sandbox }: { sandbox: boolean }) {
  useEffect(() => {
    getOceanMessageGuardForWindow(window)
    void loadPinnedScript(OCEAN_CARD_SCRIPT_SRC).catch(() => {
      // The visible card panel retries the script and offers a reload action on failure.
    })
  }, [])
  return <link rel="preconnect" href={sandbox ? OCEAN_SANDBOX_ORIGIN : OCEAN_PROD_ORIGIN} />
}

export interface OceanEmbeddedPanelProps {
  attemptRef: string
  method: 'Credit Card' | 'ApplePay'
  sandbox: boolean
  fields: Record<string, string>
  onDeclinedOrError: (message: string, options?: { clearAttempt?: boolean }) => void
  onPaymentComplete?: () => void
  onProcessingChange?: (processing: boolean) => void
  walletSignature?: () => Promise<string>
  onBeforeDispatchError?: () => void
  canSubmitApplePay?: (attemptRef: string) => boolean
  onGatewayRedirect?: () => void
  submitLabel?: string
  onInlineCardChange?: (control: InlineCardControl | null) => void
  onSdkErrorChange?: (hasError: boolean) => void
}

/**
 * Invoice cards can mount the provider's empty frame before creating a session.
 * The merchant form never reads card details. Only submit receives signed fields.
 */
export function OceanEmbeddedPanel({
  attemptRef,
  method,
  sandbox,
  fields,
  onDeclinedOrError,
  onPaymentComplete,
  onProcessingChange,
  canSubmitApplePay,
  walletSignature,
  onBeforeDispatchError,
  onGatewayRedirect,
  submitLabel,
  onInlineCardChange,
  onSdkErrorChange,
}: OceanEmbeddedPanelProps) {
  const signatureRef = useRef(walletSignature)
  signatureRef.current = walletSignature
  const validationRef = useRef(onBeforeDispatchError)
  validationRef.current = onBeforeDispatchError
  const onSdkErrorChangeRef = useRef(onSdkErrorChange)
  onSdkErrorChangeRef.current = onSdkErrorChange
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [sdkError, setSdkError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)

  useEffect(() => {
    onSdkErrorChangeRef.current?.(Boolean(sdkError))
  }, [sdkError])

  useEffect(() => () => {
    onSdkErrorChangeRef.current?.(false)
  }, [])
  const containerRef = useRef<HTMLDivElement | null>(null)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields
  const activeAttemptRef = useRef(attemptRef)
  activeAttemptRef.current = attemptRef
  const processingRef = useRef(false)
  const onProcessingChangeRef = useRef(onProcessingChange)
  onProcessingChangeRef.current = onProcessingChange
  const setProcessing = useCallback((processing: boolean) => {
    if (processingRef.current === processing) return
    processingRef.current = processing
    setSubmitting(processing)
    onProcessingChangeRef.current?.(processing)
  }, [])

  const onDeclinedOrErrorRef = useRef(onDeclinedOrError)
  onDeclinedOrErrorRef.current = onDeclinedOrError
  const onGatewayRedirectRef = useRef(onGatewayRedirect)
  onGatewayRedirectRef.current = onGatewayRedirect
  const submit = useCallback((checkout: () => void) => {
    if (processingRef.current) return
    setProcessing(true)
    try {
      checkout()
    } catch {
      setProcessing(false)
      onDeclinedOrErrorRef.current('Unable to start secure payment. Please try again.')
    }
  }, [setProcessing])

  const onPaymentCompleteRef = useRef(onPaymentComplete)
  onPaymentCompleteRef.current = onPaymentComplete

  useEffect(() => {
    let cancelled = false
    let releaseFrame: (() => void) | undefined
    const mountedAttemptRef = attemptRef
    let timeout: ReturnType<typeof setTimeout> | undefined
    const mountToken = `${mountedAttemptRef}:${++oceanMountSequence}`
    setReady(false)
    setSdkError(null)

    const win = window as unknown as OceanWindow
    const guard = getOceanMessageGuardForWindow(window)
    const expectedIframeId =
      method === 'ApplePay'
        ? 'oceanpayment-iframe-applepay'
        : 'oceanpayment-iframe-card'

    guard.activate({
      mountToken,
      attemptRef: mountedAttemptRef,
      sandbox,
      method,
      getActiveIframeWindow: () => {
        const container = containerRef.current
        if (!container) return null
        const iframe =
          container.querySelector<HTMLIFrameElement>(
            `iframe#${expectedIframeId}`
          ) ?? container.querySelector<HTMLIFrameElement>('iframe')
        if (!iframe || !container.contains(iframe)) return null
        return iframe.contentWindow
      },
    })

    const isStale = () =>
      cancelled ||
      activeAttemptRef.current !== mountedAttemptRef ||
      !guard.isActive(mountToken)

    // The pinned SDK posts init on load. Only an answer from this exact
    // provider frame completes its handshake. Ignore obsolete mounts.
    const watchFrame = (frame: HTMLIFrameElement, ready: () => void) => {
      const target = sandbox ? OCEAN_SANDBOX_ORIGIN : OCEAN_PROD_ORIGIN
      const onMessage = (event: MessageEvent) => {
        if (event.origin === target && event.source === frame.contentWindow && event.data) finish()
      }
      const cleanup = () => {
        clearTimeout(timeout)
        window.removeEventListener('message', onMessage)
        frame.removeEventListener('load', onLoad)
      }
      const finish = () => {
        cleanup()
        if (!isStale()) ready()
      }
      const onLoad = () => {
        if (!frame.src.startsWith(target + '/')) finish()
      }
      window.addEventListener('message', onMessage)
      frame.addEventListener('load', onLoad)
      const release = releaseFrame
      releaseFrame = () => { cleanup(); release?.() }
      timeout = setTimeout(() => {
        cleanup()
        if (isStale() || processingRef.current) return
        cancelled = true
        frame.remove()
        setSdkError('The secure form is taking longer than usual. Reload it or choose another payment method.')
      }, 18_000)
    }

    const handleGatewayCallback = (result: unknown) => {
      if (isStale()) return
      if (onInlineCardChange && !processingRef.current) {
        // No SDK checkout is active. Never use a message to retire a dispatched attempt.
        if (result && typeof result === 'object' && 'msg' in result && result.msg) validationRef.current?.()
        return
      }
      setProcessing(false)
      const rec =
        result && typeof result === 'object'
          ? (result as Record<string, unknown>)
          : null
      if (rec && typeof rec.msg === 'string' && rec.msg.trim()) {
        onDeclinedOrErrorRef.current(rec.msg.trim())
        return
      }
      const raw =
        typeof result === 'string'
          ? result
          : rec && typeof rec.data === 'string'
            ? rec.data
            : null
      if (typeof raw === 'string') {
        try {
          const parsed = new DOMParser().parseFromString(raw, 'text/xml')
          const redirect = parsed.querySelector('pay_url')?.textContent?.trim()
          if (redirect && isAllowedOceanRedirectUrl(redirect, sandbox)) {
            window.location.assign(new URL(redirect).href)
            onGatewayRedirectRef.current?.()
            return
          }
          if (parsed.querySelector('payment_status')?.textContent === '0') {
            const details =
              parsed.querySelector('payment_details')?.textContent?.trim() ||
              'Card payment was declined. Please check your details or try another payment method.'
            onDeclinedOrErrorRef.current(details, { clearAttempt: true })
            return
          }
        } catch {
          // Fall through to authoritative server verification on /checkout/return
        }
      }
      if (onPaymentCompleteRef.current) {
        onPaymentCompleteRef.current()
        return
      }
      window.location.assign(
        embeddedCheckoutReturn(mountedAttemptRef, fieldsRef.current.backUrl)
      )
    }

    const applePayCallback = (result: unknown) => {
      if (isStale()) return
      const rec =
        result && typeof result === 'object'
          ? (result as Record<string, unknown>)
          : null
      if (rec?.code === 2) {
        win.opApplepay?.()
      } else if (rec?.code === 3) {
        setProcessing(false)
        onDeclinedOrErrorRef.current(
          'Apple Pay sheet was closed. Choose a payment method to try again.'
        )
      } else {
        handleGatewayCallback(result)
      }
    }

    let registeredOpApplepay: (() => void) | undefined

    win.oceanpaymentCallBack = handleGatewayCallback
    win.oceanpaymentApplePayCallBack = applePayCallback

    void (async () => {
      try {
        if (method === 'ApplePay') {
          await loadPinnedScript(OCEAN_APPLEPAY_SCRIPT_SRC)
          if (isStale()) return
          const f = fieldsRef.current
          const options = {
            language: 'en_US',
            terminal: f.terminal ?? '',
            transactionInfo: {
              orderCurrency: f.order_currency ?? 'USD',
              orderAmount: f.order_amount ?? '',
              billCountry: f.billing_country ?? 'US',
              orderNumber: f.order_number ?? '',
              billAddress: f.billing_address ?? '',
            },
          }
          win.onePageApplePay?.init(sandbox, options)
          const walletFrame = containerRef.current?.querySelector<HTMLIFrameElement>('#oceanpayment-iframe-applepay')
          if (walletFrame) watchFrame(walletFrame, () => setReady(true))
          else if (!containerRef.current?.querySelector('#oceanpayment-applepayelement')?.childElementCount)
            throw new Error('Wallet form unavailable')
          registeredOpApplepay = () => {
            if (isStale() || canSubmitApplePay?.(mountedAttemptRef) === false) return
            const sdk = win.onePageApplePay
            if (!sdk || processingRef.current) return
            const signature = signatureRef.current
            if (!signature) return submit(() => sdk.checkout(fieldsRef.current))
            setProcessing(true)
            void signature().then(signValue => {
              if (!isStale() && processingRef.current) sdk.checkout({ ...fieldsRef.current, signValue })
            }).catch(() => {
              if (isStale()) return
              setProcessing(false)
              onDeclinedOrErrorRef.current('Unable to start Apple Pay.')
            })
          }
          win.opApplepay = registeredOpApplepay
        } else {
          await loadPinnedScript(OCEAN_CARD_SCRIPT_SRC)
          if (isStale()) return
          if (!win.Oceanpayment) throw new Error('Card form unavailable')
          const cardStyles = new URL('/vendor/card-expiry-v1.css', window.location.origin).href
          win.Oceanpayment.init(sandbox, cardStyles, 'en_US', { showCardName: false })
          const frame = containerRef.current?.querySelector<HTMLIFrameElement>('#oceanpayment-iframe-card')
          if (!frame) throw new Error('Card form unavailable')
          frame.title = 'Secure card details'
          releaseFrame = fitSecureCardFrame(frame)
          watchFrame(frame, () => {
            if (isStale()) return
            clearTimeout(timeout)
            setSdkError(null)
            setReady(true)
            onInlineCardChange?.({
              submit: (signed, environment) => {
                const sdk = win.Oceanpayment
                if (!sdk || environment !== sandbox || !signed.order_number || isStale() ||
                    processingRef.current || !containerRef.current?.contains(frame)) return false
                if (!validationRef.current) {
                  submit(() => sdk.checkout(signed))
                  return true
                }
                // The pinned card checkout is a single synchronous postMessage.
                // A synchronous throw means no message was enqueued. A later callback
                // (even a validation message) cannot establish that.
                setProcessing(true)
                try { sdk.checkout(signed) }
                catch { setProcessing(false); return false }
                return true
              },
            })
          })
        }
      } catch {
        if (isStale()) return
        setSdkError('Unable to load the secure payment form. Please try again.')
      }
    })()

    return () => {
      cancelled = true
      releaseFrame?.()
      clearTimeout(timeout)
      onInlineCardChange?.(null)
      setProcessing(false)
      guard.deactivate(mountToken)
      if (win.oceanpaymentCallBack === handleGatewayCallback) {
        delete win.oceanpaymentCallBack
      }
      if (win.oceanpaymentApplePayCallBack === applePayCallback) {
        delete win.oceanpaymentApplePayCallBack
      }
      if (registeredOpApplepay && win.opApplepay === registeredOpApplepay) {
        delete win.opApplepay
      }
      const cardEl = document.getElementById('oceanpayment-element')
      if (cardEl) cardEl.replaceChildren()
      const appleEl = document.getElementById('oceanpayment-applepayelement')
      if (appleEl) appleEl.replaceChildren()
    }
  }, [attemptRef, method, sandbox, setProcessing, submit, loadAttempt, onInlineCardChange, canSubmitApplePay])

  const handleCardSubmit = () => {
    const win = window as unknown as OceanWindow
    const sdk = win.Oceanpayment
    if (sdk) submit(() => sdk.checkout(fieldsRef.current))
  }

  return (
    <div
      ref={containerRef}
      data-testid="ocean-embedded-panel"
      className={onInlineCardChange ? 'min-w-0' : 'rounded-xl border border-[#111111]/20 bg-[#fafafa] p-4 sm:p-5 space-y-4'}
    >
      {!onInlineCardChange && <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-sm font-semibold text-[#111111]">
          {method === 'ApplePay'
            ? 'Authorize with Apple Pay'
            : 'Enter Card Details'}
        </p>
      </div>}

      {method === 'Credit Card' && !ready && !sdkError && (
        <p role="status" className="text-sm">Loading secure card form…</p>
      )}
      {sdkError ? (
        <p role="alert" className="m-0 text-xs text-[#b91c1c]">
          {sdkError}{' '}
          <button
            type="button"
            data-ocean-reload="true"
            className="underline"
            onClick={() => setLoadAttempt(n => n + 1)}
          >
            Reload form
          </button>
        </p>
      ) : null}

      {method === 'ApplePay' ? (
        <div
          id="oceanpayment-applepayelement"
          className="min-h-[55px] w-full"
        />
      ) : (
        <>
          <div className={onInlineCardChange
            ? 'min-h-[150px] w-full border border-[#aaa] bg-white p-2'
            : 'min-h-[135px] w-full rounded-lg bg-white p-2 border border-[#e5e5e5]'}>
            <div id="oceanpayment-element" className="w-full [&_iframe]:block [&_iframe]:w-full" />
          </div>
          {!onInlineCardChange && <Button
            type="button"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            disabled={!ready || Boolean(sdkError)}
            onClick={handleCardSubmit}
          >
            {submitting ? 'Processing Secure Payment…' : submitLabel || 'Pay Securely'}
          </Button>}
        </>
      )}
    </div>
  )
}
