import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Container,
  Heading,
  Input,
  Label,
  Prompt,
  Select,
  StatusBadge,
  Switch,
  Table,
  Text,
  Textarea,
  clx,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  CheckCircleSolid,
  CreditCard,
  ExclamationCircleSolid,
  Link,
  MagnifyingGlass,
  Plus,
  ShieldCheck,
  Sparkles,
  XMark,
} from '@medusajs/icons'
import type { CustomProductPricingSpec } from '../../../shared/contracts/custom-product-pricing'
import {
  CustomOrderApiError,
  MAX_CUSTOM_ORDER_AMOUNT_CENTS,
  buildCustomerLookupQuery,
  customOrdersApi,
  findOpenPaymentCardAcrossPages,
  formatCentsToMajor,
  formatCurrencyCode,
  formatDateTime,
  formatMoney,
  getCardShareTarget,
  getOrderStatusMeta,
  getPaymentCardStatusMeta,
  getStageLabel,
  isCardExpired,
  parseMajorToCents,
  summarizeSpecs,
  type AdminPaymentCard,
  type AdminProductSummary,
  type CustomOrderDetailResponse,
  type CustomOrderRecord,
  type CustomOrderSpecs,
  type PaymentCardItemKind,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'
import {
  applyDraftReferencePricingSuggestion,
  classifyReferenceCatalogError,
  classifyReferenceSpecError,
  formatProductSpecShortSummary,
  getReferenceCatalogErrorMessage,
  getReferenceSpecErrorMessage,
  resolveDraftReferencePricingSuggestion,
  type ProductPricingSpecResponse,
  type ReferenceCatalogErrorKind,
  type ReferenceSpecErrorKind,
} from '../../lib/custom-product-pricing'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'

interface CsBillingTabProps {
  context: WorkbenchContext
  refreshToken?: number
  onInspectOrder: (orderId: string) => void
}

interface CustomerLookup {
  customer_email?: string
  customer_id?: string
  displayLabel: string
}

interface PayableOrderRow {
  order: CustomOrderRecord
  detail: CustomOrderDetailResponse | null
  detailFailed: boolean
}

const ORDER_PAGE_LIMIT = 100

function getCustomerLookupKey(lookup: Pick<CustomerLookup, 'customer_email' | 'customer_id'>): string {
  if (lookup.customer_id) return `id:${lookup.customer_id.trim()}`
  return `email:${(lookup.customer_email ?? '').trim().toLowerCase()}`
}

function getRowRemainingCents(row: PayableOrderRow): number {
  if (row.detail?.progress) {
    return Math.max(0, row.detail.progress.remaining_balance_cents)
  }
  const gross = row.order.product_total_cents + row.order.shipping_fee_cents
  const netPaid = Math.max(0, row.order.paid_total_cents - row.order.refunded_total_cents)
  return Math.max(0, gross - netPaid)
}

function defaultSuggestedAmountCents(row: PayableOrderRow): number | null {
  const progress = row.detail?.progress
  if (!progress) {
    return null
  }
  if (progress.remaining_balance_cents <= 0) return 0
  if (progress.next_stage_shortfall_cents > 0) {
    return Math.min(progress.next_stage_shortfall_cents, progress.remaining_balance_cents)
  }
  return progress.remaining_balance_cents
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

export function CsBillingTab({ context, refreshToken = 0, onInspectOrder }: CsBillingTabProps) {
  const { t, locale } = useAdminI18n()
  const [lookupInput, setLookupInput] = useState('')
  const [activeLookup, setActiveLookup] = useState<CustomerLookup | null>(null)

  const [loadingCustomer, setLoadingCustomer] = useState(false)
  const [customerError, setCustomerError] = useState<string | null>(null)
  const [payableRows, setPayableRows] = useState<PayableOrderRow[]>([])
  const [draftLoadedCount, setDraftLoadedCount] = useState(0)
  const [draftTotalCount, setDraftTotalCount] = useState(0)
  const [activeLoadedCount, setActiveLoadedCount] = useState(0)
  const [activeTotalCount, setActiveTotalCount] = useState(0)
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false)
  const [retryingOrderIds, setRetryingOrderIds] = useState<Record<string, boolean>>({})

  // Selection & editable amounts (stored as major-unit string per custom_order_id)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [amountInputs, setAmountInputs] = useState<Record<string, string>>({})

  // Payment cards list state
  const [cards, setCards] = useState<AdminPaymentCard[]>([])
  const [cardsCount, setCardsCount] = useState(0)
  const [cardStatusFilter, setCardStatusFilter] = useState<
    'all' | 'open' | 'paid' | 'cancelled' | 'expired'
  >('all')
  const [cardsOffset, setCardsOffset] = useState(0)
  const [loadingCards, setLoadingCards] = useState(false)
  const [cancellingCard, setCancellingCard] = useState<AdminPaymentCard | null>(null)
  const [cancelCardBusy, setCancelCardBusy] = useState(false)

  // Card issuance form state
  const [allowItemDeselect, setAllowItemDeselect] = useState(true)
  const [expiresDate, setExpiresDate] = useState('')
  const [requestOceanExemption, setRequestOceanExemption] = useState(false)
  const [issuingCard, setIssuingCard] = useState(false)
  const [issuedCard, setIssuedCard] = useState<AdminPaymentCard | null>(null)

  // Concurrency / race guards
  const workspaceReqSeqRef = useRef(0)
  const cardsReqSeqRef = useRef(0)
  const issueReqSeqRef = useRef(0)
  const draftReqSeqRef = useRef(0)
  const activeCustomerKeyRef = useRef<string | null>(null)
  const activeLookupRef = useRef<CustomerLookup | null>(null)
  const issuedCardRef = useRef<AdminPaymentCard | null>(null)
  const lastRefreshTokenRef = useRef(refreshToken)

  issuedCardRef.current = issuedCard
  activeLookupRef.current = activeLookup

  // Inline create draft panel state
  const defaultPolicyCode = useMemo(
    () => context.policies.find(p => p.is_default)?.code ?? context.policies[0]?.code ?? '',
    [context.policies]
  )
  const [draftOpen, setDraftOpen] = useState(false)
  const [draftEmail, setDraftEmail] = useState('')
  const [draftCustomerId, setDraftCustomerId] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftProductTotal, setDraftProductTotal] = useState('')
  const [draftProductTotalTouched, setDraftProductTotalTouched] = useState(false)
  const [draftProductTotalAutoFilled, setDraftProductTotalAutoFilled] = useState(false)
  const [draftIntendedDeposit, setDraftIntendedDeposit] = useState('')
  const [draftDepositTouched, setDraftDepositTouched] = useState(false)
  const [draftDepositAutoFilled, setDraftDepositAutoFilled] = useState(false)
  const [draftShippingFee, setDraftShippingFee] = useState('0.00')
  const [draftPolicyCode, setDraftPolicyCode] = useState(defaultPolicyCode)
  const [draftBundleGroup, setDraftBundleGroup] = useState('')
  const [draftSku, setDraftSku] = useState('')
  const [draftMetal, setDraftMetal] = useState('')
  const [draftMainStone, setDraftMainStone] = useState('')
  const [draftSize, setDraftSize] = useState('')
  const [draftEngraving, setDraftEngraving] = useState('')
  const [draftNote, setDraftNote] = useState('')
  const [creatingDraft, setCreatingDraft] = useState(false)

  // Reference product lookup & auto-fill state
  const [refProductSearch, setRefProductSearch] = useState('')
  const [refProducts, setRefProducts] = useState<AdminProductSummary[]>([])
  const [refProductSpecsMap, setRefProductSpecsMap] = useState<
    Record<string, CustomProductPricingSpec>
  >({})
  const [refCatalogAttempted, setRefCatalogAttempted] = useState(false)
  const [refProductsLoading, setRefProductsLoading] = useState(false)
  const [refProductsForbidden, setRefProductsForbidden] = useState(false)
  const [refCatalogErrorKind, setRefCatalogErrorKind] =
    useState<ReferenceCatalogErrorKind | null>(null)
  const [selectedRefProductId, setSelectedRefProductId] = useState('')
  const [refSpecLoading, setRefSpecLoading] = useState(false)
  const [refSpecErrorKind, setRefSpecErrorKind] = useState<ReferenceSpecErrorKind | null>(null)
  const [refSpecResponse, setRefSpecResponse] = useState<ProductPricingSpecResponse | null>(null)

  const refProductsReqSeqRef = useRef(0)
  const refSpecReqSeqRef = useRef(0)
  const draftProductTotalRef = useRef(draftProductTotal)
  const draftProductTotalTouchedRef = useRef(draftProductTotalTouched)
  const draftIntendedDepositRef = useRef(draftIntendedDeposit)
  const draftDepositTouchedRef = useRef(draftDepositTouched)

  draftProductTotalRef.current = draftProductTotal
  draftProductTotalTouchedRef.current = draftProductTotalTouched
  draftIntendedDepositRef.current = draftIntendedDeposit
  draftDepositTouchedRef.current = draftDepositTouched

  const refPricingSuggestion = useMemo(
    () =>
      refSpecResponse
        ? resolveDraftReferencePricingSuggestion(
            refSpecResponse.resolved_pricing,
            refSpecResponse.display,
            'usd'
          )
        : null,
    [refSpecResponse]
  )

  const fetchReferenceProducts = useCallback(async (query = '') => {
    const seq = ++refProductsReqSeqRef.current
    setRefCatalogAttempted(true)
    setRefProductsLoading(true)
    setRefCatalogErrorKind(null)
    try {
      const res = await customOrdersApi.listReferenceProducts({ q: query, limit: 20 })
      if (seq !== refProductsReqSeqRef.current) return
      const products = Array.isArray(res.products) ? res.products : []
      setRefProducts(products)
      setRefProductsForbidden(false)
      setRefCatalogErrorKind(null)
      if (products.length > 0) {
        try {
          const batch = await customOrdersApi.listProductPricingSpecs(products.map(p => p.id))
          if (seq !== refProductsReqSeqRef.current) return
          setRefProductSpecsMap(prev => ({ ...prev, ...(batch.specs || {}) }))
        } catch {
          // Batch spec preview labels are optional; individual selection still loads authoritative spec.
        }
      }
    } catch (err) {
      if (seq !== refProductsReqSeqRef.current) return
      if (err instanceof CustomOrderApiError && err.status === 403) {
        setRefProductsForbidden(true)
        setRefCatalogErrorKind(null)
        setRefProducts([])
      } else {
        setRefCatalogErrorKind(classifyReferenceCatalogError(err))
      }
    } finally {
      if (seq === refProductsReqSeqRef.current) {
        setRefProductsLoading(false)
      }
    }
  }, [])

  const handleSelectReferenceProduct = useCallback(async (rawProductId: string) => {
    const nextId = rawProductId === '__none__' ? '' : rawProductId.trim()
    const seq = ++refSpecReqSeqRef.current
    setSelectedRefProductId(nextId)
    setRefSpecErrorKind(null)
    setRefSpecResponse(null)

    // Immediately clear any previously auto-filled values before loading the next product
    // (manual staff edits are always preserved).
    const cleared = applyDraftReferencePricingSuggestion(
      {
        depositValue: draftIntendedDepositRef.current,
        depositTouched: draftDepositTouchedRef.current,
        productTotalValue: draftProductTotalRef.current,
        productTotalTouched: draftProductTotalTouchedRef.current,
      },
      resolveDraftReferencePricingSuggestion(null)
    )
    draftIntendedDepositRef.current = cleared.nextDepositValue
    draftProductTotalRef.current = cleared.nextProductTotalValue
    setDraftIntendedDeposit(cleared.nextDepositValue)
    setDraftDepositAutoFilled(cleared.depositAutoFilled)
    setDraftProductTotal(cleared.nextProductTotalValue)
    setDraftProductTotalAutoFilled(cleared.productTotalAutoFilled)

    if (!nextId) {
      setRefSpecLoading(false)
      setRefProductSearch('')
      return
    }

    setRefSpecLoading(true)
    try {
      const res = await customOrdersApi.getProductPricingSpec(nextId)
      if (seq !== refSpecReqSeqRef.current) return
      setRefSpecResponse(res)
      if (res.spec) {
        setRefProductSpecsMap(prev => ({ ...prev, [res.product_id]: res.spec! }))
      }
      const suggestion = resolveDraftReferencePricingSuggestion(
        res.resolved_pricing,
        res.display,
        'usd'
      )
      const applied = applyDraftReferencePricingSuggestion(
        {
          depositValue: draftIntendedDepositRef.current,
          depositTouched: draftDepositTouchedRef.current,
          productTotalValue: draftProductTotalRef.current,
          productTotalTouched: draftProductTotalTouchedRef.current,
        },
        suggestion
      )
      draftIntendedDepositRef.current = applied.nextDepositValue
      draftProductTotalRef.current = applied.nextProductTotalValue
      setDraftIntendedDeposit(applied.nextDepositValue)
      setDraftDepositAutoFilled(applied.depositAutoFilled)
      setDraftProductTotal(applied.nextProductTotalValue)
      setDraftProductTotalAutoFilled(applied.productTotalAutoFilled)
    } catch (err) {
      if (seq !== refSpecReqSeqRef.current) return
      setRefSpecErrorKind(classifyReferenceSpecError(err))
    } finally {
      if (seq === refSpecReqSeqRef.current) {
        setRefSpecLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (draftOpen && !refCatalogAttempted) {
      void fetchReferenceProducts('')
    }
  }, [draftOpen, refCatalogAttempted, fetchReferenceProducts])

  const resetDraftForm = useCallback(
    (closePanel = false) => {
      if (closePanel) {
        setDraftOpen(false)
      }
      refSpecReqSeqRef.current += 1
      setDraftEmail('')
      setDraftCustomerId('')
      setDraftTitle('')
      setDraftProductTotal('')
      setDraftProductTotalTouched(false)
      setDraftProductTotalAutoFilled(false)
      setDraftIntendedDeposit('')
      setDraftDepositTouched(false)
      setDraftDepositAutoFilled(false)
      setDraftShippingFee('0.00')
      setDraftPolicyCode(defaultPolicyCode)
      setDraftBundleGroup('')
      setDraftSku('')
      setDraftMetal('')
      setDraftMainStone('')
      setDraftSize('')
      setDraftEngraving('')
      setDraftNote('')
      setRefProductSearch('')
      setSelectedRefProductId('')
      setRefSpecLoading(false)
      setRefSpecErrorKind(null)
      setRefSpecResponse(null)
    },
    [defaultPolicyCode]
  )

  const cardsLimit = 10

  const syncIssuedCardWithList = useCallback(
    (freshCards: AdminPaymentCard[]) => {
      setIssuedCard(prev => {
        if (!prev) return null
        const match = freshCards.find(c => c.id === prev.id)
        if (match) {
          return getCardShareTarget(match, Date.now(), context.storefront_origin) ? match : null
        }
        return getCardShareTarget(prev, Date.now(), context.storefront_origin) ? prev : null
      })
    },
    [context.storefront_origin]
  )

  const fetchCustomerCards = useCallback(
    async (
      lookup: CustomerLookup,
      statusFilter: 'all' | 'open' | 'paid' | 'cancelled' | 'expired',
      offset: number
    ) => {
      const targetKey = getCustomerLookupKey(lookup)
      const seq = ++cardsReqSeqRef.current
      setLoadingCards(true)
      try {
        const res = await customOrdersApi.listPaymentCards({
          customer_email: lookup.customer_email,
          customer_id: lookup.customer_id,
          status: statusFilter === 'all' ? undefined : statusFilter,
          limit: cardsLimit,
          offset,
        })
        if (seq !== cardsReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
        setCards(res.payment_cards)
        setCardsCount(res.count)
        syncIssuedCardWithList(res.payment_cards)

        const currentIssued = issuedCardRef.current
        if (currentIssued && !res.payment_cards.some(c => c.id === currentIssued.id)) {
          try {
            const verification = await findOpenPaymentCardAcrossPages(
              ({ limit, offset: pageOffset }) =>
                customOrdersApi.listPaymentCards({
                  customer_email: lookup.customer_email,
                  customer_id: lookup.customer_id,
                  status: 'open',
                  limit,
                  offset: pageOffset,
                }),
              currentIssued.id,
              {
                shouldAbort: () =>
                  seq !== cardsReqSeqRef.current || activeCustomerKeyRef.current !== targetKey,
              }
            )
            if (
              !verification ||
              seq !== cardsReqSeqRef.current ||
              activeCustomerKeyRef.current !== targetKey
            ) {
              return
            }
            if (verification.status === 'found') {
              const latestCard = verification.card
              setIssuedCard(prev =>
                prev && prev.id === currentIssued.id
                  ? getCardShareTarget(latestCard, Date.now(), context.storefront_origin)
                    ? latestCard
                    : null
                  : prev
              )
            } else if (verification.status === 'not_found') {
              setIssuedCard(prev => (prev && prev.id === currentIssued.id ? null : prev))
            }
          } catch {
            // Keep existing check based on expiry if open-card refresh fails
          }
        }
      } catch (err) {
        if (seq !== cardsReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
        const msg =
          err instanceof Error ? err.message : translateAdmin('d4u.customOrders.csBilling.toasts.loadCardsFailed')
        toast.error(msg)
      } finally {
        if (seq === cardsReqSeqRef.current && activeCustomerKeyRef.current === targetKey) {
          setLoadingCards(false)
        }
      }
    },
    [context.storefront_origin, syncIssuedCardWithList]
  )

  const loadCustomerWorkspace = useCallback(
    async (
      lookup: CustomerLookup,
      options: {
        autoSelectOrderId?: string
        autoAmountCents?: number
        statusFilter?: 'all' | 'open' | 'paid' | 'cancelled' | 'expired'
        clearExisting?: boolean
        silent?: boolean
      } = {}
    ) => {
      const targetKey = getCustomerLookupKey(lookup)
      const isSwitchingCustomer =
        Boolean(options.clearExisting) || activeCustomerKeyRef.current !== targetKey

      activeCustomerKeyRef.current = targetKey
      const seq = ++workspaceReqSeqRef.current
      const cardsSeq = ++cardsReqSeqRef.current
      setLoadingMoreOrders(false)
      setLoadingCards(false)

      if (isSwitchingCustomer) {
        issueReqSeqRef.current += 1
        draftReqSeqRef.current += 1
        setIssuingCard(false)
        setCreatingDraft(false)
        setPayableRows([])
        setCards([])
        setCardsCount(0)
        setSelectedIds({})
        setAmountInputs({})
        setIssuedCard(null)
        setCancellingCard(null)
        resetDraftForm(true)
        setRequestOceanExemption(false)
        setDraftLoadedCount(0)
        setDraftTotalCount(0)
        setActiveLoadedCount(0)
        setActiveTotalCount(0)
        setRetryingOrderIds({})
      }

      if (!options.silent) {
        setLoadingCustomer(true)
      }
      setCustomerError(null)
      setActiveLookup(lookup)
      const nextCardStatus = options.statusFilter ?? cardStatusFilter
      setCardsOffset(0)
      try {
        const [draftRes, activeRes, cardsRes] = await Promise.all([
          customOrdersApi.listOrders({
            customer_email: lookup.customer_email,
            customer_id: lookup.customer_id,
            status: 'draft',
            limit: ORDER_PAGE_LIMIT,
            offset: 0,
          }),
          customOrdersApi.listOrders({
            customer_email: lookup.customer_email,
            customer_id: lookup.customer_id,
            status: 'active',
            limit: ORDER_PAGE_LIMIT,
            offset: 0,
          }),
          customOrdersApi.listPaymentCards({
            customer_email: lookup.customer_email,
            customer_id: lookup.customer_id,
            status: nextCardStatus === 'all' ? undefined : nextCardStatus,
            limit: cardsLimit,
            offset: 0,
          }),
        ])

        if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return

        const mergedMap = new Map<string, CustomOrderRecord>()
        for (const order of [...draftRes.orders, ...activeRes.orders]) {
          mergedMap.set(order.id, order)
        }
        const openOrders = Array.from(mergedMap.values()).sort(
          (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
        )

        const detailResults: PayableOrderRow[] = await Promise.all(
          openOrders.map(async order => {
            try {
              const detail = await customOrdersApi.getOrderDetail(order.id)
              return { order, detail, detailFailed: false }
            } catch {
              return { order, detail: null, detailFailed: true }
            }
          })
        )

        if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return

        setPayableRows(detailResults)
        setDraftLoadedCount(draftRes.orders.length)
        setDraftTotalCount(draftRes.count)
        setActiveLoadedCount(activeRes.orders.length)
        setActiveTotalCount(activeRes.count)

        if (cardsSeq === cardsReqSeqRef.current) {
          setCards(cardsRes.payment_cards)
          setCardsCount(cardsRes.count)
          syncIssuedCardWithList(cardsRes.payment_cards)
        }

        const currentIssued = issuedCardRef.current
        if (
          !isSwitchingCustomer &&
          cardsSeq === cardsReqSeqRef.current &&
          currentIssued &&
          !cardsRes.payment_cards.some(c => c.id === currentIssued.id)
        ) {
          void findOpenPaymentCardAcrossPages(
            ({ limit, offset: pageOffset }) =>
              customOrdersApi.listPaymentCards({
                customer_email: lookup.customer_email,
                customer_id: lookup.customer_id,
                status: 'open',
                limit,
                offset: pageOffset,
              }),
            currentIssued.id,
            {
              shouldAbort: () =>
                cardsSeq !== cardsReqSeqRef.current || activeCustomerKeyRef.current !== targetKey,
            }
          )
            .then(verification => {
              if (
                !verification ||
                cardsSeq !== cardsReqSeqRef.current ||
                activeCustomerKeyRef.current !== targetKey
              ) {
                return
              }
              if (verification.status === 'found') {
                const latestCard = verification.card
                setIssuedCard(prev =>
                  prev && prev.id === currentIssued.id
                    ? getCardShareTarget(latestCard, Date.now(), context.storefront_origin)
                      ? latestCard
                      : null
                    : prev
                )
              } else if (verification.status === 'not_found') {
                setIssuedCard(prev => (prev && prev.id === currentIssued.id ? null : prev))
              }
            })
            .catch(() => {
              // Ignore open-card banner refresh failure
            })
        }

        setAmountInputs(prev => {
          const next: Record<string, string> = {}
          for (const row of detailResults) {
            const suggested = defaultSuggestedAmountCents(row)
            if (row.order.id === options.autoSelectOrderId) {
              const remaining = getRowRemainingCents(row)
              const preferred =
                typeof options.autoAmountCents === 'number' &&
                options.autoAmountCents > 0 &&
                options.autoAmountCents <= remaining
                  ? options.autoAmountCents
                  : suggested
              next[row.order.id] = preferred !== null ? formatCentsToMajor(preferred) : ''
            } else if (!isSwitchingCustomer && prev[row.order.id] !== undefined) {
              next[row.order.id] = prev[row.order.id]
            } else {
              next[row.order.id] = suggested !== null ? formatCentsToMajor(suggested) : ''
            }
          }
          return next
        })

        setSelectedIds(prev => {
          const next: Record<string, boolean> = {}
          for (const row of detailResults) {
            const remaining = getRowRemainingCents(row)
            if (remaining <= 0) {
              next[row.order.id] = false
            } else if (row.order.id === options.autoSelectOrderId) {
              next[row.order.id] = true
            } else if (!isSwitchingCustomer) {
              next[row.order.id] = Boolean(prev[row.order.id])
            } else {
              next[row.order.id] = false
            }
          }
          return next
        })
      } catch (err) {
        if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
        const msg =
          err instanceof Error ? err.message : translateAdmin('d4u.customOrders.csBilling.toasts.lookupFailed')
        setCustomerError(msg)
        toast.error(msg)
      } finally {
        if (seq === workspaceReqSeqRef.current && activeCustomerKeyRef.current === targetKey) {
          setLoadingCustomer(false)
        }
      }
    },
    [cardStatusFilter, context.storefront_origin, resetDraftForm, syncIssuedCardWithList]
  )

  useEffect(() => {
    if (refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken
      if (activeLookupRef.current) {
        void loadCustomerWorkspace(activeLookupRef.current, { silent: true })
      }
    }
  }, [refreshToken, loadCustomerWorkspace])

  const handleLoadMoreOrders = async () => {
    if (!activeLookup || loadingMoreOrders || loadingCustomer) return
    const needMoreDrafts = draftLoadedCount < draftTotalCount
    const needMoreActive = activeLoadedCount < activeTotalCount
    if (!needMoreDrafts && !needMoreActive) return

    const targetKey = getCustomerLookupKey(activeLookup)
    const seq = workspaceReqSeqRef.current
    setLoadingMoreOrders(true)
    try {
      const [draftRes, activeRes] = await Promise.all([
        needMoreDrafts
          ? customOrdersApi.listOrders({
              customer_email: activeLookup.customer_email,
              customer_id: activeLookup.customer_id,
              status: 'draft',
              limit: ORDER_PAGE_LIMIT,
              offset: draftLoadedCount,
            })
          : Promise.resolve(null),
        needMoreActive
          ? customOrdersApi.listOrders({
              customer_email: activeLookup.customer_email,
              customer_id: activeLookup.customer_id,
              status: 'active',
              limit: ORDER_PAGE_LIMIT,
              offset: activeLoadedCount,
            })
          : Promise.resolve(null),
      ])

      if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return

      const incomingOrders = [...(draftRes?.orders ?? []), ...(activeRes?.orders ?? [])]
      const existingIds = new Set(payableRows.map(r => r.order.id))
      const uniqueIncoming = incomingOrders.filter(o => !existingIds.has(o.id))

      const newDetailRows: PayableOrderRow[] = await Promise.all(
        uniqueIncoming.map(async order => {
          try {
            const detail = await customOrdersApi.getOrderDetail(order.id)
            return { order, detail, detailFailed: false }
          } catch {
            return { order, detail: null, detailFailed: true }
          }
        })
      )

      if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return

      if (draftRes) {
        setDraftLoadedCount(prev => prev + draftRes.orders.length)
        setDraftTotalCount(draftRes.count)
      }
      if (activeRes) {
        setActiveLoadedCount(prev => prev + activeRes.orders.length)
        setActiveTotalCount(activeRes.count)
      }

      if (newDetailRows.length > 0) {
        setPayableRows(prev => {
          const map = new Map(prev.map(r => [r.order.id, r]))
          for (const row of newDetailRows) {
            map.set(row.order.id, row)
          }
          return Array.from(map.values()).sort(
            (a, b) => Date.parse(b.order.created_at) - Date.parse(a.order.created_at)
          )
        })
        setAmountInputs(prev => {
          const next = { ...prev }
          for (const row of newDetailRows) {
            if (next[row.order.id] === undefined) {
              const suggested = defaultSuggestedAmountCents(row)
              next[row.order.id] = suggested !== null ? formatCentsToMajor(suggested) : ''
            }
          }
          return next
        })
      }
    } catch (err) {
      if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      toast.error(
        err instanceof Error ? err.message : t('d4u.customOrders.csBilling.toasts.loadMoreFailed')
      )
    } finally {
      if (seq === workspaceReqSeqRef.current && activeCustomerKeyRef.current === targetKey) {
        setLoadingMoreOrders(false)
      }
    }
  }

  const handleRetryRowDetail = async (orderId: string) => {
    const targetKey = activeCustomerKeyRef.current
    const seq = workspaceReqSeqRef.current
    setRetryingOrderIds(prev => ({ ...prev, [orderId]: true }))
    try {
      const detail = await customOrdersApi.getOrderDetail(orderId)
      if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      const nextRow: PayableOrderRow = { order: detail.order, detail, detailFailed: false }
      setPayableRows(prev => prev.map(row => (row.order.id === orderId ? nextRow : row)))
      const suggested = defaultSuggestedAmountCents(nextRow)
      if (suggested !== null) {
        setAmountInputs(prev => ({
          ...prev,
          [orderId]: prev[orderId]?.trim() ? prev[orderId] : formatCentsToMajor(suggested),
        }))
      }
    } catch (err) {
      if (seq !== workspaceReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      toast.error(
        err instanceof Error ? err.message : t('d4u.customOrders.csBilling.toasts.retryDetailFailed')
      )
    } finally {
      if (seq === workspaceReqSeqRef.current && activeCustomerKeyRef.current === targetKey) {
        setRetryingOrderIds(prev => ({ ...prev, [orderId]: false }))
      }
    }
  }

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const query = buildCustomerLookupQuery(lookupInput)
    if (!query) {
      toast.error(t('d4u.customOrders.csBilling.toasts.enterLookup'))
      return
    }
    void loadCustomerWorkspace(query, { clearExisting: true })
  }

  const openDraftForm = () => {
    if (!draftOpen) {
      if (activeLookup?.customer_email) {
        setDraftEmail(activeLookup.customer_email)
      } else if (lookupInput.includes('@')) {
        setDraftEmail(lookupInput.trim().toLowerCase())
      } else {
        setDraftEmail('')
      }
      if (activeLookup?.customer_id) {
        setDraftCustomerId(activeLookup.customer_id)
      } else {
        setDraftCustomerId('')
      }
      if (!draftPolicyCode && defaultPolicyCode) {
        setDraftPolicyCode(defaultPolicyCode)
      }
    }
    setDraftOpen(prev => !prev)
  }

  const handleCreateDraft = async (e: FormEvent) => {
    e.preventDefault()
    if (selectedRefProductId) {
      if (refSpecLoading) {
        toast.error(t('d4u.customOrders.csBilling.toasts.refProductStillLoading'))
        return
      }
      if (refSpecErrorKind || refSpecResponse?.product_id !== selectedRefProductId) {
        toast.error(t('d4u.customOrders.csBilling.toasts.refProductUnconfirmed'))
        return
      }
    }
    const email = draftEmail.trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error(t('d4u.customOrders.csBilling.toasts.invalidEmail'))
      return
    }
    const title = draftTitle.trim()
    if (!title) {
      toast.error(t('d4u.customOrders.csBilling.toasts.missingTitle'))
      return
    }
    const productCents = parseMajorToCents(draftProductTotal)
    if (productCents === null) {
      toast.error(t('d4u.customOrders.csBilling.toasts.invalidProductPrice'))
      return
    }
    const shippingCents =
      draftShippingFee.trim() === ''
        ? 0
        : parseMajorToCents(draftShippingFee, { allowZero: true })
    if (shippingCents === null) {
      toast.error(t('d4u.customOrders.csBilling.toasts.invalidShipping'))
      return
    }
    if (productCents + shippingCents > MAX_CUSTOM_ORDER_AMOUNT_CENTS) {
      toast.error(
        t('d4u.customOrders.csBilling.toasts.exceedsOrderCap', {
          max: formatMoney(MAX_CUSTOM_ORDER_AMOUNT_CENTS, 'usd'),
        })
      )
      return
    }

    const depositCents =
      draftIntendedDeposit.trim() === '' ? null : parseMajorToCents(draftIntendedDeposit)
    if (draftIntendedDeposit.trim() !== '' && depositCents === null) {
      toast.error(t('d4u.customOrders.csBilling.toasts.invalidIntendedDeposit'))
      return
    }
    if (depositCents !== null && depositCents > productCents + shippingCents) {
      toast.error(
        t('d4u.customOrders.csBilling.toasts.depositExceedsGrandTotal', {
          max: formatMoney(productCents + shippingCents, 'usd'),
        })
      )
      return
    }

    const specs: CustomOrderSpecs = {}
    if (selectedRefProductId) specs.reference_product_id = selectedRefProductId
    if (draftMetal.trim()) specs.metal_type = draftMetal.trim()
    if (draftMainStone.trim()) specs.main_stone = draftMainStone.trim()
    if (draftSize.trim()) specs.ring_size_or_dimension = draftSize.trim()
    if (draftEngraving.trim()) specs.engraving_text = draftEngraving.trim()

    const submitWorkspaceSeq = workspaceReqSeqRef.current
    const draftSeq = ++draftReqSeqRef.current
    setCreatingDraft(true)
    try {
      const created = await customOrdersApi.createDraft({
        customer_email: email,
        ...(draftCustomerId.trim() ? { customer_id: draftCustomerId.trim() } : {}),
        title,
        estimated_product_total_cents: productCents,
        shipping_fee_cents: shippingCents,
        ...(depositCents !== null ? { intended_deposit_cents: depositCents } : {}),
        ...(draftPolicyCode ? { threshold_policy_code: draftPolicyCode } : {}),
        ...(draftBundleGroup.trim() ? { bundle_group_no: draftBundleGroup.trim() } : {}),
        ...(draftSku.trim() ? { sku: draftSku.trim() } : {}),
        ...(Object.keys(specs).length > 0 ? { specs } : {}),
        ...(draftNote.trim() ? { note: draftNote.trim() } : {}),
      })
      if (workspaceReqSeqRef.current !== submitWorkspaceSeq) {
        toast.info(
          t('d4u.customOrders.csBilling.toasts.draftCreatedOtherCustomer', {
            email: created.customer_email,
            orderNo: created.order_no,
          })
        )
        return
      }
      toast.success(
        t('d4u.customOrders.csBilling.toasts.draftCreated', { orderNo: created.order_no })
      )
      const preferredChargeCents = depositCents ?? created.intended_deposit_cents ?? undefined
      resetDraftForm(true)
      setLookupInput(created.customer_email)
      await loadCustomerWorkspace(
        { customer_email: created.customer_email, displayLabel: created.customer_email },
        { autoSelectOrderId: created.id, autoAmountCents: preferredChargeCents }
      )
    } catch (err) {
      if (workspaceReqSeqRef.current !== submitWorkspaceSeq) {
        toast.error(
          t('d4u.customOrders.csBilling.toasts.draftFailedOtherCustomer', {
            error:
              err instanceof Error
                ? err.message
                : t('d4u.customOrders.csBilling.toasts.draftFailed'),
          })
        )
        return
      }
      toast.error(
        err instanceof Error ? err.message : t('d4u.customOrders.csBilling.toasts.draftFailed')
      )
    } finally {
      if (draftSeq === draftReqSeqRef.current) {
        setCreatingDraft(false)
      }
    }
  }

  // Computed summary of selected items
  const selectedBreakdown = useMemo(() => {
    const items: Array<{
      row: PayableOrderRow
      amountCents: number | null
      remainingCents: number
      exceedsRemaining: boolean
    }> = []
    let totalCents = 0
    let hasInvalid = false

    for (const row of payableRows) {
      if (!selectedIds[row.order.id]) continue
      const remainingCents = getRowRemainingCents(row)
      const parsed = parseMajorToCents(amountInputs[row.order.id] ?? '')
      const exceedsRemaining = parsed !== null && parsed > remainingCents
      if (parsed === null || exceedsRemaining) {
        hasInvalid = true
      } else {
        totalCents += parsed
      }
      items.push({ row, amountCents: parsed, remainingCents, exceedsRemaining })
    }
    return { items, totalCents, hasInvalid }
  }, [payableRows, selectedIds, amountInputs])

  const cardCurrency = selectedBreakdown.items[0]?.row.order.currency_code ?? 'usd'
  const oceanCurrencyMismatch =
    context.ocean_policy.enabled &&
    selectedBreakdown.totalCents > 0 &&
    cardCurrency.toLowerCase() !== context.ocean_policy.currency_code.toLowerCase()
  const oceanOverLimit =
    context.ocean_policy.enabled &&
    selectedBreakdown.totalCents > 0 &&
    (oceanCurrencyMismatch || selectedBreakdown.totalCents >= context.ocean_policy.limit_cents)

  const handleIssueCard = async () => {
    if (loadingCustomer || !activeLookup) return
    if (selectedBreakdown.items.length === 0) {
      toast.error(t('d4u.customOrders.csBilling.toasts.selectAtLeastOne'))
      return
    }
    if (selectedBreakdown.hasInvalid) {
      toast.error(t('d4u.customOrders.csBilling.toasts.invalidSelectedAmounts'))
      return
    }

    const firstOrder = selectedBreakdown.items[0].row.order
    if (
      activeLookup.customer_email &&
      firstOrder.customer_email.toLowerCase() !== activeLookup.customer_email.toLowerCase()
    ) {
      toast.error(t('d4u.customOrders.csBilling.toasts.customerMismatch'))
      return
    }
    if (activeLookup.customer_id && firstOrder.customer_id !== activeLookup.customer_id) {
      toast.error(t('d4u.customOrders.csBilling.toasts.customerMismatch'))
      return
    }

    const targetKey = getCustomerLookupKey(activeLookup)
    const seq = ++issueReqSeqRef.current
    const lookupSnapshot = activeLookup

    const itemsPayload = selectedBreakdown.items.map(({ row, amountCents, remainingCents }) => {
      const itemKind: PaymentCardItemKind =
        row.order.status === 'draft'
          ? 'new_draft_deposit'
          : amountCents === remainingCents
            ? 'active_order_balance'
            : 'active_order_installment'
      return {
        custom_order_id: row.order.id,
        suggested_amount_cents: amountCents!,
        item_kind: itemKind,
        allow_customer_deselect: allowItemDeselect,
        label: `${row.order.order_no} · ${row.order.title}`,
      }
    })

    setIssuingCard(true)
    try {
      const created = await customOrdersApi.createPaymentCard({
        customer_email: firstOrder.customer_email,
        customer_id: firstOrder.customer_id,
        ...(expiresDate ? { expires_at: `${expiresDate}T23:59:59.000Z` } : {}),
        ...(oceanOverLimit && context.actor.can_exempt_ocean && requestOceanExemption
          ? { request_ocean_limit_exemption: true }
          : {}),
        items: itemsPayload,
      })
      if (seq !== issueReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      setIssuedCard(created)
      setRequestOceanExemption(false)
      toast.success(
        t('d4u.customOrders.csBilling.toasts.cardIssued', { cardNo: created.card_no })
      )
      setCardsOffset(0)
      void fetchCustomerCards(lookupSnapshot, cardStatusFilter, 0)
    } catch (err) {
      if (seq !== issueReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      toast.error(
        err instanceof Error
          ? err.message
          : t('d4u.customOrders.csBilling.toasts.cardIssueFailed')
      )
    } finally {
      if (seq === issueReqSeqRef.current) {
        setIssuingCard(false)
      }
    }
  }

  const handleCopyCardLink = async (card: AdminPaymentCard) => {
    if (loadingCustomer) return
    const target = getCardShareTarget(card, Date.now(), context.storefront_origin)
    if (!target) {
      if (issuedCard?.id === card.id) {
        setIssuedCard(null)
      }
      toast.error(t('d4u.customOrders.csBilling.toasts.cardClosedNoLink'))
      return
    }
    const ok = await copyTextToClipboard(target.url)
    if (ok) {
      toast.success(
        target.isFullUrl
          ? t('d4u.customOrders.csBilling.toasts.linkCopied')
          : t('d4u.customOrders.csBilling.toasts.pathCopied')
      )
    } else {
      toast.error(t('d4u.customOrders.csBilling.toasts.copyBlocked'))
    }
  }

  const handleConfirmCancelCard = async () => {
    if (!cancellingCard || loadingCustomer) return
    const targetCard = cancellingCard
    const targetKey = activeCustomerKeyRef.current
    const lookupSnapshot = activeLookup
    setCancelCardBusy(true)
    try {
      await customOrdersApi.cancelPaymentCard(targetCard.id)
      toast.success(
        t('d4u.customOrders.csBilling.toasts.cardVoided', { cardNo: targetCard.card_no })
      )
      if (activeCustomerKeyRef.current === targetKey) {
        if (issuedCard?.id === targetCard.id) {
          setIssuedCard(null)
        }
        setCancellingCard(null)
        if (lookupSnapshot) {
          await fetchCustomerCards(lookupSnapshot, cardStatusFilter, cardsOffset)
        }
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('d4u.customOrders.csBilling.toasts.cardVoidFailed')
      )
    } finally {
      setCancelCardBusy(false)
    }
  }

  const selectableRows = useMemo(
    () => payableRows.filter(row => getRowRemainingCents(row) > 0),
    [payableRows]
  )

  const allSelectableChecked =
    selectableRows.length > 0 && selectableRows.every(row => selectedIds[row.order.id])

  const toggleSelectAll = (checked: boolean) => {
    const next: Record<string, boolean> = {}
    for (const row of payableRows) {
      const remaining = getRowRemainingCents(row)
      next[row.order.id] = remaining > 0 ? checked : false
    }
    setSelectedIds(next)
  }

  const hasMoreOrders = draftLoadedCount < draftTotalCount || activeLoadedCount < activeTotalCount
  const totalOpenCount = draftTotalCount + activeTotalCount
  const issuedShareTarget = issuedCard
    ? getCardShareTarget(issuedCard, Date.now(), context.storefront_origin)
    : null

  return (
    <div className="flex flex-col gap-5">
      {/* Customer Lookup & Quick Draft Creation Bar */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <form onSubmit={handleSearchSubmit} className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 max-w-xl">
              <Label htmlFor="cs-customer-lookup" size="small" weight="plus" className="mb-1.5 block text-ui-fg-base">
                {t('d4u.customOrders.csBilling.lookupLabel')}
              </Label>
              <div className="relative">
                <Input
                  id="cs-customer-lookup"
                  type="text"
                  placeholder={t('d4u.customOrders.csBilling.lookupPlaceholder')}
                  value={lookupInput}
                  onChange={e => setLookupInput(e.target.value)}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" variant="primary" isLoading={loadingCustomer}>
                <MagnifyingGlass />
                {t('d4u.customOrders.csBilling.searchCustomer')}
              </Button>
              {activeLookup && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loadingCustomer}
                  onClick={() => void loadCustomerWorkspace(activeLookup)}
                >
                  <ArrowPath />
                  {t('d4u.common.refresh')}
                </Button>
              )}
            </div>
          </form>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant={draftOpen ? 'secondary' : 'primary'}
              onClick={openDraftForm}
            >
              {draftOpen ? <XMark /> : <Plus />}
              {draftOpen
                ? t('d4u.customOrders.csBilling.collapseDraft')
                : t('d4u.customOrders.csBilling.newDraft')}
            </Button>
          </div>
        </div>

        {/* Inline Expandable Create Custom Draft Panel */}
        {draftOpen && (
          <form
            onSubmit={handleCreateDraft}
            className="mt-5 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-5"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <Heading level="h3" className="text-base font-semibold text-ui-fg-base">
                  {t('d4u.customOrders.csBilling.draftHeading')}
                </Heading>
                <Text size="small" className="text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.draftSubtitle')}
                </Text>
              </div>
              <Badge color="green" size="2xsmall">
                <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                {t('d4u.customOrders.csBilling.skuAnchorBadge', {
                  sku: draftSku.trim() || context.default_sku,
                })}
              </Badge>
            </div>

            {/* Reference Product Selector (Auto-fills starting deposit & single estimate) */}
            <div
              className="mb-4 rounded-md border border-ui-border-base bg-ui-bg-base p-3.5"
              data-testid="draft-reference-product-section"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Label
                    htmlFor={refProductsForbidden ? 'draft-ref-search' : 'draft-reference-product'}
                    size="small"
                    weight="plus"
                    className="text-ui-fg-base"
                  >
                    {t('d4u.customOrders.csBilling.referenceProductLabel')}
                  </Label>
                  {selectedRefProductId && (
                    <Badge
                      color={
                        refSpecLoading
                          ? 'blue'
                          : refSpecErrorKind || refSpecResponse?.product_id !== selectedRefProductId
                            ? 'red'
                            : 'green'
                      }
                      size="2xsmall"
                      data-testid="draft-bound-ref-product"
                    >
                      {refSpecLoading
                        ? t('d4u.customOrders.csBilling.referenceProductLoadingBadge', {
                            id: selectedRefProductId,
                          })
                        : refSpecErrorKind || refSpecResponse?.product_id !== selectedRefProductId
                          ? t('d4u.customOrders.csBilling.referenceProductErrorBadge', {
                              id: selectedRefProductId,
                            })
                          : t('d4u.customOrders.csBilling.referenceProductBoundBadge', {
                              id: selectedRefProductId,
                            })}
                    </Badge>
                  )}
                </div>
                {selectedRefProductId && (
                  <Button
                    type="button"
                    size="small"
                    variant="transparent"
                    data-testid="draft-ref-clear-btn"
                    onClick={() => void handleSelectReferenceProduct('')}
                  >
                    {t('d4u.customOrders.csBilling.referenceProductClear')}
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      id="draft-ref-search"
                      data-testid="draft-ref-search-input"
                      size="small"
                      type="text"
                      placeholder={t('d4u.customOrders.csBilling.referenceProductSearchPlaceholder')}
                      value={refProductSearch}
                      onChange={e => setRefProductSearch(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          const trimmed = refProductSearch.trim()
                          if (refProductsForbidden || /^prod_/i.test(trimmed)) {
                            if (trimmed) void handleSelectReferenceProduct(trimmed)
                          } else {
                            void fetchReferenceProducts(trimmed)
                          }
                        }
                      }}
                    />
                  </div>
                  {!refProductsForbidden && (
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      isLoading={refProductsLoading}
                      data-testid="draft-ref-search-btn"
                      onClick={() => void fetchReferenceProducts(refProductSearch.trim())}
                    >
                      {t('d4u.customOrders.csBilling.referenceProductSearchBtn')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    disabled={!refProductSearch.trim() || refSpecLoading}
                    data-testid="draft-ref-lookup-id-btn"
                    onClick={() => void handleSelectReferenceProduct(refProductSearch.trim())}
                  >
                    {t('d4u.customOrders.csBilling.referenceProductLookupBtn')}
                  </Button>
                </div>

                {!refProductsForbidden && (
                  <div>
                    <Select
                      value={selectedRefProductId || '__none__'}
                      onValueChange={val => void handleSelectReferenceProduct(val)}
                    >
                      <Select.Trigger
                        id="draft-reference-product"
                        data-testid="draft-reference-product-select"
                      >
                        <Select.Value
                          placeholder={t('d4u.customOrders.csBilling.referenceProductPlaceholder')}
                        />
                      </Select.Trigger>
                      <Select.Content>
                        <Select.Item value="__none__">
                          {t('d4u.customOrders.csBilling.referenceProductNone')}
                        </Select.Item>
                        {selectedRefProductId &&
                          !refProducts.some(p => p.id === selectedRefProductId) && (
                            <Select.Item value={selectedRefProductId}>
                              {selectedRefProductId}
                            </Select.Item>
                          )}
                        {refProducts.map(product => {
                          const summary = formatProductSpecShortSummary(
                            refProductSpecsMap[product.id],
                            locale
                          )
                          return (
                            <Select.Item key={product.id} value={product.id}>
                              {product.title}
                              {summary ? ` · ${summary}` : ''}
                            </Select.Item>
                          )
                        })}
                      </Select.Content>
                    </Select>
                  </div>
                )}
              </div>

              {refProductsForbidden && (
                <Text size="xsmall" className="mt-2 text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.referenceProductCatalogFallback')}
                </Text>
              )}

              {refCatalogErrorKind && !refProductsForbidden && (
                <div
                  className="mt-2 flex flex-wrap items-center gap-2"
                  data-testid="draft-ref-catalog-error"
                >
                  <Text size="xsmall" className="text-ui-fg-error">
                    {getReferenceCatalogErrorMessage(refCatalogErrorKind, locale)}
                  </Text>
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    isLoading={refProductsLoading}
                    data-testid="draft-ref-catalog-retry-btn"
                    onClick={() => void fetchReferenceProducts(refProductSearch.trim())}
                  >
                    {t('d4u.common.retry')}
                  </Button>
                </div>
              )}

              {refSpecLoading && (
                <Text size="xsmall" className="mt-2 text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.referenceProductLoading')}
                </Text>
              )}

              {refSpecErrorKind && (
                <div className="mt-2 flex flex-col gap-0.5" data-testid="draft-ref-spec-error">
                  <Text size="xsmall" className="text-ui-fg-error">
                    {getReferenceSpecErrorMessage(refSpecErrorKind, locale)}
                  </Text>
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {t('d4u.customOrders.csBilling.referenceProductUnconfirmedHint')}
                  </Text>
                </div>
              )}

              {!refSpecLoading && refSpecResponse && refPricingSuggestion && (
                <div className="mt-2 flex flex-col gap-1.5 text-xs">
                  {refPricingSuggestion.currencyMismatch && (
                    <Alert variant="warning" data-testid="draft-ref-currency-mismatch">
                      <Text size="xsmall">
                        {t('d4u.customOrders.csBilling.referenceProductCurrencyMismatch', {
                          sourceCurrency: formatCurrencyCode(refPricingSuggestion.currencyCode),
                          targetCurrency: formatCurrencyCode(
                            refPricingSuggestion.targetCurrencyCode
                          ),
                          summary:
                            formatProductSpecShortSummary(
                              refSpecResponse.resolved_pricing,
                              locale
                            ) || formatCurrencyCode(refPricingSuggestion.currencyCode),
                        })}
                      </Text>
                    </Alert>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {!refPricingSuggestion.isCustomQuote ? (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.csBilling.referenceProductStandardHint')}
                      </Text>
                    ) : !refPricingSuggestion.currencyMismatch &&
                      refPricingSuggestion.display?.kind === 'quote_only' ? (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.customOrders.csBilling.referenceProductQuoteOnlyHint')}
                      </Text>
                    ) : null}

                    {refPricingSuggestion.priceNote && (
                      <Text
                        size="xsmall"
                        className="text-ui-fg-subtle"
                        data-testid="draft-ref-price-note"
                      >
                        {t('d4u.customOrders.csBilling.referencePriceNote', {
                          note: refPricingSuggestion.priceNote,
                        })}
                      </Text>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              <div>
                <Label htmlFor="draft-email" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.customerEmail')}{' '}
                  <span className="text-ui-fg-error">*</span>
                </Label>
                <Input
                  id="draft-email"
                  type="email"
                  required
                  placeholder="customer@example.com"
                  value={draftEmail}
                  onChange={e => setDraftEmail(e.target.value)}
                />
              </div>

              <div className="lg:col-span-2">
                <Label htmlFor="draft-title" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.customTitle')}{' '}
                  <span className="text-ui-fg-error">*</span>
                </Label>
                <Input
                  id="draft-title"
                  type="text"
                  required
                  placeholder={t('d4u.customOrders.csBilling.customTitlePlaceholder')}
                  value={draftTitle}
                  onChange={e => setDraftTitle(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-price" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.estimatedPrice')}{' '}
                  <span className="text-ui-fg-error">*</span>
                </Label>
                <Input
                  id="draft-price"
                  data-testid="draft-price-input"
                  type="text"
                  inputMode="decimal"
                  required
                  className="tabular-nums"
                  placeholder="1500.00"
                  value={draftProductTotal}
                  onChange={e => {
                    const nextVal = e.target.value
                    setDraftProductTotal(nextVal)
                    setDraftProductTotalTouched(nextVal.trim() !== '')
                    setDraftProductTotalAutoFilled(false)
                  }}
                />
                {refPricingSuggestion &&
                !refPricingSuggestion.currencyMismatch &&
                refPricingSuggestion.rangeMinCents !== null &&
                refPricingSuggestion.rangeMaxCents !== null &&
                refPricingSuggestion.display?.range_label ? (
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                    data-testid="draft-reference-range-hint"
                  >
                    <Text size="xsmall" className="tabular-nums text-ui-fg-subtle">
                      {t('d4u.customOrders.csBilling.referenceRangeHint', {
                        range: refPricingSuggestion.display.range_label,
                      })}
                    </Text>
                    <Button
                      type="button"
                      size="small"
                      variant="transparent"
                      className="h-auto px-1.5 py-0.5 text-xs"
                      data-testid="draft-use-range-min-btn"
                      onClick={() => {
                        setDraftProductTotal(
                          formatCentsToMajor(refPricingSuggestion.rangeMinCents!)
                        )
                        setDraftProductTotalTouched(false)
                        setDraftProductTotalAutoFilled(true)
                      }}
                    >
                      {t('d4u.customOrders.csBilling.useRangeLowerBound', {
                        amount: formatMoney(
                          refPricingSuggestion.rangeMinCents,
                          refPricingSuggestion.currencyCode
                        ),
                      })}
                    </Button>
                  </div>
                ) : draftProductTotalAutoFilled ? (
                  <Text
                    size="xsmall"
                    className="mt-1 text-ui-fg-subtle"
                    data-testid="draft-estimate-autofilled-hint"
                  >
                    {t('d4u.customOrders.csBilling.estimateAutoFilled')}
                  </Text>
                ) : refPricingSuggestion &&
                  !refPricingSuggestion.currencyMismatch &&
                  refPricingSuggestion.singleEstimateCents !== null &&
                  refPricingSuggestion.display?.range_label &&
                  parseMajorToCents(draftProductTotal) !==
                    refPricingSuggestion.singleEstimateCents ? (
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                    data-testid="draft-reference-single-hint"
                  >
                    <Text size="xsmall" className="tabular-nums text-ui-fg-subtle">
                      {t('d4u.customOrders.csBilling.referenceSingleHint', {
                        amount: refPricingSuggestion.display.range_label,
                      })}
                    </Text>
                    <Button
                      type="button"
                      size="small"
                      variant="transparent"
                      className="h-auto px-1.5 py-0.5 text-xs"
                      data-testid="draft-apply-single-estimate-btn"
                      onClick={() => {
                        setDraftProductTotal(
                          formatCentsToMajor(refPricingSuggestion.singleEstimateCents!)
                        )
                        setDraftProductTotalTouched(false)
                        setDraftProductTotalAutoFilled(true)
                      }}
                    >
                      {t('d4u.customOrders.csBilling.applyReferenceEstimate', {
                        amount: formatMoney(
                          refPricingSuggestion.singleEstimateCents,
                          refPricingSuggestion.currencyCode
                        ),
                      })}
                    </Button>
                  </div>
                ) : null}
              </div>

              <div>
                <Label htmlFor="draft-deposit" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.intendedDepositLabel')}
                </Label>
                <Input
                  id="draft-deposit"
                  data-testid="draft-deposit-input"
                  type="text"
                  inputMode="decimal"
                  className="tabular-nums"
                  placeholder={t('d4u.customOrders.csBilling.intendedDepositPlaceholder')}
                  value={draftIntendedDeposit}
                  onChange={e => {
                    const nextVal = e.target.value
                    setDraftIntendedDeposit(nextVal)
                    setDraftDepositTouched(nextVal.trim() !== '')
                    setDraftDepositAutoFilled(false)
                  }}
                />
                {draftDepositAutoFilled ? (
                  <Text
                    size="xsmall"
                    className="mt-1 text-ui-fg-subtle"
                    data-testid="draft-deposit-autofilled-hint"
                  >
                    {t('d4u.customOrders.csBilling.intendedDepositAutoFilled')}
                  </Text>
                ) : refPricingSuggestion &&
                  !refPricingSuggestion.currencyMismatch &&
                  refPricingSuggestion.depositCents !== null &&
                  parseMajorToCents(draftIntendedDeposit) !== refPricingSuggestion.depositCents ? (
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                    data-testid="draft-reference-deposit-hint"
                  >
                    <Text size="xsmall" className="tabular-nums text-ui-fg-subtle">
                      {t('d4u.customOrders.csBilling.referenceDepositHint', {
                        amount: formatMoney(
                          refPricingSuggestion.depositCents,
                          refPricingSuggestion.currencyCode
                        ),
                      })}
                    </Text>
                    <Button
                      type="button"
                      size="small"
                      variant="transparent"
                      className="h-auto px-1.5 py-0.5 text-xs"
                      data-testid="draft-apply-ref-deposit-btn"
                      onClick={() => {
                        setDraftIntendedDeposit(
                          formatCentsToMajor(refPricingSuggestion.depositCents!)
                        )
                        setDraftDepositTouched(false)
                        setDraftDepositAutoFilled(true)
                      }}
                    >
                      {t('d4u.customOrders.csBilling.applyReferenceDeposit', {
                        amount: formatMoney(
                          refPricingSuggestion.depositCents,
                          refPricingSuggestion.currencyCode
                        ),
                      })}
                    </Button>
                  </div>
                ) : null}
              </div>

              <div>
                <Label htmlFor="draft-shipping" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.estimatedShipping')}
                </Label>
                <Input
                  id="draft-shipping"
                  type="text"
                  inputMode="decimal"
                  className="tabular-nums"
                  placeholder="35.00"
                  value={draftShippingFee}
                  onChange={e => setDraftShippingFee(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-policy" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.policyTemplate')}
                </Label>
                <Select value={draftPolicyCode} onValueChange={setDraftPolicyCode}>
                  <Select.Trigger id="draft-policy">
                    <Select.Value placeholder={t('d4u.customOrders.csBilling.policyPlaceholder')} />
                  </Select.Trigger>
                  <Select.Content>
                    {context.policies.map(policy => (
                      <Select.Item key={policy.code} value={policy.code}>
                        {policy.name}
                        {policy.is_default ? t('d4u.customOrders.csBilling.policyDefaultTag') : ''}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
              </div>

              <div>
                <Label htmlFor="draft-bundle" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.bundleGroup')}
                </Label>
                <Input
                  id="draft-bundle"
                  type="text"
                  placeholder={t('d4u.customOrders.csBilling.bundleGroupPlaceholder')}
                  value={draftBundleGroup}
                  onChange={e => setDraftBundleGroup(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-sku" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.physicalSku')}
                </Label>
                <Input
                  id="draft-sku"
                  type="text"
                  placeholder={t('d4u.customOrders.csBilling.physicalSkuPlaceholder', {
                    sku: context.default_sku,
                  })}
                  value={draftSku}
                  onChange={e => setDraftSku(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-customer-id" size="small" weight="plus" className="mb-1 block">
                  {t('d4u.customOrders.csBilling.customerIdOptional')}
                </Label>
                <Input
                  id="draft-customer-id"
                  type="text"
                  placeholder={t('d4u.customOrders.csBilling.customerIdPlaceholder')}
                  value={draftCustomerId}
                  onChange={e => setDraftCustomerId(e.target.value)}
                />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-ui-border-base pt-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <Label htmlFor="draft-metal" size="small" className="mb-1 block text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.metalOptional')}
                </Label>
                <Input
                  id="draft-metal"
                  placeholder={t('d4u.customOrders.examples.metal')}
                  value={draftMetal}
                  onChange={e => setDraftMetal(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-stone" size="small" className="mb-1 block text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.stoneOptional')}
                </Label>
                <Input
                  id="draft-stone"
                  placeholder={t('d4u.customOrders.examples.mainStone')}
                  value={draftMainStone}
                  onChange={e => setDraftMainStone(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-size" size="small" className="mb-1 block text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.sizeOptional')}
                </Label>
                <Input
                  id="draft-size"
                  placeholder={t('d4u.customOrders.examples.size')}
                  value={draftSize}
                  onChange={e => setDraftSize(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-engraving" size="small" className="mb-1 block text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.engravingOptional')}
                </Label>
                <Input
                  id="draft-engraving"
                  placeholder={t('d4u.customOrders.examples.engraving')}
                  value={draftEngraving}
                  onChange={e => setDraftEngraving(e.target.value)}
                />
              </div>
            </div>

            <div className="mt-4">
              <Label htmlFor="draft-note" size="small" className="mb-1 block text-ui-fg-subtle">
                {t('d4u.customOrders.csBilling.noteOptional')}
              </Label>
              <Textarea
                id="draft-note"
                rows={2}
                placeholder={t('d4u.customOrders.csBilling.notePlaceholder')}
                value={draftNote}
                onChange={e => setDraftNote(e.target.value)}
              />
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={creatingDraft}
                onClick={() => setDraftOpen(false)}
              >
                {t('d4u.common.cancel')}
              </Button>
              <Button type="submit" variant="primary" isLoading={creatingDraft}>
                <Sparkles />
                {t('d4u.customOrders.csBilling.submitDraft')}
              </Button>
            </div>
          </form>
        )}
      </Container>

      {/* Main Split Workspace: Left Orders + Cards, Right Sticky Billing Summary */}
      {!activeLookup ? (
        <Container className="flex flex-col items-center justify-center py-14 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-ui-bg-subtle text-ui-fg-subtle">
            <CreditCard />
          </div>
          <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
            {t('d4u.customOrders.csBilling.emptyTitle')}
          </Heading>
          <Text size="small" className="mt-1 max-w-md text-ui-fg-subtle">
            {t('d4u.customOrders.csBilling.emptyDesc')}
          </Text>
        </Container>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_370px]">
          {/* Left Column: Open Orders Checklist + Recent Payment Cards */}
          <div className="flex min-w-0 flex-col gap-5">
            {customerError && (
              <Alert variant="error" dismissible>
                {customerError}
              </Alert>
            )}

            {/* Open Custom Orders (Draft + Active) */}
            <Container className="p-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                      {t('d4u.customOrders.csBilling.payableListTitle')}
                    </Heading>
                    <Badge color="blue" size="2xsmall">
                      {activeLookup.displayLabel}
                    </Badge>
                    <Badge color="grey" size="2xsmall">
                      {hasMoreOrders
                        ? t('d4u.customOrders.csBilling.loadedPartial', {
                            loaded: payableRows.length,
                            total: totalOpenCount,
                          })
                        : t('d4u.customOrders.csBilling.loadedTotal', {
                            count: payableRows.length,
                          })}
                    </Badge>
                  </div>
                  <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                    {t('d4u.customOrders.csBilling.payableListSubtitle')}
                  </Text>
                </div>

                {selectableRows.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-subtle">
                    <Checkbox
                      checked={allSelectableChecked}
                      onCheckedChange={checked => toggleSelectAll(checked === true)}
                    />
                    {t('d4u.customOrders.csBilling.selectAllPayable', {
                      count: selectableRows.length,
                    })}
                  </label>
                )}
              </div>

              {loadingCustomer ? (
                <div className="p-8 text-center text-sm text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.loadingWorkspace')}
                </div>
              ) : payableRows.length === 0 ? (
                <div className="p-10 text-center">
                  <Text size="small" className="text-ui-fg-subtle">
                    {t('d4u.customOrders.csBilling.noOpenOrders')}
                  </Text>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    className="mt-3"
                    onClick={openDraftForm}
                  >
                    <Plus />
                    {t('d4u.customOrders.csBilling.createDraftForCustomer')}
                  </Button>
                </div>
              ) : (
                <div className="divide-y divide-ui-border-base">
                  {payableRows.map(row => {
                    const { order, detail, detailFailed } = row
                    const progress = detail?.progress
                    const statusMeta = getOrderStatusMeta(order)
                    const grandTotalCents =
                      progress?.grand_total_cents ??
                      order.product_total_cents + order.shipping_fee_cents
                    const paidCents =
                      progress?.total_paid_cents ??
                      Math.max(0, order.paid_total_cents - order.refunded_total_cents)
                    const remainingCents = getRowRemainingCents(row)
                    const computedPaidPct =
                      grandTotalCents > 0
                        ? Math.min(100, Math.max(0, (paidCents / grandTotalCents) * 100))
                        : 0
                    const paidPct = progress
                      ? Math.min(100, Math.max(0, progress.paid_percentage))
                      : computedPaidPct
                    const isFullyPaid = remainingCents <= 0
                    const isChecked = Boolean(selectedIds[order.id])
                    const currentInput = amountInputs[order.id] ?? ''
                    const parsedInput = parseMajorToCents(currentInput)
                    const inputInvalid =
                      isChecked && (parsedInput === null || parsedInput > remainingCents)
                    const specsSummary = summarizeSpecs(order.spec_json)
                    const orderCurrencyCode = formatCurrencyCode(order.currency_code)
                    const isRetrying = Boolean(retryingOrderIds[order.id])

                    return (
                      <div
                        key={order.id}
                        className={clx(
                          'flex flex-col gap-3 px-5 py-4 transition-colors',
                          isChecked ? 'bg-ui-bg-subtle/80' : 'bg-ui-bg-base hover:bg-ui-bg-subtle/40'
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <div className="pt-0.5">
                            <Checkbox
                              disabled={isFullyPaid}
                              checked={isChecked}
                              onCheckedChange={checked =>
                                setSelectedIds(prev => ({ ...prev, [order.id]: checked === true }))
                              }
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-ui-fg-base">
                                {order.order_no}
                              </span>
                              <StatusBadge color={statusMeta.color}>{statusMeta.label}</StatusBadge>
                              {order.bundle_group_no && (
                                <Badge color="purple" size="2xsmall">
                                  {t('d4u.customOrders.csBilling.bundleBadge', {
                                    code: order.bundle_group_no,
                                  })}
                                </Badge>
                              )}
                              <Badge color="grey" size="2xsmall">
                                SKU: {order.sku}
                              </Badge>
                              <button
                                type="button"
                                className="ml-auto text-xs font-medium text-ui-fg-interactive hover:underline"
                                onClick={() => onInspectOrder(order.id)}
                              >
                                {t('d4u.customOrders.csBilling.inspectOrder')}
                              </button>
                            </div>

                            <div className="mt-1.5 font-medium text-sm text-ui-fg-base">
                              {order.title}
                            </div>
                            {specsSummary && (
                              <Text size="xsmall" className="mt-0.5 text-ui-fg-subtle">
                                {specsSummary}
                              </Text>
                            )}

                            {/* Payment progress bar & server-calculated shortfall */}
                            <div className="mt-3 flex flex-col gap-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="text-ui-fg-subtle">
                                  {t('d4u.customOrders.csBilling.paidLabel')}{' '}
                                  <strong className="tabular-nums text-ui-fg-base">
                                    {formatMoney(paidCents, order.currency_code)}
                                  </strong>{' '}
                                  {t('d4u.customOrders.csBilling.ofTotalLabel')}{' '}
                                  <span className="tabular-nums text-ui-fg-base">
                                    {formatMoney(grandTotalCents, order.currency_code)}
                                  </span>{' '}
                                  <span className="tabular-nums text-ui-fg-muted">
                                    ({paidPct.toFixed(1)}%)
                                  </span>
                                </span>
                                <span className="tabular-nums text-ui-fg-subtle">
                                  {detailFailed ? (
                                    <span className="inline-flex items-center gap-2 text-amber-800">
                                      <span>{t('d4u.customOrders.csBilling.detailFailedText')}</span>
                                      <Button
                                        type="button"
                                        size="small"
                                        variant="secondary"
                                        isLoading={isRetrying}
                                        disabled={loadingCustomer}
                                        onClick={() => void handleRetryRowDetail(order.id)}
                                      >
                                        {t('d4u.common.retry')}
                                      </Button>
                                    </span>
                                  ) : isFullyPaid ? (
                                    <span className="font-medium text-emerald-700">
                                      {t('d4u.customOrders.csBilling.fullyPaid')}
                                    </span>
                                  ) : progress?.next_stage_no && progress.next_stage_shortfall_cents > 0 ? (
                                    <span className="font-medium text-amber-700">
                                      {t('d4u.customOrders.csBilling.stageShortfall', {
                                        stage: progress.next_stage_no,
                                        label: getStageLabel(progress.next_stage_no),
                                        amount: formatMoney(
                                          progress.next_stage_shortfall_cents,
                                          order.currency_code
                                        ),
                                      })}
                                    </span>
                                  ) : (
                                    <span>
                                      {t('d4u.customOrders.csBilling.stageMetRemaining')}{' '}
                                      <strong className="text-ui-fg-base">
                                        {formatMoney(remainingCents, order.currency_code)}
                                      </strong>
                                    </span>
                                  )}
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-ui-bg-switch-off">
                                <div
                                  className={clx(
                                    'h-full rounded-full transition-all',
                                    isFullyPaid ? 'bg-emerald-600' : 'bg-ui-fg-base'
                                  )}
                                  style={{ width: `${paidPct}%` }}
                                />
                              </div>
                            </div>

                            {/* Editable suggested charge input */}
                            {!isFullyPaid && (
                              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                                <label className="text-xs font-medium text-ui-fg-subtle">
                                  {t('d4u.customOrders.csBilling.chargeAmountLabel', {
                                    currency: orderCurrencyCode,
                                  })}
                                </label>
                                <div className="w-36">
                                  <Input
                                    size="small"
                                    type="text"
                                    inputMode="decimal"
                                    className="tabular-nums"
                                    placeholder={
                                      detailFailed
                                        ? t('d4u.customOrders.csBilling.chargePlaceholderFailed')
                                        : undefined
                                    }
                                    aria-invalid={inputInvalid}
                                    value={currentInput}
                                    onChange={e =>
                                      setAmountInputs(prev => ({
                                        ...prev,
                                        [order.id]: e.target.value,
                                      }))
                                    }
                                  />
                                </div>

                                {progress &&
                                  progress.next_stage_shortfall_cents > 0 &&
                                  progress.next_stage_shortfall_cents < remainingCents && (
                                    <Button
                                      type="button"
                                      size="small"
                                      variant="transparent"
                                      onClick={() => {
                                        setAmountInputs(prev => ({
                                          ...prev,
                                          [order.id]: formatCentsToMajor(
                                            progress.next_stage_shortfall_cents
                                          ),
                                        }))
                                        setSelectedIds(prev => ({ ...prev, [order.id]: true }))
                                      }}
                                    >
                                      {t('d4u.customOrders.csBilling.fillStageShortfall', {
                                        stage: progress.next_stage_no ?? '',
                                        amount: formatMoney(
                                          progress.next_stage_shortfall_cents,
                                          order.currency_code
                                        ),
                                      })}
                                    </Button>
                                  )}

                                <Button
                                  type="button"
                                  size="small"
                                  variant="transparent"
                                  onClick={() => {
                                    setAmountInputs(prev => ({
                                      ...prev,
                                      [order.id]: formatCentsToMajor(remainingCents),
                                    }))
                                    setSelectedIds(prev => ({ ...prev, [order.id]: true }))
                                  }}
                                >
                                  {t('d4u.customOrders.csBilling.fillRemaining', {
                                    amount: formatMoney(remainingCents, order.currency_code),
                                  })}
                                </Button>

                                {inputInvalid && (
                                  <Text size="xsmall" className="text-ui-fg-error">
                                    {t('d4u.customOrders.csBilling.invalidChargeAmount', {
                                      amount: formatMoney(remainingCents, order.currency_code),
                                    })}
                                  </Text>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {!loadingCustomer && hasMoreOrders && (
                <div className="flex items-center justify-between border-t border-ui-border-base bg-ui-bg-subtle/40 px-5 py-3 text-xs text-ui-fg-subtle">
                  <span>
                    {t('d4u.customOrders.csBilling.moreOrdersFooter', {
                      loaded: payableRows.length,
                      total: totalOpenCount,
                    })}
                  </span>
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    isLoading={loadingMoreOrders}
                    onClick={() => void handleLoadMoreOrders()}
                  >
                    {t('d4u.customOrders.csBilling.loadMore')}
                  </Button>
                </div>
              )}
            </Container>

            {/* Customer Recent Payment Cards */}
            <Container className="p-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
                <div>
                  <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                    {t('d4u.customOrders.csBilling.cardsTitle')}
                  </Heading>
                  <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                    {t('d4u.customOrders.csBilling.cardsSubtitle')}
                  </Text>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', t('d4u.customOrders.csBilling.filterAll')],
                      ['open', t('d4u.customOrders.csBilling.filterOpen')],
                      ['paid', t('d4u.customOrders.csBilling.filterPaid')],
                      ['cancelled', t('d4u.customOrders.csBilling.filterCancelled')],
                      ['expired', t('d4u.customOrders.csBilling.filterExpired')],
                    ] as const
                  ).map(([val, label]) => (
                    <Button
                      key={val}
                      type="button"
                      size="small"
                      disabled={loadingCustomer}
                      variant={cardStatusFilter === val ? 'primary' : 'secondary'}
                      onClick={() => {
                        setCardStatusFilter(val)
                        setCardsOffset(0)
                        void fetchCustomerCards(activeLookup, val, 0)
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>

              {loadingCards ? (
                <div className="p-6 text-center text-sm text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.loadingCards')}
                </div>
              ) : cards.length === 0 ? (
                <div className="p-8 text-center text-sm text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.noCards')}
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <Table.Header>
                        <Table.Row>
                          <Table.HeaderCell>{t('d4u.customOrders.csBilling.colCardNo')}</Table.HeaderCell>
                          <Table.HeaderCell>{t('d4u.customOrders.csBilling.colStatus')}</Table.HeaderCell>
                          <Table.HeaderCell>{t('d4u.customOrders.csBilling.colItems')}</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">
                            {t('d4u.customOrders.csBilling.colSuggested')}
                          </Table.HeaderCell>
                          <Table.HeaderCell className="text-right">
                            {t('d4u.customOrders.csBilling.colSettled')}
                          </Table.HeaderCell>
                          <Table.HeaderCell>{t('d4u.customOrders.csBilling.colExpires')}</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">
                            {t('d4u.customOrders.csBilling.colActions')}
                          </Table.HeaderCell>
                        </Table.Row>
                      </Table.Header>
                      <Table.Body>
                        {cards.map(card => {
                          const expiredNow =
                            card.effective_status === 'open' && isCardExpired(card.expires_at)
                          const effectiveStatus = expiredNow ? 'expired' : card.effective_status
                          const meta = getPaymentCardStatusMeta(effectiveStatus)
                          const isOpen = effectiveStatus === 'open'
                          return (
                            <Table.Row key={card.id}>
                              <Table.Cell>
                                <div className="font-mono text-xs font-medium text-ui-fg-base">
                                  {card.card_no}
                                </div>
                                <div className="text-xs text-ui-fg-muted">
                                  {formatDateTime(card.created_at)}
                                </div>
                              </Table.Cell>
                              <Table.Cell>
                                <div className="flex flex-col items-start gap-1">
                                  <StatusBadge color={meta.color}>{meta.label}</StatusBadge>
                                  {card.ocean_over_limit && (
                                    <Badge
                                      color={card.ocean_exempt_by_staff_id ? 'blue' : 'orange'}
                                      size="2xsmall"
                                    >
                                      {card.ocean_exempt_by_staff_id
                                        ? t('d4u.customOrders.csBilling.oceanExemptBadge')
                                        : t('d4u.customOrders.csBilling.oceanOverLimitBadge')}
                                    </Badge>
                                  )}
                                </div>
                              </Table.Cell>
                              <Table.Cell>
                                <div className="text-xs text-ui-fg-base">
                                  {t('d4u.customOrders.csBilling.cardItemsCount', {
                                    count: card.items.length,
                                  })}
                                </div>
                                <div className="mt-0.5 max-w-[200px] truncate font-mono text-[11px] text-ui-fg-muted">
                                  {card.items.map(i => i.custom_order_no).join(', ')}
                                </div>
                              </Table.Cell>
                              <Table.Cell className="text-right font-medium tabular-nums text-ui-fg-base">
                                {formatMoney(
                                  card.suggested_total_cents ?? card.total_amount_cents,
                                  card.currency_code
                                )}
                              </Table.Cell>
                              <Table.Cell className="text-right tabular-nums">
                                {card.settled_total_cents !== null ? (
                                  <span className="font-semibold text-emerald-700">
                                    {formatMoney(card.settled_total_cents, card.currency_code)}
                                  </span>
                                ) : (
                                  <span className="text-ui-fg-muted">—</span>
                                )}
                              </Table.Cell>
                              <Table.Cell className="text-xs text-ui-fg-subtle">
                                {card.expires_at
                                  ? formatDateTime(card.expires_at)
                                  : t('d4u.customOrders.csBilling.noExpiry')}
                              </Table.Cell>
                              <Table.Cell className="text-right">
                                {isOpen ? (
                                  <div className="flex items-center justify-end gap-1.5">
                                    <Button
                                      type="button"
                                      size="small"
                                      variant="secondary"
                                      disabled={loadingCustomer}
                                      onClick={() => void handleCopyCardLink(card)}
                                    >
                                      <Link />
                                      {t('d4u.customOrders.csBilling.copyLink')}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="small"
                                      variant="danger"
                                      disabled={loadingCustomer}
                                      onClick={() => setCancellingCard(card)}
                                    >
                                      {t('d4u.customOrders.csBilling.voidCard')}
                                    </Button>
                                  </div>
                                ) : (
                                  <span className="text-xs text-ui-fg-muted">
                                    {t('d4u.customOrders.csBilling.notActionable')}
                                  </span>
                                )}
                              </Table.Cell>
                            </Table.Row>
                          )
                        })}
                      </Table.Body>
                    </Table>
                  </div>
                </>
              )}

              {(cardsCount > cardsLimit || cardsOffset > 0) && (
                <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
                  <span>
                    {cards.length > 0
                      ? t('d4u.customOrders.csBilling.cardsPagination', {
                          start: cardsOffset + 1,
                          end: Math.min(cardsOffset + cards.length, cardsCount),
                          total: cardsCount,
                        })
                      : t('d4u.customOrders.csBilling.cardsPaginationEmpty', {
                          total: cardsCount,
                        })}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      disabled={cardsOffset === 0 || loadingCards || loadingCustomer}
                      onClick={() => {
                        const nextOffset = Math.max(0, cardsOffset - cardsLimit)
                        setCardsOffset(nextOffset)
                        void fetchCustomerCards(activeLookup, cardStatusFilter, nextOffset)
                      }}
                    >
                      {t('d4u.common.previous')}
                    </Button>
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      disabled={cardsOffset + cardsLimit >= cardsCount || loadingCards || loadingCustomer}
                      onClick={() => {
                        const nextOffset = cardsOffset + cardsLimit
                        setCardsOffset(nextOffset)
                        void fetchCustomerCards(activeLookup, cardStatusFilter, nextOffset)
                      }}
                    >
                      {t('d4u.common.next')}
                    </Button>
                  </div>
                </div>
              )}
            </Container>
          </div>

          {/* Right Sticky Column: Combined Card Summary & Issue Action */}
          <div className="flex flex-col gap-4 xl:sticky xl:top-6">
            <Container className="p-5">
              <div className="flex items-center justify-between">
                <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                  {t('d4u.customOrders.csBilling.summaryTitle')}
                </Heading>
                <Badge color={selectedBreakdown.items.length > 0 ? 'blue' : 'grey'} size="2xsmall">
                  {t('d4u.customOrders.csBilling.selectedCount', {
                    count: selectedBreakdown.items.length,
                  })}
                </Badge>
              </div>

              <div className="mt-4 rounded-lg border border-ui-border-base bg-ui-bg-subtle px-4 py-3.5">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {t('d4u.customOrders.csBilling.totalChargeLabel')}
                </Text>
                <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-ui-fg-base">
                  {formatMoney(selectedBreakdown.totalCents, cardCurrency)}
                </div>
              </div>

              {selectedBreakdown.items.length > 0 && (
                <div className="mt-3 max-h-44 space-y-1.5 overflow-y-auto pr-1 text-xs">
                  {selectedBreakdown.items.map(({ row, amountCents, exceedsRemaining }) => (
                    <div
                      key={row.order.id}
                      className="flex items-center justify-between gap-2 rounded border border-ui-border-base px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono font-medium text-ui-fg-base">
                          {row.order.order_no}
                        </div>
                        <div className="truncate text-[11px] text-ui-fg-muted">
                          {row.order.status === 'draft'
                            ? t('d4u.customOrders.csBilling.itemKindDraft')
                            : t('d4u.customOrders.csBilling.itemKindActive')}
                        </div>
                      </div>
                      <div
                        className={clx(
                          'shrink-0 font-medium tabular-nums',
                          amountCents === null || exceedsRemaining
                            ? 'text-ui-fg-error'
                            : 'text-ui-fg-base'
                        )}
                      >
                        {amountCents !== null
                          ? formatMoney(amountCents, row.order.currency_code)
                          : t('d4u.customOrders.csBilling.invalidAmountShort')}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Dynamic Oceanpayment Limit Warning */}
              {oceanOverLimit && (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50/90 p-3.5 text-amber-950">
                  <div className="flex items-start gap-2">
                    <ExclamationCircleSolid className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div className="text-xs leading-relaxed">
                      <div className="font-semibold">
                        {oceanCurrencyMismatch
                          ? t('d4u.customOrders.csBilling.oceanMismatchTitle', {
                              currency: formatCurrencyCode(cardCurrency),
                              limitCurrency: formatCurrencyCode(context.ocean_policy.currency_code),
                            })
                          : t('d4u.customOrders.csBilling.oceanOverLimitTitle', {
                              limit: formatMoney(
                                context.ocean_policy.limit_cents,
                                context.ocean_policy.currency_code
                              ),
                            })}
                      </div>
                      <p className="mt-1 text-amber-900/90">
                        {t('d4u.customOrders.csBilling.oceanLimitHint')}
                      </p>
                      {context.actor.can_exempt_ocean && (
                        <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-medium text-amber-950">
                          <Checkbox
                            checked={requestOceanExemption}
                            onCheckedChange={checked => setRequestOceanExemption(checked === true)}
                          />
                          {t('d4u.customOrders.csBilling.requestOceanExemption')}
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Card Options */}
              <div className="mt-4 space-y-3 border-t border-ui-border-base pt-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="card-allow-deselect" size="small" weight="plus">
                      {t('d4u.customOrders.csBilling.allowDeselectLabel')}
                    </Label>
                    <Text size="xsmall" className="text-ui-fg-muted">
                      {t('d4u.customOrders.csBilling.allowDeselectHint')}
                    </Text>
                  </div>
                  <Switch
                    id="card-allow-deselect"
                    checked={allowItemDeselect}
                    onCheckedChange={setAllowItemDeselect}
                  />
                </div>

                <div>
                  <Label htmlFor="card-expires-date" size="small" weight="plus" className="mb-1 block">
                    {t('d4u.customOrders.csBilling.expiresDateLabel')}
                  </Label>
                  <Input
                    id="card-expires-date"
                    type="date"
                    value={expiresDate}
                    onChange={e => setExpiresDate(e.target.value)}
                  />
                  <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                    {t('d4u.customOrders.csBilling.expiresDateHint')}
                  </Text>
                </div>
              </div>

              <Button
                type="button"
                variant="primary"
                className="mt-5 w-full"
                disabled={
                  loadingCustomer ||
                  selectedBreakdown.items.length === 0 ||
                  selectedBreakdown.hasInvalid
                }
                isLoading={issuingCard}
                onClick={() => void handleIssueCard()}
              >
                <CreditCard />
                {t('d4u.customOrders.csBilling.issueCardButton')}
              </Button>
            </Container>

            {/* Issued Card Success Banner */}
            {issuedCard && issuedShareTarget && (
              <Container className="border-emerald-300 bg-emerald-50/70 p-4">
                <div className="flex items-start gap-2.5">
                  <CheckCircleSolid className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <Text size="small" weight="plus" className="text-emerald-950">
                        {t('d4u.customOrders.csBilling.issuedSuccessTitle')}
                      </Text>
                      <button
                        type="button"
                        className="text-xs text-emerald-800 hover:underline"
                        onClick={() => setIssuedCard(null)}
                      >
                        {t('d4u.common.close')}
                      </button>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-emerald-900">
                      <span className="font-mono font-semibold">{issuedCard.card_no}</span>
                      <span>·</span>
                      <span className="font-semibold tabular-nums">
                        {formatMoney(issuedCard.total_amount_cents, issuedCard.currency_code)}
                      </span>
                    </div>

                    <div className="mt-2.5 rounded border border-emerald-200 bg-white px-2.5 py-2 font-mono text-[11px] break-all text-ui-fg-base">
                      {issuedShareTarget.url}
                    </div>

                    {!issuedShareTarget.isFullUrl && (
                      <Text size="xsmall" className="mt-1.5 text-amber-800">
                        {t('d4u.customOrders.csBilling.relativePathNotice')}
                      </Text>
                    )}

                    <Button
                      type="button"
                      size="small"
                      variant="primary"
                      className="mt-3 w-full"
                      disabled={loadingCustomer}
                      onClick={() => void handleCopyCardLink(issuedCard)}
                    >
                      <Link />
                      {t('d4u.customOrders.csBilling.copyPaymentLinkFull')}
                    </Button>
                  </div>
                </div>
              </Container>
            )}
          </div>
        </div>
      )}

      {/* Cancel Payment Card Confirmation Prompt */}
      <Prompt
        open={Boolean(cancellingCard)}
        onOpenChange={open => {
          if (!open && !cancelCardBusy) setCancellingCard(null)
        }}
      >
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>{t('d4u.customOrders.csBilling.voidPromptTitle')}</Prompt.Title>
            <Prompt.Description>
              {t('d4u.customOrders.csBilling.voidPromptDesc', {
                cardNo: cancellingCard?.card_no ?? '',
                amount: formatMoney(
                  cancellingCard?.total_amount_cents,
                  cancellingCard?.currency_code
                ),
              })}
            </Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel disabled={cancelCardBusy}>
              {t('d4u.customOrders.csBilling.back')}
            </Prompt.Cancel>
            <Prompt.Action
              disabled={cancelCardBusy}
              onClick={e => {
                e.preventDefault()
                void handleConfirmCancelCard()
              }}
            >
              {cancelCardBusy
                ? t('d4u.customOrders.csBilling.voiding')
                : t('d4u.customOrders.csBilling.confirmVoid')}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </div>
  )
}
