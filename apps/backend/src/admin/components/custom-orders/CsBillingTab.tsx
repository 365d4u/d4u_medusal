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
import {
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
  type CustomOrderDetailResponse,
  type CustomOrderRecord,
  type CustomOrderSpecs,
  type PaymentCardItemKind,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'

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
  const [allowAmountEdit, setAllowAmountEdit] = useState(false)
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

  const resetDraftForm = useCallback(
    (closePanel = false) => {
      if (closePanel) {
        setDraftOpen(false)
      }
      setDraftEmail('')
      setDraftCustomerId('')
      setDraftTitle('')
      setDraftProductTotal('')
      setDraftShippingFee('0.00')
      setDraftPolicyCode(defaultPolicyCode)
      setDraftBundleGroup('')
      setDraftSku('')
      setDraftMetal('')
      setDraftMainStone('')
      setDraftSize('')
      setDraftEngraving('')
      setDraftNote('')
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
        const msg = err instanceof Error ? err.message : '加载支付卡片失败'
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
              next[row.order.id] = suggested !== null ? formatCentsToMajor(suggested) : ''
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
        const msg = err instanceof Error ? err.message : '检索客户数据失败'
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
      toast.error(err instanceof Error ? err.message : '加载更多定制单失败')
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
      toast.error(err instanceof Error ? err.message : '重试加载订单进度失败')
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
      toast.error('请输入客户邮箱或客户 ID（如 cus_...）')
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
    const email = draftEmail.trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error('请填写有效的客户邮箱')
      return
    }
    const title = draftTitle.trim()
    if (!title) {
      toast.error('请填写定制商品标题')
      return
    }
    const productCents = parseMajorToCents(draftProductTotal)
    if (productCents === null) {
      toast.error('预估商品总价必须为正数且最多两位小数（不支持逗号作为小数点，上限 $1,000,000.00）')
      return
    }
    const shippingCents =
      draftShippingFee.trim() === ''
        ? 0
        : parseMajorToCents(draftShippingFee, { allowZero: true })
    if (shippingCents === null) {
      toast.error('运费必须为非负数且最多两位小数（不支持逗号作为小数点）')
      return
    }
    if (productCents + shippingCents > MAX_CUSTOM_ORDER_AMOUNT_CENTS) {
      toast.error(
        `预估商品总价与运费之和不能超过单笔订单上限 ${formatMoney(MAX_CUSTOM_ORDER_AMOUNT_CENTS, 'usd')}`
      )
      return
    }

    const specs: CustomOrderSpecs = {}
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
        ...(draftPolicyCode ? { threshold_policy_code: draftPolicyCode } : {}),
        ...(draftBundleGroup.trim() ? { bundle_group_no: draftBundleGroup.trim() } : {}),
        ...(draftSku.trim() ? { sku: draftSku.trim() } : {}),
        ...(Object.keys(specs).length > 0 ? { specs } : {}),
        ...(draftNote.trim() ? { note: draftNote.trim() } : {}),
      })
      if (workspaceReqSeqRef.current !== submitWorkspaceSeq) {
        toast.info(`草稿已创建（原客户 ${created.customer_email} · ${created.order_no}）`)
        return
      }
      toast.success(`已创建定制草稿 ${created.order_no}，并自动勾选待发卡`)
      resetDraftForm(true)
      setLookupInput(created.customer_email)
      await loadCustomerWorkspace(
        { customer_email: created.customer_email, displayLabel: created.customer_email },
        { autoSelectOrderId: created.id }
      )
    } catch (err) {
      if (workspaceReqSeqRef.current !== submitWorkspaceSeq) {
        toast.error(
          `原客户草稿创建失败：${err instanceof Error ? err.message : '创建定制草稿失败'}`
        )
        return
      }
      toast.error(err instanceof Error ? err.message : '创建定制草稿失败')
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
      toast.error('请先勾选至少一笔待付定制单')
      return
    }
    if (selectedBreakdown.hasInvalid) {
      toast.error('请检查已勾选订单的收款金额（须为正数、不使用逗号作为小数点，且不超过当前剩余欠款）')
      return
    }

    const firstOrder = selectedBreakdown.items[0].row.order
    if (
      activeLookup.customer_email &&
      firstOrder.customer_email.toLowerCase() !== activeLookup.customer_email.toLowerCase()
    ) {
      toast.error('当前订单归属客户与检索客户不一致，请刷新后重试')
      return
    }
    if (activeLookup.customer_id && firstOrder.customer_id !== activeLookup.customer_id) {
      toast.error('当前订单归属客户与检索客户不一致，请刷新后重试')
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
        allow_amount_edit: allowAmountEdit,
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
      toast.success(`组合支付卡片 ${created.card_no} 已生成`)
      setCardsOffset(0)
      void fetchCustomerCards(lookupSnapshot, cardStatusFilter, 0)
    } catch (err) {
      if (seq !== issueReqSeqRef.current || activeCustomerKeyRef.current !== targetKey) return
      toast.error(err instanceof Error ? err.message : '生成组合支付卡片失败')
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
      toast.error('该卡片已关闭或过期，不再提供收款链接')
      return
    }
    const ok = await copyTextToClipboard(target.url)
    if (ok) {
      toast.success(
        target.isFullUrl
          ? '客户付款链接已复制到剪贴板'
          : '付款路径已复制（当前环境未配置店铺域名，请拼接店铺域名后发送）'
      )
    } else {
      toast.error('浏览器阻止了自动复制，请手动选中链接复制')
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
      toast.success(`支付卡片 ${targetCard.card_no} 已作废`)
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
      toast.error(err instanceof Error ? err.message : '作废卡片失败')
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
                检索客户待付定制单与近期支付卡片
              </Label>
              <div className="relative">
                <Input
                  id="cs-customer-lookup"
                  type="text"
                  placeholder="输入客户邮箱（如 vip@example.com）或客户 ID（cus_...）"
                  value={lookupInput}
                  onChange={e => setLookupInput(e.target.value)}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" variant="primary" isLoading={loadingCustomer}>
                <MagnifyingGlass />
                查询客户
              </Button>
              {activeLookup && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loadingCustomer}
                  onClick={() => void loadCustomerWorkspace(activeLookup)}
                >
                  <ArrowPath />
                  刷新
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
              {draftOpen ? '收起新建表单' : '新建定制 Draft'}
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
                  新建非标定制草稿（1 件 1 独立定制单）
                </Heading>
                <Text size="small" className="text-ui-fg-subtle">
                  创建后自动刷新客户待付清单并默认勾选，支持与老单自由混勾一次发卡。
                </Text>
              </div>
              <Badge color="green" size="2xsmall">
                <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                实体珠宝合规锚点：{draftSku.trim() || context.default_sku}
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              <div>
                <Label htmlFor="draft-email" size="small" weight="plus" className="mb-1 block">
                  客户邮箱 <span className="text-ui-fg-error">*</span>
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
                  定制商品标题 <span className="text-ui-fg-error">*</span>
                </Label>
                <Input
                  id="draft-title"
                  type="text"
                  required
                  placeholder="例：18K 黄金 2.5ct 椭圆培育钻定制求婚戒"
                  value={draftTitle}
                  onChange={e => setDraftTitle(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-price" size="small" weight="plus" className="mb-1 block">
                  预估商品总价（USD）<span className="text-ui-fg-error">*</span>
                </Label>
                <Input
                  id="draft-price"
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="1500.00"
                  value={draftProductTotal}
                  onChange={e => setDraftProductTotal(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-shipping" size="small" weight="plus" className="mb-1 block">
                  预估运费（USD）
                </Label>
                <Input
                  id="draft-shipping"
                  type="text"
                  inputMode="decimal"
                  placeholder="35.00"
                  value={draftShippingFee}
                  onChange={e => setDraftShippingFee(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-policy" size="small" weight="plus" className="mb-1 block">
                  阶段门槛策略模板
                </Label>
                <Select value={draftPolicyCode} onValueChange={setDraftPolicyCode}>
                  <Select.Trigger id="draft-policy">
                    <Select.Value placeholder="选择门槛策略" />
                  </Select.Trigger>
                  <Select.Content>
                    {context.policies.map(policy => (
                      <Select.Item key={policy.code} value={policy.code}>
                        {policy.name} {policy.is_default ? '（默认）' : ''}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select>
              </div>

              <div>
                <Label htmlFor="draft-bundle" size="small" weight="plus" className="mb-1 block">
                  合包组号（可选）
                </Label>
                <Input
                  id="draft-bundle"
                  type="text"
                  placeholder="同单合并发货组号，如 GRP-2026-01"
                  value={draftBundleGroup}
                  onChange={e => setDraftBundleGroup(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-sku" size="small" weight="plus" className="mb-1 block">
                  实物珠宝 SKU（可选）
                </Label>
                <Input
                  id="draft-sku"
                  type="text"
                  placeholder={`留空默认锚定 ${context.default_sku}`}
                  value={draftSku}
                  onChange={e => setDraftSku(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="draft-customer-id" size="small" weight="plus" className="mb-1 block">
                  客户 ID（可选）
                </Label>
                <Input
                  id="draft-customer-id"
                  type="text"
                  placeholder="cus_...（留空按邮箱自动匹配）"
                  value={draftCustomerId}
                  onChange={e => setDraftCustomerId(e.target.value)}
                />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-ui-border-base pt-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <Label htmlFor="draft-metal" size="small" className="mb-1 block text-ui-fg-subtle">
                  材质（可选）
                </Label>
                <Input
                  id="draft-metal"
                  placeholder="18K Yellow Gold / PT950"
                  value={draftMetal}
                  onChange={e => setDraftMetal(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-stone" size="small" className="mb-1 block text-ui-fg-subtle">
                  主石（可选）
                </Label>
                <Input
                  id="draft-stone"
                  placeholder="2ct Oval Lab Diamond D VVS2"
                  value={draftMainStone}
                  onChange={e => setDraftMainStone(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-size" size="small" className="mb-1 block text-ui-fg-subtle">
                  尺寸 / 手寸（可选）
                </Label>
                <Input
                  id="draft-size"
                  placeholder="US 6.5 / 18 inch"
                  value={draftSize}
                  onChange={e => setDraftSize(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="draft-engraving" size="small" className="mb-1 block text-ui-fg-subtle">
                  刻字内容（可选）
                </Label>
                <Input
                  id="draft-engraving"
                  placeholder="Forever 2026"
                  value={draftEngraving}
                  onChange={e => setDraftEngraving(e.target.value)}
                />
              </div>
            </div>

            <div className="mt-4">
              <Label htmlFor="draft-note" size="small" className="mb-1 block text-ui-fg-subtle">
                需求简述 / 跟单内部备注（可选，仅后台可见）
              </Label>
              <Textarea
                id="draft-note"
                rows={2}
                placeholder="记录客户参考图要点、交期要求、特殊戒托工艺等"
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
                取消
              </Button>
              <Button type="submit" variant="primary" isLoading={creatingDraft}>
                <Sparkles />
                创建草稿并加入待付清单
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
            输入客户邮箱或 ID，开始建单与组合发卡
          </Heading>
          <Text size="small" className="mt-1 max-w-md text-ui-fg-subtle">
            检索后将同屏展示该客户所有初创草稿（Draft）与在制定制单，支持自由混勾一键生成组合支付卡片；或直接点击右上角「新建定制 Draft」发起首单。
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
                      客户待付定制单清单
                    </Heading>
                    <Badge color="blue" size="2xsmall">
                      {activeLookup.displayLabel}
                    </Badge>
                    <Badge color="grey" size="2xsmall">
                      {hasMoreOrders
                        ? `已加载 ${payableRows.length} / ${totalOpenCount} 笔`
                        : `共 ${payableRows.length} 笔`}
                    </Badge>
                  </div>
                  <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                    新 Draft 与在制老单统一展示，支持自由混勾与按单微调本次建议收款额。
                  </Text>
                </div>

                {selectableRows.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ui-fg-subtle">
                    <Checkbox
                      checked={allSelectableChecked}
                      onCheckedChange={checked => toggleSelectAll(checked === true)}
                    />
                    全选可收款订单（{selectableRows.length}）
                  </label>
                )}
              </div>

              {loadingCustomer ? (
                <div className="p-8 text-center text-sm text-ui-fg-subtle">
                  正在拉取客户定制单与服务端进度水位线…
                </div>
              ) : payableRows.length === 0 ? (
                <div className="p-10 text-center">
                  <Text size="small" className="text-ui-fg-subtle">
                    该客户名下暂无未完结的草稿或进行中定制单。
                  </Text>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    className="mt-3"
                    onClick={openDraftForm}
                  >
                    <Plus />
                    为该客户新建定制 Draft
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
                                  合包：{order.bundle_group_no}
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
                                查看履约详情 →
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
                                  已实付{' '}
                                  <strong className="tabular-nums text-ui-fg-base">
                                    {formatMoney(paidCents, order.currency_code)}
                                  </strong>{' '}
                                  / 总额{' '}
                                  <span className="tabular-nums text-ui-fg-base">
                                    {formatMoney(grandTotalCents, order.currency_code)}
                                  </span>{' '}
                                  <span className="tabular-nums text-ui-fg-muted">
                                    （{paidPct.toFixed(1)}%）
                                  </span>
                                </span>
                                <span className="tabular-nums text-ui-fg-subtle">
                                  {detailFailed ? (
                                    <span className="inline-flex items-center gap-2 text-amber-800">
                                      <span>状态加载失败，点击重试</span>
                                      <Button
                                        type="button"
                                        size="small"
                                        variant="secondary"
                                        isLoading={isRetrying}
                                        disabled={loadingCustomer}
                                        onClick={() => void handleRetryRowDetail(order.id)}
                                      >
                                        重试
                                      </Button>
                                    </span>
                                  ) : isFullyPaid ? (
                                    <span className="font-medium text-emerald-700">已 100% 结清</span>
                                  ) : progress?.next_stage_no && progress.next_stage_shortfall_cents > 0 ? (
                                    <span className="font-medium text-amber-700">
                                      距第 {progress.next_stage_no} 阶（
                                      {getStageLabel(progress.next_stage_no)}）差{' '}
                                      {formatMoney(
                                        progress.next_stage_shortfall_cents,
                                        order.currency_code
                                      )}
                                    </span>
                                  ) : (
                                    <span>
                                      当前阶段已达标 · 剩余待付{' '}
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
                                  本次建议收款（{orderCurrencyCode}）：
                                </label>
                                <div className="w-36">
                                  <Input
                                    size="small"
                                    type="text"
                                    inputMode="decimal"
                                    className="tabular-nums"
                                    placeholder={detailFailed ? '请先重试或手动输入' : undefined}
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
                                      补至第 {progress.next_stage_no} 阶（
                                      {formatMoney(
                                        progress.next_stage_shortfall_cents,
                                        order.currency_code
                                      )}
                                      ）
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
                                  收齐余额（{formatMoney(remainingCents, order.currency_code)}）
                                </Button>

                                {inputInvalid && (
                                  <Text size="xsmall" className="text-ui-fg-error">
                                    须大于 0 且不超过剩余欠款{' '}
                                    {formatMoney(remainingCents, order.currency_code)}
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
                    已加载 {payableRows.length} 笔，共 {totalOpenCount} 笔未完结定制单
                  </span>
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    isLoading={loadingMoreOrders}
                    onClick={() => void handleLoadMoreOrders()}
                  >
                    加载更多
                  </Button>
                </div>
              )}
            </Container>

            {/* Customer Recent Payment Cards */}
            <Container className="p-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-5 py-4">
                <div>
                  <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                    该客户近期组合支付卡片
                  </Heading>
                  <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                    建议总额与实际实付总额分列展示；仅「待支付」卡片支持复制链接与作废。
                  </Text>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', '全部'],
                      ['open', '待支付'],
                      ['paid', '已支付'],
                      ['cancelled', '已取消'],
                      ['expired', '已过期'],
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
                  正在加载组合支付卡片…
                </div>
              ) : cards.length === 0 ? (
                <div className="p-8 text-center text-sm text-ui-fg-subtle">
                  暂无符合条件的组合支付卡片。
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <Table.Header>
                        <Table.Row>
                          <Table.HeaderCell>卡号 / 创建时间</Table.HeaderCell>
                          <Table.HeaderCell>状态</Table.HeaderCell>
                          <Table.HeaderCell>包含明细</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">建议总额</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">实际实付</Table.HeaderCell>
                          <Table.HeaderCell>到期时间</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">操作</Table.HeaderCell>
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
                                        ? 'Ocean 已豁免'
                                        : '超 Ocean 限额'}
                                    </Badge>
                                  )}
                                </div>
                              </Table.Cell>
                              <Table.Cell>
                                <div className="text-xs text-ui-fg-base">
                                  {card.items.length} 笔定制单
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
                                {card.expires_at ? formatDateTime(card.expires_at) : '长期有效'}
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
                                      复制链接
                                    </Button>
                                    <Button
                                      type="button"
                                      size="small"
                                      variant="danger"
                                      disabled={loadingCustomer}
                                      onClick={() => setCancellingCard(card)}
                                    >
                                      作废
                                    </Button>
                                  </div>
                                ) : (
                                  <span className="text-xs text-ui-fg-muted">不可操作</span>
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
                      ? `第 ${cardsOffset + 1}–${Math.min(cardsOffset + cards.length, cardsCount)} 条，共 ${cardsCount} 张卡片`
                      : `当前页暂无记录，共 ${cardsCount} 张卡片`}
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
                      上一页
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
                      下一页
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
                  一键发卡汇总
                </Heading>
                <Badge color={selectedBreakdown.items.length > 0 ? 'blue' : 'grey'} size="2xsmall">
                  已选 {selectedBreakdown.items.length} 笔
                </Badge>
              </div>

              <div className="mt-4 rounded-lg border border-ui-border-base bg-ui-bg-subtle px-4 py-3.5">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  合计本次建议收款金额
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
                          {row.order.status === 'draft' ? '新草稿首付' : '在制订单收款'}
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
                          : '金额无效'}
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
                        {oceanCurrencyMismatch ? (
                          <>
                            当前币种（{formatCurrencyCode(cardCurrency)}）与 Oceanpayment 限额币种（
                            {formatCurrencyCode(context.ocean_policy.currency_code)}）不一致，触发限额管控
                          </>
                        ) : (
                          <>
                            已达 Oceanpayment 单笔限额（
                            <span className="tabular-nums">
                              {formatMoney(
                                context.ocean_policy.limit_cents,
                                context.ocean_policy.currency_code
                              )}
                            </span>
                            ）
                          </>
                        )}
                      </div>
                      <p className="mt-1 text-amber-900/90">
                        建议引导客户使用 PayPal 或 BNPL 分期支付；未豁免时，客户侧 Oceanpayment 信用卡 / Apple Pay 将被自动拦截。
                      </p>
                      {context.actor.can_exempt_ocean && (
                        <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-medium text-amber-950">
                          <Checkbox
                            checked={requestOceanExemption}
                            onCheckedChange={checked => setRequestOceanExemption(checked === true)}
                          />
                          申请本次卡片 Ocean 限额豁免（记录当前员工授权）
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
                      允许客户取消勾选单品
                    </Label>
                    <Text size="xsmall" className="text-ui-fg-muted">
                      客户可在收银台自由取消部分定制项
                    </Text>
                  </div>
                  <Switch
                    id="card-allow-deselect"
                    checked={allowItemDeselect}
                    onCheckedChange={setAllowItemDeselect}
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="card-allow-edit" size="small" weight="plus">
                      允许客户微调收款金额
                    </Label>
                    <Text size="xsmall" className="text-ui-fg-muted">
                      开启后客户可自定义分笔实付金额
                    </Text>
                  </div>
                  <Switch
                    id="card-allow-edit"
                    checked={allowAmountEdit}
                    onCheckedChange={setAllowAmountEdit}
                  />
                </div>

                <div>
                  <Label htmlFor="card-expires-date" size="small" weight="plus" className="mb-1 block">
                    卡片到期日期（可选）
                  </Label>
                  <Input
                    id="card-expires-date"
                    type="date"
                    value={expiresDate}
                    onChange={e => setExpiresDate(e.target.value)}
                  />
                  <Text size="xsmall" className="mt-1 text-ui-fg-muted">
                    留空表示不设过期时间；填写后在所选日期 UTC 23:59:59 失效。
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
                一键生成组合支付卡片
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
                        组合支付卡片已生成
                      </Text>
                      <button
                        type="button"
                        className="text-xs text-emerald-800 hover:underline"
                        onClick={() => setIssuedCard(null)}
                      >
                        关闭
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
                        提示：当前环境尚未配置店铺域名，已展示相对付款路径，请拼接正式店铺域名后发给客户。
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
                      一键复制客户付款链接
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
            <Prompt.Title>作废组合支付卡片</Prompt.Title>
            <Prompt.Description>
              确认作废卡片 <strong className="font-mono">{cancellingCard?.card_no}</strong>（建议总额{' '}
              <span className="tabular-nums">
                {formatMoney(cancellingCard?.total_amount_cents, cancellingCard?.currency_code)}
              </span>
              ）？作废后原客户付款链接将立即失效，不可恢复。
            </Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel disabled={cancelCardBusy}>返回</Prompt.Cancel>
            <Prompt.Action
              disabled={cancelCardBusy}
              onClick={e => {
                e.preventDefault()
                void handleConfirmCancelCard()
              }}
            >
              {cancelCardBusy ? '正在作废…' : '确认作废'}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </div>
  )
}
