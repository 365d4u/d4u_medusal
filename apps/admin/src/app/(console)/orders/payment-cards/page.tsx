'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  CreditCard,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Truck,
  UserCheck,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  AdminCustomerSummary,
  AdminPaymentCard,
  AdminProductSummary,
  CustomOrderRecord,
  PaymentCardEffectiveStatus,
  PaymentCardItemKind,
  ShippingFeeBillDTO,
  WorkbenchContext,
} from '@/lib/admin-types'
import {
  computeNetPaidCents,
  DEFAULT_CUSTOM_PHYSICAL_SKU,
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  parseMajorToCents,
} from '@/lib/format'
import {
  buildPaymentCardShareTarget,
  buildShippingBillPaymentCardItem,
  translateSourceOrderType,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'
import { CreateShippingBillDialog } from '@/components/orders/create-shipping-bill-dialog'
import { ShippingBillsTab } from '@/components/billing/shipping-bills-tab'
import { ManualInvoicesTab } from '@/components/billing/manual-invoices-tab'

type WorkbenchTab = 'custom-cards' | 'shipping-bills' | 'manual-invoices'

interface PayableCustomOrderItem {
  kind: 'custom_order'
  targetId: string
  orderId: string
  orderNo: string
  customerId: string
  customerEmail: string
  currencyCode: string
  title: string
  status: 'draft' | 'active'
  isDraft: boolean
  netPaidCents: number
  refundedCents: number
  totalCents: number
  remainingNetCents: number
}

interface PayableShippingBillItem {
  kind: 'shipping_fee_bill'
  targetId: string
  billId: string
  billNo: string
  customerId: string | null
  customerEmail: string
  currencyCode: string
  sourceOrderType: ShippingFeeBillDTO['source_order_type']
  sourceOrderNo: string
  originalShippingMethod: string | null
  requestedShippingMethod: string
  amountCents: number
}

type PayableItem = PayableCustomOrderItem | PayableShippingBillItem

const CARDS_PAGE_SIZE = 20
const PAYABLE_PAGE_SIZE = 100
const MAX_PAYABLE_PAGES = 10

function getCardStatusBadge(
  status: PaymentCardEffectiveStatus | string,
  t: (zh: string, en: string) => string
): { tone: 'emerald' | 'blue' | 'amber' | 'zinc'; label: string } {
  switch (status) {
    case 'open':
      return { tone: 'emerald', label: t('待支付', 'Open') }
    case 'processing':
      return { tone: 'blue', label: t('支付处理中', 'Processing') }
    case 'paid':
      return { tone: 'blue', label: t('已支付', 'Paid') }
    case 'expired':
      return { tone: 'amber', label: t('已过期', 'Expired') }
    case 'cancelled':
      return { tone: 'zinc', label: t('已作废', 'Cancelled') }
    default:
      return { tone: 'zinc', label: status }
  }
}

function PaymentCardsContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { permissions, publicStorefrontUrl } = useStaffSession()

  const canCustomCards = permissions.canAccessCustomOrders
  const canShippingBills = permissions.canAccessShippingBills
  const canManualInvoices = permissions.canAccessManualInvoices

  const resolveInitialTab = React.useCallback((): WorkbenchTab => {
    const param = searchParams.get('tab')
    if (param === 'custom-cards' && canCustomCards) return 'custom-cards'
    if (param === 'shipping-bills' && canShippingBills) return 'shipping-bills'
    if (param === 'manual-invoices' && canManualInvoices) return 'manual-invoices'
    if (canCustomCards) return 'custom-cards'
    if (canShippingBills) return 'shipping-bills'
    return 'manual-invoices'
  }, [searchParams, canCustomCards, canShippingBills, canManualInvoices])

  const [activeTab, setActiveTab] = React.useState<WorkbenchTab>(resolveInitialTab)

  React.useEffect(() => {
    const param = searchParams.get('tab')
    if (param === 'custom-cards' && canCustomCards) setActiveTab('custom-cards')
    else if (param === 'shipping-bills' && canShippingBills) setActiveTab('shipping-bills')
    else if (param === 'manual-invoices' && canManualInvoices) setActiveTab('manual-invoices')
  }, [searchParams, canCustomCards, canShippingBills, canManualInvoices])

  const hasAnyTab = canCustomCards || canShippingBills || canManualInvoices

  React.useEffect(() => {
    if (!hasAnyTab) return
    if (activeTab === 'custom-cards' && !canCustomCards) {
      setActiveTab(canShippingBills ? 'shipping-bills' : 'manual-invoices')
    } else if (activeTab === 'shipping-bills' && !canShippingBills) {
      setActiveTab(canCustomCards ? 'custom-cards' : 'manual-invoices')
    } else if (activeTab === 'manual-invoices' && !canManualInvoices) {
      setActiveTab(canCustomCards ? 'custom-cards' : 'shipping-bills')
    }
  }, [hasAnyTab, activeTab, canCustomCards, canShippingBills, canManualInvoices])

  // Context loading state (P1-11: SKU pending / error retry)
  const [context, setContext] = React.useState<WorkbenchContext | null>(null)
  const [contextLoading, setContextLoading] = React.useState(canCustomCards)
  const [contextError, setContextError] = React.useState<string | null>(null)

  // Customer selection
  const [customerInput, setCustomerInput] = React.useState(searchParams.get('email') || '')
  const [customerResults, setCustomerResults] = React.useState<AdminCustomerSummary[]>([])
  const [searchingCustomers, setSearchingCustomers] = React.useState(false)
  const [selectedCustomerEmail, setSelectedCustomerEmail] = React.useState(
    (searchParams.get('email') || '').trim().toLowerCase()
  )
  const [selectedCustomerId, setSelectedCustomerId] = React.useState<string | undefined>(undefined)

  // Payable items (custom orders + unpaid shipping fee bills)
  const [loadingPayables, setLoadingPayables] = React.useState(false)
  const [payablesError, setPayablesError] = React.useState<string | null>(null)
  const [shippingBillsError, setShippingBillsError] = React.useState<string | null>(null)
  const [payablesTruncated, setPayablesTruncated] = React.useState(false)
  const [payablesTotalScanned, setPayablesTotalScanned] = React.useState(0)
  const [payables, setPayables] = React.useState<PayableItem[]>([])
  const [selectedByKey, setSelectedByKey] = React.useState<Record<string, boolean>>({})
  const [amountByKey, setAmountByKey] = React.useState<Record<string, string>>({})
  const [allowDeselect, setAllowDeselect] = React.useState(true)

  // Inline create shipping bill dialog (Tab 1)
  const [inlineBillDialogOpen, setInlineBillDialogOpen] = React.useState(false)

  // Request sequence guards (P1-10), customer-context epoch (R3 P1-2) & coalesced pending auto-select preference (P1-5)
  const customerSeqRef = React.useRef(0)
  const customerContextSeqRef = React.useRef(0)
  const customerAbortRef = React.useRef<AbortController | null>(null)
  const customerSearchSeqRef = React.useRef(0)
  const specSeqRef = React.useRef(0)
  const cardsSeqRef = React.useRef(0)
  const activeCustomerRef = React.useRef<{ email: string; customerId?: string }>({
    email: selectedCustomerEmail,
    customerId: selectedCustomerId,
  })
  activeCustomerRef.current = { email: selectedCustomerEmail, customerId: selectedCustomerId }
  const pendingAutoSelectRef = React.useRef<{
    email: string
    orderId?: string
    billId?: string
    preferredAmountCents?: number | null
  } | null>(null)
  // R2/R3 P1: Persistent explicit draft deposit map keyed by draft orderId (survives same-customer re-search & multi-draft creation)
  const draftDepositByOrderIdRef = React.useRef<
    Map<string, { email: string; customerId?: string; amountCents: number }>
  >(new Map())
  const userEditedOrderIdsRef = React.useRef<Set<string>>(new Set())
  // R2 P1-4: Bind inline shipping-bill creation callback to the dialog's active open session & customer context
  const inlineBillDialogCtxRef = React.useRef<{
    customerContextSeq: number
    email: string
    customerId?: string
  } | null>(null)

  // Reference products & inline draft form with per-field dirty tracking (P1-10 & P1-11)
  // Shipping input intentionally removed: shipping fee upgrades are billed via Shipping Fee Bills.
  const [products, setProducts] = React.useState<AdminProductSummary[]>([])
  const [refProductId, setRefProductId] = React.useState<string>('none')
  const [pricingHint, setPricingHint] = React.useState<string | null>(null)
  const [draftTitle, setDraftTitle] = React.useState('')
  const [draftDepositMajor, setDraftDepositMajor] = React.useState('')
  const [draftTotalMajor, setDraftTotalMajor] = React.useState('')
  const [draftNote, setDraftNote] = React.useState('')
  const [creatingDraft, setCreatingDraft] = React.useState(false)

  const draftDirtyRef = React.useRef<{ title: boolean; deposit: boolean; total: boolean }>({
    title: false,
    deposit: false,
    total: false,
  })
  const autoFilledRef = React.useRef<{
    productId: string | null
    title: string | null
    deposit: string | null
    total: string | null
  }>({
    productId: null,
    title: null,
    deposit: null,
    total: null,
  })

  // Card generation
  const [expiresHours, setExpiresHours] = React.useState('72')
  const [exemptOcean, setExemptOcean] = React.useState(false)
  const [issuingCard, setIssuingCard] = React.useState(false)
  const [issuedCard, setIssuedCard] = React.useState<AdminPaymentCard | null>(null)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)

  // History list with real server pagination & per-card cancel locks
  const [cardsScope, setCardsScope] = React.useState<'all' | 'customer'>('all')
  const [cardsStatus, setCardsStatus] = React.useState<
    'all' | 'open' | 'paid' | 'cancelled' | 'expired'
  >('all')
  const [cardsOffset, setCardsOffset] = React.useState(0)
  const [cards, setCards] = React.useState<AdminPaymentCard[]>([])
  const [cardsCount, setCardsCount] = React.useState(0)
  const [loadingCards, setLoadingCards] = React.useState(canCustomCards)
  const [cardsError, setCardsError] = React.useState<string | null>(null)
  const [cancellingCardIds, setCancellingCardIds] = React.useState<Set<string>>(new Set())

  const customerKey = selectedCustomerId || selectedCustomerEmail || ''
  const itemKey = React.useCallback(
    (targetId: string) => `${customerKey}:${targetId}`,
    [customerKey]
  )

  const resetInlineDraftForm = React.useCallback(() => {
    specSeqRef.current += 1
    setRefProductId('none')
    setPricingHint(null)
    setDraftTitle('')
    setDraftDepositMajor('')
    setDraftTotalMajor('')
    setDraftNote('')
    draftDirtyRef.current = { title: false, deposit: false, total: false }
    autoFilledRef.current = { productId: null, title: null, deposit: null, total: null }
  }, [])

  const clearAutoFilledDraftFields = React.useCallback(() => {
    const prevAuto = autoFilledRef.current
    if (!draftDirtyRef.current.title && prevAuto.title !== null) {
      setDraftTitle(cur => (cur === prevAuto.title ? '' : cur))
    }
    if (!draftDirtyRef.current.deposit && prevAuto.deposit !== null) {
      setDraftDepositMajor(cur => (cur === prevAuto.deposit ? '' : cur))
    }
    if (!draftDirtyRef.current.total && prevAuto.total !== null) {
      setDraftTotalMajor(cur => (cur === prevAuto.total ? '' : cur))
    }
    autoFilledRef.current = { productId: null, title: null, deposit: null, total: null }
  }, [])

  const loadContext = React.useCallback(async () => {
    if (!canCustomCards) return
    setContextLoading(true)
    setContextError(null)
    try {
      const ctx = await adminApi.getCustomContext()
      setContext(ctx)
    } catch (err) {
      setContextError(err instanceof Error ? err.message : 'Failed to load workbench context')
    } finally {
      setContextLoading(false)
    }
  }, [canCustomCards])

  React.useEffect(() => {
    if (!canCustomCards) return
    void loadContext()
    adminApi
      .listProducts({ limit: 30 })
      .then(res => setProducts(res.products || []))
      .catch(() => {})
  }, [canCustomCards, loadContext])

  /**
   * Paginate through ALL pages of:
   * 1) `draft` and `active` custom orders (strictly excluding `shipped`, `completed`, `cancelled`),
   * 2) `unpaid` shipping fee bills (`GET /admin/shipping-fee-bills?customer_email=<email>&status=unpaid&limit=100`).
   * ZERO dependency on `t` / `locale` so language switching never overwrites edited amounts.
   */
  const loadCustomerPayables = React.useCallback(
    async (
      email: string,
      customerIdOverride?: string,
      opts?: {
        autoSelectOrderId?: string
        autoSelectBillId?: string
        preferredAmountCents?: number | null
      }
    ) => {
      if (!canCustomCards) return
      const clean = email.trim().toLowerCase()
      customerAbortRef.current?.abort()
      const seq = ++customerSeqRef.current

      if (!clean) {
        setPayables([])
        setPayablesError(null)
        setShippingBillsError(null)
        setPayablesTruncated(false)
        setPayablesTotalScanned(0)
        setLoadingPayables(false)
        return
      }

      const controller = new AbortController()
      customerAbortRef.current = controller
      setLoadingPayables(true)
      setPayablesError(null)
      setShippingBillsError(null)
      setPayablesTruncated(false)

      const pendingPref =
        pendingAutoSelectRef.current && pendingAutoSelectRef.current.email === clean
          ? pendingAutoSelectRef.current
          : null
      const effectiveAutoSelectOrderId = opts?.autoSelectOrderId ?? pendingPref?.orderId
      const effectiveAutoSelectBillId = opts?.autoSelectBillId ?? pendingPref?.billId
      const effectivePreferredAmountCents =
        opts?.preferredAmountCents !== undefined
          ? opts.preferredAmountCents
          : pendingPref?.preferredAmountCents

      try {
        // 1. Paginate custom orders
        const fetchCustomOrders = async () => {
          const fetchedAll: CustomOrderRecord[] = []
          let offset = 0
          let totalReported = 0
          let truncated = false

          for (let page = 0; page < MAX_PAYABLE_PAGES; page += 1) {
            const res = await adminApi.listCustomOrders(
              { customer_email: clean, limit: PAYABLE_PAGE_SIZE, offset },
              controller.signal
            )
            if (controller.signal.aborted || seq !== customerSeqRef.current) {
              return { orders: fetchedAll, truncated }
            }
            const batch = res.orders || []
            fetchedAll.push(...batch)
            totalReported = res.count ?? fetchedAll.length
            offset += batch.length
            if (batch.length === 0 || offset >= totalReported) break
            if (page === MAX_PAYABLE_PAGES - 1 && offset < totalReported) {
              truncated = true
            }
          }
          return { orders: fetchedAll, truncated }
        }

        // 2. Paginate unpaid shipping fee bills (P2-2: NEVER swallow errors silently — surface incomplete-results error!)
        const fetchUnpaidBills = async (): Promise<{
          bills: ShippingFeeBillDTO[]
          truncated: boolean
          error: string | null
        }> => {
          const fetchedBills: ShippingFeeBillDTO[] = []
          let offset = 0
          let totalReported = 0
          let truncated = false
          try {
            for (let page = 0; page < MAX_PAYABLE_PAGES; page += 1) {
              const res = await adminApi.listShippingFeeBills(
                { customer_email: clean, status: 'unpaid', limit: PAYABLE_PAGE_SIZE, offset },
                controller.signal
              )
              if (controller.signal.aborted || seq !== customerSeqRef.current) {
                return { bills: fetchedBills, truncated, error: null }
              }
              const batch = res.bills || []
              fetchedBills.push(...batch)
              totalReported = res.count ?? fetchedBills.length
              offset += batch.length
              if (batch.length === 0 || offset >= totalReported) break
              if (page === MAX_PAYABLE_PAGES - 1 && offset < totalReported) {
                truncated = true
              }
            }
            return { bills: fetchedBills, truncated, error: null }
          } catch (err) {
            if (controller.signal.aborted || seq !== customerSeqRef.current) {
              return { bills: fetchedBills, truncated, error: null }
            }
            return {
              bills: fetchedBills,
              truncated,
              error:
                err instanceof Error
                  ? err.message
                  : 'Failed to load unpaid shipping fee bills',
            }
          }
        }

        const [ordersRes, billsRes] = await Promise.all([fetchCustomOrders(), fetchUnpaidBills()])
        if (controller.signal.aborted || seq !== customerSeqRef.current) return

        const seenOrders = new Set<string>()
        const eligibleOrders: PayableCustomOrderItem[] = []
        for (const o of ordersRes.orders) {
          if (seenOrders.has(o.id)) continue
          seenOrders.add(o.id)
          if (o.status !== 'draft' && o.status !== 'active') continue
          const totalCents = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
          const netPaidCents = computeNetPaidCents(o.paid_total_cents, o.refunded_total_cents)
          const remainingNetCents = Math.max(0, totalCents - netPaidCents)
          if (remainingNetCents <= 0) continue
          eligibleOrders.push({
            kind: 'custom_order',
            targetId: o.id,
            orderId: o.id,
            orderNo: o.order_no,
            customerId: o.customer_id,
            customerEmail: o.customer_email,
            currencyCode: (o.currency_code || 'usd').toLowerCase(),
            title: o.title,
            status: o.status,
            isDraft: o.status === 'draft',
            netPaidCents,
            refundedCents: o.refunded_total_cents || 0,
            totalCents,
            remainingNetCents,
          })
        }

        const seenBills = new Set<string>()
        const eligibleBills: PayableShippingBillItem[] = []
        for (const b of billsRes.bills) {
          if (seenBills.has(b.id) || b.status !== 'unpaid') continue
          seenBills.add(b.id)
          if (b.amount_cents <= 0) continue
          eligibleBills.push({
            kind: 'shipping_fee_bill',
            targetId: b.id,
            billId: b.id,
            billNo: b.bill_no,
            customerId: b.customer_id,
            customerEmail: b.customer_email,
            currencyCode: (b.currency_code || 'usd').toLowerCase(),
            sourceOrderType: b.source_order_type,
            sourceOrderNo: b.source_order_no,
            originalShippingMethod: b.original_shipping_method,
            requestedShippingMethod: b.requested_shipping_method,
            amountCents: b.amount_cents,
          })
        }

        const combined: PayableItem[] = [...eligibleOrders, ...eligibleBills]
        const keyPrefix = customerIdOverride || selectedCustomerId || clean
        setPayables(combined)
        setShippingBillsError(billsRes.error)
        setPayablesTruncated(ordersRes.truncated || billsRes.truncated)
        setPayablesTotalScanned(ordersRes.orders.length + billsRes.bills.length)

        // Consume pendingAutoSelectRef ONLY now that load succeeded without being aborted
        // AND the expected newly created order/bill (if any) was observed in this payload!
        const observedPendingTarget =
          !pendingPref ||
          (pendingPref.orderId
            ? eligibleOrders.some(o => o.orderId === pendingPref.orderId)
            : pendingPref.billId
              ? eligibleBills.some(b => b.billId === pendingPref.billId)
              : true)
        if (pendingPref && observedPendingTarget && pendingAutoSelectRef.current === pendingPref) {
          pendingAutoSelectRef.current = null
        }

        const activeCustomerId = customerIdOverride || selectedCustomerId || null
        setSelectedByKey(prev => {
          const next = { ...prev }
          for (const item of combined) {
            const k = `${keyPrefix}:${item.targetId}`
            const matchesActiveCustomerId =
              !activeCustomerId || !item.customerId || item.customerId === activeCustomerId
            if (item.kind === 'custom_order') {
              if (effectiveAutoSelectOrderId === item.orderId && matchesActiveCustomerId) {
                next[k] = true
              } else if (next[k] === undefined) {
                next[k] = matchesActiveCustomerId && (item.isDraft || item.refundedCents === 0)
              }
            } else {
              if (effectiveAutoSelectBillId === item.billId && matchesActiveCustomerId) {
                next[k] = true
              } else if (next[k] === undefined) {
                next[k] = matchesActiveCustomerId
              }
            }
          }
          return next
        })

        // R2/R3 P1: Apply explicit draft deposit preserved by draft orderId whenever user has not manually edited it.
        // Keep entries in draftDepositByOrderIdRef until switching to a genuinely different customer (or manual edit),
        // so same-customer re-searches, keyPrefix transitions, and multi-draft creation NEVER fall back to full total!
        setAmountByKey(prev => {
          const next = { ...prev }
          for (const item of eligibleOrders) {
            const k = `${keyPrefix}:${item.orderId}`
            const savedDraft = draftDepositByOrderIdRef.current.get(item.orderId)
            const hasSavedDraftDeposit =
              savedDraft &&
              savedDraft.email === clean &&
              savedDraft.amountCents > 0 &&
              !userEditedOrderIdsRef.current.has(item.orderId)
            if (hasSavedDraftDeposit) {
              next[k] = formatCentsToInput(savedDraft.amountCents)
            } else if (
              effectiveAutoSelectOrderId === item.orderId &&
              effectivePreferredAmountCents &&
              effectivePreferredAmountCents > 0 &&
              !userEditedOrderIdsRef.current.has(item.orderId)
            ) {
              next[k] = formatCentsToInput(effectivePreferredAmountCents)
            } else if (next[k] === undefined) {
              next[k] = formatCentsToInput(item.remainingNetCents)
            }
          }
          return next
        })
      } catch (err) {
        if (controller.signal.aborted || seq !== customerSeqRef.current) return
        setPayables([])
        setPayablesError(err instanceof Error ? err.message : 'Failed to load customer payables')
      } finally {
        if (seq === customerSeqRef.current) setLoadingPayables(false)
      }
    },
    [canCustomCards, selectedCustomerId]
  )

  React.useEffect(() => {
    if (canCustomCards && selectedCustomerEmail) {
      void loadCustomerPayables(selectedCustomerEmail, selectedCustomerId)
    }
    return () => {
      customerAbortRef.current?.abort()
    }
  }, [canCustomCards, selectedCustomerEmail, selectedCustomerId, loadCustomerPayables])

  const loadCards = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!canCustomCards) return { ok: true }
    const seq = ++cardsSeqRef.current
    setLoadingCards(true)
    setCardsError(null)
    try {
      const res = await adminApi.listPaymentCards({
        ...(cardsScope === 'customer' && selectedCustomerEmail
          ? { customer_email: selectedCustomerEmail }
          : {}),
        ...(cardsStatus !== 'all' ? { status: cardsStatus } : {}),
        limit: CARDS_PAGE_SIZE,
        offset: cardsOffset,
      })
      if (seq !== cardsSeqRef.current) return { ok: true }
      setCards(res.payment_cards || [])
      setCardsCount(res.count ?? (res.payment_cards || []).length)
      return { ok: true }
    } catch (err) {
      if (seq !== cardsSeqRef.current) return { ok: false, error: 'stale' }
      const msg = err instanceof Error ? err.message : 'Failed to load payment cards'
      setCards([])
      setCardsCount(0)
      setCardsError(msg)
      return { ok: false, error: msg }
    } finally {
      if (seq === cardsSeqRef.current) setLoadingCards(false)
    }
  }, [canCustomCards, cardsScope, cardsStatus, cardsOffset, selectedCustomerEmail])

  React.useEffect(() => {
    if (canCustomCards) void loadCards()
  }, [canCustomCards, loadCards])

  const switchActiveCustomer = (
    email: string,
    id?: string,
    opts?: {
      autoSelectOrderId?: string
      autoSelectBillId?: string
      preferredAmountCents?: number | null
    }
  ) => {
    const clean = email.trim().toLowerCase()
    const incomingId = id?.trim() || undefined
    const prevEmail = activeCustomerRef.current.email
    const prevId = activeCustomerRef.current.customerId
    // If re-searching the SAME email without a resolved customer_id, preserve current selectedCustomerId
    // so keyPrefix stays stable and in-flight draft deposit preferences are never dropped.
    const normalizedId = incomingId ?? (clean === prevEmail ? prevId : undefined)
    const isSameCustomer =
      clean === prevEmail &&
      ((normalizedId && normalizedId === prevId) || (!normalizedId && !prevId))
    const isDifferentCustomer = Boolean(
      prevEmail &&
        (clean !== prevEmail || (incomingId && prevId && incomingId !== prevId))
    )

    setCustomerInput(clean)
    setCustomerResults([])

    if (opts?.autoSelectOrderId || opts?.autoSelectBillId) {
      pendingAutoSelectRef.current = {
        email: clean,
        orderId: opts.autoSelectOrderId,
        billId: opts.autoSelectBillId,
        preferredAmountCents: opts.preferredAmountCents,
      }
    } else if (isDifferentCustomer) {
      pendingAutoSelectRef.current = null
    }

    if (isSameCustomer) {
      void loadCustomerPayables(clean, normalizedId ?? prevId, opts)
      return
    }

    if (isDifferentCustomer) {
      // Switching to a genuinely different customer: bump context epoch & clear previous customer's draft deposit map
      customerContextSeqRef.current += 1
      draftDepositByOrderIdRef.current.clear()
      userEditedOrderIdsRef.current.clear()
      setIssuedCard(null)
      setExemptOcean(false)
      resetInlineDraftForm()
    }
    customerAbortRef.current?.abort()
    customerSeqRef.current += 1
    activeCustomerRef.current = { email: clean, customerId: normalizedId }
    setPayables([])
    setPayablesError(null)
    setShippingBillsError(null)
    setPayablesTruncated(false)
    setSelectedCustomerEmail(clean)
    setSelectedCustomerId(normalizedId)
    setCardsOffset(0)
  }

  const handleSearchCustomers = async () => {
    const q = customerInput.trim()
    if (!q) return
    const seq = ++customerSearchSeqRef.current
    setSearchingCustomers(true)
    try {
      const res = await adminApi.listCustomers({ q, limit: 8 })
      if (seq !== customerSearchSeqRef.current) return
      const list = res.customers || []
      setCustomerResults(list)
      if (q.includes('@') && list.length === 0) {
        switchActiveCustomer(q, undefined)
      }
    } catch {
      if (seq !== customerSearchSeqRef.current) return
      if (q.includes('@')) {
        switchActiveCustomer(q, undefined)
      }
    } finally {
      if (seq === customerSearchSeqRef.current) setSearchingCustomers(false)
    }
  }

  const handleRefProductChange = async (productId: string) => {
    const seq = ++specSeqRef.current
    const startCustomerCtxSeq = customerContextSeqRef.current
    const prevAuto = { ...autoFilledRef.current }

    setRefProductId(productId)
    setPricingHint(null)

    if (productId === 'none') {
      clearAutoFilledDraftFields()
      return
    }

    if (!draftDirtyRef.current.deposit && prevAuto.deposit !== null) {
      setDraftDepositMajor(cur => (cur === prevAuto.deposit ? '' : cur))
    }
    if (!draftDirtyRef.current.total && prevAuto.total !== null) {
      setDraftTotalMajor(cur => (cur === prevAuto.total ? '' : cur))
    }

    const prod = products.find(p => p.id === productId)
    let autoTitle: string | null = null
    if (prod && !draftDirtyRef.current.title) {
      setDraftTitle(prod.title)
      autoTitle = prod.title
    }
    autoFilledRef.current = {
      productId,
      title: autoTitle,
      deposit: null,
      total: null,
    }

    try {
      const specRes = await adminApi.getProductPricingSpec(productId)
      if (seq !== specSeqRef.current || startCustomerCtxSeq !== customerContextSeqRef.current) return
      const rp = specRes.resolved_pricing
      if (rp?.pricing_mode === 'custom_quote') {
        let autoDeposit: string | null = null
        let autoTotal: string | null = null
        if (rp.deposit_cents && !draftDirtyRef.current.deposit) {
          const val = formatCentsToInput(rp.deposit_cents)
          setDraftDepositMajor(val)
          autoDeposit = val
        }
        const est = rp.estimated_total_min_cents ?? rp.estimated_total_max_cents
        if (est && !draftDirtyRef.current.total) {
          const val = formatCentsToInput(est)
          setDraftTotalMajor(val)
          autoTotal = val
        }
        autoFilledRef.current = {
          productId,
          title: autoFilledRef.current.title,
          deposit: autoDeposit,
          total: autoTotal,
        }
        setPricingHint(
          `${formatMoney(rp.deposit_cents, rp.currency_code)} / ${formatMoney(rp.estimated_total_min_cents, rp.currency_code)}–${formatMoney(rp.estimated_total_max_cents, rp.currency_code)}`
        )
      } else {
        const snap = { ...autoFilledRef.current }
        if (!draftDirtyRef.current.deposit && snap.deposit !== null) {
          setDraftDepositMajor(cur => (cur === snap.deposit ? '' : cur))
        }
        if (!draftDirtyRef.current.total && snap.total !== null) {
          setDraftTotalMajor(cur => (cur === snap.total ? '' : cur))
        }
        autoFilledRef.current = {
          productId,
          title: snap.title,
          deposit: null,
          total: null,
        }
        setPricingHint(null)
      }
    } catch {
      if (seq === specSeqRef.current) setPricingHint(null)
    }
  }

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault()
    const targetEmail = (selectedCustomerEmail || customerInput).trim().toLowerCase()
    if (!targetEmail || !targetEmail.includes('@')) {
      toast.error(t('请先选择或输入有效的客户邮箱', 'Select or enter a valid customer email first'))
      return
    }
    if (!draftTitle.trim()) {
      toast.error(t('请输入定制项目标题', 'Custom item title is required'))
      return
    }
    const totalCents = parseMajorToCents(draftTotalMajor)
    if (totalCents === null) {
      toast.error(t('请输入合法的预估商品总价', 'Enter a valid estimated product total'))
      return
    }

    const depositRaw = draftDepositMajor.trim()
    const manualDepositCents = depositRaw === '' ? null : parseMajorToCents(depositRaw)
    if (depositRaw !== '' && manualDepositCents === null) {
      toast.error(t('首付/定金金额格式不合法', 'Invalid deposit amount'))
      return
    }
    if (manualDepositCents !== null && manualDepositCents > totalCents) {
      toast.error(
        t('首付/定金金额不能大于预估商品总价', 'Deposit cannot exceed estimated product total')
      )
      return
    }

    const submitCustomerCtxSeq = customerContextSeqRef.current
    setCreatingDraft(true)
    try {
      const created: CustomOrderRecord & { intended_deposit_cents?: number | null } =
        await adminApi.createCustomDraft({
          customer_email: targetEmail,
          ...(selectedCustomerId ? { customer_id: selectedCustomerId } : {}),
          title: draftTitle.trim(),
          estimated_product_total_cents: totalCents,
          shipping_fee_cents: 0,
          ...(manualDepositCents !== null ? { intended_deposit_cents: manualDepositCents } : {}),
          ...(context?.default_sku ? { sku: context.default_sku } : {}),
          specs:
            refProductId !== 'none'
              ? { reference_product_id: refProductId, note: draftNote.trim() || undefined }
              : draftNote.trim()
                ? { note: draftNote.trim() }
                : undefined,
          ...(draftNote.trim() ? { note: draftNote.trim() } : {}),
        })

      const createdEmail = created.customer_email.trim().toLowerCase()
      const curCustomer = activeCustomerRef.current
      const stillSameCustomer =
        submitCustomerCtxSeq === customerContextSeqRef.current &&
        (!curCustomer.email ||
          (curCustomer.email === createdEmail &&
            (!curCustomer.customerId ||
              !created.customer_id ||
              curCustomer.customerId === created.customer_id)))

      if (!stillSameCustomer) {
        toast.info(
          t(
            `已为 ${created.customer_email} 创建草稿 ${created.order_no}（当前已切换其他客户）`,
            `Created draft ${created.order_no} for ${created.customer_email}`
          )
        )
        return
      }

      const preferredChargeCents =
        manualDepositCents ??
        created.intended_deposit_cents ??
        (created.product_total_cents || totalCents)

      const createdCustomerId = created.customer_id || curCustomer.customerId
      if (preferredChargeCents > 0) {
        draftDepositByOrderIdRef.current.set(created.id, {
          email: createdEmail,
          customerId: createdCustomerId,
          amountCents: preferredChargeCents,
        })
        // R3 P1: Immediately apply explicit deposit even if an interleaved same-customer GET
        // already loaded this draft with default full total while POST was in flight!
        if (!userEditedOrderIdsRef.current.has(created.id)) {
          const formatted = formatCentsToInput(preferredChargeCents)
          const targetKey = `${createdCustomerId || createdEmail}:${created.id}`
          const currentKey = `${curCustomer.customerId || curCustomer.email || createdEmail}:${created.id}`
          setAmountByKey(prev => ({
            ...prev,
            [targetKey]: formatted,
            ...(currentKey !== targetKey ? { [currentKey]: formatted } : {}),
          }))
        }
      }
      resetInlineDraftForm()
      toast.success(
        t(
          `已新建轻量定制草稿 ${created.order_no} 并自动勾选`,
          `Created custom draft ${created.order_no} and selected it`
        )
      )
      // P1-4, P1-5, R2/R3 P1: Route through unified switchActiveCustomer; persistent draftDepositByOrderIdRef
      // retains the explicit deposit across same-customer re-search, concurrent POST, and multi-draft creation!
      switchActiveCustomer(createdEmail, createdCustomerId, {
        autoSelectOrderId: created.id,
        preferredAmountCents: preferredChargeCents,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('创建定制草稿失败', 'Failed to create draft'))
    } finally {
      setCreatingDraft(false)
    }
  }

  const handleOpenInlineBillDialog = () => {
    inlineBillDialogCtxRef.current = {
      customerContextSeq: customerContextSeqRef.current,
      email: selectedCustomerEmail,
      customerId: selectedCustomerId,
    }
    setInlineBillDialogOpen(true)
  }

  const handleInlineBillDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      inlineBillDialogCtxRef.current = null
    }
    setInlineBillDialogOpen(nextOpen)
  }

  const handleInlineShippingBillCreated = (bill: ShippingFeeBillDTO) => {
    // R2 P1-4: Only update active customer payables if the dialog stayed open on the SAME customer context!
    const ctx = inlineBillDialogCtxRef.current
    if (
      !ctx ||
      ctx.customerContextSeq !== customerContextSeqRef.current ||
      ctx.email !== activeCustomerRef.current.email ||
      ctx.customerId !== activeCustomerRef.current.customerId
    ) {
      return
    }
    const cleanEmail = bill.customer_email.trim().toLowerCase()
    const targetCustomerId =
      bill.customer_id || (cleanEmail === selectedCustomerEmail ? selectedCustomerId : undefined)
    // P1-4: Always route through unified switchActiveCustomer so switching customer clears old card/draft/exemption!
    switchActiveCustomer(cleanEmail, targetCustomerId, {
      autoSelectBillId: bill.id,
    })
  }

  const selectedItems = React.useMemo(
    () => payables.filter(p => selectedByKey[itemKey(p.targetId)] === true),
    [payables, selectedByKey, itemKey]
  )

  const selectedBreakdown = React.useMemo(() => {
    let totalCents = 0
    let hasInvalid = false
    const currencies = new Set<string>()
    const customerIds = new Set<string>()
    const customerEmails = new Set<string>()
    let activeCustomerMismatch = false

    const activeEmail = selectedCustomerEmail.trim().toLowerCase()
    const activeId = selectedCustomerId?.trim() || null

    for (const item of selectedItems) {
      currencies.add(item.currencyCode)
      const itemEmail = (item.customerEmail || '').trim().toLowerCase()
      if (item.customerId) customerIds.add(item.customerId)
      if (itemEmail) customerEmails.add(itemEmail)
      // P1-4: Verify EVERY selected item matches the active customer's email AND known customer_id!
      if (activeEmail && itemEmail && itemEmail !== activeEmail) {
        activeCustomerMismatch = true
      }
      if (activeId && item.customerId && item.customerId !== activeId) {
        activeCustomerMismatch = true
      }
      if (item.kind === 'shipping_fee_bill') {
        totalCents += item.amountCents
      } else {
        const parsed = parseMajorToCents(amountByKey[itemKey(item.orderId)] ?? '')
        if (parsed === null || parsed > item.remainingNetCents) {
          hasInvalid = true
        } else {
          totalCents += parsed
        }
      }
    }

    const currencyMismatch = currencies.size > 1
    const customerMismatch = activeCustomerMismatch || customerIds.size > 1 || customerEmails.size > 1
    const cardCurrency = selectedItems[0]?.currencyCode || 'usd'

    return { totalCents, hasInvalid, currencyMismatch, customerMismatch, cardCurrency }
  }, [selectedItems, amountByKey, itemKey, selectedCustomerEmail, selectedCustomerId])

  const oceanPolicy = context?.ocean_policy
  const oceanPolicyEnabled = oceanPolicy?.enabled === true
  const oceanLimitCents = oceanPolicy?.limit_cents ?? 100_000
  const oceanPolicyCurrency = (oceanPolicy?.currency_code || 'usd').toLowerCase()
  const oceanCurrencyMismatch =
    oceanPolicyEnabled &&
    selectedBreakdown.totalCents > 0 &&
    selectedBreakdown.cardCurrency !== oceanPolicyCurrency
  const isOverOrAtOceanLimit =
    oceanPolicyEnabled &&
    selectedBreakdown.totalCents > 0 &&
    (oceanCurrencyMismatch || selectedBreakdown.totalCents >= oceanLimitCents)

  const handleIssueCard = async () => {
    if (loadingPayables || !selectedCustomerEmail) return
    if (selectedItems.length === 0) {
      toast.error(t('请至少勾选一项待付款项', 'Select at least one payable item'))
      return
    }
    if (selectedBreakdown.customerMismatch) {
      toast.error(t('不能跨客户合并生成同一张收款卡片', 'Cannot combine items from different customers'))
      return
    }
    if (selectedBreakdown.currencyMismatch) {
      toast.error(t('不能跨币种合并生成同一张收款卡片', 'Cannot combine items with different currencies'))
      return
    }
    if (selectedBreakdown.hasInvalid) {
      toast.error(t('部分勾选项金额无效或超过剩余净应收余额', 'Invalid amount or exceeds remaining net balance'))
      return
    }

    const builtItems = selectedItems.map(item => {
      if (item.kind === 'shipping_fee_bill') {
        // Strictly OMIT amount_cents and suggested_amount_cents per contract
        return buildShippingBillPaymentCardItem(item.billId, allowDeselect)
      }
      const amountCents = parseMajorToCents(amountByKey[itemKey(item.orderId)] ?? '')!
      const itemKind: Exclude<PaymentCardItemKind, 'shipping_fee_bill'> = item.isDraft
        ? 'new_draft_deposit'
        : amountCents === item.remainingNetCents
          ? 'active_order_balance'
          : 'active_order_installment'
      return {
        target_type: (item.isDraft ? 'custom_draft' : 'custom_order') as
          | 'custom_draft'
          | 'custom_order',
        custom_order_id: item.orderId,
        suggested_amount_cents: amountCents,
        item_kind: itemKind,
        allow_customer_deselect: allowDeselect,
        label: `${item.orderNo} · ${item.title}`,
      }
    })

    const hours = Math.max(1, Number(expiresHours) || 72)
    const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString()
    const submitSeq = customerSeqRef.current
    const resolvedCustomerId =
      selectedCustomerId || selectedItems.find(i => i.customerId)?.customerId
    const resolvedEmail = selectedCustomerEmail.trim().toLowerCase()

    setIssuingCard(true)
    try {
      const card = await adminApi.createPaymentCard({
        customer_email: resolvedEmail,
        ...(resolvedCustomerId ? { customer_id: resolvedCustomerId } : {}),
        currency_code: selectedBreakdown.cardCurrency,
        expires_at: expiresAt,
        ...(isOverOrAtOceanLimit && exemptOcean && context?.actor.can_exempt_ocean
          ? { request_ocean_limit_exemption: true }
          : {}),
        items: builtItems,
      })
      if (submitSeq !== customerSeqRef.current) return
      setIssuedCard(card)
      setExemptOcean(false)
      toast.success(t(`已生成收款卡片 ${card.card_no}`, `Payment card ${card.card_no} issued`))
      setCardsOffset(0)
      const reloadRes = await loadCards()
      if (!reloadRes.ok) {
        toast.warning(
          t('卡片已生成，但历史列表刷新失败，请手动刷新。', 'Card issued, but history refresh failed.')
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('生成收款卡片失败', 'Failed to issue card'))
    } finally {
      setIssuingCard(false)
    }
  }

  const handleCopy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedId(id)
      toast.success(t('收款链接已复制到剪贴板', 'Payment link copied'))
      setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 2000)
    } catch {
      toast.info(url)
    }
  }

  const handleCancelCard = async (card: AdminPaymentCard) => {
    if (cancellingCardIds.has(card.id)) return
    setCancellingCardIds(prev => new Set(prev).add(card.id))
    try {
      await adminApi.cancelPaymentCard(card.id)
      toast.success(t(`已作废收款卡片 ${card.card_no}`, `Cancelled ${card.card_no}`))
      if (issuedCard?.id === card.id) setIssuedCard(null)
      const reloadRes = await loadCards()
      if (!reloadRes.ok) {
        toast.warning(
          t('作废已成功，但列表刷新失败，请手动刷新。', 'Cancelled, but list refresh failed.')
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('作废失败', 'Failed to cancel card'))
    } finally {
      setCancellingCardIds(prev => {
        const next = new Set(prev)
        next.delete(card.id)
        return next
      })
    }
  }

  const issuedShare = issuedCard
    ? buildPaymentCardShareTarget(issuedCard, context?.storefront_origin, publicStorefrontUrl)
    : null

  if (!hasAnyTab) {
    return (
      <Card className="max-w-xl" data-testid="payment-workbench-denied">
        <CardHeader>
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无收款与账单访问权限', 'Payment & Billing Access Denied')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '需要 custom-orders、orders 或 invoices 页面权限才可访问本工作台。',
              'Requires custom-orders, orders, or invoices permission.'
            )}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('收款与账单工作台', 'Payment & Billing Workbench')}
        </h1>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={v => setActiveTab(v as WorkbenchTab)}
        className="space-y-5"
      >
        <TabsList data-testid="payment-workbench-tabs">
          {canCustomCards && (
            <TabsTrigger value="custom-cards" data-testid="tab-custom-cards" className="gap-1.5">
              <CreditCard className="h-3.5 w-3.5" />
              <span>{t('定制收款 & 支付卡片', 'Custom & Payment Cards')}</span>
            </TabsTrigger>
          )}
          {canShippingBills && (
            <TabsTrigger value="shipping-bills" data-testid="tab-shipping-bills" className="gap-1.5">
              <Truck className="h-3.5 w-3.5" />
              <span>{t('物流账单管理', 'Shipping Bills')}</span>
            </TabsTrigger>
          )}
          {canManualInvoices && (
            <TabsTrigger value="manual-invoices" data-testid="tab-manual-invoices" className="gap-1.5">
              <FileText className="h-3.5 w-3.5" />
              <span>{t('人工支付账单', 'Manual Invoices')}</span>
            </TabsTrigger>
          )}
        </TabsList>

        {/* TAB 1: Custom Orders & Payment Cards */}
        {canCustomCards && (
          <TabsContent value="custom-cards" className="space-y-6 mt-0">
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* Left 7 Cols */}
              <div className="space-y-5 xl:col-span-7">
                {/* Step 1: Select Customer */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm">
                      {t('1. 选择或定位客户', '1. Select Customer')}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input
                          value={customerInput}
                          onChange={e => {
                            customerSearchSeqRef.current += 1
                            setSearchingCustomers(false)
                            setCustomerInput(e.target.value)
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleSearchCustomers()
                            }
                          }}
                          placeholder="marcus.j@gmail.com"
                          className="pl-8"
                          data-testid="card-customer-search-input"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleSearchCustomers()}
                        disabled={searchingCustomers}
                        data-testid="card-customer-search-btn"
                      >
                        {searchingCustomers ? t('查询中...', 'Searching...') : t('定位客户', 'Lookup')}
                      </Button>
                    </div>

                    {customerResults.length > 0 && (
                      <div className="rounded-lg border border-border divide-y divide-border bg-muted/40">
                        {customerResults.map(c => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => switchActiveCustomer(c.email, c.id)}
                            data-testid={`customer-option-${c.email}`}
                            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-card cursor-pointer"
                          >
                            <div>
                              <div className="font-medium text-foreground">{c.email}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {[c.first_name, c.last_name].filter(Boolean).join(' ') || c.id}
                              </div>
                            </div>
                            <Badge variant="outline">{t('选择', 'Select')}</Badge>
                          </button>
                        ))}
                      </div>
                    )}

                    {selectedCustomerEmail && (
                      <div
                        className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                        data-testid="selected-customer-banner"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                          <span>
                            {t('当前客户：', 'Selected: ')}
                            {selectedCustomerEmail}
                          </span>
                        </span>
                        <span className="text-[11px] text-emerald-700 dark:text-emerald-300 tabular-nums">
                          {t(`${payables.length} 项可收`, `${payables.length} payable`)}
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Step 2: Payable Custom Drafts, Active Orders & Unpaid Shipping Bills */}
                <Card>
                  <CardHeader className="pb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <CardTitle className="text-sm">
                      {t('2. 勾选待付项目（定制单 / 物流账单）', '2. Select Payable Orders & Shipping Bills')}
                    </CardTitle>
                    <div className="flex items-center gap-3 flex-wrap">
                      {canShippingBills && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          onClick={handleOpenInlineBillDialog}
                          data-testid="tab1-create-shipping-bill-btn"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>{t('创建物流账单', 'New Shipping Bill')}</span>
                        </Button>
                      )}
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                        <Checkbox
                          checked={allowDeselect}
                          onCheckedChange={c => setAllowDeselect(c === true)}
                        />
                        <span>{t('允许客户取消勾选单项', 'Allow customer deselect')}</span>
                      </label>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {payablesTruncated && (
                      <Alert variant="warning">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>{t('客户历史订单较多，已展示前段范围', 'Partial Customer Order Scan')}</AlertTitle>
                        <AlertDescription>
                          {t(
                            `已扫描前 ${payablesTotalScanned} 条记录，仍有更早记录未加载。`,
                            `Scanned first ${payablesTotalScanned} records; older records were not loaded.`
                          )}
                        </AlertDescription>
                      </Alert>
                    )}

                    {shippingBillsError && (
                      <Alert variant="warning" data-testid="payables-shipping-bills-error">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>
                          {t('物流账单加载不完整', 'Shipping Bills Load Incomplete')}
                        </AlertTitle>
                        <AlertDescription className="flex items-center justify-between gap-2">
                          <span>
                            {t(
                              `未支付物流账单查询失败（${shippingBillsError}），当前列表可能缺少待付物流账单。`,
                              `Failed to load unpaid shipping bills (${shippingBillsError}); list may be incomplete.`
                            )}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="bg-background shrink-0"
                            onClick={() =>
                              void loadCustomerPayables(selectedCustomerEmail, selectedCustomerId)
                            }
                            data-testid="payables-shipping-bills-retry-btn"
                          >
                            {t('重试', 'Retry')}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    )}

                    {loadingPayables ? (
                      <div className="space-y-2">
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-14 w-full" />
                      </div>
                    ) : payablesError ? (
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>{t('加载待付款项失败', 'Failed to Load Payables')}</AlertTitle>
                        <AlertDescription className="flex items-center justify-between gap-2">
                          <span>{payablesError}</span>
                          <Button
                            variant="outline"
                            size="sm"
                            className="bg-background"
                            onClick={() =>
                              void loadCustomerPayables(selectedCustomerEmail, selectedCustomerId)
                            }
                          >
                            {t('重试', 'Retry')}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    ) : payables.length === 0 ? (
                      shippingBillsError ? null : (
                        <div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                          {selectedCustomerEmail
                            ? t(
                                '该客户暂无可收款项目，可在下方新建定制草稿或创建物流账单。',
                                'No eligible payable items. Create a custom draft or shipping bill.'
                              )
                            : t('请先选择客户邮箱。', 'Select a customer above first.')}
                        </div>
                      )
                    ) : (
                      <div className="space-y-2.5" data-testid="payables-list">
                        {payables.map(item => {
                          const k = itemKey(item.targetId)
                          const checked = selectedByKey[k] === true

                          if (item.kind === 'shipping_fee_bill') {
                            return (
                              <div
                                key={item.billId}
                                data-testid={`payable-shipping-bill-${item.billNo}`}
                                className="rounded-xl border border-blue-200/80 dark:border-blue-900/60 p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-card"
                              >
                                <div className="flex items-start gap-3 min-w-0">
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={c =>
                                      setSelectedByKey(prev => ({ ...prev, [k]: c === true }))
                                    }
                                    data-testid={`payable-check-${item.billNo}`}
                                    className="mt-0.5"
                                  />
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-xs font-semibold tabular-nums">
                                        {item.billNo}
                                      </span>
                                      <Badge variant="info" className="text-[10px]">
                                        {t('物流账单', 'Shipping Bill')}
                                      </Badge>
                                      <Badge variant="outline" className="text-[10px]">
                                        {translateSourceOrderType(item.sourceOrderType, locale)} ·{' '}
                                        {item.sourceOrderType === 'native_order'
                                          ? `#${item.sourceOrderNo}`
                                          : item.sourceOrderNo}
                                      </Badge>
                                      <Badge variant="muted" className="uppercase text-[10px]">
                                        {item.currencyCode}
                                      </Badge>
                                    </div>
                                    <div className="text-xs font-medium text-foreground truncate">
                                      {item.originalShippingMethod
                                        ? `${item.originalShippingMethod} → ${item.requestedShippingMethod}`
                                        : item.requestedShippingMethod}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                                  <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2.5 py-1 text-xs font-semibold tabular-nums text-foreground">
                                    <Lock className="h-3 w-3 text-muted-foreground" />
                                    <span>{formatMoney(item.amountCents, item.currencyCode)}</span>
                                  </span>
                                </div>
                              </div>
                            )
                          }

                          const amountVal = amountByKey[k] ?? ''
                          return (
                            <div
                              key={item.orderId}
                              className="rounded-xl border border-border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-card"
                            >
                              <div className="flex items-start gap-3 min-w-0">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={c =>
                                    setSelectedByKey(prev => ({ ...prev, [k]: c === true }))
                                  }
                                  data-testid={`payable-check-${item.orderNo}`}
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs font-semibold tabular-nums">
                                      {item.orderNo}
                                    </span>
                                    <Badge variant={item.isDraft ? 'secondary' : 'outline'}>
                                      {item.isDraft ? t('定制草稿', 'Draft') : t('进行中定制单', 'Active')}
                                    </Badge>
                                    <Badge variant="muted" className="uppercase text-[10px]">
                                      {item.currencyCode}
                                    </Badge>
                                    {item.refundedCents > 0 && (
                                      <Badge variant="warning" className="text-[10px]">
                                        {t('含退款记录 · 请核对收款资格', 'Has refund · verify eligibility')}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="text-xs font-medium text-foreground truncate">
                                    {item.title}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground tabular-nums">
                                    {t('净收', 'Net Paid')}{' '}
                                    {formatMoney(item.netPaidCents, item.currencyCode)} /{' '}
                                    {formatMoney(item.totalCents, item.currencyCode)} ·{' '}
                                    {t('剩余净差额', 'Net Balance')}{' '}
                                    {formatMoney(item.remainingNetCents, item.currencyCode)}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                                <Label className="text-[11px] text-muted-foreground whitespace-nowrap">
                                  {t('本次收款', 'Charge')} ({item.currencyCode.toUpperCase()})
                                </Label>
                                <Input
                                  value={amountVal}
                                  onChange={e => {
                                    userEditedOrderIdsRef.current.add(item.orderId)
                                    draftDepositByOrderIdRef.current.delete(item.orderId)
                                    setAmountByKey(prev => ({ ...prev, [k]: e.target.value }))
                                  }}
                                  className="w-28 h-8 text-xs tabular-nums"
                                  data-testid={`payable-amount-${item.orderNo}`}
                                />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Step 3: Inline Lightweight Custom Draft (Shipping input removed) */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-sm flex items-center gap-1.5">
                        <Sparkles className="h-4 w-4 text-foreground" />
                        <span>{t('同页新建轻量定制草稿', 'Create Lightweight Custom Draft Inline')}</span>
                      </CardTitle>
                      <div className="flex items-center gap-1.5">
                        <Badge
                          variant="muted"
                          className="font-mono text-[10px]"
                          data-testid="default-sku-badge"
                        >
                          SKU:{' '}
                          {contextLoading
                            ? t('待获取...', 'Loading...')
                            : context?.default_sku || DEFAULT_CUSTOM_PHYSICAL_SKU}
                        </Badge>
                        {contextError && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void loadContext()}
                          >
                            {t('重试', 'Retry')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <form
                      onSubmit={handleCreateDraft}
                      className="space-y-3.5"
                      data-testid="inline-draft-form"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>{t('参考定制商品（选填）', 'Reference Product (Optional)')}</Label>
                          <Select
                            value={refProductId}
                            onValueChange={v => void handleRefProductChange(v)}
                          >
                            <SelectTrigger data-testid="draft-ref-product-select">
                              <SelectValue
                                placeholder={t('选择参考款自动带价...', 'Select reference product...')}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">
                                {t('不关联参考款（手工填写）', 'None (manual)')}
                              </SelectItem>
                              {products.map(p => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.title}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label>{t('定制项目标题 *', 'Custom Item Title *')}</Label>
                          <Input
                            value={draftTitle}
                            onChange={e => {
                              draftDirtyRef.current.title = e.target.value.trim() !== ''
                              setDraftTitle(e.target.value)
                            }}
                            placeholder={t('例如：14K 白金定制名字吊坠', 'e.g. 14K Custom Name Pendant')}
                            data-testid="draft-title-input"
                          />
                        </div>
                      </div>

                      {pricingHint && (
                        <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200">
                          {t('参考定价：', 'Reference pricing: ')}
                          {pricingHint}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label>{t('首付 / 定金 (USD)', 'Deposit (USD)')}</Label>
                          <Input
                            value={draftDepositMajor}
                            onChange={e => {
                              draftDirtyRef.current.deposit = e.target.value.trim() !== ''
                              setDraftDepositMajor(e.target.value)
                            }}
                            placeholder="100.00"
                            className="tabular-nums"
                            data-testid="draft-deposit-input"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label>{t('预估总价 (USD) *', 'Est. Total (USD) *')}</Label>
                          <Input
                            value={draftTotalMajor}
                            onChange={e => {
                              draftDirtyRef.current.total = e.target.value.trim() !== ''
                              setDraftTotalMajor(e.target.value)
                            }}
                            placeholder="1200.00"
                            className="tabular-nums"
                            data-testid="draft-total-input"
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label>{t('草稿备注（选填）', 'Draft Note (Optional)')}</Label>
                        <Textarea
                          value={draftNote}
                          onChange={e => setDraftNote(e.target.value)}
                          placeholder={t('客户 WhatsApp / IG 沟通要点...', 'Customer chat notes...')}
                          className="min-h-[60px]"
                        />
                      </div>

                      <Button
                        type="submit"
                        variant="outline"
                        disabled={creatingDraft}
                        data-testid="draft-create-submit"
                      >
                        <Plus className="h-4 w-4" />
                        <span>
                          {creatingDraft
                            ? t('正在创建草稿...', 'Creating draft...')
                            : t('创建草稿并自动加入勾选', 'Create Draft & Select')}
                        </span>
                      </Button>
                    </form>
                  </CardContent>
                </Card>
              </div>

              {/* Right 5 Cols: Summary & Issue Card */}
              <div className="xl:col-span-5 space-y-5">
                <Card className="sticky top-[74px]">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <CreditCard className="h-4 w-4" />
                      <span>{t('收款卡片汇总与生成', 'Payment Card Summary')}</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-2.5">
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>{t('已勾选项目', 'Selected Items')}</span>
                        <span className="tabular-nums font-medium text-foreground">
                          {selectedItems.length}
                        </span>
                      </div>
                      {selectedItems.map(item => (
                        <div
                          key={item.targetId}
                          className="flex items-center justify-between text-xs gap-2"
                        >
                          <span className="truncate text-foreground/80">
                            {item.kind === 'shipping_fee_bill'
                              ? `${item.billNo} · ${item.requestedShippingMethod}`
                              : `${item.orderNo} · ${item.title}`}
                          </span>
                          <span className="font-medium tabular-nums shrink-0">
                            {item.kind === 'shipping_fee_bill'
                              ? formatMoney(item.amountCents, item.currencyCode)
                              : formatMoney(
                                  parseMajorToCents(amountByKey[itemKey(item.orderId)] ?? '') ?? 0,
                                  item.currencyCode
                                )}
                          </span>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex items-baseline justify-between">
                        <span className="text-xs font-medium text-muted-foreground">
                          {t('卡片合计收款金额', 'Card Total')}
                        </span>
                        <span
                          className="text-2xl font-bold tracking-tight tabular-nums text-foreground"
                          data-testid="card-total-amount"
                        >
                          {selectedBreakdown.currencyMismatch
                            ? t('多币种冲突', 'Currency Mismatch')
                            : formatMoney(selectedBreakdown.totalCents, selectedBreakdown.cardCurrency)}
                        </span>
                      </div>
                    </div>

                    {(selectedBreakdown.currencyMismatch || selectedBreakdown.customerMismatch) && (
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>{t('无法合并组卡', 'Cannot Combine Selected Items')}</AlertTitle>
                        <AlertDescription>
                          {t(
                            '同一张收款卡片必须属于同一客户且使用相同币种。',
                            'All items in a payment card must belong to the same customer and currency.'
                          )}
                        </AlertDescription>
                      </Alert>
                    )}

                    {isOverOrAtOceanLimit && (
                      <Alert variant="warning" data-testid="ocean-limit-alert">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>
                          {t(
                            `达到或超过 Oceanpayment 限额 (${formatMoney(oceanLimitCents, oceanPolicyCurrency)})`,
                            `Oceanpayment Limit Reached (≥ ${formatMoney(oceanLimitCents, oceanPolicyCurrency)})`
                          )}
                        </AlertTitle>
                        <AlertDescription className="space-y-2">
                          <p>
                            {oceanCurrencyMismatch
                              ? t(
                                  `当前币种与信用卡限额币种 (${oceanPolicyCurrency.toUpperCase()}) 不一致，将默认关闭信用卡通道。`,
                                  `Card currency differs from Ocean limit currency (${oceanPolicyCurrency.toUpperCase()}).`
                                )
                              : t(
                                  `当前金额 ≥ ${formatMoney(oceanLimitCents, oceanPolicyCurrency)}（仅严格低于阈值可直接使用信用卡）。默认将优先引导 PayPal / 银行电汇。`,
                                  `Amount is ≥ ${formatMoney(oceanLimitCents, oceanPolicyCurrency)} (strictly below threshold required for normal card checkout).`
                                )}
                          </p>
                          {context?.actor.can_exempt_ocean && (
                            <label className="flex items-center gap-2 pt-1 text-xs font-medium text-amber-950 dark:text-amber-200 cursor-pointer">
                              <Checkbox
                                checked={exemptOcean}
                                onCheckedChange={c => setExemptOcean(c === true)}
                              />
                              <span>{t('申请主管限额豁免（留审计记录）', 'Request Ocean limit exemption')}</span>
                            </label>
                          )}
                        </AlertDescription>
                      </Alert>
                    )}

                    <div className="space-y-1.5">
                      <Label>{t('链接有效期', 'Link Expiration')}</Label>
                      <Select value={expiresHours} onValueChange={setExpiresHours}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="24">{t('24 小时内有效', '24 hours')}</SelectItem>
                          <SelectItem value="72">{t('72 小时（推荐）', '72 hours (Recommended)')}</SelectItem>
                          <SelectItem value="168">{t('7 天内有效', '7 days')}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <Button
                      type="button"
                      onClick={() => void handleIssueCard()}
                      disabled={
                        creatingDraft ||
                        issuingCard ||
                        loadingPayables ||
                        selectedItems.length === 0 ||
                        !selectedCustomerEmail ||
                        selectedBreakdown.hasInvalid ||
                        selectedBreakdown.currencyMismatch ||
                        selectedBreakdown.customerMismatch
                      }
                      className="w-full h-10 bg-primary hover:bg-primary/90 text-primary-foreground"
                      data-testid="issue-payment-card-btn"
                    >
                      <CreditCard className="h-4 w-4" />
                      <span>
                        {issuingCard
                          ? t('正在生成收款卡片...', 'Issuing card...')
                          : t('一键生成结构化收款卡片', 'Generate Payment Card')}
                      </span>
                    </Button>

                    {issuedCard && issuedShare && (
                      <div
                        className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/40 p-4 space-y-2.5"
                        data-testid="issued-card-result"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                            {t('收款卡片已生成', 'Payment Card Ready')} · {issuedCard.card_no}
                          </span>
                          <Badge variant="success" className="tabular-nums">
                            {formatMoney(issuedCard.total_amount_cents, issuedCard.currency_code)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            readOnly
                            value={issuedShare.url}
                            className="h-8 bg-background font-mono text-xs"
                            data-testid="issued-card-url-input"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="bg-background shrink-0"
                            onClick={() => void handleCopy(issuedCard.id, issuedShare.url)}
                            data-testid="issued-card-copy-btn"
                          >
                            {copiedId === issuedCard.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{t('复制链接', 'Copy')}</span>
                          </Button>
                        </div>
                        {issuedShare.isRelative && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300">
                            {t(
                              '未配置公开官网域名，当前展示相对路径，请拼接正式官网域名后发送给客户。',
                              'Public storefront origin is not configured; prepend your storefront domain before sharing.'
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>

            {/* Bottom History List */}
            <Card>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between pb-3">
                <CardTitle className="text-base">{t('收款卡片历史列表', 'Payment Card History')}</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={cardsScope}
                    onValueChange={v => {
                      setCardsScope(v as 'all' | 'customer')
                      setCardsOffset(0)
                    }}
                  >
                    <SelectTrigger className="w-[130px] h-8">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t('全店收款卡', 'All Store')}</SelectItem>
                      <SelectItem value="customer" disabled={!selectedCustomerEmail}>
                        {t('仅当前客户', 'Selected Customer')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    value={cardsStatus}
                    onValueChange={v => {
                      setCardsStatus(v as typeof cardsStatus)
                      setCardsOffset(0)
                    }}
                  >
                    <SelectTrigger className="w-[125px] h-8">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t('全部状态', 'All Status')}</SelectItem>
                      <SelectItem value="open">{t('待支付', 'Open')}</SelectItem>
                      <SelectItem value="paid">{t('已支付', 'Paid')}</SelectItem>
                      <SelectItem value="expired">{t('已过期', 'Expired')}</SelectItem>
                      <SelectItem value="cancelled">{t('已作废', 'Cancelled')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button variant="outline" size="sm" onClick={() => void loadCards()}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {loadingCards ? (
                  <div className="p-5 space-y-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : cardsError ? (
                  <div className="p-6 text-center text-xs text-red-700 dark:text-red-300 space-y-2">
                    <div>{cardsError}</div>
                    <Button variant="outline" size="sm" onClick={() => void loadCards()}>
                      {t('重试', 'Retry')}
                    </Button>
                  </div>
                ) : cards.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground">
                    {t('暂无收款卡片记录', 'No payment cards found')}
                  </div>
                ) : (
                  <Table data-testid="payment-cards-history-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('卡片编号', 'Card No')}</TableHead>
                        <TableHead>{t('客户邮箱', 'Customer')}</TableHead>
                        <TableHead>{t('包含项目', 'Items')}</TableHead>
                        <TableHead>{t('开卡 / 实付金额', 'Card / Settled')}</TableHead>
                        <TableHead>{t('状态', 'Status')}</TableHead>
                        <TableHead>{t('过期时间', 'Expires At')}</TableHead>
                        <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cards.map(card => {
                        const share =
                          card.effective_status === 'open'
                            ? buildPaymentCardShareTarget(
                                card,
                                context?.storefront_origin,
                                publicStorefrontUrl
                              )
                            : null
                        const statusBadge = getCardStatusBadge(card.effective_status, t)
                        const isCancelling = cancellingCardIds.has(card.id)
                        const deselectedCount = card.deselected_order_ids?.length || 0
                        return (
                          <TableRow key={card.id}>
                            <TableCell className="font-semibold tabular-nums">
                              {card.card_no}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {card.customer_email}
                            </TableCell>
                            <TableCell className="text-xs max-w-[240px]">
                              <div className="flex flex-wrap gap-1">
                                {card.items?.length ? (
                                  card.items.map((item, idx) => {
                                    const isShipping =
                                      item.item_type === 'shipping_fee_bill' ||
                                      item.item_kind === 'shipping_fee_bill' ||
                                      Boolean(item.shipping_fee_bill_id)
                                    const code = isShipping
                                      ? item.bill_no || item.shipping_fee_bill_id || 'SHP'
                                      : item.custom_order_no || item.custom_order_id || '—'
                                    return (
                                      <Badge
                                        key={`${code}-${idx}`}
                                        variant={isShipping ? 'info' : 'outline'}
                                        className="text-[10px] font-normal tabular-nums"
                                      >
                                        {isShipping ? `${t('物流', 'Ship')} ${code}` : code}
                                      </Badge>
                                    )
                                  })
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="tabular-nums">
                              <div className="font-semibold text-xs">
                                {formatMoney(card.total_amount_cents, card.currency_code)}
                              </div>
                              {card.settled_total_cents !== null &&
                                card.settled_total_cents !== undefined && (
                                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                    {t('实付', 'Settled')}:{' '}
                                    {formatMoney(card.settled_total_cents, card.currency_code)}
                                    {deselectedCount > 0 && (
                                      <span className="text-muted-foreground ml-1">
                                        ({t(`未选 ${deselectedCount} 项`, `${deselectedCount} deselected`)})
                                      </span>
                                    )}
                                  </div>
                                )}
                            </TableCell>
                            <TableCell>
                              <StatusDotPill tone={statusBadge.tone} label={statusBadge.label} />
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground tabular-nums">
                              {formatDateTime(card.expires_at, locale)}
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                {share && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void handleCopy(card.id, share.url)}
                                  >
                                    {copiedId === card.id ? (
                                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                    <span>{t('复制', 'Copy')}</span>
                                  </Button>
                                )}
                                {card.effective_status === 'open' && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={isCancelling}
                                    className="text-red-600 hover:text-red-700 dark:text-red-400"
                                    onClick={() => void handleCancelCard(card)}
                                    data-testid={`cancel-card-${card.card_no}`}
                                  >
                                    <Ban className="h-3.5 w-3.5" />
                                    <span>
                                      {isCancelling ? t('作废中...', 'Voiding...') : t('作废', 'Void')}
                                    </span>
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                )}

                <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    {t(`共 ${cardsCount} 张收款卡片`, `${cardsCount} payment cards`)}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={cardsOffset === 0 || loadingCards}
                      onClick={() => setCardsOffset(Math.max(0, cardsOffset - CARDS_PAGE_SIZE))}
                    >
                      {t('上一页', 'Prev')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={cardsOffset + CARDS_PAGE_SIZE >= cardsCount || loadingCards}
                      onClick={() => setCardsOffset(cardsOffset + CARDS_PAGE_SIZE)}
                    >
                      {t('下一页', 'Next')}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            <CreateShippingBillDialog
              open={inlineBillDialogOpen}
              onOpenChange={handleInlineBillDialogOpenChange}
              defaultCustomerEmail={selectedCustomerEmail || customerInput}
              defaultCustomerId={selectedCustomerId}
              onCreated={handleInlineShippingBillCreated}
            />
          </TabsContent>
        )}

        {/* TAB 2: Shipping Fee Bills Management */}
        {canShippingBills && (
          <TabsContent value="shipping-bills" className="mt-0">
            <ShippingBillsTab
              storefrontOrigin={context?.storefront_origin}
              onBundleInTab1={
                canCustomCards
                  ? (email, custId) => {
                      setActiveTab('custom-cards')
                      switchActiveCustomer(email, custId || undefined)
                    }
                  : undefined
              }
            />
          </TabsContent>
        )}

        {/* TAB 3: Manual Invoices */}
        {canManualInvoices && (
          <TabsContent value="manual-invoices" className="mt-0">
            <ManualInvoicesTab />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}

export default function PaymentCardsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      }
    >
      <PaymentCardsContent />
    </React.Suspense>
  )
}
