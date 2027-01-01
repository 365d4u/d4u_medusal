'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createAccountAddress,
  fetchAccountAddresses,
  fetchAccountSession,
  type AccountAddress,
} from '@/lib/account-api'
import { restoreCheckoutDraft } from '@/lib/checkout-draft'
import { matchesMaskedEmail } from '@/lib/deposit-checkout-policy'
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
} from './SavedAddressQuickPicker'
import { UnifiedCardSummary } from './unified/UnifiedCardSummary'
import { CardPaidReceiptView } from './unified/CardPaidReceiptView'
import { DepositOptionalBrief } from './unified/DepositOptionalBrief'
import { EMPTY_SELF_SERVE_BRIEF, validateSelfServeDepositBrief, type SelfServeDepositBriefErrors } from '@/lib/self-serve-deposit'
import type { UnifiedPaymentChannel, UnifiedResolveResponse, UnifiedTargetLocator } from '@d4u/contracts/unified-payment'
import { failedPayment, rememberDeparture, unavailable } from '@/lib/unified-payment'
import { InstallmentApprovedCard, PaymentProgress } from './unified/UnifiedPaymentReturnClient'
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
import { InvoiceReceipt } from '@/components/invoice/InvoiceReceipt'
import {
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
} from '@/lib/checkout-validation'
import {
  isFlowMilestoneItem,
  isInternalPaymentRef,
  isSelfServeDepositReceipt,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  subscribePaymentSessionChanges,
  type PublicPaymentCard,
} from '@/lib/store-api'
import { installmentMethod } from '@/lib/installments'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import {
  EMPTY_INVOICE_ADDRESS, formatInvoiceMajorMoney, invoiceAddressesDiffer, normalizeInvoiceAddressForSubmit,
  toInvoiceAddressForm, validateInvoiceAddressFields, validateInvoiceEmail,
  type InvoiceAddressFormState, type InvoiceProviderId, type PublicInvoiceView,
} from '@/lib/invoice-api'
import {
  classifyCardFrameFailure,
  classifySessionInitFailureCode,
  mapValidationFieldToFailureCode,
  resolveCardOrderSource,
  resolveCardViewState,
  safeTrackPaymentAttemptFailed,
  safeTrackPaymentCardViewed,
  safeTrackPaymentMethodSelected,
  safeTrackPaymentSubmit,
  trackConfirmedPurchases,
  type PaymentAuthState,
  type PaymentOrderSource,
} from '@/lib/tracking'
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

export function invoiceView(quote: UnifiedResolveResponse | undefined, token: string): PublicInvoiceView | undefined {
  if (!quote?.invoice) return
  const { invoice, current } = quote
  const provider = options[current?.channel ?? 'paypal'][0]
  return {
    ...invoice, display_id: Number(quote.display_ref), amount: quote.amount_cents / 100,
    currency_code: quote.currency_code, payment_choice: { provider_id: provider, version: 0 },
    ocean_allowed: true, payment_path: '/pay/' + token,
    receipt_payment: current?.receipt
      ? {
          ...invoice.receipt_payment,
          paid_at: current.receipt.paid_at,
          provider_id: invoice.receipt_payment?.provider_id ?? provider,
        }
      : invoice.receipt_payment,
  }
}

export function InvoiceCheckoutClient(props: { token: string; receiptMode?: boolean }) {
  return <UnifiedCheckout {...props} />
}

const COUNTRY_CODE_RE = /^[a-z]{2}$/i

export function buildUnifiedResolveMarket(
  hydrated: boolean,
  shippingCountry: string,
  billingCountry: string,
  sameAddress: boolean
) {
  if (!hydrated) return undefined
  const ship = shippingCountry.trim()
  const bill = (sameAddress ? shippingCountry : billingCountry).trim()
  if (!COUNTRY_CODE_RE.test(ship) || !COUNTRY_CODE_RE.test(bill)) return undefined
  return { shipping_country: ship, billing_country: bill }
}

export function resolveUnifiedCheckoutHeading({
  invoice,
  card,
  isSelfServeDepositTarget = false,
}: {
  invoice?: Pick<PublicInvoiceView, 'display_id'>
  card?: Pick<PublicPaymentCard, 'items' | 'masked_customer_email'>
  isSelfServeDepositTarget?: boolean
}): { title: string; titleDetail?: string } {
  if (invoice && !card) {
    return {
      title: 'Invoice payment',
      titleDetail: `Order #${invoice.display_id}`,
    }
  }
  if (!card) {
    return {
      title: isSelfServeDepositTarget ? 'Custom Design Deposit' : 'Invoice payment',
    }
  }
  const hasShipping = card.items.some(isShippingFeeBillItem)
  const isShippingOnly = hasShipping && card.items.every(isShippingFeeBillItem)
  const isMixed = hasShipping && card.items.some((item) => !isShippingFeeBillItem(item))
  const allShippingUpgrades =
    isShippingOnly &&
    card.items.every((item) => isShippingFeeBillItem(item) && isShippingUpgrade(item))
  const hasFlowMilestone = card.items.some(isFlowMilestoneItem)
  const isSingleCustomDeposit =
    isSelfServeDepositTarget ||
    (card.items.length === 1 &&
      !hasShipping &&
      !hasFlowMilestone &&
      (card.items[0]?.item_kind === 'new_draft_deposit' ||
        (card.items[0]?.item_kind as string | undefined) === 'draft_deposit'))

  if (isSingleCustomDeposit) {
    return { title: 'Custom Design Deposit' }
  }

  const title = isShippingOnly
    ? allShippingUpgrades
      ? 'Review Your Logistics Upgrade'
      : 'Review Your Shipping Fee'
    : isMixed
      ? 'Review Your Order & Shipping'
      : 'Secure Payment'

  const formalOrderNos = Array.from(
    new Set(
      card.items
        .map((item) => {
          if (isFlowMilestoneItem(item)) return item.order_no
          if (isShippingFeeBillItem(item)) return null
          return item.custom_order_no
        })
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .filter((value) => Boolean(value) && !isInternalPaymentRef(value))
    )
  )

  if (formalOrderNos.length === 1) {
    return { title, titleDetail: `Order ${formalOrderNos[0]}` }
  }
  if (formalOrderNos.length === 2) {
    return {
      title,
      titleDetail: `Order ${formalOrderNos[0]} · Order ${formalOrderNos[1]}`,
    }
  }
  if (formalOrderNos.length > 2) {
    return { title, titleDetail: `${formalOrderNos.length} Custom Orders` }
  }

  if (isShippingOnly && card.items.length === 1 && isShippingFeeBillItem(card.items[0])) {
    const sourceOrderNo = card.items[0].source_order_no?.trim()
    if (sourceOrderNo && !isInternalPaymentRef(sourceOrderNo)) {
      return {
        title,
        titleDetail: `Order #${sourceOrderNo.replace(/^#/, '')}`,
      }
    }
  }

  const maskedEmail = card.masked_customer_email?.trim()
  return {
    title,
    titleDetail: maskedEmail ? `Order for ${maskedEmail}` : undefined,
  }
}

type CardTarget = Extract<UnifiedTargetLocator, {kind:'payment_card' | 'self_serve_deposit'}>
export function UnifiedCheckout({ token, receiptMode = false, cardTarget }: {
  token: string; receiptMode?: boolean; cardTarget?: CardTarget
}) {
  const deposit = cardTarget?.kind === 'self_serve_deposit'
  const draftKind = deposit ? 'deposit' : cardTarget ? 'card' : 'invoice'
  const [selectedIds, setSelectedIds] = useState<string[]>()
  const [brief, setBrief] = useState(EMPTY_SELF_SERVE_BRIEF)
  const [briefOpen, setBriefOpen] = useState(false)
  const [briefErrors, setBriefErrors] = useState<SelfServeDepositBriefErrors>({})
  const [email, setEmail] = useState('')
  const [shipping, setShipping] = useState({ ...EMPTY_INVOICE_ADDRESS })
  const [billing, setBilling] = useState({ ...EMPTY_INVOICE_ADDRESS })
  const [sameAddress, setSameAddress] = useState(true)
  const [orderNotificationConsent, setOrderNotificationConsent] = useState(true)
  const [saveAddressToAccount, setSaveAddressToAccount] = useState(true)
  const [signedIn, setSignedIn] = useState(false)
  const [sessionEmail, setSessionEmail] = useState<string | null>(null)
  const [savedAddresses, setSavedAddresses] = useState<AccountAddress[]>([])
  const [addressesLoaded, setAddressesLoaded] = useState(false)
  const [sessionCycle, setSessionCycle] = useState(0)
  const [choice, setChoice] = useState<string>()
  const [processing, setProcessing] = useState(false)
  const [cardEpoch, setCardEpoch] = useState(0)
  const rotation = useRef(0)
  const [hydrated, setHydrated] = useState(false)
  const emailEditedRef = useRef(false)
  const userInteractedRef = useRef(false)
  const draftRestoredShippingRef = useRef(false)
  const autoPrefilledRef = useRef(false)
  const trackedInvoiceIdRef = useRef('')
  const wasGatewayReturnRef = useRef(false)
  const sawUnsettledInvoiceRef = useRef(false)
  const analyticsMetaRef = useRef<{
    orderSource: PaymentOrderSource
    authState?: PaymentAuthState
    amountCents?: number
    currency?: string
    attemptScopeKey?: string
  }>({ orderSource: deposit ? 'custom_deposit' : cardTarget ? 'custom_card' : 'invoice' })
  const resolveMarket = buildUnifiedResolveMarket(hydrated, shipping.country_code, billing.country_code, sameAddress)
  const payment = useUnifiedPaymentFlow({
    version: 1, target: cardTarget?.kind === 'payment_card' && selectedIds?.length
      ? { ...cardTarget, selected_order_ids: selectedIds } : cardTarget ?? { kind: 'invoice', token },
    ...(resolveMarket && { market: resolveMarket }),
  }, {
    onSubmitError: ({ channel, error, view }) => {
      const meta = analyticsMetaRef.current
      safeTrackPaymentAttemptFailed?.({
        orderSource: meta.orderSource,
        provider: channel,
        failureStage: view?.status === 'failed' && view.error?.code === 'PAYMENT_FAILED'
          ? 'gateway_declined'
          : 'session_init',
        failureCode: view?.status === 'failed' && view.error?.code === 'PAYMENT_FAILED'
          ? 'declined'
          : classifySessionInitFailureCode?.(error) ?? 'session_error',
        amountCents: meta.amountCents,
        currency: meta.currency,
        attemptScopeKey: meta.attemptScopeKey,
        ...(meta.authState ? { authState: meta.authState } : {}),
      })
    },
  })
  const { current, quote, refresh, setError } = payment
  const invoice = useMemo(() => invoiceView(quote, token), [quote, token])
  const card: PublicPaymentCard | undefined = quote?.card
  const orderSource: PaymentOrderSource = useMemo(() => {
    if (!cardTarget) return 'invoice'
    if (deposit) return 'custom_deposit'
    if (!card) return 'custom_card'
    const hasShipping = card.items.some(isShippingFeeBillItem)
    const isShippingOnly = hasShipping && card.items.every(isShippingFeeBillItem)
    const isMixed = hasShipping && card.items.some((item) => !isShippingFeeBillItem(item))
    const hasFlowMilestone = card.items.some(isFlowMilestoneItem)
    const isSingleCustomDeposit =
      card.items.length === 1 &&
      !hasShipping &&
      !hasFlowMilestone &&
      (card.items[0]?.item_kind === 'new_draft_deposit' ||
        (card.items[0]?.item_kind as string | undefined) === 'draft_deposit')
    return (
      resolveCardOrderSource?.({
        isPendingDeposit: Boolean(quote?.card?.unissued),
        isSingleCustomDeposit,
        isSelfServeDepositReceipt: isSelfServeDepositReceipt(
          card.receipt,
          (card.deselected_order_ids ?? []).length
        ),
        cardId: (card as PublicPaymentCard & { id?: string }).id,
        isShippingOnly,
        isMixed,
        hasFlowMilestone,
      }) ?? 'custom_card'
    )
  }, [card, cardTarget, deposit, quote?.card?.unissued])
  const authState: PaymentAuthState | undefined =
    orderSource === 'custom_deposit'
      ? quote?.card?.unissued || card?.requires_matching_email
        ? 'guest'
        : 'member'
      : undefined
  const attemptScopeKey = !cardTarget
    ? invoice?.id
      ? `invoice:${invoice.id}`
      : undefined
    : card?.card_no
      ? `card:${card.card_no}`
      : deposit
        ? `deposit:${cardTarget.handle}`
        : undefined
  analyticsMetaRef.current = {
    orderSource,
    authState,
    amountCents: quote?.amount_cents,
    currency: quote?.currency_code,
    attemptScopeKey,
  }
  const payable = current?.safe_to_retry !== false && (cardTarget ? card?.effective_status === 'open'
    : invoice?.status === 'unpaid' || invoice?.status === 'failed')
  const draft = { email, shipping, sameAddress, ...(!sameAddress && { billing }), provider: choice,
    orderNotificationConsent, saveAddressToAccount,
    ...(deposit && { depositBrief: brief }) }
  const activeRef = useRef(current)
  activeRef.current = current
  const redirectCard = useCallback(() => {
    if (activeRef.current) rememberDeparture(activeRef.current.ref)
  }, [])
  const handleCardDecline = useCallback((msg?: string) => {
    const meta = analyticsMetaRef.current
    const classified = classifyCardFrameFailure?.(msg) ?? {
      failureStage: 'gateway_declined' as const,
      failureCode: 'declined' as const,
    }
    safeTrackPaymentAttemptFailed?.({
      orderSource: meta.orderSource,
      provider: 'ocean_card',
      failureStage: classified.failureStage,
      failureCode: classified.failureCode,
      amountCents: meta.amountCents,
      currency: meta.currency,
      attemptScopeKey: meta.attemptScopeKey,
      ...(meta.authState ? { authState: meta.authState } : {}),
    })
    payment.decline(msg)
    revealCheckoutControl(document.getElementById('invoice-ocean-panel'))
  }, [payment.decline])
  const flow = useUnifiedCheckoutFlow<InvoiceProviderId>({
    disabled: !payable || receiptMode,
    resolveDraftTarget: () => ({ kind: draftKind, target: token }),
    getDraftSnapshot: () => draft,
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
      setOrderNotificationConsent(true)
      setSaveAddressToAccount(true)
      setSignedIn(false)
      setSessionEmail(null)
      setSavedAddresses([])
      setAddressesLoaded(false)
      setSessionCycle(n => n + 1)
      setChoice(undefined)
      setBrief(EMPTY_SELF_SERVE_BRIEF)
      if (deposit) void payment.refresh()
      emailEditedRef.current = true
      userInteractedRef.current = false
      draftRestoredShippingRef.current = false
      autoPrefilledRef.current = false
    },
    draftWatchDeps: [email, shipping, billing, sameAddress, orderNotificationConsent, saveAddressToAccount, choice, hydrated, brief],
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
    if ((!invoice && !card) || hydrated || !payable || receiptMode) return
    let live = true
    const epoch = rotation.current
    void restoreCheckoutDraft(draftKind, token).catch(() => null).then(draft => {
      if (!live) return
      if (epoch !== rotation.current) { setHydrated(true); return }
      const ship = toInvoiceAddressForm(invoice?.shipping_address)
      const bill = toInvoiceAddressForm(invoice?.billing_address)
      setEmail(draft?.email || invoice?.email || '')
      if (draft?.depositBrief) setBrief(draft.depositBrief)
      if (draft && !isCheckoutAddressEmpty(draft.shipping)) {
        draftRestoredShippingRef.current = true
      }
      setShipping(draft ? mergeCheckoutAddressWithDraft(ship, draft.shipping) : ship)
      setBilling(draft ? mergeCheckoutAddressWithDraft(bill, draft.billing) : bill)
      setSameAddress(draft?.sameAddress ?? !invoiceAddressesDiffer(invoice?.shipping_address, invoice?.billing_address))
      if (typeof draft?.orderNotificationConsent === 'boolean') {
        setOrderNotificationConsent(draft.orderNotificationConsent)
      }
      if (typeof draft?.saveAddressToAccount === 'boolean') {
        setSaveAddressToAccount(draft.saveAddressToAccount)
      }
      setChoice(draft?.provider ?? (current && options[current.channel][0]) ?? undefined)
      setHydrated(true)
    })
    return () => { live = false }
  }, [token, invoice, card, draftKind, current, hydrated, payable, receiptMode])

  useAccountEmailPrefill({
    scope: hydrated && payable && !receiptMode ? `${token}:${sessionCycle}` : null,
    fetchSession: fetchAccountSession,
    onResolvedEmail: (resolved) => {
      setSessionEmail(resolved)
      if (!resolved) {
        setSignedIn(false)
        setSavedAddresses([])
        setAddressesLoaded(true)
      }
    },
    canApply: () => !emailEditedRef.current && !email.trim(),
    acceptEmail: value => !card?.masked_customer_email || matchesMaskedEmail(value, card.masked_customer_email),
    onPrefill: value => setEmail(previous => previous || value),
  })

  useEffect(() => {
    if (!payable || receiptMode || !sessionEmail) return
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
    return () => { live = false }
  }, [token, payable, receiptMode, sessionCycle, sessionEmail])

  const isThirdParty = isThirdPartyPayment({
    sessionEmail,
    formEmail: email,
    orderOwnerEmail: invoice?.email,
    maskedOwnerEmail: card?.masked_customer_email,
  })
  const offerSaveAddress = canOfferSaveAddressToAccount({
    signedIn,
    sessionEmail,
    formEmail: email,
    orderOwnerEmail: invoice?.email,
    maskedOwnerEmail: card?.masked_customer_email,
  })

  useEffect(() => {
    if (!hydrated || !addressesLoaded || !payable || receiptMode || autoPrefilledRef.current) return
    if (!signedIn || savedAddresses.length === 0) return
    const defaultShipping = shouldAutoPrefillSavedShipping({
      savedAddresses,
      currentShipping: shipping,
      hasServerPrefill: !isCheckoutAddressEmpty(toInvoiceAddressForm(invoice?.shipping_address)),
      draftRestored: draftRestoredShippingRef.current,
      userInteracted: userInteractedRef.current,
      isThirdParty,
    })
    autoPrefilledRef.current = true
    if (!defaultShipping) return
    setShipping(accountAddressToFormShape(defaultShipping))
  }, [
    hydrated,
    addressesLoaded,
    payable,
    receiptMode,
    signedIn,
    savedAddresses,
    shipping,
    invoice?.shipping_address,
    isThirdParty,
  ])
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('payment_failed') !== '1') return
    wasGatewayReturnRef.current = true
    setError(failedPayment)
    params.delete('payment_failed')
    const query = params.toString()
    window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash)
  }, [setError])

  useEffect(() => {
    if (!card) return
    if (card.status === 'paid') {
      flow.draft.clear({ kind: draftKind, target: token })
      if (card.receipt?.tracking_purchases?.length) trackConfirmedPurchases(card.receipt.tracking_purchases)
    }
    const depositViewKey = deposit ? `deposit:${cardTarget.handle}` : null
    if (depositViewKey && trackedInvoiceIdRef.current === depositViewKey) return
    const viewKey = card.card_no || depositViewKey
    if (!viewKey || trackedInvoiceIdRef.current === viewKey) return
    trackedInvoiceIdRef.current = viewKey
    const stableCardRef =
      typeof (card as PublicPaymentCard & { id?: unknown }).id === 'string' &&
      (card as PublicPaymentCard & { id?: string }).id?.trim()
        ? (card as PublicPaymentCard & { id?: string }).id!.trim()
        : viewKey
    safeTrackPaymentCardViewed?.({
      kind: 'custom',
      cardRef: stableCardRef,
      cardNo: card.card_no || undefined,
      amountCents: card.total_amount_cents,
      currency: card.currency_code,
      orderSource,
      cardViewState:
        resolveCardViewState?.({
          kind: 'custom',
          status: card.effective_status,
          hasReceipt: Boolean(card.receipt),
          isGatewayReturn: wasGatewayReturnRef.current,
        }) ?? 'first_open',
      ...(authState ? { authState } : {}),
      items: card.items.map((item) => ({
        item_id: paymentTargetId(item),
        quantity: 1,
        price_cents: item.amount_cents,
      })),
    })
  }, [authState, card, cardTarget, deposit, draftKind, orderSource, token])

  const receiptPath = '/pay/' + token + '/thank-you'
  useEffect(() => {
    if (invoice && invoice.status !== 'paid') {
      sawUnsettledInvoiceRef.current = true
    }
  }, [invoice])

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
          hasReceipt: Boolean(invoice.receipt_payment),
          isGatewayReturn: wasGatewayReturnRef.current,
        }) ?? 'first_open',
      items: invoice.items.map((item, idx) => ({
        item_id: `${invoice.id}_item_${idx + 1}`,
        quantity: Math.max(1, Math.floor(item.quantity || 1)),
        price_cents: Math.max(0, Math.round(item.unit_price * 100)),
      })),
    })
  }, [invoice, receiptMode])

  const availableMethods = (quote?.channels ?? []).map(channel => ({
    channel, id: options[channel][0], available: true,
  }))
  const selected = availableMethods.find(method => method.id === choice && method.available) ??
    availableMethods.find(method => method.available)
  const selectedProvider = selected?.id ?? null
  const oceanSelected = !!selected && selected.channel !== 'paypal'
  const cardSandbox = quote?.card?.ocean_sandbox ?? quote?.invoice?.ocean_sandbox ?? false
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
    userInteractedRef.current = true
    flow.draft.markEdited()
    setError('')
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

  function applySavedAddress(addr: AccountAddress) {
    userInteractedRef.current = true
    flow.draft.markEdited()
    setError('')
    setShipping(accountAddressToFormShape(addr))
    validation.clearFields(buildOrderedAddressIds('invoice', 'shipping'))
  }

  function handleSelectMethod(id: InvoiceProviderId) {
    setError('')
    if (selectedProvider === id) return
    if (selectedProvider) {
      safeTrackPaymentMethodSelected?.({
        orderSource,
        nextProvider: id,
        previousProvider: selectedProvider,
      })
    }
    flow.draft.markEdited()
    setChoice(id)
    payment.switchMethod()
  }
  async function handleSubmitPayment() {
    if (!selected || actionBusy || selectedIds?.length === 0) return
    if (!payment.ready) {
      setError('')
      await payment.refresh()
      return
    }
    const check = validation.validateOnSubmit()
    if (!check.ok) {
      safeTrackPaymentAttemptFailed?.({
        orderSource,
        provider: selected.channel,
        failureStage: 'client_validation',
        failureCode: mapValidationFieldToFailureCode?.(check.issues[0]?.id ?? null) ?? 'invalid_form',
        amountCents: quote?.amount_cents,
        currency: quote?.currency_code,
        attemptScopeKey,
        ...(authState ? { authState } : {}),
      })
      return
    }
    const notes = deposit && quote?.card?.unissued ? validateSelfServeDepositBrief(brief) : undefined
    if (notes && !notes.valid) {
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'custom_deposit',
        provider: selected.channel,
        failureStage: 'client_validation',
        failureCode: 'invalid_deposit_brief',
        amountCents: quote?.amount_cents,
        currency: quote?.currency_code,
        attemptScopeKey,
        ...(authState ? { authState } : {}),
      })
      setBriefErrors(notes.errors)
      setBriefOpen(true)
      return
    }
    if (selected.channel === 'ocean_card' && !payment.inlineCard) {
      safeTrackPaymentAttemptFailed?.({
        orderSource,
        provider: selected.channel,
        failureStage: 'session_init',
        failureCode: 'session_error',
        amountCents: quote?.amount_cents,
        currency: quote?.currency_code,
        attemptScopeKey,
        ...(authState ? { authState } : {}),
      })
      const panel = document.getElementById('invoice-ocean-panel')
      const reloadBtn = panel?.querySelector<HTMLButtonElement>('[data-ocean-reload="true"]')
      reloadBtn?.click()
      setError(
        reloadBtn
          ? 'Reloading the secure card form. Please try again in a moment or choose another payment method.'
          : 'The secure card form is still loading. Please wait a moment or choose another payment method.'
      )
      revealCheckoutControl(panel)
      return
    }
    safeTrackPaymentSubmit?.({
      kind: cardTarget ? 'custom' : 'invoice',
      orderSource,
      provider: selected.channel,
      amountCents: quote!.amount_cents,
      currency: quote!.currency_code,
      attemptScopeKey,
      ...(authState ? { authState } : {}),
    })
    await payment.submit({
      ...(notes && { brief: notes.sanitized }),
      sandbox: cardSandbox,
      channel: selected.channel,
      order_notification_consent: orderNotificationConsent,
      contact: { email: email.trim(), shipping_address: normalizeInvoiceAddressForSubmit(shipping),
        ...(!sameAddress && { billing_address: normalizeInvoiceAddressForSubmit(billing) }) },
    }, async () => {
      await flow.draft.persistNow({ ...draft, provider: selected.id })
      if (offerSaveAddress && saveAddressToAccount) {
        const saved = await saveAddressToAccountQuietly(shipping, {
          createAddress: createAccountAddress,
        })
        if (saved) {
          setSavedAddresses((prev) => upsertSavedAccountAddress(prev, saved))
        }
      }
    })
  }

  if ((cardTarget ? !card : !invoice) || (payable && !hydrated && !receiptMode)) {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      {payment.error && !invoice && !card ? <UnifiedCheckoutStatusCard title="Unable to Load Order Details"
        body={payment.error} actions={<Button variant="secondary" onClick={refresh}>Try Again</Button>} /> :
        <UnifiedCheckoutLoadingState title={cardTarget ? 'Loading Your Payment…' : 'Loading Your Invoice…'} subtitle="Preparing your secure payment." />}
    </PageContainer>
  }
  if (card?.status === 'paid') return <PageContainer maskSensitiveContent className={checkoutUI.page}>
    <CardPaidReceiptView card={card} itemById={new Map(card.items.map(i => [paymentTargetId(i), i]))}
      hasShipping={card.items.some(isShippingFeeBillItem)} />
  </PageContainer>
  if (invoice?.status === 'paid') {
    const variant = receiptMode || sawUnsettledInvoiceRef.current ? 'return' : 'reopen'
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <InvoiceReceipt invoice={invoice} variant={variant} />
      </PageContainer>
    )
  }

  if (current && !current.safe_to_retry && !['refunded', 'canceled'].includes(invoice?.status ?? '')) {
    const approvedOrderRef = (() => {
      if (invoice && !card) return `Order #${invoice.display_id}`
      if (!card) return null
      const formalOrderNos = Array.from(
        new Set(
          card.items
            .map((item) => {
              if (isFlowMilestoneItem(item)) return item.order_no
              if (isShippingFeeBillItem(item)) return item.source_order_no
              return item.custom_order_no
            })
            .map((value) => (typeof value === 'string' ? value.trim() : ''))
            .filter((value) => Boolean(value) && !isInternalPaymentRef(value))
        )
      )
      if (formalOrderNos.length === 1) {
        const ref = formalOrderNos[0]
        return /^\d+$/.test(ref.replace(/^#/, '')) ? `Order #${ref.replace(/^#/, '')}` : `Order ${ref}`
      }
      return null
    })()
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      <PaymentProgress view={current} refresh={refresh} orderReference={approvedOrderRef} />
    </PageContainer>
  }
  if (card && !payable) return <PageContainer maskSensitiveContent className={checkoutUI.page}>
    <UnifiedCheckoutStatusCard title={card.effective_status === 'processing' ? 'Confirming Your Payment' : 'Payment Link Unavailable'}
      body={card.effective_status === 'processing' ? 'We’re checking your payment. Please do not pay again.' :
        'This link is no longer open for payment. Please contact your concierge.'} />
  </PageContainer>
  if (receiptMode && payable && invoice) return <PageContainer maskSensitiveContent className={checkoutUI.page}>
    <UnifiedCheckoutStatusCard title="Payment Not Completed" body="Return to your invoice to continue."
      actions={<ButtonLink href={invoice.payment_path}>Return to Invoice</ButtonLink>} />
  </PageContainer>
  if (invoice?.status === 'approved') {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      <InstallmentApprovedCard
        channel={invoice.payment_choice?.provider_id}
        amountCents={Math.round(invoice.amount * 100)}
        currencyCode={invoice.currency_code}
        orderReference={`Order #${invoice.display_id}`}
      />
    </PageContainer>
  }
  if (invoice?.status === 'on_hold') {
    return <PageContainer maskSensitiveContent className={checkoutUI.page}>
      <UnifiedCheckoutStatusCard title="Confirming Your Payment" body="We’re checking your payment. Please do not pay again."
        actions={<Button variant="secondary" onClick={refresh}>Refresh Status</Button>} />
    </PageContainer>
  }

  const primaryButtonLabel = selected ? options[selected.channel][1] : 'Payment Unavailable'
  const submitAlert = payment.error ? (
    <Alert
      variant="danger"
      title="Payment Update"
      action={
        !payment.ready ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={actionBusy}
            onClick={() => {
              setError('')
              void refresh()
            }}
          >
            Try Again
          </Button>
        ) : undefined
      }
    >
      {payment.error}
    </Alert>
  ) : null
  if (invoice?.status === 'refunded') {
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

  if (invoice?.status === 'canceled') {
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
    const fallbackLabel = isCard
      ? 'Debit or Credit Card Payment'
      : plan === 'Klarna'
        ? 'Pay with Klarna'
        : plan ?? (method.id === 'pp_paypal_paypal' ? 'PayPal' : 'Apple Pay')
    const label = quote?.channel_labels?.[method.channel]?.trim() || fallbackLabel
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
      radioTestId: 'invoice-method-' + method.id,
      detailNote,
    }
  })

  const heading = resolveUnifiedCheckoutHeading({
    invoice,
    card,
    isSelfServeDepositTarget: deposit,
  })

  return (
    <UnifiedCheckoutLayout
      testId={card ? 'card-unpaid-checkout' : 'invoice-unpaid-checkout'}
      title={heading.title}
      titleDetail={heading.titleDetail}
      headSlot={
        availableMethods.some((method) => method.available && method.id === cardProvider) ? (
          <CardResources sandbox={cardSandbox} />
        ) : null
      }
      summary={card ? <UnifiedCardSummary card={card} busy={actionBusy} selected={selectedIds}
        toggle={ids => { payment.switchMethod(); setSelectedIds(ids) }} /> : <InvoiceOrder invoice={invoice!} />}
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
            userInteractedRef.current = true
            flow.draft.markEdited()
            setError('')
            setEmail(value)
            validation.markChanged(
              'invoice-email',
              Boolean(validateInvoiceEmail(value, { ocean: oceanSelected }))
            )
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
            setError('')
            setSameAddress(checked)
            if (checked) {
              validation.clearFields(buildOrderedAddressIds('invoice', 'billing'))
            }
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

        {deposit && quote?.card?.unissued && <DepositOptionalBrief open={briefOpen} onToggle={setBriefOpen}
          brief={brief} errors={briefErrors} disabled={actionBusy} onChange={(field, value) => {
            flow.draft.markEdited()
            setBrief(previous => ({ ...previous, [field]: value }))
          }} />}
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
              attemptRef: 'checkout-card-' + quote?.display_ref + '-' + cardEpoch,
              sandbox: cardSandbox,
              fields: emptyFields,
              onInlineCardChange: payment.setInlineCard,
              onDeclinedOrError: handleCardDecline,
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
              disabled={actionBusy || !selected || selectedIds?.length === 0}
              className={checkoutUI.action}
              data-checkout-submit="true"
              data-testid={card ? 'card-pay-button' : 'invoice-pay-button'}
            >
              {primaryButtonLabel}
            </Button>
          }
        />
      </form>
    </UnifiedCheckoutLayout>
  )
}
