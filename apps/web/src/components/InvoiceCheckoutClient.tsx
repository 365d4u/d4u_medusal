'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { fetchAccountSession } from '@/lib/account-api'
import {
  clearCheckoutDraft,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  subscribeDraftGenChanged,
  type CheckoutDraft,
} from '@/lib/checkout-draft'
import { CardResources, OceanEmbeddedPanel, type InlineCardControl } from '@/components/checkout/OceanEmbeddedPanel'
import { CheckoutTitle, SameBillingAddress, checkoutUI } from './checkout/CheckoutLayout'
import {
  CheckoutFieldErrorText,
  CheckoutValidationSummaryBanner,
} from './checkout/CheckoutValidationUI'
import { useCheckoutValidation } from './checkout/useCheckoutValidation'
import { InvoiceAddressFields, InvoiceOrder } from '@/components/invoice/InvoiceOrder'
import { InvoiceAlreadyPaid, InvoiceOnHold, InvoiceReceipt } from '@/components/invoice/InvoiceReceipt'
import styles from '@/components/invoice/OrderPay.module.css'
import {
  ADDRESS_FIELD_ORDER,
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
  scrollAndFocusField,
  type CheckoutAddressShape,
} from '@/lib/checkout-validation'
import { submitHostedApplePay } from '@/lib/store-api'
import { installmentMethod, installmentUrl } from '@/lib/installments'
import { InstallmentBadge } from '@/components/checkout/InstallmentBadge'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import {
  beginInvoicePaymentSession,
  canPayInvoice,
  completeInvoicePaymentByToken,
  describeInvoiceError,
  EMPTY_INVOICE_ADDRESS,
  fetchInvoiceByToken,
  formatInvoiceMajorMoney,
  invoiceAddressesDiffer,
  isInvoiceOceanProvider,
  isInvoiceTerminalError,
  isInvoiceVersionConflictError,
  INVOICE_VERSION_NOTICE,
  pickDefaultInvoiceProvider,
  resolveInvoicePaymentMethods,
  switchInvoicePaymentMethod,
  toInvoiceAddressForm,
  validateInvoiceAddressFields,
  validateInvoiceEmail,
  type InvoiceAddressFormState,
  type InvoiceProviderId,
  type PublicInvoiceView,
} from '@/lib/invoice-api'
import {
  isAllowedPaypalEndpoint,
  StoreApiError,
  subscribePaymentSessionChanges,
} from '@/lib/store-api'
import { trackAddPaymentInfo, trackConfirmedPurchases, trackPaymentCardViewed } from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const cardProvider = 'pp_oceanpayment_oceanpayment'
const methodOrder = [
  'pp_paypal_paypal', cardProvider, 'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment', 'pp_oceanpayment-afterpay_oceanpayment',
]
const INVOICE_PROVIDER_SET = new Set<string>(methodOrder)
const emptyFields: Record<string, string> = {}

function isInvoiceProviderValue(value: unknown): value is InvoiceProviderId {
  return typeof value === 'string' && INVOICE_PROVIDER_SET.has(value)
}

function mergeInvoiceAddressWithDraft(
  server: InvoiceAddressFormState,
  draft?: CheckoutAddressShape
): InvoiceAddressFormState {
  if (!draft) return server
  const hasDraftValue =
    ADDRESS_FIELD_ORDER.some((k) => k !== 'country_code' && Boolean(draft[k]?.trim())) ||
    (Boolean(draft.country_code?.trim()) && draft.country_code.trim().toUpperCase() !== 'US')
  if (!hasDraftValue) return server
  const next = { ...server }
  for (const key of ADDRESS_FIELD_ORDER) {
    if (key === 'country_code') {
      next.country_code = (draft.country_code?.trim() || server.country_code || 'US').toUpperCase()
    } else if (key === 'address_2') {
      next.address_2 = draft.address_1?.trim()
        ? draft.address_2
        : draft.address_2 || server.address_2
    } else {
      next[key] = draft[key]?.trim() ? draft[key] : server[key]
    }
  }
  return next
}

interface InvoiceCheckoutClientProps {
  token: string
  initialPaymentReturn?: boolean
  receiptMode?: boolean
}

function revealInvoiceControl(element: HTMLElement | null) {
  if (!element) return
  if (element.id) {
    scrollAndFocusField(element.id)
    return
  }
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  element.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' })
  element.focus({ preventScroll: true })
}

type QueryKind = 'load' | 'refresh' | 'status' | 'details' | 'version' | 'verify'
type OperationKind = QueryKind | 'method' | 'payment' | 'ocean'
interface Operation { kind: OperationKind; invalidated?: boolean; changingMethod?: boolean }

function paymentChoiceKey(invoice: PublicInvoiceView) {
  const { provider_id, version } = invoice.payment_choice
  // Starting a retry can move a failed invoice back to unpaid without changing the session choice.
  return JSON.stringify([invoice.display_id, canPayInvoice(invoice.status), provider_id, version])
}

function hasSavedDetails(invoice: PublicInvoiceView) {
  return !!invoice.email && !validateInvoiceEmail(invoice.email) &&
    !Object.keys(validateInvoiceAddressFields(toInvoiceAddressForm(invoice.shipping_address))).length &&
    (!invoice.billing_address ||
      !Object.keys(validateInvoiceAddressFields(toInvoiceAddressForm(invoice.billing_address))).length)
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
  const draftDisabledRef = useRef(false)
  const draftEditVersionRef = useRef(0)
  const draftConfirmedVersionRef = useRef(0)
  const draftLeaveFlushedVersionRef = useRef(0)
  const markDraftEdited = useCallback(() => {
    draftEditVersionRef.current += 1
    return draftEditVersionRef.current
  }, [])
  const hasUnconfirmedDraftEdits = useCallback(
    () => draftEditVersionRef.current > draftConfirmedVersionRef.current,
    []
  )
  const confirmDraftVersion = useCallback((version: number) => {
    if (version > draftConfirmedVersionRef.current) {
      draftConfirmedVersionRef.current = version
    }
  }, [])
  const resetDraftDirtyState = useCallback(() => {
    draftEditVersionRef.current = 0
    draftConfirmedVersionRef.current = 0
    draftLeaveFlushedVersionRef.current = 0
  }, [])
  const clearedDraftTokenRef = useRef<string | null>(null)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionVersionRef = useRef(0)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const invoiceRef = useRef<PublicInvoiceView | null>(null)
  invoiceRef.current = invoice
  const klarnaHoldRef = useRef<string | null>(null)
  const [holdRefreshFailed, setHoldRefreshFailed] = useState(false)
  const formHydratedRef = useRef(false)
  const trackedInvoiceIdRef = useRef<string | null>(null)
  const redirectingToReceiptRef = useRef(false)
  const [returningBackgroundPoll, setReturningBackgroundPoll] = useState(false)
  const [applePaySupported, setApplePaySupported] = useState(false)
  const [email, setEmail] = useState('')
  const emailRef = useRef(email)
  emailRef.current = email
  const emailEditedRef = useRef(false)
  const draftRestoredRef = useRef(false)
  const userInteractedRef = useRef(false)
  const prefilledScopeRef = useRef<string | null>(null)
  const [sessionCycle, setSessionCycle] = useState(0)
  const [shipping, setShipping] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [sameAddress, setSameAddress] = useState(true)
  const [billing, setBilling] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [termsAccepted, setTermsAccepted] = useState(true)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [oceanSession, setActiveOceanSession] = useState<ActiveOceanSession | null>(null)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [pendingMethod, setPendingMethod] = useState<InvoiceProviderId | null>(null)
  const [draftMethod, setDraftMethod] = useState<InvoiceProviderId | null>(null)
  const [cardEpoch, setCardEpoch] = useState(0)
  const mountedRef = useRef(true)
  const lastChoice = useRef<string | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})
  const paymentPath = '/pay/' + encodeURIComponent(token)
  const receiptPath = paymentPath + '/thank-you'

  const busy = operation !== null
  const submitting = operation === 'payment'
  const switchingMethod = operation === 'method'
  const verifyingReturn = operation === 'verify'
  const actionBusy = operation === 'payment' || operation === 'ocean' || operation === 'method'
  const loading = !invoice && !loadError
  const billingCountry = (sameAddress ? shipping : billing).country_code
  const availableMethods = useMemo(
    () => invoice ? resolveInvoicePaymentMethods(invoice, applePaySupported, billingCountry)
      .sort((a,b) => methodOrder.indexOf(a.id) - methodOrder.indexOf(b.id)) : [],
    [invoice, applePaySupported, billingCountry]
  )
  // Open the selected row immediately. Only enable checkout after the server confirms the method.
  const selectedProvider = switchingMethod && pendingMethod ? pendingMethod
    : draftMethod && availableMethods.some(m => m.id === draftMethod && m.available) ? draftMethod
    : submitError && !availableMethods.some(m => m.id === invoice?.payment_choice.provider_id && m.available) ? null
    : invoice ? pickDefaultInvoiceProvider(invoice, availableMethods) : null
  const cardSelected = selectedProvider === cardProvider
  const oceanSelected = selectedProvider !== null && isInvoiceOceanProvider(selectedProvider)
  const cardSandbox = invoice?.payment_config?.ocean_sandbox !== false
  const choice = invoice ? paymentChoiceKey(invoice) : null
  const fieldsDisabled = actionBusy
  // Use the same checks for rendering, Enter, retries and the payment request.
  const validateDetails = (ocean: boolean) => ({
    'invoice-email': validateInvoiceEmail(email, { ocean }),
    ...buildAddressErrorMap('invoice', 'shipping',
      validateInvoiceAddressFields(shipping, { ocean, kind: 'shipping' })),
    ...(sameAddress ? {} : buildAddressErrorMap('invoice', 'billing',
      validateInvoiceAddressFields(billing, { ocean, kind: 'billing' }))),
    'invoice-terms': termsAccepted ? null : 'Please accept the terms and refund policy to continue.',
  })
  const rawErrorMap = validateDetails(oceanSelected)
  const orderedFieldIds = useMemo(
    () => [
      'invoice-email',
      ...buildOrderedAddressIds('invoice', 'shipping'),
      ...(sameAddress ? [] : buildOrderedAddressIds('invoice', 'billing')),
      'invoice-terms',
    ],
    [sameAddress]
  )

  const validation = useCheckoutValidation(rawErrorMap, orderedFieldIds)
  const formReady = validation.allIssues.length === 0
  resetValidationRef.current = validation.reset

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
  const visibleTermsError = validation.visibleErrors['invoice-terms'] ?? null
  // Exact in-memory snapshot equality avoids hash collisions. Never persist it.
  const formSnapshot = JSON.stringify([email, shipping, sameAddress, billing])
  const formDraftRef = useRef<CheckoutDraft>({
    email: '',
    shipping: { ...EMPTY_INVOICE_ADDRESS },
    sameAddress: true,
  })
  formDraftRef.current = {
    email,
    shipping,
    sameAddress,
    ...(!sameAddress ? { billing } : {}),
    ...(selectedProvider ? { provider: selectedProvider } : {}),
  }
  const activeOceanSession =
    invoice && canPayInvoice(invoice.status) && formReady &&
    oceanSession?.choice === choice && oceanSession.providerId === selectedProvider &&
    oceanSession.formSnapshot === formSnapshot
      ? oceanSession
      : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Lightweight read-only check of the browser's own login session via fetchAccountSession()
  // to auto-prefill the billing email ONLY when the invoice itself has no prefilled email.
  // Backend /pay/api/invoices/* stays 100% token-authenticated with zero customer cookies/JWT.
  const prefillScope =
    !receiptMode &&
    !loading &&
    !loadError &&
    Boolean(invoice) &&
    canPayInvoice(invoice!.status) &&
    !invoice!.email
      ? `${token}:${sessionCycle}`
      : null

  useEffect(() => {
    if (!prefillScope || !invoice) return
    if (prefilledScopeRef.current === prefillScope) return
    prefilledScopeRef.current = prefillScope
    let cancelled = false
    const currentScope = prefillScope

    void fetchAccountSession()
      .then((session) => {
        if (
          cancelled ||
          !mountedRef.current ||
          prefilledScopeRef.current !== currentScope
        ) {
          return
        }
        if (!session.authenticated || !session.customer?.email) return
        const accountEmail = session.customer.email.trim()
        if (
          !accountEmail ||
          emailEditedRef.current ||
          draftRestoredRef.current ||
          emailRef.current.trim()
        ) {
          return
        }
        setEmail((prev) =>
          prev.trim() || emailEditedRef.current || draftRestoredRef.current
            ? prev
            : accountEmail
        )
      })
      .catch(() => {
        // Non-blocking prefill check.
      })

    return () => {
      cancelled = true
    }
  }, [prefillScope, invoice])

  useEffect(() => {
    if (activeOceanSession?.method === 'ApplePay') revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
  }, [activeOceanSession])

  useEffect(() => {
    if (!submitError) return
    if (!document.querySelector('[data-testid="invoice-unpaid-checkout"] [aria-invalid="true"]:not(:disabled)'))
      revealInvoiceControl(document.getElementById('invoice-error-message'))
  }, [submitError])

  useEffect(() => {
    if (invoice?.status !== 'paid') return
    const send = () => {
      redirectingToReceiptRef.current = false
      trackConfirmedPurchases?.(invoice.tracking_purchases, true)
    }
    if (!redirectingToReceiptRef.current) return send()
    // A cancelled navigation can leave the paid invoice mounted indefinitely.
    const timer = setTimeout(send, 3000)
    const cancel = () => clearTimeout(timer)
    window.addEventListener('pagehide', cancel, { once: true })
    return () => {
      cancel()
      window.removeEventListener('pagehide', cancel)
    }
  }, [invoice])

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
    if (terminalRef.current) return null
    const existing = activeRef.current
    if (existing) {
      const canSupersede =
        (kind === 'payment' || kind === 'method' || kind === 'ocean')
          ? existing.kind === 'refresh' || existing.kind === 'verify'
          : kind === 'load' && existing.kind === 'verify'
      if (!canSupersede) return null
      existing.invalidated = true
    }
    const owner: Operation = { kind }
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

  const cancelDraftDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const disableAndClearInvoiceDraft = useCallback(() => {
    draftDisabledRef.current = true
    resetDraftDirtyState()
    cancelDraftDebounce()
    if (clearedDraftTokenRef.current !== token) {
      clearedDraftTokenRef.current = token
      clearCheckoutDraft({ kind: 'invoice', target: token })
    }
  }, [cancelDraftDebounce, resetDraftDirtyState, token])

  const applySnapshot = useCallback((
    owner: Operation,
    loaded: PublicInvoiceView,
    { resetForm, methodChange, draft }: { resetForm?: boolean; methodChange?: boolean; draft?: CheckoutDraft | null } = {}
  ) => {
    if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
    if (!canPayInvoice(loaded.status) && !['paid', 'canceled', 'refunded', 'on_hold', 'approved'].includes(loaded.status)) throw new Error()
    setHoldRefreshFailed(false)
    // Manual refresh and browser Back must ignore the same stale unpaid reads as polling.
    if (loaded.status === 'unpaid' && klarnaHoldRef.current === loaded.id) {
      setLoadError(null)
      return
    }
    klarnaHoldRef.current = loaded.status === 'approved' || (loaded.status === 'on_hold' && installmentMethod(loaded.payment_choice.provider_id) === 'Klarna')
      ? loaded.id : null
    if (receiptMode || !canPayInvoice(loaded.status)) {
      disableAndClearInvoiceDraft()
    } else {
      draftDisabledRef.current = false
      clearedDraftTokenRef.current = null
    }
    if (loaded.status !== 'unpaid' || methodChange) {
      terminalRef.current = ['paid', 'canceled', 'refunded'].includes(loaded.status)
      setActiveOceanSession(null)
      if (loaded.status === 'paid' && owner.kind !== 'load' && !receiptMode) {
        redirectingToReceiptRef.current = true
        try { window.location.replace(receiptPath) } catch {
          // Still render the verified receipt if navigation was denied.
          redirectingToReceiptRef.current = false
        }
      } else {
        redirectingToReceiptRef.current = false
        if (!receiptMode) clearPaymentReturnQueryParam(loaded.payment_path)
      }
    }
    const nextChoice = paymentChoiceKey(loaded)
    // Keep the preparing frame across our own method change. Invalidate it on external changes.
    if (lastChoice.current !== nextChoice && !methodChange) setCardEpoch(n => n + 1)
    lastChoice.current = nextChoice
    if (methodChange || !canPayInvoice(loaded.status)) {
      setDraftMethod(null)
    }
    setInvoice(loaded)
    setLoadError(null)
    // Ordinary reads update status only. A conflict may replace inputs solely
    // with a complete order snapshot, never an empty or partial one.
    if (formHydratedRef.current && (!resetForm || !hasSavedDetails(loaded))) return
    formHydratedRef.current = true
    const serverShipping = toInvoiceAddressForm(loaded.shipping_address)
    const serverBilling = toInvoiceAddressForm(loaded.billing_address)
    if (draft && !resetForm) {
      const resolvedEmail = draft.email?.trim() || loaded.email?.trim() || ''
      if (draft.email?.trim()) draftRestoredRef.current = true
      const resolvedSameAddress = draft.sameAddress
      setEmail(resolvedEmail)
      setShipping(mergeInvoiceAddressWithDraft(serverShipping, draft.shipping))
      setSameAddress(resolvedSameAddress)
      setBilling(
        resolvedSameAddress
          ? { ...EMPTY_INVOICE_ADDRESS }
          : mergeInvoiceAddressWithDraft(serverBilling, draft.billing)
      )
      if (isInvoiceProviderValue(draft.provider)) {
        setDraftMethod(draft.provider)
      }
    } else {
      setEmail(loaded.email || '')
      setShipping(serverShipping)
      setSameAddress(!invoiceAddressesDiffer(loaded.shipping_address, loaded.billing_address))
      setBilling(serverBilling)
    }
    resetValidationRef.current()
  }, [disableAndClearInvoiceDraft, receiptMode, receiptPath])

  // Recovery reads share the failing operation's lock. A closed-invoice error
  // cannot be undone by a stale unpaid read, even when the user retries.
  const query = useCallback(async (owner: Operation, kind: QueryKind) => {
    try {
      const { invoice: latest } = kind === 'verify'
        ? await completeInvoicePaymentByToken(token)
        : await fetchInvoiceByToken(token)
      if (activeRef.current !== owner || owner.invalidated) {
        // A newer action can supersede a read, but a confirmed payment for
        // this invoice still wins over any pending gateway dispatch.
        if (owner.invalidated && mountedRef.current && tokenRef.current === token &&
            !terminalRef.current && latest.status === 'paid' &&
            (!invoiceRef.current || invoiceRef.current.id === latest.id)) {
          if (activeRef.current) activeRef.current.invalidated = true
          const paidOwner: Operation = { kind: 'refresh' }
          activeRef.current = paidOwner
          applySnapshot(paidOwner, latest)
          finish(paidOwner)
        }
        return
      }
      if (kind === 'status' && canPayInvoice(latest.status)) throw new Error()
      // Restore unpaid draft once without destroying it or discarding edits over
      // prefilled server fields; clear immediately on terminal/non-payable states.
      let draft: CheckoutDraft | null = null
      if (!formHydratedRef.current && !receiptMode && !klarnaHoldRef.current && canPayInvoice(latest.status) &&
          (kind === 'load' || kind === 'verify')) {
        const restoreSessionVersion = sessionVersionRef.current
        const saved = (await restoreCheckoutDraft?.('invoice', token)) ?? null
        if (activeRef.current !== owner || owner.invalidated || terminalRef.current) {
          return
        }
        // Only apply restored draft if the session did not change and the user has not edited;
        // still call applySnapshot(latest) below so the page never stalls on a spinner after account switch.
        if (
          !formHydratedRef.current &&
          !userInteractedRef.current &&
          !draftDisabledRef.current &&
          sessionVersionRef.current === restoreSessionVersion
        ) {
          draft = saved
        }
      }
      applySnapshot(owner, latest, { resetForm: kind === 'details', draft })
      if (!canPayInvoice(latest.status)) {
        setReturningBackgroundPoll(false)
        return
      }
      if (owner.kind === 'verify' && latest.status === 'unpaid') {
        setReturningBackgroundPoll(true)
        clearPaymentReturnQueryParam(latest.payment_path)
      } else {
        setReturningBackgroundPoll(false)
        if (kind === 'version') {
          setSubmitError(INVOICE_VERSION_NOTICE)
        }
      }
    } catch (err) {
      if (activeRef.current !== owner || owner.invalidated) return
      if (err instanceof StoreApiError && err.status === 404) {
        terminalRef.current = true
        setInvoice(null)
        disableAndClearInvoiceDraft()
      }
      if (kind === 'refresh' && klarnaHoldRef.current) {
        setHoldRefreshFailed(true)
        return
      }
      if (kind === 'verify' && isInvoiceTerminalError(err)) {
        await query(owner, 'status')
        return
      }
      if (kind === 'verify' && !(err instanceof StoreApiError && err.status === 404)) {
        clearPaymentReturnQueryParam(invoiceRef.current?.payment_path)
        setReturningBackgroundPoll(true)
        if (invoiceRef.current && canPayInvoice(invoiceRef.current.status)) {
          return
        }
        await query(owner, 'load')
        return
      }
      setLoadError({
        retry: kind,
        status: err instanceof StoreApiError ? err.status : undefined,
        message:
          kind === 'status'
            ? 'This invoice is closed for payment. Please retry to see its latest status.'
            : describeInvoiceError(err),
      })
    }
  }, [applySnapshot, disableAndClearInvoiceDraft, finish, receiptMode, token])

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
    terminalRef.current = false
    draftDisabledRef.current = false
    resetDraftDirtyState()
    clearedDraftTokenRef.current = null
    if (receiptMode) disableAndClearInvoiceDraft()
    setApplePaySupported(detectApplePaySupport())
    const returning = !receiptMode && (initialPaymentReturn ||
      new URLSearchParams(window.location.search).get('payment_return') === '1')
    void runQuery(returning ? 'verify' : 'load')
    return () => {
      cancelDraftDebounce()
      activeRef.current = null
    }
  }, [cancelDraftDebounce, disableAndClearInvoiceDraft, initialPaymentReturn, receiptMode, resetDraftDirtyState, runQuery, token])

  // Debounced encrypted HttpOnly Cookie persistence ONLY on real user edits (P1-6, P2-1).
  useEffect(() => {
    if (
      receiptMode ||
      !invoice ||
      !canPayInvoice(invoice.status) ||
      terminalRef.current ||
      draftDisabledRef.current ||
      !hasUnconfirmedDraftEdits()
    ) {
      return
    }
    const saveSessionVersion = sessionVersionRef.current
    const saveToken = token
    cancelDraftDebounce()
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null
      if (
        !mountedRef.current ||
        terminalRef.current ||
        draftDisabledRef.current ||
        !hasUnconfirmedDraftEdits() ||
        sessionVersionRef.current !== saveSessionVersion ||
        tokenRef.current !== saveToken
      ) {
        return
      }
      const saveVersion = draftEditVersionRef.current
      void saveCheckoutDraft?.(
        'invoice',
        saveToken,
        formDraftRef.current,
        () =>
          mountedRef.current &&
          !terminalRef.current &&
          !draftDisabledRef.current &&
          sessionVersionRef.current === saveSessionVersion &&
          tokenRef.current === saveToken
      ).then((ok) => {
        if (ok && mountedRef.current && sessionVersionRef.current === saveSessionVersion && tokenRef.current === saveToken) {
          confirmDraftVersion(saveVersion)
        }
      })
    }, 220)
    return () => cancelDraftDebounce()
  }, [cancelDraftDebounce, confirmDraftVersion, hasUnconfirmedDraftEdits, receiptMode, invoice, token, email, shipping, sameAddress, billing, selectedProvider])

  // Flush unsaved real user edits via keepalive on pagehide / visibilitychange(hidden).
  // Never writes or extends TTL when there are no unsaved edits or after 404/terminal state (P1-4, P1-6, P2-1).
  // Deduplicate by `draftEditVersionRef` so back-to-back visibilitychange(hidden) + pagehide emit strictly 1 request.
  useEffect(() => {
    if (receiptMode) return
    const flushNow = () => {
      const currentInvoice = invoiceRef.current
      if (
        !currentInvoice ||
        !canPayInvoice(currentInvoice.status) ||
        terminalRef.current ||
        draftDisabledRef.current ||
        !hasUnconfirmedDraftEdits()
      ) {
        return
      }
      const currentVersion = draftEditVersionRef.current
      if (currentVersion <= draftLeaveFlushedVersionRef.current) return
      draftLeaveFlushedVersionRef.current = currentVersion
      const saveSessionVersion = sessionVersionRef.current
      const saveToken = token
      cancelDraftDebounce()
      saveCheckoutDraftKeepalive?.(
        'invoice',
        saveToken,
        formDraftRef.current,
        () =>
          mountedRef.current &&
          !terminalRef.current &&
          !draftDisabledRef.current &&
          sessionVersionRef.current === saveSessionVersion &&
          tokenRef.current === saveToken
      )
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushNow()
      } else if (document.visibilityState === 'visible') {
        draftLeaveFlushedVersionRef.current = 0
      }
    }
    window.addEventListener('pagehide', flushNow)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flushNow)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [cancelDraftDebounce, hasUnconfirmedDraftEdits, receiptMode, token])

  useEffect(() => {
    if (receiptMode) return
    const onBack = (event: PageTransitionEvent) => {
      if (!event.persisted || terminalRef.current || draftDisabledRef.current) return
      const currentInvoice = invoiceRef.current
      if (hasUnconfirmedDraftEdits() && currentInvoice && canPayInvoice(currentInvoice.status)) {
        const saveSessionVersion = sessionVersionRef.current
        const saveToken = token
        cancelDraftDebounce()
        saveCheckoutDraftKeepalive?.(
          'invoice',
          saveToken,
          formDraftRef.current,
          () =>
            mountedRef.current &&
            !terminalRef.current &&
            !draftDisabledRef.current &&
            sessionVersionRef.current === saveSessionVersion &&
            tokenRef.current === saveToken
        )
      } else if (!userInteractedRef.current && !emailRef.current.trim() && currentInvoice && canPayInvoice(currentInvoice.status)) {
        const restoreSessionVersion = sessionVersionRef.current
        const restoreToken = token
        void restoreCheckoutDraft?.('invoice', restoreToken).then((restored) => {
          const latestInvoice = invoiceRef.current
          if (
            !restored ||
            !mountedRef.current ||
            terminalRef.current ||
            draftDisabledRef.current ||
            userInteractedRef.current ||
            sessionVersionRef.current !== restoreSessionVersion ||
            tokenRef.current !== restoreToken ||
            !latestInvoice ||
            !canPayInvoice(latestInvoice.status)
          ) {
            return
          }
          if (restored.email?.trim()) {
            draftRestoredRef.current = true
            setEmail(restored.email)
          }
          setShipping(mergeInvoiceAddressWithDraft(toInvoiceAddressForm(latestInvoice.shipping_address), restored.shipping))
          setSameAddress(restored.sameAddress)
          setBilling(
            restored.sameAddress
              ? { ...EMPTY_INVOICE_ADDRESS }
              : mergeInvoiceAddressWithDraft(toInvoiceAddressForm(latestInvoice.billing_address), restored.billing)
          )
          if (isInvoiceProviderValue(restored.provider)) {
            setDraftMethod(restored.provider)
          }
        })
      }
      // Re-read the order after browser Back. Never replay a payment or a
      // capture from the restored page, and keep any unsaved address edits.
      if (activeRef.current?.kind === 'ocean') finish(activeRef.current)
      setCardEpoch(n => n + 1)
      void runQuery('refresh')
    }
    window.addEventListener('pageshow', onBack)
    return () => window.removeEventListener('pageshow', onBack)
  }, [cancelDraftDebounce, finish, hasUnconfirmedDraftEdits, receiptMode, runQuery, token])

  const awaitingReturn = returningBackgroundPoll
  useEffect(() => {
    const status = invoice?.status
    if (!awaitingReturn && status !== 'on_hold' && status !== 'approved' && status !== 'unpaid') return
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
        if (next.status === 'on_hold' || next.status === 'approved') setHoldRefreshFailed(false)
        if (next.status === 'unpaid' || next.status === status) return
        // A verified capture can precede the embedded SDK callback.
        if (activeRef.current?.kind === 'ocean' && next.status === 'paid') finish(activeRef.current)
        const owner = begin('refresh')
        if (!owner) { readAgain = true; return }
        try { applySnapshot(owner, next) } finally { finish(owner) }
      } catch (err) {
        if (stopped) return
        if (err instanceof StoreApiError && err.status === 404) {
          // P1-4: Keep polling 404 behavior 100% consistent with manual refresh 404.
          terminalRef.current = true
          disableAndClearInvoiceDraft()
          setActiveOceanSession(null)
          setReturningBackgroundPoll(false)
          setInvoice(null)
          setLoadError({
            retry: 'refresh',
            status: 404,
            message: describeInvoiceError(err),
          })
        }
        // A failed non-404 read must not clear the buyer's form or an active card iframe.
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
  }, [applySnapshot, awaitingReturn, begin, disableAndClearInvoiceDraft, finish, invoice?.id, invoice?.status, token])

  const resetStaleSessionForm = useCallback(() => {
    sessionVersionRef.current += 1
    cancelDraftDebounce()
    resetDraftDirtyState()
    formHydratedRef.current = true
    emailEditedRef.current = false
    draftRestoredRef.current = false
    userInteractedRef.current = false
    prefilledScopeRef.current = null
    setSessionCycle((n) => n + 1)
    // Keep an outstanding write locked until it settles, but never let its
    // response launch the old payer's SDK, hosted form or redirect.
    const owner = activeRef.current
    if (owner?.kind === 'payment' || owner?.kind === 'method') owner.invalidated = true
    setSameAddress(true)
    setDraftMethod(null)
    setSubmitError(null)
    setEmail('')
    setShipping({ ...EMPTY_INVOICE_ADDRESS })
    setBilling({ ...EMPTY_INVOICE_ADDRESS })
    resetValidationRef.current()
    setCardEpoch(n => n + 1)
    setActiveOceanSession(null)
    if (owner?.kind === 'ocean') {
      // A dispatched card may already have settled. Replace the SDK lock
      // synchronously with verification before retiring its iframe.
      finish(owner)
      void runQuery('verify')
    }
  }, [cancelDraftDebounce, finish, resetDraftDirtyState, runQuery])

  useEffect(() => {
    const unsubSession = subscribePaymentSessionChanges(resetStaleSessionForm)
    const unsubGen = subscribeDraftGenChanged?.(resetStaleSessionForm)
    return () => {
      unsubSession()
      unsubGen?.()
    }
  }, [resetStaleSessionForm])

  // A draft can trigger /method inside the payment operation, before /payment.
  const changeMethod = async (owner: Operation, provider_id: InvoiceProviderId, payment_version: number) => {
    owner.changingMethod = true
    const result = await switchInvoicePaymentMethod(token, { provider_id, payment_version })
    if (!result.invoice?.payment_choice) throw new Error('Missing payment choice')
    owner.changingMethod = false
    return result.invoice
  }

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
      if (activeRef.current !== owner || owner.invalidated) return
      if (owner.changingMethod) {
        setPendingMethod(null)
        setDraftMethod(null)
      }
      if (isInvoiceTerminalError(err)) await query(owner, 'status')
      else if (isInvoiceVersionConflictError(err)) await query(owner, 'version')
      else {
        // A lost response can hide a committed switch. Read under the same lock,
        // without replaying either write or replacing the buyer's form.
        if (owner.changingMethod) await query(owner, 'refresh')
        if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
        setSubmitError(navigator.onLine === false
          ? 'You are offline. Reconnect and check your payment status before continuing.'
          : describeInvoiceError(err))
      }
    } finally {
      finish(owner)
    }
  }

  const handleSelectMethod = (nextProvider: InvoiceProviderId) => {
    if (!invoice || !canPayInvoice(invoice.status) || nextProvider === selectedProvider || loadError) return
    // Switching payment methods on an unpaid invoice is always instant and non-blocking.
    // The chosen method is synced cleanly with the server when the customer submits payment.
    userInteractedRef.current = true
    markDraftEdited()
    setDraftMethod(nextProvider)
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  const handleOceanDeclinedOrError = useCallback(
    (message: string, options?: { clearAttempt?: boolean }) => {
      const incompleteCard = /card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty/i.test(message)
      setSubmitError(
        incompleteCard
          ? 'Please complete your card number, expiry date, and security code.'
          : 'We could not complete the payment. Please check your details or choose another payment method.'
      )
      if (options?.clearAttempt) {
        setActiveOceanSession(null)
      }
      revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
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
    if (!invoice || !canPayInvoice(invoice.status) || !selectedProvider || actionBusy || loadError) return
    if (activeOceanSession?.method === 'ApplePay') {
      revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
      return
    }

    setSubmitError(null)
    const check = validation.validateOnSubmit()
    if (!check.ok) {
      return
    }
    if (cardSelected && !inlineCard) {
      revealInvoiceControl(document.getElementById('invoice-ocean-panel'))
      return
    }
    const submitDraft: CheckoutDraft = {
      email,
      shipping,
      sameAddress,
      ...(!sameAddress ? { billing } : {}),
      provider: selectedProvider,
    }
    const saveSessionVersion = sessionVersionRef.current
    const saveToken = token
    const stillValidForSession = () =>
      mountedRef.current &&
      !terminalRef.current &&
      !draftDisabledRef.current &&
      sessionVersionRef.current === saveSessionVersion &&
      tokenRef.current === saveToken
    // Cancel any pending debounced save so submit-time save is authoritative and ordered.
    cancelDraftDebounce()

    trackAddPaymentInfo?.({
      kind: 'invoice', amountCents: Math.round(invoice.amount * 100), currency: invoice.currency_code,
    })
    if (activeOceanSession?.method === 'Credit Card') {
      const saveVersion = draftEditVersionRef.current
      const saved = await saveCheckoutDraft?.('invoice', token, submitDraft, stillValidForSession)
      if (saved && stillValidForSession()) confirmDraftVersion(saveVersion)
      if (!stillValidForSession()) return
      if (!inlineCard?.submit(activeOceanSession.fields, activeOceanSession.sandbox))
        setSubmitError('Please wait for the secure card form and try again.')
      return
    }

    await runMutation('payment', async owner => {
      let current = invoice
      if (current.payment_choice.provider_id !== selectedProvider) {
        try {
          current = await changeMethod(owner, selectedProvider, current.payment_choice.version)
          if (activeRef.current !== owner || owner.invalidated) return
          applySnapshot(owner, current, { methodChange: current.payment_choice.provider_id === selectedProvider })
          if (!canPayInvoice(current.status)) return
          const methods = resolveInvoicePaymentMethods(current, applePaySupported, billingCountry)
          if (current.payment_choice.provider_id !== selectedProvider ||
              !methods.some(method => method.id === selectedProvider && method.available)) {
            setSubmitError('Please review the available payment methods and choose again.')
            return
          }
        } catch (methodErr) {
          if (isInvoiceTerminalError(methodErr) || isInvoiceVersionConflictError(methodErr)) throw methodErr
          // If the unpaid session switch fell through to beginInvoicePayment, continue directly.
          owner.changingMethod = false
        }
      }

      if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
      const { session, payment_choice } = await beginInvoicePaymentSession(token, {
        provider_id: selectedProvider,
        payment_version: current.payment_choice.version,
        email,
        terms_accepted: termsAccepted,
        shipping_address: shipping,
        same_address: sameAddress,
        ...(sameAddress ? {} : { billing_address: billing }),
      })
      if (activeRef.current !== owner || owner.invalidated) return
      if (payment_choice) {
        current = { ...current, payment_choice }
        lastChoice.current = paymentChoiceKey(current)
        setInvoice(prev => (prev && prev.display_id === current.display_id ? { ...prev, payment_choice } : prev))
      }
      const sessionChoice = paymentChoiceKey(current)
      if (session.provider_id !== selectedProvider) throw new Error()
      const prepareRedirect = async () => {
        const current = () =>
          activeRef.current === owner && !owner.invalidated && stillValidForSession()
        const saveVersion = draftEditVersionRef.current
        const saved = await saveCheckoutDraft?.('invoice', token, submitDraft, current)
        if (saved && current()) confirmDraftVersion(saveVersion)
        return current()
      }
      if (selectedProvider === 'pp_paypal_paypal') {
        const approvalUrl = session.data?.approval_url?.trim()
        if (!approvalUrl || !isAllowedPaypalEndpoint(approvalUrl)) {
          setSubmitError(`Unable to verify PayPal checkout. Please try again or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`)
          return
        }
        if (await prepareRedirect()) window.location.assign(approvalUrl)
        return
      }

      const plan = installmentMethod(selectedProvider)
      if (plan) {
        const data = session.data
        if (data?.mode !== 'installment' || data.method !== plan ||
            data.sandbox !== current.payment_config?.ocean_sandbox ||
            !installmentUrl(data.approval_url, data.sandbox)) throw new Error('Invalid installment session')
        if (await prepareRedirect()) window.location.assign(data.approval_url)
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
          if (await prepareRedirect()) submitHostedApplePay(fields, session.data.sandbox)
          return
        }
        const sandbox = session.data.sandbox ?? (current.payment_config?.ocean_sandbox !== false)
        // Use session/component validity rather than the short-lived payment mutation lock
        // so handing the lock to the embedded card SDK never triggers save -> discard (P1-5).
        const stillValidForEmbedded = () => !owner.invalidated && stillValidForSession()
        const saveVersion = draftEditVersionRef.current
        const saved = await saveCheckoutDraft?.('invoice', token, submitDraft, stillValidForEmbedded)
        if (saved && stillValidForEmbedded()) confirmDraftVersion(saveVersion)
        if (!stillValidForEmbedded()) return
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
    userInteractedRef.current = true
    markDraftEdited()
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
    validation.markChanged(
      addressFieldDomId('invoice', kind, key),
      Boolean(nextErrs[key])
    )
    if (key === 'country_code') {
      validation.clearFields([addressFieldDomId('invoice', kind, 'province')])
    }
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  const formattedTotal = invoice ? formatInvoiceMajorMoney(invoice.amount, invoice.currency_code) : '—'
  const primaryButtonLabel = submitting || switchingMethod ? 'Please wait…'
    : operation === 'ocean' ? 'Processing Secure Payment…'
    : !selectedProvider ? 'Payment Unavailable'
    : selectedProvider === 'pp_paypal_paypal' ? 'Pay with PayPal'
    : cardSelected && formReady && !inlineCard ? 'Loading card form…'
    : 'Pay for order'
  const payButtonDisabled =
    actionBusy || !selectedProvider || (cardSelected && formReady && !inlineCard)
  const refreshStatus = () => void runQuery('refresh')
  const submitAlert = submitError && (
    <div id="invoice-error-message" tabIndex={-1}
      className="my-4 outline-none">
      <Alert variant="danger" action={
        <Button type="button" disabled={busy} className="min-h-11 w-full sm:w-auto"
          onClick={refreshStatus}>Refresh Status</Button>
      }>{submitError}</Alert>
    </div>
  )

  return (
    <PageContainer maskSensitiveContent className={checkoutUI.page}>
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
            Checking your payment status. You can also return to the invoice at any time.
          </p>
          <Button type="button" variant="secondary" size="md" onClick={() => {
            clearPaymentReturnQueryParam()
            void runQuery('load')
          }}>
            Return to Invoice
          </Button>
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
      ) : loadError?.retry === 'refresh' && submitAlert ? (
        <div className="mx-auto max-w-xl">{submitAlert}</div>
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
        <InvoiceAlreadyPaid number={invoice.display_id} receiptPath={receiptPath} />
      ) : invoice.status === 'paid' ? (
        <InvoiceReceipt invoice={invoice} />
      ) : receiptMode && canPayInvoice(invoice.status) ? (
        <Card padding="lg" className="mx-auto max-w-xl space-y-4 text-center">
          <h1 className="text-2xl font-bold">Payment not confirmed</h1>
          <a className="underline" href={paymentPath}>Check order status</a>
        </Card>
      ) : invoice.status === 'on_hold' || invoice.status === 'approved' ? (
        <InvoiceOnHold
          invoice={invoice}
          refreshFailed={holdRefreshFailed}
          action={
            <Button className="mt-4" variant="secondary" loading={busy} disabled={busy} onClick={() => void runQuery('refresh')}>
              Refresh Status
            </Button>
          }
        />
      ) : invoice.status === 'refunded' ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-5"
          data-testid="invoice-payment-status"
        >
          <p className="text-sm text-[#595959]">Order #{invoice.display_id} · {formattedTotal}</p>
          <h1 className="text-2xl font-bold">Payment Refunded</h1>
          <p className="text-sm text-[#595959]">
            This order has been fully refunded. No further payment is due.
          </p>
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
        <div className="space-y-8 pb-8 lg:pb-0" data-testid="invoice-unpaid-checkout">
          {availableMethods.some(method => method.available && method.id === cardProvider) &&
            <CardResources sandbox={cardSandbox} />}
          <CheckoutTitle detail={<>Order #{invoice.display_id}</>}>Invoice payment</CheckoutTitle>
          {invoice.status === 'failed' && !activeOceanSession ? (
            <Alert variant="danger" title="Payment Failed">
              Your last payment was unsuccessful. Check your details and try again or choose another payment method.
            </Alert>
          ) : null}
          <div className={checkoutUI.columns}>
            <InvoiceOrder invoice={invoice} />
            <form ref={formRef} className="min-w-0 space-y-8 lg:col-start-1 lg:row-start-1" noValidate onSubmit={event => { event.preventDefault(); void handleSubmitPayment() }}>
              {validation.showSummary ? (
                <CheckoutValidationSummaryBanner
                  issues={validation.visibleIssues}
                  onJumpToFirst={validation.jumpToFirst}
                  testId="invoice-validation-summary"
                />
              ) : null}
              <fieldset disabled={fieldsDisabled} className="space-y-5 min-w-0">
                <InvoiceAddressFields
                  kind="shipping"
                  address={shipping}
                  errors={visibleShippingErrors}
                  email={email}
                  emailError={visibleEmailError}
                  onEmail={value => {
                    emailEditedRef.current = true
                    userInteractedRef.current = true
                    markDraftEdited()
                    setEmail(value)
                    validation.markChanged(
                      'invoice-email',
                      Boolean(validateInvoiceEmail(value, { ocean: oceanSelected }))
                    )
                    setSubmitError(null)
                    setActiveOceanSession(null)
                  }}
                  onEmailBlur={value => validation.markBlurred('invoice-email', value)}
                  onChange={(key, value) => editAddress('shipping', key, value)}
                  onBlur={(key, value) =>
                    validation.markBlurred(addressFieldDomId('invoice', 'shipping', key), value)
                  }
                />
                <SameBillingAddress checked={sameAddress} onChange={checked => {
                  userInteractedRef.current = true
                  markDraftEdited()
                  setSameAddress(checked)
                  if (checked) {
                    validation.clearFields(buildOrderedAddressIds('invoice', 'billing'))
                  }
                  setSubmitError(null)
                  setActiveOceanSession(null)
                }} />
                {!sameAddress && (
                  <InvoiceAddressFields
                    kind="billing"
                    address={billing}
                    errors={visibleBillingErrors}
                    onChange={(key, value) => editAddress('billing', key, value)}
                    onBlur={(key, value) =>
                      validation.markBlurred(addressFieldDomId('invoice', 'billing', key), value)
                    }
                  />
                )}
              </fieldset>

              <section id="invoice-payment-methods" className="space-y-4">
                <h2 className={checkoutUI.heading}>Payment</h2>
                {invoice.ocean_allowed === false && selectedProvider && (
                  <p className={styles.notice}>Credit Card and Apple Pay are unavailable for this order total.
                    {availableMethods.some(m => m.available && installmentMethod(m.id))
                      ? ' Choose PayPal or an installment option below. Installments are subject to approval.'
                      : ' Please complete checkout securely with PayPal.'}</p>
                )}
                {!availableMethods.some(method => method.available) ? (
                  <Alert variant="warning" title="Payment Methods Unavailable">
                    Please contact {SITE_CONTACT_CONFIG.email.displayValue} for assistance.
                  </Alert>
                ) : (
                  <div className={checkoutUI.methods} role="radiogroup" aria-label="Payment method">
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
                              aria-checked={selected} checked={selected} disabled={actionBusy || !method.available}
                              data-testid={'invoice-method-' + method.id}
                              onChange={() => void handleSelectMethod(method.id)} />
                            <span>{label}</span>
                            {(!card || !selected) && (
                              <span className={styles.methodLogo} aria-hidden="true">
                                <InstallmentBadge provider={method.id} compact />
                              </span>
                            )}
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

              <div className="space-y-5">
                <div className="space-y-1">
                  <label className={styles.terms}>
                    <input id="invoice-terms" type="checkbox" required checked={termsAccepted} disabled={actionBusy}
                      aria-required="true"
                      aria-invalid={visibleTermsError ? true : undefined}
                      aria-describedby={visibleTermsError ? 'invoice-terms-error' : undefined}
                      className="scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0"
                      onChange={event => {
                        const checked = event.target.checked
                        setTermsAccepted(checked)
                        if (!checked) setActiveOceanSession(null)
                        validation.markChanged('invoice-terms', !checked)
                        setSubmitError(null)
                      }} />
                    <span>
                      By proceeding with your purchase, you agree to our{' '}
                      <Link href="/terms-conditions" target="_blank">Terms and Conditions</Link>,{' '}
                      <Link href="/privacy-policy" target="_blank">Privacy Policy</Link> and{' '}
                      <Link href="/refund_returns" target="_blank">Refund &amp; Warranty</Link>
                    </span>
                  </label>
                  {visibleTermsError ? (
                    <div className="pl-7">
                      <CheckoutFieldErrorText id="invoice-terms-error" message={visibleTermsError} />
                    </div>
                  ) : null}
                </div>
                {submitAlert}
                {validation.showSummary ? (
                  <CheckoutValidationSummaryBanner
                    issues={validation.visibleIssues}
                    onJumpToFirst={validation.jumpToFirst}
                    testId="invoice-validation-summary-bottom"
                    announce={false}
                  />
                ) : null}
                <button className={'w-full bg-[#111] text-white hover:bg-[#262626] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ' + checkoutUI.action} type="submit" disabled={payButtonDisabled}
                  data-checkout-submit="true"
                  data-testid="invoice-pay-button">
                  {primaryButtonLabel}
                </button>
                {!submitError && (
                  <button className={styles.refresh} type="button" disabled={busy}
                    onClick={refreshStatus}>Refresh Status</button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </PageContainer>
  )
}
