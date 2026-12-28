'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createAccountAddress,
  fetchAccountAddresses,
  fetchAccountSession,
  type AccountAddress,
} from '@/lib/account-api'
import {
  accountAddressToFormShape,
  canOfferSaveAddressToAccount,
  isCheckoutAddressEmpty,
  isThirdPartyPayment,
  saveAddressToAccountQuietly,
  shouldAutoPrefillSavedShipping,
  upsertSavedAccountAddress,
} from '@/lib/address-book-helpers'
import {
  SaveAddressToAccountCheckbox,
  SavedAddressQuickPicker,
} from '@/components/checkout/SavedAddressQuickPicker'
import {
  clearCheckoutDraft,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  subscribeDraftGenChanged,
  type CheckoutDraft,
} from '@/lib/checkout-draft'
import { CardResources, type InlineCardControl } from '@/components/checkout/OceanEmbeddedPanel'
import { checkoutUI } from './checkout/CheckoutLayout'
import { revealCheckoutControl } from './checkout/PaymentContactAddressForm'
import { CheckoutValidationSummaryBanner } from './checkout/CheckoutValidationUI'
import { useCheckoutValidation } from './checkout/useCheckoutValidation'
import {
  mergeCheckoutAddressWithDraft,
  useAccountEmailPrefill,
  useUnifiedCheckoutFlow,
} from './checkout/unified/useUnifiedCheckoutFlow'
import {
  UnifiedCheckoutLayout,
  UnifiedCheckoutLoadingState,
  UnifiedCheckoutStatusCard,
  UnifiedCheckoutSubmitArea,
  UnifiedCheckoutTermsRow,
} from './checkout/unified/UnifiedCheckoutLayout'
import { UnifiedContactAddressForm } from './checkout/unified/UnifiedContactAddressForm'
import {
  UnifiedPaymentMethodSection,
  type UnifiedPaymentOptionItem,
} from './checkout/unified/UnifiedPaymentMethodSection'
import { InvoiceOrder } from '@/components/invoice/InvoiceOrder'
import { InvoiceAlreadyPaid, InvoiceOnHold, InvoiceReceipt } from '@/components/invoice/InvoiceReceipt'
import styles from '@/components/invoice/OrderPay.module.css'
import {
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
} from '@/lib/checkout-validation'
import {
  isAllowedPaypalEndpoint,
  StoreApiError,
  submitHostedApplePay,
  subscribePaymentSessionChanges,
} from '@/lib/store-api'
import { installmentMethod, installmentUrl } from '@/lib/installments'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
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
  classifyCardFrameFailure,
  classifySessionInitFailureCode,
  mapValidationFieldToFailureCode,
  resolveCardViewState,
  safeTrackPaymentAttemptFailed,
  safeTrackPaymentCardViewed,
  safeTrackPaymentMethodSelected,
  safeTrackPaymentSubmit,
  trackConfirmedPurchases,
} from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const cardProvider = 'pp_oceanpayment_oceanpayment'
const methodOrder = [
  'pp_paypal_paypal',
  cardProvider,
  'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
]
const INVOICE_PROVIDER_SET = new Set<string>(methodOrder)
const emptyFields: Record<string, string> = {}

function isInvoiceProviderValue(value: unknown): value is InvoiceProviderId {
  return typeof value === 'string' && INVOICE_PROVIDER_SET.has(value)
}

interface InvoiceCheckoutClientProps {
  token: string
  initialPaymentReturn?: boolean
  receiptMode?: boolean
}

type QueryKind = 'load' | 'refresh' | 'status' | 'details' | 'version' | 'verify'
type OperationKind = QueryKind | 'method' | 'payment' | 'ocean'
interface Operation {
  kind: OperationKind
  invalidated?: boolean
  changingMethod?: boolean
}

function paymentChoiceKey(invoice: PublicInvoiceView) {
  const { provider_id, version } = invoice.payment_choice
  return JSON.stringify([invoice.display_id, canPayInvoice(invoice.status), provider_id, version])
}

function hasSavedDetails(invoice: PublicInvoiceView) {
  return (
    !!invoice.email &&
    !validateInvoiceEmail(invoice.email) &&
    !Object.keys(validateInvoiceAddressFields(toInvoiceAddressForm(invoice.shipping_address))).length &&
    (!invoice.billing_address ||
      !Object.keys(validateInvoiceAddressFields(toInvoiceAddressForm(invoice.billing_address))).length)
  )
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
  const clearedDraftTokenRef = useRef<string | null>(null)
  const sessionVersionRef = useRef(0)
  const tokenRef = useRef(token)
  tokenRef.current = token
  const invoiceRef = useRef<PublicInvoiceView | null>(null)
  invoiceRef.current = invoice
  const [holdRefreshFailed, setHoldRefreshFailed] = useState(false)
  const formHydratedRef = useRef(false)
  const trackedInvoiceIdRef = useRef<string | null>(null)
  const wasGatewayReturnRef = useRef(false)
  const trackedOceanLimitInvoiceRef = useRef<string | null>(null)
  const trackedReturnUnpaidRef = useRef<string | null>(null)
  const selectedProviderRef = useRef<InvoiceProviderId | null>(null)
  const redirectingToReceiptRef = useRef(false)
  const [returningBackgroundPoll, setReturningBackgroundPoll] = useState(false)
  const [email, setEmail] = useState('')
  const emailRef = useRef(email)
  emailRef.current = email
  const emailEditedRef = useRef(false)
  const draftRestoredRef = useRef(false)
  const userInteractedRef = useRef(false)
  const [sessionCycle, setSessionCycle] = useState(0)
  const [shipping, setShipping] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [sameAddress, setSameAddress] = useState(true)
  const [orderNotificationConsent, setOrderNotificationConsent] = useState(true)
  const [saveAddressToAccount, setSaveAddressToAccount] = useState(true)
  const [signedIn, setSignedIn] = useState(false)
  const [sessionEmail, setSessionEmail] = useState<string | null>(null)
  const [savedAddresses, setSavedAddresses] = useState<AccountAddress[]>([])
  const [addressesLoaded, setAddressesLoaded] = useState(false)
  const [formHydrated, setFormHydrated] = useState(false)
  const draftRestoredShippingRef = useRef(false)
  const autoPrefilledKeyRef = useRef<string | null>(null)
  const [billing, setBilling] = useState<InvoiceAddressFormState>({ ...EMPTY_INVOICE_ADDRESS })
  const [oceanSession, setActiveOceanSession] = useState<ActiveOceanSession | null>(null)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [pendingMethod, setPendingMethod] = useState<InvoiceProviderId | null>(null)
  const [draftMethod, setDraftMethod] = useState<InvoiceProviderId | null>(null)
  const [cardEpoch, setCardEpoch] = useState(0)
  const mountedRef = useRef(true)
  const lastChoice = useRef<string | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})
  const runQueryRef = useRef<(kind: QueryKind) => Promise<void>>(async () => {})
  const resetPrefillRef = useRef<() => void>(() => {})
  const paymentPath = '/pay/' + encodeURIComponent(token)
  const receiptPath = paymentPath + '/thank-you'

  const formDraftRef = useRef<CheckoutDraft>({
    email: '',
    shipping: { ...EMPTY_INVOICE_ADDRESS },
    sameAddress: true,
  })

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
    return owner
  }, [])

  const finish = useCallback((owner: Operation) => {
    if (activeRef.current !== owner) return
    activeRef.current = null
    setOperation(null)
  }, [])

  const flow = useUnifiedCheckoutFlow<InvoiceProviderId>({
    disabled: receiptMode,
    resolveDraftTarget: () => ({ kind: 'invoice', target: tokenRef.current }),
    getDraftSnapshot: () => formDraftRef.current,
    canPersistDraft: () => {
      const currentInvoice = invoiceRef.current
      return Boolean(
        !receiptMode &&
          currentInvoice &&
          canPayInvoice(currentInvoice.status) &&
          !terminalRef.current &&
          !draftDisabledRef.current
      )
    },
    getEpoch: () => sessionVersionRef.current,
    canCommitDraft: (target, startVersion) =>
      mountedRef.current &&
      !terminalRef.current &&
      !draftDisabledRef.current &&
      sessionVersionRef.current === startVersion &&
      tokenRef.current === target.target,
    canRestoreOnPageShow: () => {
      const currentInvoice = invoiceRef.current
      return Boolean(
        !userInteractedRef.current &&
          !emailRef.current.trim() &&
          currentInvoice &&
          canPayInvoice(currentInvoice.status)
      )
    },
    onRestoreDraft: (restored) => {
      const latestInvoice = invoiceRef.current
      if (!latestInvoice || !canPayInvoice(latestInvoice.status)) return
      if (restored.email?.trim()) {
        draftRestoredRef.current = true
        setEmail(restored.email)
      }
      if (!isCheckoutAddressEmpty(restored.shipping)) {
        draftRestoredShippingRef.current = true
      }
      setShipping(mergeCheckoutAddressWithDraft(toInvoiceAddressForm(latestInvoice.shipping_address), restored.shipping))
      setSameAddress(restored.sameAddress)
      if (typeof restored.orderNotificationConsent === 'boolean') {
        setOrderNotificationConsent(restored.orderNotificationConsent)
      }
      if (typeof restored.saveAddressToAccount === 'boolean') {
        setSaveAddressToAccount(restored.saveAddressToAccount)
      }
      setBilling(
        restored.sameAddress
          ? { ...EMPTY_INVOICE_ADDRESS }
          : mergeCheckoutAddressWithDraft(toInvoiceAddressForm(latestInvoice.billing_address), restored.billing)
      )
      if (isInvoiceProviderValue(restored.provider)) {
        setDraftMethod(restored.provider)
      }
    },
    onPageShowPersisted: () => {
      if (terminalRef.current || draftDisabledRef.current) return true
      if (activeRef.current?.kind === 'ocean') finish(activeRef.current)
      setCardEpoch((n) => n + 1)
      void runQueryRef.current('refresh')
    },
    subscribeSessionChange: subscribePaymentSessionChanges,
    onSessionReset: () => {
      sessionVersionRef.current += 1
      formHydratedRef.current = true
      emailEditedRef.current = false
      draftRestoredRef.current = false
      draftRestoredShippingRef.current = false
      autoPrefilledKeyRef.current = null
      userInteractedRef.current = false
      resetPrefillRef.current()
      setSessionCycle((n) => n + 1)
      const owner = activeRef.current
      if (owner?.kind === 'payment' || owner?.kind === 'method') owner.invalidated = true
      setSameAddress(true)
      setOrderNotificationConsent(true)
      setSaveAddressToAccount(true)
      setSignedIn(false)
      setSessionEmail(null)
      setSavedAddresses([])
      setAddressesLoaded(false)
      setDraftMethod(null)
      setEmail('')
      setShipping({ ...EMPTY_INVOICE_ADDRESS })
      setBilling({ ...EMPTY_INVOICE_ADDRESS })
      resetValidationRef.current()
      setCardEpoch((n) => n + 1)
      setActiveOceanSession(null)
      if (owner?.kind === 'ocean') {
        finish(owner)
        void runQueryRef.current('verify')
      }
    },
    draftWatchDeps: [receiptMode, invoice, token, email, shipping, sameAddress, billing, draftMethod, orderNotificationConsent, saveAddressToAccount],
    draftApi: {
      save: saveCheckoutDraft,
      saveKeepalive: saveCheckoutDraftKeepalive,
      restore: restoreCheckoutDraft,
      clear: clearCheckoutDraft,
      subscribeGenChanged: subscribeDraftGenChanged,
    },
  })

  const submitError = flow.errorMessage
  const setSubmitError = flow.setErrorMessage
  const applePaySupported = flow.applePaySupported

  const busy = operation !== null
  const submitting = operation === 'payment'
  const switchingMethod = operation === 'method'
  const verifyingReturn = operation === 'verify'
  const actionBusy = operation === 'payment' || operation === 'ocean' || operation === 'method'
  const loading = !invoice && !loadError
  const billingCountry = (sameAddress ? shipping : billing).country_code
  const availableMethods = useMemo(
    () =>
      invoice
        ? resolveInvoicePaymentMethods(invoice, applePaySupported, billingCountry).sort(
            (a, b) => methodOrder.indexOf(a.id) - methodOrder.indexOf(b.id)
          )
        : [],
    [invoice, applePaySupported, billingCountry]
  )
  const selectedProvider =
    switchingMethod && pendingMethod
      ? pendingMethod
      : draftMethod && availableMethods.some((m) => m.id === draftMethod && m.available)
        ? draftMethod
        : submitError && !availableMethods.some((m) => m.id === invoice?.payment_choice.provider_id && m.available)
          ? null
          : invoice
            ? pickDefaultInvoiceProvider(invoice, availableMethods)
            : null
  selectedProviderRef.current = selectedProvider
  const cardSelected = selectedProvider === cardProvider
  const oceanSelected = selectedProvider !== null && isInvoiceOceanProvider(selectedProvider)
  const cardSandbox = invoice?.payment_config?.ocean_sandbox !== false
  const choice = invoice ? paymentChoiceKey(invoice) : null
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
  const formSnapshot = JSON.stringify([email, shipping, sameAddress, billing])
  formDraftRef.current = {
    email,
    shipping,
    sameAddress,
    orderNotificationConsent,
    saveAddressToAccount,
    ...(!sameAddress ? { billing } : {}),
    ...(selectedProvider ? { provider: selectedProvider } : {}),
  }
  const activeOceanSession =
    invoice &&
    canPayInvoice(invoice.status) &&
    formReady &&
    oceanSession?.choice === choice &&
    oceanSession.providerId === selectedProvider &&
    oceanSession.formSnapshot === formSnapshot
      ? oceanSession
      : null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const canUseAccountAddresses =
    !receiptMode && !loading && !loadError && Boolean(invoice) && canPayInvoice(invoice!.status)

  const prefillScope = canUseAccountAddresses ? `${token}:${sessionCycle}` : null

  const { resetScope: resetEmailPrefillScope } = useAccountEmailPrefill({
    scope: prefillScope,
    fetchSession: fetchAccountSession,
    onResolvedEmail: (resolved) => {
      setSessionEmail(resolved)
      if (!resolved) {
        setSignedIn(false)
        setSavedAddresses([])
        setAddressesLoaded(true)
      }
    },
    canApply: () =>
      !invoiceRef.current?.email &&
      !emailEditedRef.current &&
      !draftRestoredRef.current &&
      !emailRef.current.trim(),
    onPrefill: (accountEmail) => {
      setEmail((prev) =>
        prev.trim() || emailEditedRef.current || draftRestoredRef.current
          ? prev
          : accountEmail
      )
    },
  })
  resetPrefillRef.current = resetEmailPrefillScope

  useEffect(() => {
    if (!canUseAccountAddresses || !sessionEmail) return
    let live = true
    setSignedIn(true)
    setAddressesLoaded(false)
    void (async () => {
      try {
        if (typeof fetchAccountAddresses !== 'function') {
          if (live) {
            setSavedAddresses([])
            setAddressesLoaded(true)
          }
          return
        }
        const addrRes = await fetchAccountAddresses()
        if (!live) return
        setSavedAddresses(Array.isArray(addrRes?.addresses) ? addrRes.addresses : [])
      } catch {
        if (!live) return
        setSavedAddresses([])
      } finally {
        if (live) setAddressesLoaded(true)
      }
    })()
    return () => {
      live = false
    }
  }, [canUseAccountAddresses, token, sessionCycle, sessionEmail])

  const isThirdParty = isThirdPartyPayment({
    sessionEmail,
    formEmail: email,
    orderOwnerEmail: invoice?.email,
  })
  const offerSaveAddress = canOfferSaveAddressToAccount({
    signedIn,
    sessionEmail,
    formEmail: email,
    orderOwnerEmail: invoice?.email,
  })

  useEffect(() => {
    if (!canUseAccountAddresses || !formHydrated || !addressesLoaded) return
    if (!signedIn || savedAddresses.length === 0) return
    const scopeKey = `${token}:${sessionCycle}`
    if (autoPrefilledKeyRef.current === scopeKey) return
    const defaultShipping = shouldAutoPrefillSavedShipping({
      savedAddresses,
      currentShipping: shipping,
      hasServerPrefill: !isCheckoutAddressEmpty(toInvoiceAddressForm(invoice?.shipping_address)),
      draftRestored: draftRestoredShippingRef.current,
      userInteracted: userInteractedRef.current,
      isThirdParty,
    })
    autoPrefilledKeyRef.current = scopeKey
    if (!defaultShipping) return
    setShipping(accountAddressToFormShape(defaultShipping))
  }, [
    canUseAccountAddresses,
    formHydrated,
    addressesLoaded,
    signedIn,
    savedAddresses,
    token,
    sessionCycle,
    shipping,
    invoice?.shipping_address,
    isThirdParty,
  ])

  useEffect(() => {
    if (activeOceanSession?.method === 'ApplePay') {
      revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
    }
  }, [activeOceanSession])

  useEffect(() => {
    if (!submitError) return
    if (!document.querySelector('[data-testid="invoice-unpaid-checkout"] [aria-invalid="true"]:not(:disabled)')) {
      revealCheckoutControl(document.getElementById('invoice-error-message'))
    }
  }, [submitError])

  useEffect(() => {
    if (invoice?.status !== 'paid') return
    flow.setIsPaidSuccess(true)
    const send = () => {
      redirectingToReceiptRef.current = false
      trackConfirmedPurchases?.(invoice.tracking_purchases, true)
    }
    if (!redirectingToReceiptRef.current) return send()
    const timer = setTimeout(send, 3000)
    const cancel = () => clearTimeout(timer)
    window.addEventListener('pagehide', cancel, { once: true })
    return () => {
      cancel()
      window.removeEventListener('pagehide', cancel)
    }
  }, [flow.setIsPaidSuccess, invoice])

  useEffect(() => {
    if (receiptMode || !invoice || !invoice.id) return
    if (trackedInvoiceIdRef.current === invoice.id) return
    trackedInvoiceIdRef.current = invoice.id

    safeTrackPaymentCardViewed?.({
      kind: 'invoice',
      cardRef: invoice.id,
      amountCents: Math.max(0, Math.round(invoice.amount * 100)),
      currency: invoice.currency_code,
      orderSource: 'invoice',
      cardViewState:
        resolveCardViewState?.({
          kind: 'invoice',
          status: invoice.status,
          isGatewayReturn: wasGatewayReturnRef.current,
        }) ?? 'first_open',
      items: invoice.items.map((item, idx) => ({
        item_id: `${invoice.id}_item_${idx + 1}`,
        quantity: Math.max(1, Math.floor(item.quantity || 1)),
        price_cents: Math.max(0, Math.round(item.unit_price * 100)),
      })),
    })
  }, [invoice, receiptMode])

  useEffect(() => {
    if (receiptMode || !invoice || !invoice.id || !canPayInvoice(invoice.status)) return
    if (invoice.ocean_allowed !== false) return
    if (trackedOceanLimitInvoiceRef.current === invoice.id) return
    trackedOceanLimitInvoiceRef.current = invoice.id

    safeTrackPaymentAttemptFailed?.({
      orderSource: 'invoice',
      provider: cardProvider,
      failureStage: 'ocean_limit_blocked',
      failureCode: 'ocean_limit_1000',
      amountCents: Math.max(0, Math.round(invoice.amount * 100)),
      currency: invoice.currency_code,
      attemptScopeKey: `invoice:${invoice.id}`,
    })
  }, [invoice, receiptMode])

  const disableAndClearInvoiceDraft = useCallback(() => {
    draftDisabledRef.current = true
    flow.draft.resetDirtyState()
    flow.draft.cancelDebounce()
    if (clearedDraftTokenRef.current !== token) {
      clearedDraftTokenRef.current = token
      flow.draft.clear({ kind: 'invoice', target: token })
    }
  }, [flow.draft, token])

  const applySnapshot = useCallback(
    (
      owner: Operation,
      loaded: PublicInvoiceView,
      { resetForm, methodChange, draft }: { resetForm?: boolean; methodChange?: boolean; draft?: CheckoutDraft | null } = {}
    ) => {
      if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
      if (!canPayInvoice(loaded.status) && !['paid', 'canceled', 'refunded', 'on_hold', 'approved'].includes(loaded.status)) {
        throw new Error()
      }
      setHoldRefreshFailed(false)
      const current = invoiceRef.current
      if (current?.id === loaded.id && canPayInvoice(loaded.status) && loaded.payment_choice.version < current.payment_choice.version) return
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
          try {
            window.location.replace(receiptPath)
          } catch {
            redirectingToReceiptRef.current = false
          }
        } else {
          redirectingToReceiptRef.current = false
          if (!receiptMode) clearPaymentReturnQueryParam(loaded.payment_path)
        }
      }
      const nextChoice = paymentChoiceKey(loaded)
      if (lastChoice.current !== nextChoice && !methodChange) setCardEpoch((n) => n + 1)
      lastChoice.current = nextChoice
      if (methodChange || !canPayInvoice(loaded.status)) {
        setDraftMethod(null)
      }
      setInvoice(loaded)
      setLoadError(null)
      if (formHydratedRef.current && (!resetForm || !hasSavedDetails(loaded))) return
      formHydratedRef.current = true
      setFormHydrated(true)
      const serverShipping = toInvoiceAddressForm(loaded.shipping_address)
      const serverBilling = toInvoiceAddressForm(loaded.billing_address)
      if (draft && !resetForm) {
        const resolvedEmail = draft.email?.trim() || loaded.email?.trim() || ''
        if (draft.email?.trim()) draftRestoredRef.current = true
        if (!isCheckoutAddressEmpty(draft.shipping)) {
          draftRestoredShippingRef.current = true
        }
        const resolvedSameAddress = draft.sameAddress
        setEmail(resolvedEmail)
        setShipping(mergeCheckoutAddressWithDraft(serverShipping, draft.shipping))
        setSameAddress(resolvedSameAddress)
        if (typeof draft.orderNotificationConsent === 'boolean') {
          setOrderNotificationConsent(draft.orderNotificationConsent)
        }
        if (typeof draft.saveAddressToAccount === 'boolean') {
          setSaveAddressToAccount(draft.saveAddressToAccount)
        }
        setBilling(
          resolvedSameAddress
            ? { ...EMPTY_INVOICE_ADDRESS }
            : mergeCheckoutAddressWithDraft(serverBilling, draft.billing)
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
    },
    [disableAndClearInvoiceDraft, receiptMode, receiptPath]
  )

  const query = useCallback(
    async (owner: Operation, kind: QueryKind) => {
      try {
        const { invoice: latest } =
          kind === 'verify'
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
        let draft: CheckoutDraft | null = null
        if (
          !formHydratedRef.current &&
          !receiptMode &&
          canPayInvoice(latest.status) &&
          (kind === 'load' || kind === 'verify')
        ) {
          const restoreSessionVersion = sessionVersionRef.current
          const saved = (await restoreCheckoutDraft?.('invoice', token)) ?? null
          if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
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
        if ((kind === 'verify' || owner.kind === 'verify') && canPayInvoice(latest.status)) {
          if (trackedReturnUnpaidRef.current !== latest.id) {
            trackedReturnUnpaidRef.current = latest.id
            const isFailed = latest.status === 'failed'
            safeTrackPaymentAttemptFailed?.({
              orderSource: 'invoice',
              provider: latest.payment_choice?.provider_id ?? selectedProviderRef.current,
              failureStage: isFailed ? 'gateway_declined' : 'returned_unpaid',
              failureCode: isFailed ? 'declined' : 'returned_unpaid',
              amountCents: Math.max(0, Math.round(latest.amount * 100)),
              currency: latest.currency_code,
              attemptScopeKey: `invoice:${latest.id}`,
            })
          }
          if (latest.status === 'unpaid') {
            setReturningBackgroundPoll(true)
            clearPaymentReturnQueryParam(latest.payment_path)
          } else {
            setReturningBackgroundPoll(false)
          }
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
        if (kind === 'refresh' && ['on_hold','approved'].includes(invoiceRef.current?.status ?? '')) {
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
    },
    [applySnapshot, disableAndClearInvoiceDraft, finish, receiptMode, setSubmitError, token]
  )

  const runQuery = useCallback(
    async (kind: QueryKind) => {
      const owner = begin(kind)
      if (!owner) return
      setSubmitError(null)
      setActiveOceanSession(null)
      try {
        await query(owner, kind)
      } finally {
        finish(owner)
      }
    },
    [begin, query, finish, setSubmitError]
  )
  runQueryRef.current = runQuery

  useEffect(() => {
    terminalRef.current = false
    draftDisabledRef.current = false
    flow.draft.resetDirtyState()
    clearedDraftTokenRef.current = null
    if (receiptMode) disableAndClearInvoiceDraft()
    const returning =
      !receiptMode &&
      (initialPaymentReturn ||
        new URLSearchParams(window.location.search).get('payment_return') === '1')
    wasGatewayReturnRef.current = returning
    trackedReturnUnpaidRef.current = null
    trackedOceanLimitInvoiceRef.current = null
    void runQuery(returning ? 'verify' : 'load')
    return () => {
      flow.draft.cancelDebounce()
      activeRef.current = null
    }
  }, [disableAndClearInvoiceDraft, flow.draft.cancelDebounce, flow.draft.resetDirtyState, initialPaymentReturn, receiptMode, runQuery, token])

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
    const schedule = (ms: number) => {
      clearTimeout(timer)
      if (!stopped && !terminalRef.current) timer = setTimeout(check, ms)
    }
    async function check() {
      if (stopped || terminalRef.current) return
      if (reading) {
        readAgain = true
        return
      }
      if (activeRef.current && activeRef.current.kind !== 'ocean') return schedule(800)
      reading = true
      try {
        const { invoice: next } = await fetchInvoiceByToken(token)
        if (stopped || terminalRef.current) return
        if (next.status === 'on_hold' || next.status === 'approved') setHoldRefreshFailed(false)
        if (next.status === status && next.payment_choice.version === invoiceRef.current?.payment_choice.version) return
        if (activeRef.current?.kind === 'ocean' && next.status === 'paid') finish(activeRef.current)
        const owner = begin('refresh')
        if (!owner) {
          readAgain = true
          return
        }
        try {
          applySnapshot(owner, next)
        } finally {
          finish(owner)
        }
      } catch (err) {
        if (stopped) return
        if (err instanceof StoreApiError && err.status === 404) {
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
      } finally {
        reading = false
        if (readAgain) {
          readAgain = false
          schedule(800)
        } else {
          schedule(awaitingReturn ? Math.min(15000, 1500 * 2 ** ++retries) : 30000)
        }
      }
    }
    if (!invoice?.id?.startsWith('woo_') && typeof EventSource === 'function') {
      events = new EventSource('/pay/api/invoices/' + encodeURIComponent(token) + '/events')
      events.addEventListener('payment-status', (event) => {
        try {
          const current = JSON.parse(event.data).status
          if (current !== status) void check()
        } catch {
          // Fallback read still runs.
        }
      })
    }
    schedule(awaitingReturn ? 1200 : 30000)
    const resume = () => {
      if (document.visibilityState === 'visible') void check()
    }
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
    setSubmitError(null)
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
        if (kind === 'payment') {
          const currentInvoice = invoiceRef.current
          const isOceanLimit = err instanceof StoreApiError && err.code === 'OCEAN_LIMIT_EXCEEDED'
          safeTrackPaymentAttemptFailed?.({
            orderSource: 'invoice',
            provider: selectedProviderRef.current,
            failureStage: isOceanLimit ? 'ocean_limit_blocked' : 'session_init',
            failureCode: isOceanLimit
              ? 'ocean_limit_1000'
              : (classifySessionInitFailureCode?.(err) ?? 'session_error'),
            amountCents: currentInvoice ? Math.max(0, Math.round(currentInvoice.amount * 100)) : null,
            currency: currentInvoice?.currency_code,
            attemptScopeKey: currentInvoice?.id ? `invoice:${currentInvoice.id}` : undefined,
          })
        }
        if (owner.changingMethod) await query(owner, 'refresh')
        if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
        setSubmitError(
          navigator.onLine === false
            ? 'You are offline. Reconnect and check your payment status before continuing.'
            : describeInvoiceError(err)
        )
      }
    } finally {
      finish(owner)
    }
  }

  const handleSelectMethod = (nextProvider: InvoiceProviderId) => {
    if (!invoice || !canPayInvoice(invoice.status) || nextProvider === selectedProvider || loadError) return
    safeTrackPaymentMethodSelected?.({
      orderSource: 'invoice',
      nextProvider,
      previousProvider: selectedProvider,
    })
    userInteractedRef.current = true
    flow.draft.markEdited()
    setDraftMethod(nextProvider)
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  const handleOceanDeclinedOrError = useCallback(
    (message: string, options?: { clearAttempt?: boolean }) => {
      const currentProvider = selectedProviderRef.current ?? cardProvider
      const currentInvoice = invoiceRef.current
      const classified = classifyCardFrameFailure?.(message, {
        isApplePay: currentProvider === 'pp_oceanpayment-applepay_oceanpayment',
        clearAttempt: options?.clearAttempt,
      }) ?? { failureStage: 'gateway_declined' as const, failureCode: 'declined' as const }
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'invoice',
        provider: currentProvider,
        failureStage: classified.failureStage,
        failureCode: classified.failureCode,
        amountCents: currentInvoice ? Math.max(0, Math.round(currentInvoice.amount * 100)) : null,
        currency: currentInvoice?.currency_code,
        attemptScopeKey: currentInvoice?.id ? `invoice:${currentInvoice.id}` : undefined,
      })
      const incompleteCard = /card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty/i.test(message)
      setSubmitError(
        incompleteCard
          ? 'Please complete your card number, expiry date, and security code.'
          : 'We could not complete the payment. Please check your details or choose another payment method.'
      )
      if (options?.clearAttempt) {
        setActiveOceanSession(null)
      }
      revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
    },
    [setSubmitError]
  )

  const handleOceanProcessing = useCallback(
    (processing: boolean) => {
      if (processing && activeRef.current?.kind === 'payment') {
        activeRef.current = { kind: 'ocean' }
        setOperation('ocean')
      } else if (processing) {
        begin('ocean')
      } else if (activeRef.current?.kind === 'ocean') {
        finish(activeRef.current)
      }
    },
    [begin, finish]
  )

  const handleSubmitPayment = async () => {
    if (!invoice || !canPayInvoice(invoice.status) || !selectedProvider || actionBusy || loadError) return
    if (activeOceanSession?.method === 'ApplePay') {
      revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
      return
    }

    setSubmitError(null)
    const check = validation.validateOnSubmit()
    if (!check.ok) {
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'invoice',
        provider: selectedProvider,
        failureStage: 'client_validation',
        failureCode: mapValidationFieldToFailureCode?.(check.issues[0]?.id) ?? 'invalid_form',
        amountCents: Math.max(0, Math.round(invoice.amount * 100)),
        currency: invoice.currency_code,
        attemptScopeKey: `invoice:${invoice.id}`,
      })
      return
    }
    if (cardSelected && !inlineCard) {
      revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
      return
    }
    const submitDraft: CheckoutDraft = {
      email,
      shipping,
      sameAddress,
      orderNotificationConsent,
      saveAddressToAccount,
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
    flow.draft.cancelDebounce()

    safeTrackPaymentSubmit?.({
      kind: 'invoice',
      orderSource: 'invoice',
      provider: selectedProvider,
      amountCents: Math.round(invoice.amount * 100),
      currency: invoice.currency_code,
      attemptScopeKey: `invoice:${invoice.id}`,
    })
    if (offerSaveAddress && saveAddressToAccount) {
      const saved = await saveAddressToAccountQuietly(shipping, {
        createAddress: createAccountAddress,
      })
      if (saved && stillValidForSession()) {
        setSavedAddresses((prev) => upsertSavedAccountAddress(prev, saved))
      }
      if (!stillValidForSession()) return
    }
    if (activeOceanSession?.method === 'Credit Card') {
      await flow.draft.persistNow(submitDraft, stillValidForSession, undefined, {
        kind: 'invoice',
        target: token,
      })
      if (!stillValidForSession()) return
      if (!inlineCard?.submit(activeOceanSession.fields, activeOceanSession.sandbox)) {
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'invoice',
          provider: selectedProvider,
          failureStage: 'session_init',
          failureCode: 'session_error',
          amountCents: Math.max(0, Math.round(invoice.amount * 100)),
          currency: invoice.currency_code,
          attemptScopeKey: `invoice:${invoice.id}`,
        })
        setSubmitError('Please wait for the secure card form and try again.')
      }
      return
    }

    await runMutation('payment', async (owner) => {
      let current = invoice
      if (current.payment_choice.provider_id !== selectedProvider) {
        try {
          current = await changeMethod(owner, selectedProvider, current.payment_choice.version)
          if (activeRef.current !== owner || owner.invalidated) return
          applySnapshot(owner, current, { methodChange: current.payment_choice.provider_id === selectedProvider })
          if (!canPayInvoice(current.status)) return
          const methods = resolveInvoicePaymentMethods(current, applePaySupported, billingCountry)
          if (
            current.payment_choice.provider_id !== selectedProvider ||
            !methods.some((method) => method.id === selectedProvider && method.available)
          ) {
            setSubmitError('Please review the available payment methods and choose again.')
            return
          }
        } catch (methodErr) {
          if (isInvoiceTerminalError(methodErr) || isInvoiceVersionConflictError(methodErr)) throw methodErr
          owner.changingMethod = false
        }
      }

      if (activeRef.current !== owner || owner.invalidated || terminalRef.current) return
      const { session, payment_choice } = await beginInvoicePaymentSession(token, {
        provider_id: selectedProvider,
        payment_version: current.payment_choice.version,
        email,
        terms_accepted: true,
        shipping_address: shipping,
        same_address: sameAddress,
        order_notification_consent: orderNotificationConsent,
        ...(sameAddress ? {} : { billing_address: billing }),
      })
      if (activeRef.current !== owner || owner.invalidated) return
      if (payment_choice) {
        current = { ...current, payment_choice }
        lastChoice.current = paymentChoiceKey(current)
        setInvoice((prev) => (prev && prev.display_id === current.display_id ? { ...prev, payment_choice } : prev))
      }
      const sessionChoice = paymentChoiceKey(current)
      if (session.provider_id !== selectedProvider) throw new Error()
      const prepareRedirect = async () => {
        const currentGuard = () =>
          activeRef.current === owner && !owner.invalidated && stillValidForSession()
        await flow.draft.persistNow(submitDraft, currentGuard, undefined, {
          kind: 'invoice',
          target: token,
        })
        return currentGuard()
      }
      if (selectedProvider === 'pp_paypal_paypal') {
        const approvalUrl = session.data?.approval_url?.trim()
        if (!approvalUrl || !isAllowedPaypalEndpoint(approvalUrl)) {
          safeTrackPaymentAttemptFailed?.({
            orderSource: 'invoice',
            provider: selectedProvider,
            failureStage: 'session_init',
            failureCode: 'session_error',
            amountCents: Math.max(0, Math.round(invoice.amount * 100)),
            currency: invoice.currency_code,
            attemptScopeKey: `invoice:${invoice.id}`,
          })
          setSubmitError(
            `Unable to verify PayPal checkout. Please try again or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
          )
          return
        }
        if (await prepareRedirect()) window.location.assign(approvalUrl)
        return
      }

      const plan = installmentMethod(selectedProvider)
      if (plan) {
        const data = session.data
        if (
          data?.mode !== 'installment' ||
          data.method !== plan ||
          data.sandbox !== current.payment_config?.ocean_sandbox ||
          !installmentUrl(data.approval_url, data.sandbox)
        ) {
          throw new Error('Invalid installment session')
        }
        if (await prepareRedirect()) window.location.assign(data.approval_url)
        return
      }
      if (isInvoiceOceanProvider(selectedProvider)) {
        const fields = session.data?.fields
        if (!fields || typeof fields !== 'object') {
          safeTrackPaymentAttemptFailed?.({
            orderSource: 'invoice',
            provider: selectedProvider,
            failureStage: 'session_init',
            failureCode: 'session_error',
            amountCents: Math.max(0, Math.round(invoice.amount * 100)),
            currency: invoice.currency_code,
            attemptScopeKey: `invoice:${invoice.id}`,
          })
          setSubmitError('Unable to initialize secure card checkout right now. Please try again.')
          return
        }
        if (session.data.mode === 'hosted') {
          if (
            selectedProvider !== 'pp_oceanpayment-applepay_oceanpayment' ||
            session.data.method !== 'ApplePay'
          ) {
            throw new Error('Unexpected Apple Pay provider')
          }
          if (await prepareRedirect()) submitHostedApplePay(fields, session.data.sandbox)
          return
        }
        const sandbox = session.data.sandbox ?? current.payment_config?.ocean_sandbox !== false
        const stillValidForEmbedded = () => !owner.invalidated && stillValidForSession()
        await flow.draft.persistNow(submitDraft, stillValidForEmbedded, undefined, {
          kind: 'invoice',
          target: token,
        })
        if (!stillValidForEmbedded()) return
        if (selectedProvider === cardProvider) {
          if (sandbox !== cardSandbox || !inlineCard?.submit(fields, sandbox)) {
            safeTrackPaymentAttemptFailed?.({
              orderSource: 'invoice',
              provider: selectedProvider,
              failureStage: 'session_init',
              failureCode: 'session_error',
              amountCents: Math.max(0, Math.round(invoice.amount * 100)),
              currency: invoice.currency_code,
              attemptScopeKey: `invoice:${invoice.id}`,
            })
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
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  function applySavedAddress(addr: AccountAddress) {
    userInteractedRef.current = true
    flow.draft.markEdited()
    setShipping(accountAddressToFormShape(addr))
    validation.clearFields(buildOrderedAddressIds('invoice', 'shipping'))
    setSubmitError(null)
    setActiveOceanSession(null)
  }

  const formattedTotal = invoice ? formatInvoiceMajorMoney(invoice.amount, invoice.currency_code) : '—'
  const selectedInstallment = installmentMethod(selectedProvider)
  const primaryButtonLabel =
    submitting || switchingMethod
      ? 'Please wait…'
      : operation === 'ocean'
        ? 'Processing Secure Payment…'
        : !selectedProvider
          ? 'Payment Unavailable'
          : cardSelected
            ? formReady && !inlineCard
              ? 'Loading card form…'
              : 'Pay Securely'
            : selectedProvider === 'pp_paypal_paypal'
              ? 'Proceed to PayPal'
              : selectedProvider === 'pp_oceanpayment-applepay_oceanpayment'
                ? 'Continue with Apple Pay'
                : selectedInstallment
                  ? `Continue to ${selectedInstallment}`
                  : 'Pay Securely'
  const payButtonDisabled =
    actionBusy || !selectedProvider || (cardSelected && formReady && !inlineCard)
  const refreshStatus = () => void runQuery('refresh')
  const submitAlert = submitError ? (
    <div id="invoice-error-message" tabIndex={-1} className="my-4 outline-none">
      <Alert
        variant="danger"
        action={
          <Button
            type="button"
            disabled={busy}
            className="min-h-11 w-full sm:w-auto"
            onClick={refreshStatus}
          >
            Refresh Status
          </Button>
        }
      >
        {submitError}
      </Alert>
    </div>
  ) : null

  if (verifyingReturn && !invoice) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutLoadingState
          narrow
          testId="invoice-verifying"
          title="Confirming Your Payment…"
          subtitle="Checking your payment status. You can also return to the invoice at any time."
          action={
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => {
                clearPaymentReturnQueryParam()
                void runQuery('load')
              }}
            >
              Return to Invoice
            </Button>
          }
        />
      </PageContainer>
    )
  }

  if (loading) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutLoadingState
          title="Preparing Your Concierge Checkout…"
          subtitle="Loading your private order details from 365D4U Studio."
        />
      </PageContainer>
    )
  }

  if (loadError?.retry === 'refresh' && submitAlert) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <div className="mx-auto max-w-xl">{submitAlert}</div>
      </PageContainer>
    )
  }

  if (loadError || !invoice) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          testId="invoice-error-card"
          eyebrow="Private Concierge Checkout"
          title={
            loadError?.status === 404
              ? 'Payment Link Unavailable'
              : loadError?.retry === 'status'
                ? 'Checking Payment Status'
                : 'Unable to Load Order Details'
          }
          body={
            loadError?.message ||
            `Please contact your 365D4U jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for a fresh payment link.`
          }
          actions={
            <>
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
            </>
          }
        />
      </PageContainer>
    )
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

  if (receiptMode && canPayInvoice(invoice.status)) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <Card padding="lg" className="mx-auto max-w-xl space-y-4 text-center">
          <h1 className="text-2xl font-bold">Payment not confirmed</h1>
          <a className="underline" href={paymentPath}>
            Check order status
          </a>
        </Card>
      </PageContainer>
    )
  }

  if (invoice.status === 'on_hold' || invoice.status === 'approved') {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <InvoiceOnHold
          invoice={invoice}
          refreshFailed={holdRefreshFailed}
          action={
            <Button
              className="mt-4"
              variant="secondary"
              loading={busy}
              disabled={busy}
              onClick={() => void runQuery('refresh')}
            >
              Refresh Status
            </Button>
          }
        />
      </PageContainer>
    )
  }

  if (invoice.status === 'refunded') {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          testId="invoice-payment-status"
          eyebrow={`Order #${invoice.display_id} · ${formattedTotal}`}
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
        invoice.status === 'failed' && !activeOceanSession ? (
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
        ref={formRef}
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
            userInteractedRef.current = true
            flow.draft.markEdited()
            setEmail(value)
            validation.markChanged(
              'invoice-email',
              Boolean(validateInvoiceEmail(value, { ocean: oceanSelected }))
            )
            setSubmitError(null)
            setActiveOceanSession(null)
          }}
          onEmailBlur={(value) => validation.markBlurred('invoice-email', value)}
          orderNotificationConsent={orderNotificationConsent}
          onOrderNotificationConsentChange={(checked) => {
            userInteractedRef.current = true
            flow.draft.markEdited()
            setOrderNotificationConsent(checked)
          }}
          shippingTopSlot={
            signedIn && savedAddresses.length > 0 ? (
              <SavedAddressQuickPicker
                addresses={savedAddresses}
                currentAddress={shipping}
                disabled={fieldsDisabled}
                onSelect={applySavedAddress}
              />
            ) : null
          }
          shipping={shipping}
          shippingErrors={visibleShippingErrors}
          onShippingChange={(key, value) => editAddress('shipping', key, value)}
          onShippingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('invoice', 'shipping', key), value)
          }
          sameAddress={sameAddress}
          onSameAddressChange={(checked) => {
            userInteractedRef.current = true
            flow.draft.markEdited()
            setSameAddress(checked)
            if (checked) {
              validation.clearFields(buildOrderedAddressIds('invoice', 'billing'))
            }
            setSubmitError(null)
            setActiveOceanSession(null)
          }}
          afterShippingToggleSlot={
            offerSaveAddress ? (
              <SaveAddressToAccountCheckbox
                id="invoice-save-address"
                checked={saveAddressToAccount}
                disabled={fieldsDisabled}
                onChange={(checked) => {
                  userInteractedRef.current = true
                  flow.draft.markEdited()
                  setSaveAddressToAccount(checked)
                }}
              />
            ) : null
          }
          billing={billing}
          billingErrors={visibleBillingErrors}
          onBillingChange={(key, value) => editAddress('billing', key, value)}
          onBillingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('invoice', 'billing', key), value)
          }
          disabled={fieldsDisabled}
          postalRequiredMode="us_ca"
          emailMaxLength={100}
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
              onInlineCardChange: setInlineCard,
              onDeclinedOrError: handleOceanDeclinedOrError,
              onProcessingChange: handleOceanProcessing,
              onPaymentComplete: () => void runQuery('verify'),
            },
            applePay:
              activeOceanSession?.method === 'ApplePay'
                ? {
                    attemptRef: activeOceanSession.id,
                    sandbox: activeOceanSession.sandbox,
                    fields: activeOceanSession.fields,
                    onDeclinedOrError: handleOceanDeclinedOrError,
                    onProcessingChange: handleOceanProcessing,
                    onPaymentComplete: () => void runQuery('verify'),
                  }
                : null,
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
              loading={submitting || operation === 'ocean'}
              disabled={payButtonDisabled}
              className={checkoutUI.action}
              data-checkout-submit="true"
              data-testid="invoice-pay-button"
            >
              {primaryButtonLabel}
            </Button>
          }
          secondaryAction={
            awaitingReturn && !submitError ? (
              <button
                className={styles.refresh}
                type="button"
                disabled={busy}
                onClick={refreshStatus}
              >
                Refresh Status
              </button>
            ) : null
          }
        />
      </form>
    </UnifiedCheckoutLayout>
  )
}
