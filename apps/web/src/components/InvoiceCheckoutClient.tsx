'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { CardResources, OceanEmbeddedPanel, type InlineCardControl } from '@/components/checkout/OceanEmbeddedPanel'
import { InvoiceAddressFields, InvoiceHeader, InvoiceOrder } from '@/components/invoice/InvoiceOrder'
import styles from '@/components/invoice/OrderPay.module.css'
import { submitHostedApplePay } from '@/lib/store-api'
import { installmentMethod, installmentUrl } from '@/lib/installments'
import { InstallmentBadge } from '@/components/checkout/InstallmentBadge'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatDateTime, toSafeHttpUrl } from '@/lib/format'
import {
  beginInvoicePaymentSession,
  canPayInvoice,
  completeInvoicePaymentByToken,
  describeInvoiceError,
  EMPTY_INVOICE_ADDRESS,
  fetchInvoiceByToken,
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  invoiceAddressesDiffer,
  isInvoiceOceanProvider,
  isInvoiceOpenPaymentError,
  isInvoiceTerminalError,
  isInvoiceVersionConflictError,
  INVOICE_VERSION_NOTICE,
  SAVED_INVOICE_DETAILS_NOTICE,
  maskEmailForReceipt,
  pickDefaultInvoiceProvider,
  resolveInvoicePaymentMethods,
  switchInvoicePaymentMethod,
  toInvoiceAddressForm,
  validateInvoiceAddressFields,
  validateInvoiceEmail,
  type InvoiceAddressErrors,
  type InvoiceAddressFormState,
  type InvoiceProviderId,
  type PublicInvoiceView,
} from '@/lib/invoice-api'
import {
  isAllowedPaypalEndpoint,
  StoreApiError,
  subscribeSessionChanges,
} from '@/lib/store-api'
import { trackPaymentCardViewed } from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const cardProvider = 'pp_oceanpayment_oceanpayment'
const methodOrder = [
  'pp_paypal_paypal', cardProvider, 'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment', 'pp_oceanpayment-afterpay_oceanpayment',
]
const emptyFields: Record<string, string> = {}

interface InvoiceCheckoutClientProps {
  token: string
  initialPaymentReturn?: boolean
  receiptMode?: boolean
}

function revealInvoiceControl(element: HTMLElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'center', behavior: 'instant' })
}

function paidWith(provider: string) {
  return installmentMethod(provider) ?? ({
    pp_paypal_paypal: 'PayPal',
    pp_oceanpayment_oceanpayment: 'Debit or credit card',
    'pp_oceanpayment-applepay_oceanpayment': 'Apple Pay',
  } as Record<string, string>)[provider]
}

type QueryKind = 'load' | 'refresh' | 'status' | 'details' | 'version' | 'verify'
type OperationKind = QueryKind | 'method' | 'payment' | 'ocean'
interface Operation { kind: OperationKind }

function paymentChoiceKey(invoice: PublicInvoiceView) {
  const { provider_id, version } = invoice.payment_choice
  // Starting a retry can move a failed invoice back to unpaid without changing the session choice.
  return JSON.stringify([invoice.display_id, canPayInvoice(invoice.status), provider_id, version])
}

interface ActiveOceanSession {
  choice: string
  formSnapshot: string
  id: string
  providerId: InvoiceProviderId
  method: 'Credit Card' | 'ApplePay'
  sandbox: boolean
  fields: Record<string, string>
}

function detectApplePaySupport(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const win = window as {
      ApplePaySession?: { canMakePayments?: () => boolean }
    }
    return Boolean(win.ApplePaySession?.canMakePayments?.())
  } catch {
    return false
  }
}

function clearPaymentReturnQueryParam(paymentPath?: string) {
  if (typeof window === 'undefined') return
  try {
    const current = new URL(window.location.href)
    if (!current.searchParams.has('payment_return')) return
    current.searchParams.delete('payment_return')
    const target = current.pathname.startsWith('/checkout/order-pay/')
      ? current.pathname + current.search
      : !current.pathname.startsWith('/payit/') && paymentPath && paymentPath.startsWith('/pay/')
        ? paymentPath
        : current.pathname
    window.history.replaceState(window.history.state, '', target)
  } catch {
    // Ignore history API restrictions in embedded webviews.
  }
}

export function InvoiceCheckoutClient({
  token,
  initialPaymentReturn = false,
  receiptMode = false,
}: InvoiceCheckoutClientProps) {
  const [invoice, setInvoice] = useState<PublicInvoiceView | null>(null)
  const [loadError, setLoadError] = useState<{
    status?: number
    message: string
    retry: QueryKind
  } | null>(null)
  const [operation, setOperation] = useState<OperationKind | null>(null)
  const activeRef = useRef<Operation | null>(null)
  const terminalRef = useRef(false)
  const formHydratedRef = useRef(false)
  const trackedInvoiceIdRef = useRef<string | null>(null)
  const [pendingReturnNotice, setPendingReturnNotice] = useState<string | null>(null)
  const [applePaySupported, setApplePaySupported] = useState(false)
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [shipping, setShipping] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [shippingErrors, setShippingErrors] = useState<InvoiceAddressErrors>({})
  const [sameAddress, setSameAddress] = useState(true)
  const [billing, setBilling] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [billingErrors, setBillingErrors] = useState<InvoiceAddressErrors>({})
  const [termsAccepted, setTermsAccepted] = useState(true)
  const [termsError, setTermsError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [savedChoice, setSavedChoice] = useState<string | null>(null)
  const [oceanSession, setActiveOceanSession] = useState<ActiveOceanSession | null>(null)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [pendingMethod, setPendingMethod] = useState<InvoiceProviderId | null>(null)
  const [cardEpoch, setCardEpoch] = useState(0)
  const lastChoice = useRef<string | null>(null)
  const paymentPath = '/pay/' + encodeURIComponent(token)
  const receiptPath = paymentPath + '/thank-you'

  const busy = operation !== null
  const submitting = operation === 'payment'
  const switchingMethod = operation === 'method'
  const verifyingReturn = operation === 'verify'
  const loading = !invoice && !loadError
  const billingCountry = (sameAddress ? shipping : billing).country_code
  const availableMethods = useMemo(
    () => invoice ? resolveInvoicePaymentMethods(invoice, applePaySupported, billingCountry)
      .sort((a,b) => methodOrder.indexOf(a.id) - methodOrder.indexOf(b.id)) : [],
    [invoice, applePaySupported, billingCountry]
  )
  // Open the selected row immediately. Only enable checkout after the server confirms the method.
  const selectedProvider = switchingMethod && pendingMethod ? pendingMethod
    : invoice ? pickDefaultInvoiceProvider(invoice, availableMethods) : null
  const cardSelected = selectedProvider === cardProvider
  const cardSandbox = invoice?.payment_config?.ocean_sandbox !== false
  const choice = invoice ? paymentChoiceKey(invoice) : null
  const detailsLocked = savedChoice !== null && savedChoice === choice
  const fieldsDisabled = busy || detailsLocked
  // Exact in-memory snapshot equality avoids hash collisions. Never persist it.
  const formSnapshot = JSON.stringify([email, shipping, sameAddress, billing])
  const activeOceanSession =
    invoice && canPayInvoice(invoice.status) && termsAccepted && detailsLocked &&
    oceanSession?.choice === choice && oceanSession.providerId === selectedProvider &&
    oceanSession.formSnapshot === formSnapshot
      ? oceanSession
      : null

  useEffect(() => {
    if (activeOceanSession?.method === 'ApplePay') revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
  }, [activeOceanSession])

  useEffect(() => {
    if (!submitError) return
    if (!document.querySelector('[data-testid="invoice-unpaid-checkout"] [aria-invalid="true"]:not(:disabled)'))
      revealInvoiceControl(document.getElementById('invoice-error-message'))
  }, [submitError])

  useEffect(() => {
    if (receiptMode || !invoice || !invoice.id) return
    if (trackedInvoiceIdRef.current === invoice.id) return
    trackedInvoiceIdRef.current = invoice.id

    // Read-only telemetry: NEVER overwrite CRM source_locked attribution and NEVER send invoice email/token.
    trackPaymentCardViewed?.({
      kind: 'invoice',
      cardRef: invoice.id,
      amountCents: Math.max(0, Math.round(invoice.amount * 100)),
      currency: invoice.currency_code,
      items: invoice.items.map((item, idx) => ({
        item_id: `${invoice.id}_item_${idx + 1}`,
        quantity: Math.max(1, Math.floor(item.quantity || 1)),
        price_cents: Math.max(0, Math.round(item.unit_price * 100)),
      })),
    })
  }, [invoice, receiptMode])

  // The ref acquires the lock synchronously, even before React paints disabled
  // controls. Only the owner can publish a snapshot or release the lock.
  const begin = useCallback((kind: OperationKind) => {
    if (activeRef.current || terminalRef.current) return null
    const owner = { kind }
    activeRef.current = owner
    setOperation(kind)
    setSubmitError(null)
    return owner
  }, [])

  const finish = useCallback((owner: Operation) => {
    if (activeRef.current !== owner) return
    activeRef.current = null
    setOperation(null)
  }, [])

  const applySnapshot = useCallback((
    owner: Operation,
    loaded: PublicInvoiceView,
    resetForm = false
  ) => {
    if (activeRef.current !== owner || terminalRef.current) return
    if (!canPayInvoice(loaded.status) && !['paid', 'canceled', 'refunded', 'on_hold'].includes(loaded.status)) throw new Error()
    if (loaded.status !== 'unpaid' || owner.kind === 'method') {
      terminalRef.current = ['paid', 'canceled', 'refunded'].includes(loaded.status)
      setPendingReturnNotice(null)
      setActiveOceanSession(null)
      if (loaded.status === 'paid' && owner.kind !== 'load' && !receiptMode) {
        window.location.replace(receiptPath)
      } else if (!receiptMode) clearPaymentReturnQueryParam(loaded.payment_path)
    }
    const nextChoice = paymentChoiceKey(loaded)
    // Keep the preparing frame across our own method change. Invalidate it on external changes.
    if (lastChoice.current !== nextChoice && owner.kind !== 'method') setCardEpoch(n => n + 1)
    lastChoice.current = nextChoice
    setInvoice(loaded)
    setLoadError(null)
    setSavedChoice(previous => loaded.status !== 'failed' && previous === paymentChoiceKey(loaded) ? previous : null)
    if (!resetForm && formHydratedRef.current) return
    formHydratedRef.current = true
    setEmail(loaded.email || '')
    setShipping(toInvoiceAddressForm(loaded.shipping_address))
    setSameAddress(!invoiceAddressesDiffer(loaded.shipping_address, loaded.billing_address))
    setBilling(toInvoiceAddressForm(loaded.billing_address))
    setEmailError(null)
    setShippingErrors({})
    setBillingErrors({})
  }, [receiptMode, receiptPath])

  // Recovery reads share the failing operation's lock. A closed-invoice error
  // cannot be undone by a stale unpaid read, even when the user retries.
  const query = useCallback(async (owner: Operation, kind: QueryKind) => {
    try {
      const { invoice: latest } = kind === 'verify'
        ? await completeInvoicePaymentByToken(token)
        : await fetchInvoiceByToken(token)
      if (activeRef.current !== owner) return
      if (kind === 'status' && canPayInvoice(latest.status)) throw new Error()
      applySnapshot(owner, latest, kind === 'load' || kind === 'details')
      if (!canPayInvoice(latest.status)) return
      if (kind === 'verify' && latest.status === 'unpaid') {
        setPendingReturnNotice(
          'If you cancelled, select a different method below. We will check the previous payment before switching. If you already paid, do not pay again.'
        )
      } else if (kind === 'details' && latest.status === 'unpaid') {
        setSavedChoice(paymentChoiceKey(latest))
        setSubmitError(SAVED_INVOICE_DETAILS_NOTICE)
      } else if (kind === 'version') {
        setSubmitError(INVOICE_VERSION_NOTICE)
      }
    } catch (err) {
      if (activeRef.current !== owner) return
      if (kind === 'verify' && isInvoiceTerminalError(err)) {
        await query(owner, 'status')
        return
      }
      setLoadError({
        retry: kind,
        status: err instanceof StoreApiError ? err.status : undefined,
        message: kind === 'status'
          ? 'This invoice is closed for payment. Please retry to see its latest status.'
          : kind === 'verify' && !(err instanceof StoreApiError && err.status === 404)
            ? 'We are still confirming your payment. Please try again in a moment and do not pay twice.'
            : describeInvoiceError(err),
      })
    }
  }, [applySnapshot, token])

  const runQuery = useCallback(async (kind: QueryKind) => {
    const owner = begin(kind)
    if (!owner) return
    setActiveOceanSession(null)
    try {
      await query(owner, kind)
    } finally {
      finish(owner)
    }
  }, [begin, query, finish])

  useEffect(() => {
    setApplePaySupported(detectApplePaySupport())
    const returning = !receiptMode && (initialPaymentReturn ||
      new URLSearchParams(window.location.search).get('payment_return') === '1')
    void runQuery(returning ? 'verify' : 'load')
    return () => { activeRef.current = null }
  }, [initialPaymentReturn, receiptMode, runQuery])

  useEffect(() => {
    if (receiptMode) return
    const onBack = (event: PageTransitionEvent) => {
      if (!event.persisted || terminalRef.current) return
      // Re-read the order after browser Back. Never replay a payment or a
      // capture from the restored page, and keep any unsaved address edits.
      if (activeRef.current?.kind === 'ocean') finish(activeRef.current)
      setCardEpoch(n => n + 1)
      void runQuery('refresh')
    }
    window.addEventListener('pageshow', onBack)
    return () => window.removeEventListener('pageshow', onBack)
  }, [finish, receiptMode, runQuery])

  const awaitingReturn = !!pendingReturnNotice ||
    (loadError?.retry === 'verify' && loadError.status !== 404)
  useEffect(() => {
    const status = invoice?.status
    if (!awaitingReturn && status !== 'on_hold' && status !== 'unpaid') return
    let stopped = false
    let reading = false
    let readAgain = false
    let retries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let events: EventSource | undefined
    // A gateway can notify Medusa after the browser returns. Events are only
    // hints. Never replay capture or trust a browser event as evidence of payment.
    const schedule = (ms: number) => {
      clearTimeout(timer)
      if (!stopped && !terminalRef.current) timer = setTimeout(check, ms)
    }
    async function check() {
      if (stopped || terminalRef.current) return
      if (reading) { readAgain = true; return }
      if (activeRef.current && activeRef.current.kind !== 'ocean') return schedule(800)
      reading = true
      try {
        const { invoice: next } = await fetchInvoiceByToken(token)
        if (stopped || terminalRef.current) return
        if (next.status === 'unpaid' || next.status === status) return
        // A verified capture can precede the embedded SDK callback.
        if (activeRef.current?.kind === 'ocean' && next.status === 'paid') finish(activeRef.current)
        const owner = begin('refresh')
        if (!owner) { readAgain = true; return }
        try { applySnapshot(owner, next) } finally { finish(owner) }
      } catch {
        // A failed read must not clear the buyer's form or an active card iframe.
      } finally {
        reading = false
        if (readAgain) { readAgain = false; schedule(800) }
        else schedule(awaitingReturn ? Math.min(15000, 1500 * 2 ** ++retries) : 30000)
      }
    }
    // Unopened Woo links have no Medusa payment collection to subscribe to.
    if (!invoice?.id?.startsWith('woo_') && typeof EventSource === 'function') {
      events = new EventSource('/pay/api/invoices/' + encodeURIComponent(token) + '/events')
      events.addEventListener('payment-status', event => {
        try {
          const current = JSON.parse(event.data).status
          if (current !== status && current !== 'unpaid') void check()
        } catch { /* the fallback read still runs */ }
      })
    }
    schedule(awaitingReturn ? 1200 : 30000)
    const resume = () => { if (document.visibilityState === 'visible') void check() }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      stopped = true
      clearTimeout(timer)
      events?.close()
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [applySnapshot, awaitingReturn, begin, finish, invoice?.id, invoice?.status, token])

  useEffect(() => subscribeSessionChanges(() => {
    // No account lookup. An SDK submission owns its form until callback.
    if (activeRef.current?.kind === 'ocean') return
    formHydratedRef.current = false
    setEmail('')
    setShipping({ ...EMPTY_INVOICE_ADDRESS })
    setBilling({ ...EMPTY_INVOICE_ADDRESS })
    setEmailError(null)
    setShippingErrors({})
    setBillingErrors({})
    setSavedChoice(null)
    setActiveOceanSession(null)
  }), [])

  const runMutation = async (
    kind: 'payment' | 'method',
    action: (owner: Operation) => Promise<void>
  ) => {
    const owner = begin(kind)
    if (!owner) return
    setActiveOceanSession(null)
    try {
      await action(owner)
    } catch (err) {
      if (activeRef.current !== owner) return
      if (isInvoiceTerminalError(err)) await query(owner, 'status')
      else if (isInvoiceOpenPaymentError(err)) await query(owner, 'details')
      else if (isInvoiceVersionConflictError(err)) await query(owner, 'version')
      else setSubmitError(navigator.onLine === false
        ? 'You are offline. Reconnect and check your payment status before continuing.'
        : describeInvoiceError(err))
    } finally {
      finish(owner)
    }
  }

  const handleSelectMethod = async (nextProvider: InvoiceProviderId) => {
    if (!invoice || !canPayInvoice(invoice.status) || nextProvider === selectedProvider || loadError) return
    await runMutation('method', async owner => {
      setPendingMethod(nextProvider)
      const result = await switchInvoicePaymentMethod(token, {
        provider_id: nextProvider,
        payment_version: invoice.payment_choice.version,
      })
      applySnapshot(owner, result.invoice)
    })
  }

  const handleOceanDeclinedOrError = useCallback(
    (_message: string, options?: { clearAttempt?: boolean }) => {
      setSubmitError('We could not complete the payment. Please check your details or choose another payment method.')
      if (options?.clearAttempt) {
        setActiveOceanSession(null)
        setSavedChoice(null)
      }
    },
    []
  )

  const handleOceanProcessing = useCallback((processing: boolean) => {
    // Hand the lock to the same card frame without briefly enabling a second submit.
    if (processing && activeRef.current?.kind === 'payment') {
      activeRef.current = { kind: 'ocean' }
      setOperation('ocean')
    } else if (processing) begin('ocean')
    else if (activeRef.current?.kind === 'ocean') finish(activeRef.current)
  }, [begin, finish])

  const handleSubmitPayment = async () => {
    if (!invoice || !canPayInvoice(invoice.status) || !selectedProvider || busy || loadError) return
    if (activeOceanSession?.method === 'ApplePay') {
      revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
      return
    }

    setSubmitError(null)
    setTermsError(null)
    const nextEmailError = validateInvoiceEmail(email)
    const nextShippingErrors = validateInvoiceAddressFields(shipping)
    const nextBillingErrors = sameAddress ? {} : validateInvoiceAddressFields(billing)
    setEmailError(nextEmailError)
    setShippingErrors(nextShippingErrors)
    setBillingErrors(nextBillingErrors)
    const fieldError = nextEmailError || Object.values(nextShippingErrors)[0] ||
      Object.values(nextBillingErrors)[0]
    if (fieldError) {
      setSubmitError(fieldError)
      // React can batch identical error messages on consecutive taps.
      requestAnimationFrame(() => revealInvoiceControl(document.querySelector<HTMLElement>(
        '[data-testid="invoice-unpaid-checkout"] [aria-invalid="true"]:not(:disabled)'
      )))
      return
    }
    if (!termsAccepted) {
      setTermsError('Please confirm your agreement to continue.')
      setSubmitError('Please confirm the terms and refund policy before paying.')
      revealInvoiceControl(document.getElementById('invoice-terms'))
      return
    }
    if (cardSelected && !inlineCard) {
      revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
      return
    }
    if (activeOceanSession?.method === 'Credit Card') {
      if (!inlineCard?.submit(activeOceanSession.fields, activeOceanSession.sandbox))
        setSubmitError('Please wait for the secure card form and try again.')
      return
    }

    await runMutation('payment', async owner => {
      let current = invoice
      if (current.payment_choice.provider_id !== selectedProvider) {
        const switched = await switchInvoicePaymentMethod(token, {
          provider_id: selectedProvider,
          payment_version: current.payment_choice.version,
        })
        if (activeRef.current !== owner) return
        current = switched.invoice
        applySnapshot(owner, current)
        if (!canPayInvoice(current.status)) return
        const methods = resolveInvoicePaymentMethods(current, applePaySupported, billingCountry)
        if (current.payment_choice.provider_id !== selectedProvider ||
            !methods.some(method => method.id === selectedProvider && method.available)) {
          setSubmitError('Please review the available payment methods and choose again.')
          return
        }
      }

      const { session } = await beginInvoicePaymentSession(token, {
        provider_id: selectedProvider,
        payment_version: current.payment_choice.version,
        email,
        shipping_address: shipping,
        same_address: sameAddress,
        ...(sameAddress ? {} : { billing_address: billing }),
      })
      if (activeRef.current !== owner) return
      const sessionChoice = paymentChoiceKey(current)

      // Medusa freezes shipping per attempt until capture. Recheck status and choice,
      // using the session address first and the order address for older sessions.
      if (invoiceAddressesDiffer(current.shipping_address, shipping)) {
        let saved: PublicInvoiceView
        try {
          saved = (await fetchInvoiceByToken(token)).invoice
        } catch {
          if (activeRef.current === owner) {
            setLoadError({
              retry: 'details',
              message: 'We could not verify your saved delivery details. Please check them again before paying.',
            })
          }
          return
        }
        if (activeRef.current !== owner) return
        const changed = paymentChoiceKey(saved) !== sessionChoice ||
          invoiceAddressesDiffer(session.data?.shipping_address ?? saved.shipping_address, shipping) ||
          !resolveInvoicePaymentMethods(saved, applePaySupported, billingCountry)
            .some(method => method.id === selectedProvider && method.available)
        applySnapshot(owner, saved, changed)
        if (changed) {
          if (paymentChoiceKey(saved) === sessionChoice) setSavedChoice(sessionChoice)
          setSubmitError('Payment details have changed. Please review the saved addresses and payment method before continuing.')
          return
        }
      }

      setSavedChoice(sessionChoice)
      if (session.provider_id !== selectedProvider) throw new Error()
      if (selectedProvider === 'pp_paypal_paypal') {
        const approvalUrl = session.data?.approval_url?.trim()
        if (!approvalUrl || !isAllowedPaypalEndpoint(approvalUrl)) {
          setSubmitError(`Unable to verify PayPal checkout. Please try again or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`)
          return
        }
        window.location.assign(approvalUrl)
        return
      }

      const plan = installmentMethod(selectedProvider)
      if (plan) {
        const data = session.data
        if (data?.mode !== 'installment' || data.method !== plan ||
            data.sandbox !== current.payment_config?.ocean_sandbox ||
            !installmentUrl(data.approval_url, data.sandbox)) throw new Error('Invalid installment session')
        window.location.assign(data.approval_url)
        return
      }
      if (isInvoiceOceanProvider(selectedProvider)) {
        const fields = session.data?.fields
        if (!fields || typeof fields !== 'object') {
          setSubmitError('Unable to initialize secure card checkout right now. Please try again.')
          return
        }
        if (session.data.mode === 'hosted') {
          if (selectedProvider !== 'pp_oceanpayment-applepay_oceanpayment' ||
              session.data.method !== 'ApplePay') throw new Error('Unexpected Apple Pay provider')
          submitHostedApplePay(fields, session.data.sandbox)
          return
        }
        const sandbox = session.data.sandbox ?? (current.payment_config?.ocean_sandbox !== false)
        if (selectedProvider === cardProvider) {
          if (sandbox !== cardSandbox || !inlineCard?.submit(fields, sandbox)) {
            setSubmitError('The secure card form changed. Please review your details and try again.')
            return
          }
        }
        setActiveOceanSession({
          id: session.id,
          choice: sessionChoice,
          formSnapshot,
          providerId: selectedProvider,
          method: selectedProvider === 'pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' : 'Credit Card',
          sandbox,
          fields,
        })
      }
    })
  }

  function editAddress(kind: 'shipping' | 'billing', key: keyof InvoiceAddressFormState, value: string) {
    const update = kind === 'shipping' ? setShipping : setBilling
    const clear = kind === 'shipping' ? setShippingErrors : setBillingErrors
    update(prev => ({ ...prev, [key]: value, ...(key === 'country_code' && { province: '' }) }))
    clear(prev => ({ ...prev, [key]: undefined, ...(key === 'country_code' && { province: undefined }) }))
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  const formattedTotal = invoice ? formatInvoiceMajorMoney(invoice.amount, invoice.currency_code) : '—'
  const primaryButtonLabel = submitting || switchingMethod ? 'Please wait…'
    : operation === 'ocean' ? 'Processing Secure Payment…'
    : !selectedProvider ? 'Payment Unavailable'
    : selectedProvider === 'pp_paypal_paypal' ? 'Pay with PayPal'
    : cardSelected && !inlineCard ? 'Loading card form…'
    : 'Pay for order'

  return (
    <>
    <InvoiceHeader />
    <PageContainer maskSensitiveContent className={styles.page}>
      {verifyingReturn && !invoice ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-3"
          data-testid="invoice-verifying"
        >
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
          <p className="text-base font-semibold text-[#0B0B0B]">
            Confirming Your Payment…
          </p>
          <p className="text-xs text-[#737373]">
            Verifying final settlement status directly with the payment provider.
          </p>
        </Card>
      ) : loading ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
          <p className="text-base font-semibold text-[#0B0B0B]">
            Preparing Your Concierge Checkout…
          </p>
          <p className="text-xs text-[#737373]">
            Loading your private order details from 365D4U Studio.
          </p>
        </Card>
      ) : loadError || !invoice ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-5"
          data-testid="invoice-error-card"
        >
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Private Concierge Checkout
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            {loadError?.status === 404
              ? 'Payment Link Unavailable'
              : loadError?.retry === 'verify'
                ? 'Payment Confirmation Pending'
                : loadError?.retry === 'status'
                  ? 'Checking Payment Status'
                  : 'Unable to Load Order Details'}
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            {loadError?.message ||
              `Please contact your 365D4U jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for a fresh payment link.`}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Button
              variant="secondary"
              loading={busy}
              onClick={() => void runQuery(loadError?.retry ?? 'load')}
              className="w-full sm:w-auto"
            >
              {loadError?.retry === 'status' ? 'Retry Status Check' : 'Try Again'}
            </Button>
            {loadError?.retry !== 'status' ? (
              <ButtonLink href="/" variant="primary" className="w-full sm:w-auto">
                Studio Home
              </ButtonLink>
            ) : null}
          </div>
        </Card>
      ) : invoice.status === 'paid' && !receiptMode ? (
        <Card padding="lg" className="mx-auto max-w-xl space-y-4 text-center" data-testid="invoice-already-paid">
          <Badge variant="success">✓ Paid</Badge>
          <h1 className="text-2xl font-bold">This order has already been paid</h1>
          <p>Order #{invoice.display_id} · {formattedTotal}</p>
          <p className="text-sm">No further payment is needed. Questions?{' '}
            <a className="underline" href={SITE_CONTACT_CONFIG.email.href}>Contact us</a>
          </p>
          <a className="inline-block underline" href={receiptPath}>View receipt</a>
        </Card>
      ) : invoice.status === 'paid' ? (
        (() => {
          const maskedEmail = maskEmailForReceipt(invoice.email)
          const receipt = invoice.receipt_payment
          const method = receipt && paidWith(receipt.provider_id)
          return (
            <div
              className="mx-auto max-w-2xl space-y-6"
              data-testid="invoice-paid-receipt"
            >
              <Card padding="lg" className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[#E5E5E5] pb-6">
                  <div>
                    <Badge variant="success">✓ Paid · Payment Receipt</Badge>
                    <h1 className="mt-3 text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
                      Thank you! Payment confirmed
                    </h1>
                    <p className="mt-1 text-xs text-[#595959] tabular-nums">
                      Order #{invoice.display_id}
                      {receipt?.paid_at ? ` · Paid ${formatDateTime(receipt.paid_at)}` : ''}
                    </p>
                    {method && <p className="mt-1 text-sm">Paid with {method}</p>}
                    {maskedEmail ? (
                      <p className="mt-1 text-xs text-[#737373]">
                        Receipt for {maskedEmail}
                      </p>
                    ) : null}
                  </div>
                  <div className="sm:text-right">
                    <p className="text-[11px] uppercase tracking-[0.1em] text-[#737373]">
                      Total Settled
                    </p>
                    <p
                      className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] mt-0.5 tabular-nums"
                      data-testid="invoice-receipt-total"
                    >
                      {formattedTotal}
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                    Settled Order Details
                  </h2>
                  <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
                    {invoice.items.map((item, idx) => {
                      const safeThumb = toSafeHttpUrl(item.thumbnail)
                      return (
                        <div
                          key={`${item.title}-${idx}`}
                          className="p-4 flex items-center justify-between gap-4"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            {safeThumb ? (
                              <img
                                src={safeThumb}
                                alt={item.title}
                                className="h-14 w-14 shrink-0 rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] object-cover"
                              />
                            ) : null}
                            <div className="min-w-0 space-y-1">
                              <p className="text-sm font-semibold text-[#0B0B0B] break-words">
                                {item.title}
                              </p>
                              <p className="text-xs text-[#595959] tabular-nums">
                                Qty {item.quantity} · Insured Physical Delivery
                              </p>
                            </div>
                          </div>
                          <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                            {formatInvoiceLineTotal(
                              item.unit_price,
                              item.quantity,
                              invoice.currency_code
                            )}
                          </p>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {invoice.customer_note ? (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F7F6F3] p-4 space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#595959]">
                      Advisor Note
                    </p>
                    <p className="text-xs sm:text-sm text-[#111111] whitespace-pre-wrap break-words leading-relaxed">
                      {invoice.customer_note}
                    </p>
                  </div>
                ) : null}

                <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-xs sm:text-sm text-[#595959] leading-relaxed space-y-1">
                  {maskedEmail ? (
                    <p>
                      Order confirmation and shipping updates will be sent to{' '}
                      <span className="font-semibold text-[#0B0B0B]">
                        {maskedEmail}
                      </span>
                      .
                    </p>
                  ) : null}
                  <p>
                    This order has been paid in full and is locked against duplicate charges. Questions? Contact{' '}
                    <a
                      href={SITE_CONTACT_CONFIG.email.href}
                      className="font-semibold text-[#0B0B0B] underline underline-offset-4"
                    >
                      {SITE_CONTACT_CONFIG.email.displayValue}
                    </a>
                    .
                  </p>
                </div>

                <ComplianceAssurance compact />

                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <ButtonLink
                    href="/account/orders"
                    variant="primary"
                    className="flex-1"
                  >
                    Track in My Account
                  </ButtonLink>
                  <ButtonLink href="/" variant="secondary">
                    Studio Home
                  </ButtonLink>
                </div>
              </Card>
            </div>
          )
        })()
      ) : receiptMode && canPayInvoice(invoice.status) ? (
        <Card padding="lg" className="mx-auto max-w-xl space-y-4 text-center">
          <h1 className="text-2xl font-bold">Payment not confirmed</h1>
          <a className="underline" href={paymentPath}>Check order status</a>
        </Card>
      ) : invoice.status === 'on_hold' || invoice.status === 'refunded' ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-5"
          data-testid="invoice-payment-status"
        >
          <p className="text-sm text-[#595959]">Order #{invoice.display_id} · {formattedTotal}</p>
          {invoice.status === 'on_hold' ? (
            <>
              <h1 className="text-2xl font-bold">Payment Pending</h1>
              <p className="text-sm text-[#595959]">
                {invoice.payment_reason === 'echeck'
                  ? 'Your PayPal eCheck is still clearing.'
                  : 'We are waiting for confirmation of your payment.'}{' '}
                Please do not pay again.
              </p>
              <Button variant="secondary" loading={busy} disabled={busy} onClick={() => void runQuery('refresh')}>
                Refresh Status
              </Button>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-bold">Payment Refunded</h1>
              <p className="text-sm text-[#595959]">
                This order has been fully refunded. No further payment is due.
              </p>
            </>
          )}
        </Card>
      ) : invoice.status === 'canceled' ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-5"
          data-testid="invoice-canceled-card"
        >
          <Badge variant="neutral">Order Cancelled</Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            This Order Was Cancelled
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            Order #{invoice.display_id} is no longer open for payment. Please
            contact your 365D4U jewelry advisor at{' '}
            <a
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-semibold text-[#0B0B0B] underline underline-offset-4"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </a>{' '}
            if you would like a new link.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink href="/" variant="primary" className="w-full sm:w-auto">
              Studio Home
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <div className={styles.invoice} data-testid="invoice-unpaid-checkout">
          {availableMethods.some(method => method.available && method.id === cardProvider) &&
            <CardResources sandbox={cardSandbox} />}
          <InvoiceOrder invoice={invoice} />
          {invoice.status === 'failed' && !activeOceanSession ? (
            <Alert variant="danger" title="Payment Failed">
              Your last payment was unsuccessful. Check your details and try again or choose another payment method.
            </Alert>
          ) : null}
          {pendingReturnNotice ? (
            <Alert
              variant="warning"
              title="Payment Confirmation Pending"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  loading={verifyingReturn}
                  disabled={busy}
                  data-testid="invoice-recheck-payment"
                  onClick={() => void runQuery('verify')}
                >
                  Check Payment Status Again
                </Button>
              }
            >
              <p>{pendingReturnNotice}</p>
              <a className="underline" href="#invoice-payment-methods">Change payment method</a>
            </Alert>
          ) : null}

          <form noValidate onSubmit={event => { event.preventDefault(); void handleSubmitPayment() }}>
            {detailsLocked && (
              <p role="status" className={styles.notice}>
                A payment is open with these saved details. To change your email or address, choose a different method.
              </p>
            )}
            <fieldset disabled={fieldsDisabled}>
              <InvoiceAddressFields kind="shipping" address={shipping} errors={shippingErrors}
                email={email} emailError={emailError} onEmail={value => {
                  setEmail(value)
                  setEmailError(null)
                  setSubmitError(null)
                  setActiveOceanSession(null)
                }}
                onChange={(key, value) => editAddress('shipping', key, value)} />
              <label className={styles.same}>
                <input type="checkbox" checked={sameAddress} onChange={event => {
                  setSameAddress(event.target.checked)
                  setBillingErrors({})
                  setSubmitError(null)
                  setActiveOceanSession(null)
                }} />
                Use Shipping Address as Billing Address
              </label>
              {!sameAddress && <InvoiceAddressFields kind="billing" address={billing} errors={billingErrors}
                onChange={(key, value) => editAddress('billing', key, value)} />}
            </fieldset>

            <section id="invoice-payment-methods" className={styles.payment}>
              <h2>Payment</h2>
              {invoice.ocean_allowed === false && selectedProvider && (
                <p className={styles.notice}>Credit Card and Apple Pay are unavailable for this order total.
                  {availableMethods.some(m => m.available && installmentMethod(m.id))
                    ? ' Choose PayPal or an installment option below. Installments are subject to approval.'
                    : ' Please complete checkout securely with PayPal.'}</p>
              )}
              {!selectedProvider ? (
                <Alert variant="warning" title="Payment Methods Unavailable">
                  Please contact {SITE_CONTACT_CONFIG.email.displayValue} for assistance.
                </Alert>
              ) : (
                <div className={styles.options} role="radiogroup" aria-label="Payment method">
                  {availableMethods.map(method => {
                    const selected = selectedProvider === method.id
                    const plan = installmentMethod(method.id)
                    const card = method.id === cardProvider
                    const label = card ? 'Debit or Credit Card Payment' : plan === 'Klarna'
                      ? 'Pay with Klarna' : plan ?? (method.id === 'pp_paypal_paypal' ? 'PayPal' : 'Apple Pay')
                    return (
                      <div key={method.id} className={styles.option} data-selected={selected}>
                        <label>
                          <input type="radio" name="payment_method" value={method.id}
                            aria-checked={selected} checked={selected} disabled={busy || !method.available}
                            data-testid={'invoice-method-' + method.id}
                            onChange={() => void handleSelectMethod(method.id)} />
                          {label}
                          {!method.available && <small>{method.unavailableReason}</small>}
                        </label>
                        {selected && (
                          <div className={styles.detail}>
                            {card ? (
                              <div id="invoice-ocean-panel" tabIndex={-1}>
                                <div className={styles.brands}><InstallmentBadge provider={method.id} /></div>
                                <OceanEmbeddedPanel key={cardEpoch}
                                  attemptRef={'invoice-card-' + invoice.display_id + '-' + cardEpoch}
                                  method="Credit Card" sandbox={cardSandbox} fields={emptyFields}
                                  onInlineCardChange={setInlineCard}
                                  onDeclinedOrError={handleOceanDeclinedOrError}
                                  onProcessingChange={handleOceanProcessing}
                                  onPaymentComplete={() => void runQuery('verify')} />
                              </div>
                            ) : activeOceanSession?.method === 'ApplePay' ? (
                              <div id="invoice-ocean-panel" tabIndex={-1}>
                                <OceanEmbeddedPanel attemptRef={activeOceanSession.id} method="ApplePay"
                                  sandbox={activeOceanSession.sandbox} fields={activeOceanSession.fields}
                                  onDeclinedOrError={handleOceanDeclinedOrError}
                                  onProcessingChange={handleOceanProcessing}
                                  onPaymentComplete={() => void runQuery('verify')} />
                              </div>
                            ) : (
                              <p>{plan ? 'Continue with ' + plan + ' to view your payment options.'
                                : method.id === 'pp_paypal_paypal' ? 'Pay via PayPal.'
                                : 'Pay with Apple Pay on a compatible Apple device.'}</p>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            <div className={styles.submit}>
              <label className={styles.terms}>
                <input id="invoice-terms" type="checkbox" checked={termsAccepted} disabled={busy}
                  aria-invalid={termsError ? true : undefined}
                  onChange={event => {
                    setTermsAccepted(event.target.checked)
                    if (!event.target.checked) setActiveOceanSession(null)
                    setTermsError(null)
                    setSubmitError(null)
                  }} />
                <span>
                  By proceeding with your purchase, you agree to our{' '}
                  <Link href="/terms-conditions" target="_blank">Terms and Conditions</Link> ,{' '}
                  <Link href="/privacy-policy" target="_blank">Privacy Policy</Link> and{' '}
                  <Link href="/refund_returns" target="_blank">Refund &amp; Warranty</Link>
                </span>
              </label>
              {submitError && (
                <div id="invoice-error-message" tabIndex={-1} className="my-4 outline-none">
                  <Alert variant="danger">{submitError}</Alert>
                </div>
              )}
              <button className={styles.pay} type="submit" disabled={busy || !selectedProvider || (cardSelected && !inlineCard)}
                data-testid="invoice-pay-button">
                {primaryButtonLabel}
              </button>
              <button className={styles.refresh} type="button" disabled={busy}
                onClick={() => void runQuery(detailsLocked ? 'load' : 'refresh')}>Refresh Status</button>
            </div>
          </form>
        </div>
      )}
    </PageContainer>
    </>
  )
}
