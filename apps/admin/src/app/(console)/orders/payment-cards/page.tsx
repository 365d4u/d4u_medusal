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
  Plus,
  RefreshCw,
  Search,
  Sparkles,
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
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'

interface PayableOrderItem {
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

const CARDS_PAGE_SIZE = 20
const PAYABLE_PAGE_SIZE = 100
const MAX_PAYABLE_PAGES = 10

function buildShareTarget(
  card: AdminPaymentCard,
  storefrontOrigin?: string | null,
  publicStorefrontUrl?: string | null
): { url: string; isRelative: boolean } | null {
  if (card.payment_url) return { url: card.payment_url, isRelative: false }
  const path =
    card.share_path ||
    (card.access_token ? `/pay/${encodeURIComponent(card.access_token)}` : null)
  if (!path) return null
  const origin = (storefrontOrigin || publicStorefrontUrl || '').trim().replace(/\/+$/, '')
  if (origin && path.startsWith('/')) {
    return { url: `${origin}${path}`, isRelative: false }
  }
  return { url: path, isRelative: true }
}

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
  const { publicStorefrontUrl } = useStaffSession()

  // Context loading state (P1-11: SKU pending / error retry)
  const [context, setContext] = React.useState<WorkbenchContext | null>(null)
  const [contextLoading, setContextLoading] = React.useState(true)
  const [contextError, setContextError] = React.useState<string | null>(null)

  // Customer selection
  const [customerInput, setCustomerInput] = React.useState(searchParams.get('email') || '')
  const [customerResults, setCustomerResults] = React.useState<AdminCustomerSummary[]>([])
  const [searchingCustomers, setSearchingCustomers] = React.useState(false)
  const [selectedCustomerEmail, setSelectedCustomerEmail] = React.useState(
    (searchParams.get('email') || '').trim().toLowerCase()
  )
  const [selectedCustomerId, setSelectedCustomerId] = React.useState<string | undefined>(undefined)

  // Payable items (P1-08 full pagination, P1-10 edits isolated per customerKey:orderId, P1-11 active/draft only)
  const [loadingPayables, setLoadingPayables] = React.useState(false)
  const [payablesError, setPayablesError] = React.useState<string | null>(null)
  const [payablesTruncated, setPayablesTruncated] = React.useState(false)
  const [payablesTotalScanned, setPayablesTotalScanned] = React.useState(0)
  const [payables, setPayables] = React.useState<PayableOrderItem[]>([])
  const [selectedByKey, setSelectedByKey] = React.useState<Record<string, boolean>>({})
  const [amountByKey, setAmountByKey] = React.useState<Record<string, string>>({})
  const [allowDeselect, setAllowDeselect] = React.useState(true)

  // Request sequence guards (P1-10)
  const customerSeqRef = React.useRef(0)
  const customerAbortRef = React.useRef<AbortController | null>(null)
  const customerSearchSeqRef = React.useRef(0)
  const specSeqRef = React.useRef(0)
  const cardsSeqRef = React.useRef(0)

  // Reference products & inline draft form with per-field dirty tracking (P1-10 & P1-11)
  const [products, setProducts] = React.useState<AdminProductSummary[]>([])
  const [refProductId, setRefProductId] = React.useState<string>('none')
  const [pricingHint, setPricingHint] = React.useState<string | null>(null)
  const [draftTitle, setDraftTitle] = React.useState('')
  const [draftDepositMajor, setDraftDepositMajor] = React.useState('')
  const [draftTotalMajor, setDraftTotalMajor] = React.useState('')
  const [draftShippingMajor, setDraftShippingMajor] = React.useState('0.00')
  const [draftNote, setDraftNote] = React.useState('')
  const [creatingDraft, setCreatingDraft] = React.useState(false)

  // Tracks which fields the staff manually edited vs auto-filled from reference product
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
  const [loadingCards, setLoadingCards] = React.useState(true)
  const [cardsError, setCardsError] = React.useState<string | null>(null)
  const [cancellingCardIds, setCancellingCardIds] = React.useState<Set<string>>(new Set())

  const customerKey = selectedCustomerId || selectedCustomerEmail || ''
  const itemKey = React.useCallback(
    (orderId: string) => `${customerKey}:${orderId}`,
    [customerKey]
  )

  const resetInlineDraftForm = React.useCallback(() => {
    specSeqRef.current += 1
    setRefProductId('none')
    setPricingHint(null)
    setDraftTitle('')
    setDraftDepositMajor('')
    setDraftTotalMajor('')
    setDraftShippingMajor('0.00')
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
  }, [])

  React.useEffect(() => {
    void loadContext()
    adminApi
      .listProducts({ limit: 30 })
      .then(res => setProducts(res.products || []))
      .catch(() => {})
  }, [loadContext])

  /**
   * P1-08 & P1-11: Paginate through ALL pages of `draft` and `active` custom orders
   * (strictly excluding `shipped`, `completed`, `cancelled`), never truncating at 100!
   * ZERO dependency on `t` / `locale` so language switching never overwrites edited amounts!
   */
  const loadCustomerPayables = React.useCallback(
    async (
      email: string,
      customerIdOverride?: string,
      opts?: { autoSelectOrderId?: string; preferredAmountCents?: number | null }
    ) => {
      const clean = email.trim().toLowerCase()
      customerAbortRef.current?.abort()
      const seq = ++customerSeqRef.current

      if (!clean) {
        setPayables([])
        setPayablesError(null)
        setPayablesTruncated(false)
        setPayablesTotalScanned(0)
        setLoadingPayables(false)
        return
      }

      const controller = new AbortController()
      customerAbortRef.current = controller
      setLoadingPayables(true)
      setPayablesError(null)
      setPayablesTruncated(false)

      try {
        // Paginate across all pages for this customer (checking count!) so order #101 is never missed
        const fetchedAll: CustomOrderRecord[] = []
        let offset = 0
        let totalReported = 0
        let truncated = false

        for (let page = 0; page < MAX_PAYABLE_PAGES; page += 1) {
          const res = await adminApi.listCustomOrders(
            { customer_email: clean, limit: PAYABLE_PAGE_SIZE, offset },
            controller.signal
          )
          if (controller.signal.aborted || seq !== customerSeqRef.current) return
          const batch = res.orders || []
          fetchedAll.push(...batch)
          totalReported = res.count ?? fetchedAll.length
          offset += batch.length
          if (batch.length === 0 || offset >= totalReported) {
            break
          }
          if (page === MAX_PAYABLE_PAGES - 1 && offset < totalReported) {
            truncated = true
          }
        }

        if (controller.signal.aborted || seq !== customerSeqRef.current) return

        // Deduplicate by order id and strictly allow ONLY `draft` and `active` (NEVER `shipped`!)
        const seen = new Set<string>()
        const eligible: PayableOrderItem[] = []
        for (const o of fetchedAll) {
          if (seen.has(o.id)) continue
          seen.add(o.id)
          if (o.status !== 'draft' && o.status !== 'active') continue
          const totalCents = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
          const netPaidCents = computeNetPaidCents(o.paid_total_cents, o.refunded_total_cents)
          const remainingNetCents = Math.max(0, totalCents - netPaidCents)
          if (remainingNetCents <= 0) continue
          eligible.push({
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

        const keyPrefix = customerIdOverride || selectedCustomerId || clean
        setPayables(eligible)
        setPayablesTruncated(truncated)
        setPayablesTotalScanned(fetchedAll.length)

        setSelectedByKey(prev => {
          const next = { ...prev }
          for (const item of eligible) {
            const k = `${keyPrefix}:${item.orderId}`
            if (opts?.autoSelectOrderId === item.orderId) {
              next[k] = true
            } else if (next[k] === undefined) {
              // Do not auto-check refunded active orders that may require finance/authority verification
              next[k] = item.isDraft || item.refundedCents === 0
            }
          }
          return next
        })

        setAmountByKey(prev => {
          const next = { ...prev }
          for (const item of eligible) {
            const k = `${keyPrefix}:${item.orderId}`
            if (
              opts?.autoSelectOrderId === item.orderId &&
              opts.preferredAmountCents &&
              opts.preferredAmountCents > 0
            ) {
              next[k] = formatCentsToInput(opts.preferredAmountCents)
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
    [selectedCustomerId]
  )

  React.useEffect(() => {
    if (selectedCustomerEmail) {
      void loadCustomerPayables(selectedCustomerEmail, selectedCustomerId)
    }
    return () => {
      customerAbortRef.current?.abort()
    }
  }, [selectedCustomerEmail, selectedCustomerId, loadCustomerPayables])

  // P1-10 & P2-1: Monotonic sequence guard + explicit `{ ok, error }` return for cancel-refresh reporting
  const loadCards = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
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
  }, [cardsScope, cardsStatus, cardsOffset, selectedCustomerEmail])

  React.useEffect(() => {
    void loadCards()
  }, [loadCards])

  // P1-10: Re-selecting SAME customer preserves payables & refreshes; switching DIFFERENT customer resets everything
  const switchActiveCustomer = (email: string, id?: string) => {
    const clean = email.trim().toLowerCase()
    const isSameCustomer =
      clean === selectedCustomerEmail &&
      ((id && id === selectedCustomerId) || (!id && !selectedCustomerId))

    setCustomerInput(clean)
    setCustomerResults([])

    if (isSameCustomer) {
      void loadCustomerPayables(clean, id ?? selectedCustomerId)
      return
    }

    customerAbortRef.current?.abort()
    customerSeqRef.current += 1
    setPayables([])
    setPayablesError(null)
    setPayablesTruncated(false)
    setIssuedCard(null)
    setExemptOcean(false)
    resetInlineDraftForm()
    setSelectedCustomerEmail(clean)
    setSelectedCustomerId(id)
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

  // P1-10 & P1-11: Sequence-guarded + customer-bound + per-field dirty check (NEVER overwrites manual input!)
  const handleRefProductChange = async (productId: string) => {
    const seq = ++specSeqRef.current
    const startCustomerSeq = customerSeqRef.current
    // Snapshot previous auto-filled values BEFORE mutating autoFilledRef (so React state updaters never read mutated ref!)
    const prevAuto = { ...autoFilledRef.current }

    setRefProductId(productId)
    setPricingHint(null)

    if (productId === 'none') {
      clearAutoFilledDraftFields()
      return
    }

    // Immediately clear any previous product's auto-filled deposit & total (preserving manual edits)
    if (!draftDirtyRef.current.deposit && prevAuto.deposit !== null) {
      setDraftDepositMajor(cur => (cur === prevAuto.deposit ? '' : cur))
    }
    if (!draftDirtyRef.current.total && prevAuto.total !== null) {
      setDraftTotalMajor(cur => (cur === prevAuto.total ? '' : cur))
    }

    // Immediately record new auto-filled title provenance BEFORE awaiting pricing spec so cancelling before spec returns still clears title!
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
      if (seq !== specSeqRef.current || startCustomerSeq !== customerSeqRef.current) return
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
        // Standard-priced product -> snapshot current auto-filled ref before clearing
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
    const shippingRaw = draftShippingMajor.trim()
    const shippingCents =
      shippingRaw === '' ? 0 : parseMajorToCents(shippingRaw, { allowZero: true })
    if (shippingCents === null) {
      toast.error(t('预估运费格式不合法，请输入非负金额', 'Invalid shipping fee amount'))
      return
    }

    const depositRaw = draftDepositMajor.trim()
    const manualDepositCents = depositRaw === '' ? null : parseMajorToCents(depositRaw)
    if (depositRaw !== '' && manualDepositCents === null) {
      toast.error(t('首付/定金金额格式不合法', 'Invalid deposit amount'))
      return
    }
    if (manualDepositCents !== null && manualDepositCents > totalCents + shippingCents) {
      toast.error(
        t('首付/定金金额不能大于商品总价与运费之和', 'Deposit cannot exceed product total + shipping')
      )
      return
    }

    const submitSeq = customerSeqRef.current
    setCreatingDraft(true)
    try {
      const created: CustomOrderRecord & { intended_deposit_cents?: number | null } =
        await adminApi.createCustomDraft({
          customer_email: targetEmail,
          ...(selectedCustomerId ? { customer_id: selectedCustomerId } : {}),
          title: draftTitle.trim(),
          estimated_product_total_cents: totalCents,
          shipping_fee_cents: shippingCents,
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

      if (submitSeq !== customerSeqRef.current) {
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
        (created.product_total_cents || totalCents) + (created.shipping_fee_cents || shippingCents)

      setSelectedCustomerEmail(created.customer_email.toLowerCase())
      resetInlineDraftForm()
      toast.success(
        t(
          `已新建轻量定制草稿 ${created.order_no} 并自动勾选`,
          `Created custom draft ${created.order_no} and selected it`
        )
      )
      await loadCustomerPayables(created.customer_email, selectedCustomerId, {
        autoSelectOrderId: created.id,
        preferredAmountCents: preferredChargeCents,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('创建定制草稿失败', 'Failed to create draft'))
    } finally {
      setCreatingDraft(false)
    }
  }

  const selectedItems = React.useMemo(
    () => payables.filter(p => selectedByKey[itemKey(p.orderId)] === true),
    [payables, selectedByKey, itemKey]
  )

  const selectedBreakdown = React.useMemo(() => {
    let totalCents = 0
    let hasInvalid = false
    const currencies = new Set<string>()
    const customerIds = new Set<string>()

    for (const item of selectedItems) {
      currencies.add(item.currencyCode)
      if (item.customerId) customerIds.add(item.customerId)
      const parsed = parseMajorToCents(amountByKey[itemKey(item.orderId)] ?? '')
      if (parsed === null || parsed > item.remainingNetCents) {
        hasInvalid = true
      } else {
        totalCents += parsed
      }
    }

    const currencyMismatch = currencies.size > 1
    const customerMismatch = customerIds.size > 1
    const cardCurrency = selectedItems[0]?.currencyCode || 'usd'

    return { totalCents, hasInvalid, currencyMismatch, customerMismatch, cardCurrency }
  }, [selectedItems, amountByKey, itemKey])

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
      const amountCents = parseMajorToCents(amountByKey[itemKey(item.orderId)] ?? '')!
      const itemKind: PaymentCardItemKind = item.isDraft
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
    const firstItem = selectedItems[0]

    setIssuingCard(true)
    try {
      const card = await adminApi.createPaymentCard({
        customer_email: firstItem.customerEmail || selectedCustomerEmail,
        ...(firstItem.customerId ? { customer_id: firstItem.customerId } : {}),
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

  // P2-1: Per-card lock + explicit reload status check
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
    ? buildShareTarget(issuedCard, context?.storefront_origin, publicStorefrontUrl)
    : null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('收款卡片 & 建草稿', 'Payment Cards & Custom Drafts')}
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {t(
            '选客户 → 同页新建轻量定制草稿 → 自由混勾同客户同币种待付项 → 生成结构化 /pay/<token> 收款卡片。',
            'Select customer, create inline drafts, bundle same-currency payables, and issue structured /pay/<token> cards.'
          )}
        </p>
      </div>

      {/* Main Two-Column Composer */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left 7 Cols */}
        <div className="space-y-5 xl:col-span-7">
          {/* Step 1: Select Customer */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                {t('1. 选择或定位客户', '1. Select Customer')}
              </CardTitle>
              <CardDescription className="text-xs">
                {t(
                  '搜索 Medusa 客户或输入邮箱定位待付项；切换不同客户将清空旧选择与草稿。',
                  'Search Medusa customers or enter email; switching to another customer resets prior state.'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={customerInput}
                    onChange={e => {
                      // P1-10: Invalidate any in-flight customer search immediately on input change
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
                <div className="rounded-lg border border-border divide-y divide-border bg-[#fafafa]">
                  {customerResults.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => switchActiveCustomer(c.email, c.id)}
                      data-testid={`customer-option-${c.email}`}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-white cursor-pointer"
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
                  className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2 text-xs text-emerald-950"
                  data-testid="selected-customer-banner"
                >
                  <span className="flex items-center gap-2 font-medium">
                    <UserCheck className="h-4 w-4 text-emerald-600" />
                    <span>
                      {t('当前客户：', 'Selected: ')}
                      {selectedCustomerEmail}
                    </span>
                  </span>
                  <span className="text-[11px] text-emerald-700 tabular-nums">
                    {t(`${payables.length} 项可收`, `${payables.length} payable`)}
                  </span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Step 2: Payable Custom Drafts & Active Orders */}
          <Card>
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-sm">
                {t('2. 勾选待付定制草稿与进行中补款项', '2. Select Payable Drafts & Active Orders')}
              </CardTitle>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <Checkbox
                  checked={allowDeselect}
                  onCheckedChange={c => setAllowDeselect(c === true)}
                />
                <span>{t('允许客户取消勾选单项', 'Allow customer deselect')}</span>
              </label>
            </CardHeader>
            <CardContent className="space-y-3">
              {payablesTruncated && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('客户历史订单较多，已展示前段范围', 'Partial Customer Order Scan')}</AlertTitle>
                  <AlertDescription>
                    {t(
                      `已扫描前 ${payablesTotalScanned} 条记录，仍有更早订单未加载。`,
                      `Scanned first ${payablesTotalScanned} orders; older orders were not loaded.`
                    )}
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
                      className="bg-white"
                      onClick={() => void loadCustomerPayables(selectedCustomerEmail, selectedCustomerId)}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : payables.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                  {selectedCustomerEmail
                    ? t(
                        '该客户暂无可收款的定制草稿或进行中定制单（已发货/取消/完成单不入可收池），可在下方同页新建草稿。',
                        'No eligible draft or active custom orders for this customer. Create a draft below.'
                      )
                    : t('请先选择或定位客户邮箱。', 'Select a customer above first.')}
                </div>
              ) : (
                <div className="space-y-2.5" data-testid="payables-list">
                  {payables.map(item => {
                    const k = itemKey(item.orderId)
                    const checked = selectedByKey[k] === true
                    const amountVal = amountByKey[k] ?? ''
                    return (
                      <div
                        key={item.orderId}
                        className="rounded-xl border border-border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-white"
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
                            onChange={e =>
                              setAmountByKey(prev => ({ ...prev, [k]: e.target.value }))
                            }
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

          {/* Step 3: Inline Lightweight Custom Draft */}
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
              <CardDescription className="text-xs">
                {t(
                  '挂靠通用实体 SKU 保障 iOS 结算合规，支持参考商品一键带入 Item 233 建议定金与预估总价（不覆盖已手工编辑的金额）。',
                  'Anchored to the physical generic SKU for iOS compliance. Auto-filled pricing never overwrites manual edits.'
                )}
              </CardDescription>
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
                  <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-800">
                    {t('已带入 Item 233 参考定价：', 'Item 233 reference pricing: ')}
                    {pricingHint}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-3">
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
                  <div className="space-y-1.5">
                    <Label>{t('预估运费 (USD)', 'Shipping (USD)')}</Label>
                    <Input
                      value={draftShippingMajor}
                      onChange={e => setDraftShippingMajor(e.target.value)}
                      className="tabular-nums"
                      data-testid="draft-shipping-input"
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
              <CardDescription className="text-xs">
                {t(
                  '生成唯一结构化收款链接，支持 PayPal / Oceanpayment / Apple Pay / 分期支付。',
                  'Generates a single structured /pay/<token> checkout card.'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-xl border border-border bg-[#fafafa] p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{t('已勾选项目', 'Selected Items')}</span>
                  <span className="tabular-nums font-medium text-foreground">
                    {selectedItems.length}
                  </span>
                </div>
                {selectedItems.map(item => (
                  <div
                    key={item.orderId}
                    className="flex items-center justify-between text-xs gap-2"
                  >
                    <span className="truncate text-zinc-700">
                      {item.orderNo} · {item.title}
                    </span>
                    <span className="font-medium tabular-nums shrink-0">
                      {formatMoney(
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
                      <label className="flex items-center gap-2 pt-1 text-xs font-medium text-amber-950 cursor-pointer">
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
                  issuingCard ||
                  loadingPayables ||
                  selectedItems.length === 0 ||
                  !selectedCustomerEmail ||
                  selectedBreakdown.hasInvalid ||
                  selectedBreakdown.currencyMismatch ||
                  selectedBreakdown.customerMismatch
                }
                className="w-full h-10 bg-[#18181b] hover:bg-zinc-800 text-white"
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
                  className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5"
                  data-testid="issued-card-result"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-emerald-900">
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
                      className="h-8 bg-white font-mono text-xs"
                      data-testid="issued-card-url-input"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-white shrink-0"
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
                    <div className="text-[11px] text-amber-800">
                      {t(
                        '未配置公开官网域名（storefront_origin / NEXT_PUBLIC_STOREFRONT_URL），当前展示相对路径，请拼接正式官网域名后发送给客户。',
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
          <div>
            <CardTitle className="text-base">{t('收款卡片历史列表', 'Payment Card History')}</CardTitle>
            <CardDescription className="text-xs">
              {t('完整展示 5 种状态与开卡/实付金额，支持分页与单卡作废。', 'Shows all 5 statuses and card vs settled totals.')}
            </CardDescription>
          </div>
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
            <div className="p-6 text-center text-xs text-red-700 space-y-2">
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
                      ? buildShareTarget(card, context?.storefront_origin, publicStorefrontUrl)
                      : null
                  const statusBadge = getCardStatusBadge(card.effective_status, t)
                  const isCancelling = cancellingCardIds.has(card.id)
                  return (
                    <TableRow key={card.id}>
                      <TableCell className="font-semibold tabular-nums">{card.card_no}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {card.customer_email}
                      </TableCell>
                      <TableCell className="text-xs max-w-[200px] truncate">
                        {card.items?.map(i => i.custom_order_no).join(', ') || '—'}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        <div className="font-semibold text-xs">
                          {formatMoney(card.total_amount_cents, card.currency_code)}
                        </div>
                        {card.settled_total_cents !== null &&
                          card.settled_total_cents !== undefined && (
                            <div className="text-[11px] text-emerald-700">
                              {t('实付', 'Settled')}:{' '}
                              {formatMoney(card.settled_total_cents, card.currency_code)}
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
                              className="text-red-600 hover:text-red-700"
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
