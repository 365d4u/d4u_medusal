'use client'

import { useEffect, useRef, useState } from 'react'
import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/Button'

const OCEAN_CARD_SCRIPT_SRC = '/vendor/oceanpayment-0e7a4e5cebd8.js'
const OCEAN_APPLEPAY_SCRIPT_SRC = '/vendor/oceanpayment-applepay-b57c3ce46ca9.js'
const ALLOWED_OCEAN_REDIRECT_HOSTS = new Set([
  'secure.oceanpayment.com',
  'test-secure.oceanpayment.com',
])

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
    script.src = src
    script.async = true
    const onLoad = () => {
      script.dataset.loaded = '1'
      resolve()
    }
    const onError = () =>
      reject(new Error('Unable to load secure payment frame. Please retry.'))
    script.addEventListener('load', onLoad, { once: true })
    script.addEventListener('error', onError, { once: true })
    if (!existing) {
      document.head.appendChild(script)
    }
  })
}

export interface OceanEmbeddedPanelProps {
  attemptRef: string
  method: 'Credit Card' | 'ApplePay'
  sandbox: boolean
  fields: Record<string, string>
  onDeclinedOrError: (message: string) => void
}

/**
 * Dynamically mounts the pinned Oceanpayment Embedded SDK ONLY while an attempt is
 * in `awaiting_provider`. Never caches or logs server-signed `fields`.
 */
export function OceanEmbeddedPanel({
  attemptRef,
  method,
  sandbox,
  fields,
  onDeclinedOrError,
}: OceanEmbeddedPanelProps) {
  const [ready, setReady] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [sdkError, setSdkError] = useState<string | null>(null)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields

  useEffect(() => {
    let cancelled = false
    setReady(false)
    setSdkError(null)

    const win = window as unknown as OceanWindow

    const handleGatewayCallback = (result: unknown) => {
      if (cancelled) return
      setSubmitting(false)
      const rec =
        result && typeof result === 'object'
          ? (result as Record<string, unknown>)
          : null
      if (rec && typeof rec.msg === 'string' && rec.msg.trim()) {
        onDeclinedOrError(rec.msg.trim())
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
          if (redirect) {
            const url = new URL(redirect)
            if (
              url.protocol === 'https:' &&
              ALLOWED_OCEAN_REDIRECT_HOSTS.has(url.hostname)
            ) {
              window.location.assign(url.href)
              return
            }
          }
          if (parsed.querySelector('payment_status')?.textContent === '0') {
            const details =
              parsed.querySelector('payment_details')?.textContent?.trim() ||
              'Card payment was declined. Please check your details or try another payment method.'
            onDeclinedOrError(details)
            return
          }
        } catch {
          // Fall through to authoritative server verification on /checkout/return
        }
      }
      window.location.assign(
        `/checkout/return?ref=${encodeURIComponent(attemptRef)}`
      )
    }

    win.oceanpaymentCallBack = handleGatewayCallback
    win.oceanpaymentApplePayCallBack = (result: unknown) => {
      const rec =
        result && typeof result === 'object'
          ? (result as Record<string, unknown>)
          : null
      if (rec?.code === 2) {
        win.opApplepay?.()
      } else if (rec?.code === 3) {
        setSubmitting(false)
        onDeclinedOrError(
          'Apple Pay sheet was closed. Choose a payment method to try again.'
        )
      } else {
        handleGatewayCallback(result)
      }
    }

    void (async () => {
      try {
        if (method === 'ApplePay') {
          await loadPinnedScript(OCEAN_APPLEPAY_SCRIPT_SRC)
          if (cancelled) return
          const f = fieldsRef.current
          win.onePageApplePay?.init(sandbox, {
            language: 'en_US',
            terminal: f.terminal ?? '',
            transactionInfo: {
              orderCurrency: f.order_currency ?? 'USD',
              orderAmount: f.order_amount ?? '',
              billCountry: f.billing_country ?? 'US',
              orderNumber: f.order_number ?? '',
              billAddress: f.billing_address ?? '',
            },
          })
          win.opApplepay = () => {
            setSubmitting(true)
            win.onePageApplePay?.checkout(fieldsRef.current)
          }
          setReady(true)
        } else {
          await loadPinnedScript(OCEAN_CARD_SCRIPT_SRC)
          if (cancelled) return
          win.Oceanpayment?.init(sandbox, '', 'en_US', { showCardName: false })
          setReady(true)
        }
      } catch (err) {
        if (cancelled) return
        setSdkError(
          err instanceof Error
            ? err.message
            : 'Unable to initialize secure payment form.'
        )
      }
    })()

    return () => {
      cancelled = true
      const cardEl = document.getElementById('oceanpayment-element')
      if (cardEl) cardEl.replaceChildren()
      const appleEl = document.getElementById('oceanpayment-applepayelement')
      if (appleEl) appleEl.replaceChildren()
    }
  }, [attemptRef, method, sandbox, onDeclinedOrError])

  const handleCardSubmit = () => {
    const win = window as unknown as OceanWindow
    if (!win.Oceanpayment || submitting) return
    setSubmitting(true)
    win.Oceanpayment.checkout(fieldsRef.current)
  }

  return (
    <div
      data-testid="ocean-embedded-panel"
      className="rounded-xl border border-[#111111]/20 bg-[#fafafa] p-4 sm:p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-sm font-semibold text-[#111111]">
          {method === 'ApplePay'
            ? 'Authorize with Apple Pay'
            : 'Enter Card Details'}
        </p>
        <span className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.08em] text-[#595959]">
          <Lock className="h-3 w-3" strokeWidth={2} />
          <span>PCI Encrypted</span>
        </span>
      </div>

      {sdkError ? (
        <p role="alert" className="m-0 text-xs text-[#b91c1c]">
          {sdkError}
        </p>
      ) : null}

      {method === 'ApplePay' ? (
        <div
          id="oceanpayment-applepayelement"
          className="min-h-[55px] w-full"
        />
      ) : (
        <>
          <div
            id="oceanpayment-element"
            className="min-h-[135px] w-full rounded-lg bg-white p-2 border border-[#e5e5e5]"
          />
          <Button
            type="button"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            disabled={!ready || Boolean(sdkError)}
            onClick={handleCardSubmit}
          >
            {submitting ? 'Processing Secure Payment…' : 'Pay Securely'}
          </Button>
        </>
      )}
    </div>
  )
}
