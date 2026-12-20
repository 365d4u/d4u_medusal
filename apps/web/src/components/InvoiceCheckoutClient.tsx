'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Lock } from 'lucide-react'
import { ComplianceAssurance } from '@/components/ComplianceAssurance'
import { OceanEmbeddedPanel } from '@/components/checkout/OceanEmbeddedPanel'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input, Select } from '@/components/ui/Input'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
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
  isInvoiceBnplProvider,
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
import { resolvePaymentMethodDisplay } from '@/lib/payment-methods-registry'
import { trackPaymentCardViewed } from '@/lib/tracking'

interface InvoiceCheckoutClientProps {
  token: string
  initialPaymentReturn?: boolean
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
    const target =
      paymentPath && paymentPath.startsWith('/pay/')
        ? paymentPath
        : current.pathname
    window.history.replaceState(null, '', target)
  } catch {
    // Ignore history API restrictions in embedded webviews.
  }
}

export function InvoiceCheckoutClient({
  token,
  initialPaymentReturn = false,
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

  const busy = operation !== null
  const submitting = operation === 'payment'
  const switchingMethod = operation === 'method'
  const verifyingReturn = operation === 'verify'
  const loading = !invoice && !loadError
  const availableMethods = useMemo(
    () => invoice ? resolveInvoicePaymentMethods(invoice, applePaySupported) : [],
    [invoice, applePaySupported]
  )
  const selectedProvider = invoice ? pickDefaultInvoiceProvider(invoice, availableMethods) : null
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
    if (!invoice || !invoice.id) return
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
  }, [invoice])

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
    if (loaded.status !== 'unpaid') {
      terminalRef.current = ['paid', 'canceled', 'refunded'].includes(loaded.status)
      setPendingReturnNotice(null)
      setActiveOceanSession(null)
      clearPaymentReturnQueryParam(loaded.payment_path)
    }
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
  }, [])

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
          'Your payment has not been confirmed yet. Please check again before submitting a new payment.'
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
    const returning = initialPaymentReturn ||
      new URLSearchParams(window.location.search).get('payment_return') === '1'
    void runQuery(returning ? 'verify' : 'load')
    return () => { activeRef.current = null }
  }, [initialPaymentReturn, runQuery])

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
      else setSubmitError(describeInvoiceError(err))
    } finally {
      finish(owner)
    }
  }

  const handleSelectMethod = async (nextProvider: InvoiceProviderId) => {
    if (!invoice || !canPayInvoice(invoice.status) || nextProvider === selectedProvider || loadError) return
    await runMutation('method', async owner => {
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
    if (processing) begin('ocean')
    else if (activeRef.current?.kind === 'ocean') finish(activeRef.current)
  }, [begin, finish])

  const handleSubmitPayment = async () => {
    if (!invoice || !canPayInvoice(invoice.status) || !selectedProvider || busy || loadError) return
    if (activeOceanSession) {
      document.getElementById('invoice-ocean-panel')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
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
      return
    }
    if (!termsAccepted) {
      setTermsError('Please confirm your agreement to continue.')
      setSubmitError('Please confirm the terms and refund policy before paying.')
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
        const methods = resolveInvoicePaymentMethods(current, applePaySupported)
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
          !resolveInvoicePaymentMethods(saved, applePaySupported)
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
          setSubmitError('Unable to verify PayPal checkout. Please try again or contact support@custom365d.com.')
          return
        }
        window.location.assign(approvalUrl)
        return
      }

      if (isInvoiceOceanProvider(selectedProvider)) {
        const fields = session.data?.fields
        if (!fields || typeof fields !== 'object') {
          setSubmitError('Unable to initialize secure card checkout right now. Please try again.')
          return
        }
        setActiveOceanSession({
          id: session.id,
          choice: sessionChoice,
          formSnapshot,
          providerId: selectedProvider,
          method: selectedProvider === 'pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' : 'Credit Card',
          sandbox: session.data.sandbox ?? (current.payment_config?.ocean_sandbox !== false),
          fields,
        })
        return
      }

      // Reserved BNPL checkout slot (Klarna / Afterpay): wire Oceanpayment hosted redirect
      // here once the backend BNPL provider is merged on main (see docs/oceanpayment-bnpl-extension-slot.md).
      if (isInvoiceBnplProvider(selectedProvider)) {
        setSubmitError(
          'This installment option is not yet active for online checkout. Please select PayPal or Credit Card.'
        )
      }
    })
  }

  const shippingStateRequired =
    shipping.country_code.toUpperCase() === 'US' ||
    shipping.country_code.toUpperCase() === 'CA'
  const billingStateRequired =
    billing.country_code.toUpperCase() === 'US' ||
    billing.country_code.toUpperCase() === 'CA'

  const formattedTotal = invoice
    ? formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)
    : '—'
  const totalQuantity = useMemo(
    () =>
      (invoice?.items ?? []).reduce(
        (sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 1),
        0
      ),
    [invoice?.items]
  )

  const primaryButtonLabel = useMemo(() => {
    if (submitting) return 'Connecting to Secure Gateway…'
    if (activeOceanSession) {
      return activeOceanSession.method === 'ApplePay'
        ? 'Complete Apple Pay Above'
        : 'Enter Card Details on Left'
    }
    if (!selectedProvider) return 'Payment Unavailable'
    if (selectedProvider === 'pp_paypal_paypal') {
      return `Pay ${formattedTotal} with PayPal`
    }
    if (selectedProvider === 'pp_oceanpayment-applepay_oceanpayment') {
      return `Continue with Apple Pay · ${formattedTotal}`
    }
    if (isInvoiceBnplProvider(selectedProvider)) {
      const display = resolvePaymentMethodDisplay(selectedProvider)
      return `${display.ctaVerb} · ${formattedTotal}`
    }
    return `Continue to Card Payment · ${formattedTotal}`
  }, [submitting, activeOceanSession, selectedProvider, formattedTotal])

  return (
    <PageContainer maskSensitiveContent>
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
              'Please contact your 365D4U jewelry advisor at support@custom365d.com for a fresh payment link.'}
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
      ) : invoice.status === 'paid' ? (
        (() => {
          const maskedEmail = maskEmailForReceipt(invoice.email)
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
                      Payment Confirmed
                    </h1>
                    <p className="mt-1 text-xs text-[#595959] tabular-nums">
                      Order #{invoice.display_id}
                      {invoice.created_at
                        ? ` · Issued ${formatDateTime(invoice.created_at)}`
                        : ''}
                    </p>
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
                      href="mailto:support@custom365d.com"
                      className="font-semibold text-[#0B0B0B] underline underline-offset-4"
                    >
                      support@custom365d.com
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
              href="mailto:support@custom365d.com"
              className="font-semibold text-[#0B0B0B] underline underline-offset-4"
            >
              support@custom365d.com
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
        <div
          className="space-y-8 pb-24 lg:pb-0"
          data-testid="invoice-unpaid-checkout"
        >
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E5E5] pb-6">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
                PRIVATE CONCIERGE CHECKOUT · ORDER #{invoice.display_id}
              </p>
              <h1 className="mt-2 text-3xl sm:text-4xl font-bold text-[#0B0B0B]">
                Review &amp; Complete Your Payment
              </h1>
              <p className="mt-2 text-sm text-[#595959]">
                Complete payment securely in one step. Every piece is crafted to
                order and shipped with insured delivery.
              </p>
            </div>
            <Badge variant="neutral" className="shrink-0 py-1 px-3 tabular-nums">
              Order #{invoice.display_id}
            </Badge>
          </div>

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
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Column: 1. Locked Items & Advisor Note, 2. Address Form, 3. Payment Method */}
            <div className="lg:col-span-7 space-y-6">
              {/* 1. Locked Items Card */}
              <Card padding="md" className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Order Details ({invoice.items.length}{' '}
                    {invoice.items.length === 1 ? 'item' : 'items'})
                  </h2>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runQuery(detailsLocked ? 'load' : 'refresh')}
                    className="text-xs font-medium text-[#595959] hover:text-[#0B0B0B] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
                  >
                    Refresh Status
                  </button>
                </div>

                <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5] bg-white">
                  {invoice.items.map((item, idx) => {
                    const safeThumb = toSafeHttpUrl(item.thumbnail)
                    return (
                      <div
                        key={`${item.title}-${idx}`}
                        className="p-4 sm:p-5 flex items-start justify-between gap-4"
                      >
                        <div className="flex items-start gap-3.5 min-w-0">
                          {safeThumb ? (
                            <img
                              src={safeThumb}
                              alt={item.title}
                              className="h-16 w-16 shrink-0 rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] object-cover"
                            />
                          ) : null}
                          <div className="min-w-0 space-y-1.5">
                            <p className="text-sm sm:text-base font-semibold text-[#0B0B0B] break-words">
                              {item.title}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-[#595959] tabular-nums">
                              <span>Qty {item.quantity}</span>
                              {item.quantity > 1 ? (
                                <span>
                                  ·{' '}
                                  {formatInvoiceMajorMoney(
                                    item.unit_price,
                                    invoice.currency_code
                                  )}{' '}
                                  each
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                        <p className="text-base font-bold text-[#0B0B0B] shrink-0 tabular-nums">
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

                {invoice.customer_note ? (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F7F6F3] p-4 space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#595959]">
                      Note from Your Jewelry Advisor
                    </p>
                    <p className="text-xs sm:text-sm text-[#111111] whitespace-pre-wrap break-words leading-relaxed">
                      {invoice.customer_note}
                    </p>
                  </div>
                ) : null}
              </Card>

              {/* 2. Shipping & Billing Address Card */}
              <Card padding="md" className="space-y-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Shipping &amp; Billing Details
                  </h2>
                  <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                    Insured Delivery
                  </span>
                </div>

                {detailsLocked ? (
                  <p className="text-xs text-[#595959]" role="status">
                    A payment is open with these saved details. To change your email or
                    address, select a different payment method or contact your advisor.
                  </p>
                ) : null}
                <div className="space-y-4">
                  <Input
                    id="invoice-email"
                    data-testid="invoice-email"
                    label="Email Address *"
                    type="email"
                    inputMode="email"
                    required
                    maxLength={254}
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError(null)
                      if (submitError) setSubmitError(null)
                      setActiveOceanSession(null)
                    }}
                    disabled={fieldsDisabled}
                    hint="Payment receipt and insured delivery updates will be sent here."
                    error={emailError}
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <Input
                      id="invoice-shipping-first-name"
                      data-testid="invoice-shipping-first-name"
                      label="First Name *"
                      type="text"
                      required
                      maxLength={200}
                      autoComplete="shipping given-name"
                      placeholder="Evelyn"
                      value={shipping.first_name}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          first_name: e.target.value,
                        }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          first_name: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.first_name}
                    />
                    <Input
                      id="invoice-shipping-last-name"
                      data-testid="invoice-shipping-last-name"
                      label="Last Name *"
                      type="text"
                      required
                      maxLength={200}
                      autoComplete="shipping family-name"
                      placeholder="Sterling"
                      value={shipping.last_name}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          last_name: e.target.value,
                        }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          last_name: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.last_name}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <Input
                      id="invoice-shipping-address-1"
                      data-testid="invoice-shipping-address-1"
                      label="Street Address *"
                      type="text"
                      required
                      maxLength={200}
                      autoComplete="shipping address-line1"
                      placeholder="725 Fifth Avenue"
                      value={shipping.address_1}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          address_1: e.target.value,
                        }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          address_1: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.address_1}
                    />
                    <Input
                      id="invoice-shipping-address-2"
                      data-testid="invoice-shipping-address-2"
                      label="Apartment, Suite, Unit (Optional)"
                      type="text"
                      maxLength={200}
                      autoComplete="shipping address-line2"
                      placeholder="Suite 1400"
                      value={shipping.address_2}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          address_2: e.target.value,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.address_2}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <Select
                      id="invoice-shipping-country"
                      data-testid="invoice-shipping-country"
                      label="Country / Region *"
                      autoComplete="shipping country"
                      value={shipping.country_code.toUpperCase()}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          country_code: e.target.value.toUpperCase(),
                        }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          country_code: undefined,
                          province: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.country_code}
                    >
                      <optgroup label="Popular Markets">
                        {PRIMARY_COUNTRIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="All Countries & Regions">
                        {OTHER_COUNTRIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </optgroup>
                    </Select>
                    <Input
                      id="invoice-shipping-province"
                      data-testid="invoice-shipping-province"
                      label={
                        shippingStateRequired
                          ? 'State / Province *'
                          : 'State / Province'
                      }
                      type="text"
                      required={shippingStateRequired}
                      maxLength={200}
                      autoComplete="shipping address-level1"
                      placeholder={
                        shipping.country_code.toUpperCase() === 'US'
                          ? 'NY'
                          : shipping.country_code.toUpperCase() === 'CA'
                            ? 'ON'
                            : 'Province / Region'
                      }
                      value={shipping.province}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          province: e.target.value,
                        }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          province: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.province}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <Input
                      id="invoice-shipping-city"
                      data-testid="invoice-shipping-city"
                      label="City *"
                      type="text"
                      required
                      maxLength={200}
                      autoComplete="shipping address-level2"
                      placeholder="New York"
                      value={shipping.city}
                      onChange={(e) => {
                        setShipping((s) => ({ ...s, city: e.target.value }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          city: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.city}
                    />
                    <Input
                      id="invoice-shipping-postal-code"
                      data-testid="invoice-shipping-postal-code"
                      label="ZIP / Postal Code"
                      type="text"
                      maxLength={200}
                      autoComplete="shipping postal-code"
                      placeholder="10022"
                      value={shipping.postal_code}
                      onChange={(e) => {
                        setShipping((s) => ({
                          ...s,
                          postal_code: e.target.value,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.postal_code}
                    />
                    <Input
                      id="invoice-shipping-phone"
                      data-testid="invoice-shipping-phone"
                      label="Phone Number *"
                      type="tel"
                      required
                      maxLength={200}
                      autoComplete="shipping tel"
                      placeholder="+1 (212) 555-0194"
                      value={shipping.phone}
                      onChange={(e) => {
                        setShipping((s) => ({ ...s, phone: e.target.value }))
                        setShippingErrors((prev) => ({
                          ...prev,
                          phone: undefined,
                        }))
                        setActiveOceanSession(null)
                      }}
                      disabled={fieldsDisabled}
                      error={shippingErrors.phone}
                    />
                  </div>

                  {/* Billing Address Toggle */}
                  <div className="pt-2 border-t border-[#E5E5E5]">
                    <label className="flex items-center gap-2.5 text-sm text-[#111111] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sameAddress}
                        disabled={fieldsDisabled}
                        onChange={(e) => {
                          setSameAddress(e.target.checked)
                          setBillingErrors({})
                          setActiveOceanSession(null)
                        }}
                        className="h-4 w-4 rounded border-[#A3A3A3] accent-[#0B0B0B] cursor-pointer"
                      />
                      <span>Use Shipping Address as Billing Address</span>
                    </label>
                  </div>

                  {!sameAddress ? (
                    <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 sm:p-5 space-y-3.5">
                      <h3 className="text-sm font-semibold text-[#0B0B0B]">
                        Billing Address
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Input
                          id="invoice-billing-first-name"
                          label="First Name *"
                          type="text"
                          required
                          maxLength={200}
                          autoComplete="billing given-name"
                          value={billing.first_name}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              first_name: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              first_name: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.first_name}
                        />
                        <Input
                          id="invoice-billing-last-name"
                          label="Last Name *"
                          type="text"
                          required
                          maxLength={200}
                          autoComplete="billing family-name"
                          value={billing.last_name}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              last_name: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              last_name: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.last_name}
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Input
                          id="invoice-billing-address-1"
                          label="Street Address *"
                          type="text"
                          required
                          maxLength={200}
                          autoComplete="billing address-line1"
                          value={billing.address_1}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              address_1: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              address_1: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.address_1}
                        />
                        <Input
                          id="invoice-billing-address-2"
                          label="Apartment, Suite, Unit (Optional)"
                          type="text"
                          maxLength={200}
                          autoComplete="billing address-line2"
                          value={billing.address_2}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              address_2: e.target.value,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.address_2}
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Select
                          id="invoice-billing-country"
                          label="Country / Region *"
                          autoComplete="billing country"
                          value={billing.country_code.toUpperCase()}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              country_code: e.target.value.toUpperCase(),
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              country_code: undefined,
                              province: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.country_code}
                        >
                          <optgroup label="Popular Markets">
                            {PRIMARY_COUNTRIES.map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.name} ({c.code})
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="All Countries & Regions">
                            {OTHER_COUNTRIES.map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.name} ({c.code})
                              </option>
                            ))}
                          </optgroup>
                        </Select>
                        <Input
                          id="invoice-billing-province"
                          label={
                            billingStateRequired
                              ? 'State / Province *'
                              : 'State / Province'
                          }
                          type="text"
                          required={billingStateRequired}
                          maxLength={200}
                          autoComplete="billing address-level1"
                          value={billing.province}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              province: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              province: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.province}
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <Input
                          id="invoice-billing-city"
                          label="City *"
                          type="text"
                          required
                          maxLength={200}
                          autoComplete="billing address-level2"
                          value={billing.city}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              city: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              city: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.city}
                        />
                        <Input
                          id="invoice-billing-postal-code"
                          label="ZIP / Postal Code"
                          type="text"
                          maxLength={200}
                          autoComplete="billing postal-code"
                          value={billing.postal_code}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              postal_code: e.target.value,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.postal_code}
                        />
                        <Input
                          id="invoice-billing-phone"
                          label="Phone Number *"
                          type="tel"
                          required
                          maxLength={200}
                          autoComplete="billing tel"
                          value={billing.phone}
                          onChange={(e) => {
                            setBilling((b) => ({
                              ...b,
                              phone: e.target.value,
                            }))
                            setBillingErrors((prev) => ({
                              ...prev,
                              phone: undefined,
                            }))
                            setActiveOceanSession(null)
                          }}
                          disabled={fieldsDisabled}
                          error={billingErrors.phone}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </Card>

              {/* 3. Unified Payment Method Selector */}
              <Card padding="md" className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Select Payment Method
                  </h2>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium tracking-[0.08em] uppercase text-[#737373]">
                    <Lock className="h-3 w-3" strokeWidth={2} />
                    <span>Encrypted Checkout</span>
                  </span>
                </div>

                {invoice.ocean_allowed === false && selectedProvider ? (
                  <Alert
                    variant="warning"
                    title="Single-Transaction Card Limit Reached"
                  >
                    Credit Card and Apple Pay are unavailable for this order
                    total. Please complete checkout securely with PayPal.
                  </Alert>
                ) : null}

                {!selectedProvider ? (
                  <Alert variant="warning" title="Payment Methods Unavailable">
                    No online payment methods are currently enabled for this
                    order. Please contact support@custom365d.com.
                  </Alert>
                ) : (
                  <div
                    role="radiogroup"
                    aria-label="Payment method"
                    className="grid grid-cols-1 gap-2.5"
                  >
                    {availableMethods.map((method) => {
                      const isSelected = selectedProvider === method.id
                      const isDisabled =
                        !method.available || busy

                      return (
                        <button
                          key={method.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          data-testid={`invoice-method-${method.id}`}
                          disabled={isDisabled}
                          onClick={() => void handleSelectMethod(method.id)}
                          className={`w-full text-left rounded-xl border p-4 transition-all ${
                            isSelected
                              ? 'border-[#0B0B0B] bg-[#F6F6F6] ring-1 ring-[#0B0B0B]'
                              : isDisabled
                                ? 'border-[#E5E5E5] bg-[#F6F6F6] opacity-60 cursor-not-allowed'
                                : 'border-[#E5E5E5] bg-white hover:border-[#0B0B0B] cursor-pointer'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <span
                              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                isSelected
                                  ? 'border-[#0B0B0B] bg-[#0B0B0B]'
                                  : 'border-[#A3A3A3] bg-white'
                              }`}
                            >
                              {isSelected ? (
                                <span className="h-1.5 w-1.5 rounded-full bg-white" />
                              ) : null}
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <span className="text-sm font-semibold text-[#0B0B0B]">
                                    {method.label}
                                  </span>
                                  {method.badge ? (
                                    <Badge
                                      variant={
                                        !invoice.ocean_allowed && !method.isBnpl
                                          ? 'dark'
                                          : 'neutral'
                                      }
                                    >
                                      {method.badge}
                                    </Badge>
                                  ) : null}
                                  {method.unavailableReason ? (
                                    <Badge variant="neutral">
                                      {method.unavailableReason}
                                    </Badge>
                                  ) : null}
                                </div>
                                {method.badges.length === 1 ? (
                                  /* eslint-disable-next-line @next/next/no-img-element */
                                  <img
                                    src={method.badges[0].src}
                                    alt={method.badges[0].alt}
                                    width={100}
                                    height={64}
                                    loading="eager"
                                    decoding="async"
                                    className="h-[22px] w-auto aspect-[100/64] shrink-0 rounded-[4px] border border-[#E5E5E5] bg-white block"
                                  />
                                ) : method.brandPillLabel ? (
                                  <span
                                    className={`inline-flex shrink-0 items-center rounded-[4px] px-2 py-0.5 text-[11px] font-bold tracking-[0.01em] ${
                                      method.brandPillClassName ||
                                      'bg-[#F6F6F6] text-[#0B0B0B] border border-[#E5E5E5]'
                                    }`}
                                  >
                                    {method.brandPillLabel}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1 text-xs text-[#595959] leading-relaxed">
                                {method.subtitle}
                              </p>
                              {method.badges.length > 1 ? (
                                <div
                                  className="mt-2.5 flex flex-wrap items-center gap-1.5"
                                  data-testid={`invoice-method-badges-${method.id}`}
                                >
                                  {method.badges.map((badge) => (
                                    /* eslint-disable-next-line @next/next/no-img-element */
                                    <img
                                      key={badge.id}
                                      src={badge.src}
                                      alt={badge.alt}
                                      width={100}
                                      height={64}
                                      loading="eager"
                                      decoding="async"
                                      className="h-[20px] sm:h-[22px] w-auto aspect-[100/64] shrink-0 rounded-[4px] border border-[#E5E5E5] bg-white block"
                                    />
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}

                {activeOceanSession ? (
                  <div id="invoice-ocean-panel" className="pt-2">
                    <OceanEmbeddedPanel
                      attemptRef={activeOceanSession.id}
                      method={activeOceanSession.method}
                      sandbox={activeOceanSession.sandbox}
                      fields={activeOceanSession.fields}
                      onDeclinedOrError={handleOceanDeclinedOrError}
                      onProcessingChange={handleOceanProcessing}
                      onPaymentComplete={() => void runQuery('verify')}
                      submitLabel={`Pay ${formattedTotal} Securely`}
                    />
                  </div>
                ) : null}
              </Card>
            </div>

            {/* Right Column: Sticky Order Summary */}
            <aside className="lg:col-span-5 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-5">
              <Card padding="md" className="space-y-5">
                <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Order Summary
                  </h2>
                  <span className="text-xs text-[#737373] tabular-nums">
                    {totalQuantity} {totalQuantity === 1 ? 'piece' : 'pieces'}
                  </span>
                </div>

                <div className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between text-[#595959]">
                    <span>Order Total</span>
                    <span className="font-medium text-[#111111] tabular-nums">
                      {formattedTotal}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#595959]">
                    <span>Insured Physical Delivery</span>
                    <span className="text-[#15803D] font-medium">Included</span>
                  </div>
                  <div className="border-t border-[#E5E5E5] pt-3 flex items-baseline justify-between">
                    <span className="font-semibold text-[#0B0B0B]">
                      Total Due Today
                    </span>
                    <span
                      className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] tabular-nums"
                      data-testid="invoice-total-due"
                    >
                      {formattedTotal}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="flex items-start gap-2.5 text-xs text-[#595959] leading-relaxed cursor-pointer">
                    <input
                      type="checkbox"
                      checked={termsAccepted}
                      disabled={busy}
                      onChange={(e) => {
                        setTermsAccepted(e.target.checked)
                        if (!e.target.checked) setActiveOceanSession(null)
                        if (termsError) setTermsError(null)
                      }}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#A3A3A3] accent-[#0B0B0B] cursor-pointer"
                    />
                    <span>
                      I confirm the order details above and agree to the{' '}
                      <Link
                        href="/terms-conditions"
                        className="font-medium text-[#111111] underline underline-offset-2"
                      >
                        Terms &amp; Conditions
                      </Link>{' '}
                      and{' '}
                      <Link
                        href="/refund_returns"
                        className="font-medium text-[#111111] underline underline-offset-2"
                      >
                        Refund Policy
                      </Link>
                      .
                    </span>
                  </label>
                  {termsError ? (
                    <p className="text-xs text-[#B91C1C]">{termsError}</p>
                  ) : null}
                </div>

                {submitError ? (
                  <Alert variant="danger">{submitError}</Alert>
                ) : null}

                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={submitting || switchingMethod}
                  disabled={busy || !selectedProvider}
                  data-testid="invoice-pay-button"
                  onClick={() => void handleSubmitPayment()}
                >
                  {primaryButtonLabel}
                </Button>

                <p className="text-center text-[11px] text-[#737373] leading-relaxed">
                  Every payment is verified directly with your payment provider
                  before confirming your order.
                </p>
              </Card>

              <ComplianceAssurance compact />
            </aside>
          </div>

          {/* Mobile Sticky Bottom Pay Bar (Solid White Surface) */}
          <div className="lg:hidden fixed inset-x-0 bottom-0 z-20 border-t border-[#E5E5E5] bg-white px-4 py-3 shadow-[0_-4px_20px_rgba(0,0,0,0.06)]">
            <div className="mx-auto max-w-6xl flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  Total Due Today
                </p>
                <p className="text-lg font-bold text-[#0B0B0B] tabular-nums">
                  {formattedTotal}
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                loading={submitting || switchingMethod}
                disabled={busy || !selectedProvider}
                onClick={() => void handleSubmitPayment()}
                className="shrink-0 min-w-[170px]"
              >
                {submitting ? 'Connecting…' : `Pay ${formattedTotal}`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </PageContainer>
  )
}
