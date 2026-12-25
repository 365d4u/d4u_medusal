'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchAccountSession } from '@/lib/account-api'
import { restoreCheckoutDraft } from '@/lib/checkout-draft'
import type { UnifiedPaymentChannel, UnifiedResolveResponse } from '@d4u/contracts/unified-payment'
import { failedPayment, rememberDeparture, unavailable } from '@/lib/unified-payment'
import { PaymentProgress } from './unified/UnifiedPaymentReturnClient'
import { useUnifiedPaymentFlow } from './unified/useUnifiedPaymentFlow'
import { CardResources } from '@/components/checkout/OceanEmbeddedPanel'
import { checkoutUI } from './CheckoutLayout'
import { revealCheckoutControl } from './PaymentContactAddressForm'
import { CheckoutValidationSummaryBanner } from './CheckoutValidationUI'
import { useCheckoutValidation } from './useCheckoutValidation'
import {
  mergeCheckoutAddressWithDraft,
  useAccountEmailPrefill,
  useUnifiedCheckoutFlow,
} from './unified/useUnifiedCheckoutFlow'
import {
  UnifiedCheckoutLayout,
  UnifiedCheckoutLoadingState,
  UnifiedCheckoutStatusCard,
  UnifiedCheckoutSubmitArea,
  UnifiedCheckoutTermsRow,
} from './unified/UnifiedCheckoutLayout'
import { UnifiedContactAddressForm } from './unified/UnifiedContactAddressForm'
import {
  UnifiedPaymentMethodSection,
  type UnifiedPaymentOptionItem,
} from './unified/UnifiedPaymentMethodSection'
import { InvoiceOrder } from '@/components/invoice/InvoiceOrder'
import { InvoiceAlreadyPaid, InvoiceReceipt } from '@/components/invoice/InvoiceReceipt'
import {
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
} from '@/lib/checkout-validation'
import { subscribePaymentSessionChanges } from '@/lib/store-api'
import { installmentMethod } from '@/lib/installments'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import {
  EMPTY_INVOICE_ADDRESS, formatInvoiceMajorMoney, invoiceAddressesDiffer, normalizeInvoiceAddressForSubmit,
  toInvoiceAddressForm, validateInvoiceAddressFields, validateInvoiceEmail,
  type InvoiceAddressFormState, type InvoiceProviderId, type PublicInvoiceView,
} from '@/lib/invoice-api'
import { trackAddPaymentInfo, trackConfirmedPurchases, trackPaymentCardViewed } from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const cardProvider = 'pp_oceanpayment_oceanpayment'
const emptyFields: Record<string, string> = {}
const options = {
  paypal: ['pp_paypal_paypal', 'Proceed to PayPal'],
  ocean_card: [cardProvider, 'Pay Securely'],
  applepay_hosted: ['pp_oceanpayment-applepay_oceanpayment', 'Continue with Apple Pay'],
  klarna: ['pp_oceanpayment-klarna_oceanpayment', 'Continue to Klarna'],
  afterpay: ['pp_oceanpayment-afterpay_oceanpayment', 'Continue to Afterpay'],
} as const satisfies Record<UnifiedPaymentChannel, [InvoiceProviderId, string]>

function invoiceView(quote: UnifiedResolveResponse | undefined, token: string): PublicInvoiceView | undefined {
  if (!quote?.invoice) return
  const { invoice, current } = quote
  const provider = options[current?.channel ?? 'paypal'][0]
  return {
    ...invoice, display_id: Number(quote.display_ref), amount: quote.amount_cents / 100,
    currency_code: quote.currency_code, payment_choice: { provider_id: provider, version: 0 },
    ocean_allowed: true, payment_path: '/pay/' + token,
    receipt_payment: current?.receipt ? { paid_at: current.receipt.paid_at, provider_id: provider } : invoice.receipt_payment,
  }
}

export function InvoiceCheckoutClient({ token, receiptMode = false }: { token: string; receiptMode?: boolean }) {
  const [email, setEmail] = useState('')
  const [shipping, setShipping] = useState({ ...EMPTY_INVOICE_ADDRESS })
  const [billing, setBilling] = useState({ ...EMPTY_INVOICE_ADDRESS })
  const [sameAddress, setSameAddress] = useState(true)
  const [choice, setChoice] = useState<string>()
  const [processing, setProcessing] = useState(false)
  const [cardEpoch, setCardEpoch] = useState(0)
  const rotation = useRef(0)
  const [hydrated, setHydrated] = useState(false)
  const emailEditedRef = useRef(false)
  const trackedInvoiceIdRef = useRef('')
  const payment = useUnifiedPaymentFlow({
    version: 1, target: { kind: 'invoice', token },
    ...(hydrated && { market: { shipping_country: shipping.country_code,
      billing_country: sameAddress ? shipping.country_code : billing.country_code } }),
  })
  const { current, quote, refresh, setError } = payment
  const invoice = useMemo(() => invoiceView(quote, token), [quote, token])
  const payable = current?.safe_to_retry !== false && (invoice?.status === 'unpaid' || invoice?.status === 'failed')
  const activeRef = useRef(current)
  activeRef.current = current
  const redirectCard = useCallback(() => {
    if (activeRef.current) rememberDeparture(activeRef.current.ref)
  }, [])
  const flow = useUnifiedCheckoutFlow<InvoiceProviderId>({
    disabled: !payable || receiptMode,
    resolveDraftTarget: () => ({ kind: 'invoice', target: token }),
    getDraftSnapshot: () => ({ email, shipping, sameAddress, ...(!sameAddress && { billing }), provider: choice }),
    canPersistDraft: () => hydrated && payable && !receiptMode,
    subscribeSessionChange: subscribePaymentSessionChanges,
    getEpoch: () => rotation.current,
    canCommitDraft: (target, epoch) => target.target === token && rotation.current === epoch,
    onSessionReset: () => {
      ++rotation.current
      payment.invalidate()
      setCardEpoch(n => n + 1)
      setProcessing(false)
      setEmail('')
      setShipping({ ...EMPTY_INVOICE_ADDRESS })
      setBilling({ ...EMPTY_INVOICE_ADDRESS })
      setSameAddress(true)
      setChoice(undefined)
      emailEditedRef.current = true
    },
    draftWatchDeps: [email, shipping, billing, sameAddress, choice, hydrated],
  })

  useEffect(() => {
    if (!processing) return
    const timer = window.setTimeout(() => {
      setProcessing(false)
      setCardEpoch(n => n + 1)
      setError(previous => previous || unavailable)
      void refresh()
    }, 30_000)
    return () => clearTimeout(timer)
  }, [processing, refresh, setError])

  useEffect(() => {
    if (!invoice || hydrated || !payable || receiptMode) return
    let live = true
    const epoch = rotation.current
    void restoreCheckoutDraft('invoice', token).catch(() => null).then(draft => {
      if (!live) return
      if (epoch !== rotation.current) { setHydrated(true); return }
      const ship = toInvoiceAddressForm(invoice.shipping_address)
      const bill = toInvoiceAddressForm(invoice.billing_address)
      setEmail(draft?.email || invoice.email)
      setShipping(draft ? mergeCheckoutAddressWithDraft(ship, draft.shipping) : ship)
      setBilling(draft ? mergeCheckoutAddressWithDraft(bill, draft.billing) : bill)
      setSameAddress(draft?.sameAddress ?? !invoiceAddressesDiffer(invoice.shipping_address, invoice.billing_address))
      setChoice(draft?.provider ?? (current && options[current.channel][0]) ?? undefined)
      setHydrated(true)
    })
    return () => { live = false }
  }, [token, invoice, current, hydrated, payable, receiptMode])

  useAccountEmailPrefill({
    scope: hydrated ? token : null, fetchSession: fetchAccountSession,
    canApply: () => !emailEditedRef.current && !email.trim(),
    onPrefill: value => setEmail(previous => previous || value),
  })
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('payment_failed') === '1') setError(failedPayment)
  }, [setError])

  const receiptPath = '/pay/' + token + '/thank-you'
  useEffect(() => {
    if (invoice?.status !== 'paid') return
    flow.draft.clear({ kind: 'invoice', target: token })
    if (invoice.tracking_purchases?.length) trackConfirmedPurchases(invoice.tracking_purchases)
    if (!receiptMode && hydrated) window.location.replace(receiptPath)
  }, [invoice, hydrated, receiptMode, receiptPath, token])

  useEffect(() => {
    if (receiptMode || !invoice || !invoice.id) return
    if (trackedInvoiceIdRef.current === invoice.id) return
    trackedInvoiceIdRef.current = invoice.id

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

  const availableMethods = (quote?.channels ?? []).map(channel => ({
    channel, id: options[channel][0], available: channel !== 'applepay_hosted' || flow.applePaySupported,
    unavailableReason: channel === 'applepay_hosted' ? 'Use a compatible Apple device.' : undefined,
  }))
  const selected = availableMethods.find(method => method.id === choice && method.available) ??
    availableMethods.find(method => method.available)
  const selectedProvider = selected?.id ?? null
  const oceanSelected = !!selected && selected.channel !== 'paypal'
  const cardSandbox = quote?.invoice?.ocean_sandbox ?? false
  const actionBusy = payment.busy || processing
  const fieldsDisabled = actionBusy

  const validateDetails = (ocean: boolean) => ({
    'invoice-email': validateInvoiceEmail(email, { ocean }),
    ...buildAddressErrorMap(
      'invoice',
      'shipping',
      validateInvoiceAddressFields(shipping, { ocean, kind: 'shipping' })
    ),
    ...(sameAddress
      ? {}
      : buildAddressErrorMap(
          'invoice',
          'billing',
          validateInvoiceAddressFields(billing, { ocean, kind: 'billing' })
        )),
  })
  const rawErrorMap = validateDetails(oceanSelected)
  const orderedFieldIds = useMemo(
    () => [
      'invoice-email',
      ...buildOrderedAddressIds('invoice', 'shipping'),
      ...(sameAddress ? [] : buildOrderedAddressIds('invoice', 'billing')),
    ],
    [sameAddress]
  )

  const validation = useCheckoutValidation(rawErrorMap, orderedFieldIds)

  const visibleEmailError = validation.visibleErrors['invoice-email'] ?? null
  const visibleShippingErrors = useMemo(
    () => pickAddressVisibleErrors('invoice', 'shipping', validation.visibleErrors),
    [validation.visibleErrors]
  )
  const visibleBillingErrors = useMemo(
    () =>
      sameAddress
        ? {}
        : pickAddressVisibleErrors('invoice', 'billing', validation.visibleErrors),
    [sameAddress, validation.visibleErrors]
  )
  function editAddress(kind: 'shipping' | 'billing', key: keyof InvoiceAddressFormState, value: string) {
    flow.draft.markEdited()
    const update = kind === 'shipping' ? setShipping : setBilling
    const currentAddr = kind === 'shipping' ? shipping : billing
    const nextAddr: InvoiceAddressFormState = {
      ...currentAddr,
      [key]: value,
      ...(key === 'country_code' && { province: '' }),
    }
    const nextErrs = validateInvoiceAddressFields(nextAddr, {
      ocean: oceanSelected,
      kind,
    })
    update(nextAddr)
    validation.markChanged(addressFieldDomId('invoice', kind, key), Boolean(nextErrs[key]))
    if (key === 'country_code') {
      validation.clearFields([addressFieldDomId('invoice', kind, 'province')])
    }
  }

  function handleSelectMethod(id: InvoiceProviderId) {
    if (selectedProvider === id) return
    flow.draft.markEdited()
    setChoice(id)
    payment.switchMethod()
  }
  async function handleSubmitPayment() {
    if (!selected || actionBusy || !validation.validateOnSubmit().ok) return
    if (selected.channel === 'ocean_card' && !payment.inlineCard) {
      revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
      return
    }
    trackAddPaymentInfo({ kind: 'invoice', amountCents: quote!.amount_cents, currency: quote!.currency_code })
    await payment.submit({
      channel: selected.channel, contact: { email: email.trim(), shipping_address: normalizeInvoiceAddressForSubmit(shipping),
        ...(!sameAddress && { billing_address: normalizeInvoiceAddressForSubmit(billing) }) },
    }, () => flow.draft.persistNow({ email, shipping, sameAddress, ...(!sameAddress && { billing }), provider: selected.id }))
  }

  if (!invoice || (payable && !hydrated && !receiptMode)) {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      {payment.error && !invoice ? <UnifiedCheckoutStatusCard title="Unable to Load Order Details"
        body={payment.error} actions={<Button variant="secondary" onClick={refresh}>Try Again</Button>} /> :
        <UnifiedCheckoutLoadingState title="Loading Your Invoice…" subtitle="Preparing your secure payment." />}
    </PageContainer>
  }
  if (invoice.status === 'paid' && !receiptMode) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <InvoiceAlreadyPaid number={invoice.display_id} receiptPath={receiptPath} />
      </PageContainer>
    )
  }

  if (invoice.status === 'paid') {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <InvoiceReceipt invoice={invoice} />
      </PageContainer>
    )
  }

  if (current && !current.safe_to_retry && !['refunded', 'canceled'].includes(invoice.status)) {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      <PaymentProgress view={current} refresh={refresh} />
    </PageContainer>
  }
  if (receiptMode && payable) return <PageContainer maskSensitiveContent className={checkoutUI.page}>
    <UnifiedCheckoutStatusCard title="Payment Not Completed" body="Return to your invoice to continue."
      actions={<ButtonLink href={invoice.payment_path}>Return to Invoice</ButtonLink>} />
  </PageContainer>
  if (invoice.status === 'approved' || invoice.status === 'on_hold') {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      <UnifiedCheckoutStatusCard title="Confirming Your Payment" body="We’re checking your payment. Please do not pay again."
        actions={<Button variant="secondary" onClick={refresh}>Refresh Status</Button>} />
    </PageContainer>
  }

  const primaryButtonLabel = selected ? options[selected.channel][1] : 'Payment Unavailable'
  const submitAlert = payment.error ? <Alert variant="danger" title="Payment Update">{payment.error}</Alert> : null
  if (invoice.status === 'refunded') {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          testId="invoice-payment-status"
          eyebrow={`Order #${invoice.display_id} · ${formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}`}
          title="Payment Refunded"
          body="This order has been fully refunded. No further payment is due."
        />
      </PageContainer>
    )
  }

  if (invoice.status === 'canceled') {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          testId="invoice-canceled-card"
          badge={{ label: 'Order Cancelled', variant: 'neutral' }}
          title="This Order Was Cancelled"
          body={
            <>
              Order #{invoice.display_id} is no longer open for payment. Please contact your
              365D4U jewelry advisor at{' '}
              <a
                href={SITE_CONTACT_CONFIG.email.href}
                className="font-semibold text-[#0B0B0B] underline underline-offset-4"
              >
                {SITE_CONTACT_CONFIG.email.displayValue}
              </a>{' '}
              if you would like a new link.
            </>
          }
          actions={
            <ButtonLink href="/" variant="primary" className="w-full sm:w-auto">
              Studio Home
            </ButtonLink>
          }
        />
      </PageContainer>
    )
  }

  const unifiedMethods: UnifiedPaymentOptionItem[] = availableMethods.map((method) => {
    const plan = installmentMethod(method.id)
    const isCard = method.id === cardProvider
    const label = isCard
      ? 'Debit or Credit Card Payment'
      : plan === 'Klarna'
        ? 'Pay with Klarna'
        : plan ?? (method.id === 'pp_paypal_paypal' ? 'PayPal' : 'Apple Pay')
    const detailNote = plan
      ? 'Continue to ' + plan + ' to view your payment options.'
      : method.id === 'pp_paypal_paypal'
        ? 'Continue to PayPal to complete your purchase.'
        : 'Pay with Apple Pay on a compatible Apple device.'
    return {
      id: method.id,
      label,
      logoProvider: method.id,
      isCard,
      isApplePay: method.id === 'pp_oceanpayment-applepay_oceanpayment',
      available: method.available,
      unavailableReason: method.unavailableReason,
      radioTestId: 'invoice-method-' + method.id,
      detailNote,
    }
  })

  return (
    <UnifiedCheckoutLayout
      testId="invoice-unpaid-checkout"
      title="Invoice payment"
      titleDetail={<>Order #{invoice.display_id}</>}
      headSlot={
        availableMethods.some((method) => method.available && method.id === cardProvider) ? (
          <CardResources sandbox={cardSandbox} />
        ) : null
      }
      banners={
        invoice.status === 'failed' && !payment.error ? (
          <Alert variant="danger" title="Payment Failed">
            Your last payment was unsuccessful. Check your details and try again or choose
            another payment method.
          </Alert>
        ) : null
      }
      summary={<InvoiceOrder invoice={invoice} />}
      summaryFirst
    >
      <form
        className="min-w-0 space-y-8 order-2 lg:order-none lg:col-start-1 lg:row-start-1"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void handleSubmitPayment()
        }}
      >
        {validation.showSummary ? (
          <CheckoutValidationSummaryBanner
            issues={validation.visibleIssues}
            onJumpToFirst={validation.jumpToFirst}
            testId="invoice-validation-summary"
          />
        ) : null}

        <UnifiedContactAddressForm
          mode="payment"
          idPrefix="invoice"
          email={email}
          emailError={visibleEmailError}
          onEmailChange={(value) => {
            emailEditedRef.current = true
            flow.draft.markEdited()
            setEmail(value)
            validation.markChanged(
              'invoice-email',
              Boolean(validateInvoiceEmail(value, { ocean: oceanSelected }))
            )
          }}
          onEmailBlur={(value) => validation.markBlurred('invoice-email', value)}
          shipping={shipping}
          shippingErrors={visibleShippingErrors}
          onShippingChange={(key, value) => editAddress('shipping', key, value)}
          onShippingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('invoice', 'shipping', key), value)
          }
          sameAddress={sameAddress}
          onSameAddressChange={(checked) => {
            flow.draft.markEdited()
            setSameAddress(checked)
            if (checked) {
              validation.clearFields(buildOrderedAddressIds('invoice', 'billing'))
            }
          }}
          billing={billing}
          billingErrors={visibleBillingErrors}
          onBillingChange={(key, value) => editAddress('billing', key, value)}
          onBillingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('invoice', 'billing', key), value)
          }
          disabled={fieldsDisabled}
          postalRequiredMode="us_ca"
          emailMaxLength={254}
        />

        <UnifiedPaymentMethodSection
          sectionId="invoice-payment-methods"
          variant="button-radio"
          radioName="payment_method"
          methods={unifiedMethods}
          selectedId={selectedProvider}
          onSelect={(id) => handleSelectMethod(id as InvoiceProviderId)}
          disabled={actionBusy}
          emptyNotice={
            <Alert variant="warning" title="Payment Methods Unavailable">
              Please contact {SITE_CONTACT_CONFIG.email.displayValue} for assistance.
            </Alert>
          }
          oceanEmbedded={{
            panelId: 'invoice-ocean-panel',
            card: {
              enabled: true,
              panelKey: cardEpoch,
              attemptRef: 'invoice-card-' + invoice.display_id + '-' + cardEpoch,
              sandbox: cardSandbox,
              fields: emptyFields,
              onInlineCardChange: payment.setInlineCard,
              onDeclinedOrError: payment.decline,
              onProcessingChange: setProcessing,
              onGatewayRedirect: redirectCard,
              onPaymentComplete: () => void payment.confirm(),
            },
          }}
        />

        <UnifiedCheckoutSubmitArea
          terms={<UnifiedCheckoutTermsRow id="invoice-terms" />}
          errorAlert={submitAlert}
          showValidationSummary={validation.showSummary}
          validationIssues={validation.visibleIssues}
          onJumpToFirstError={validation.jumpToFirst}
          validationSummaryTestId="invoice-validation-summary-bottom"
          primaryButton={
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={actionBusy}
              disabled={actionBusy || !selected}
              className={checkoutUI.action}
              data-checkout-submit="true"
              data-testid="invoice-pay-button"
            >
              {primaryButtonLabel}
            </Button>
          }
        />
      </form>
    </UnifiedCheckoutLayout>
  )
}
