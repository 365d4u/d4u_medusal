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
  PaymentCardItemKind,
  WorkbenchContext,
} from '@/lib/admin-types'
import {
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  parseMajorToCents,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { getPublicStorefrontUrl } from '@/lib/bff/config'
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

interface SelectablePayableItem {
  orderId: string
  orderNo: string
  title: string
  status: string
  isDraft: boolean
  paidCents: number
  totalCents: number
  remainingCents: number
  selected: boolean
  amountMajor: string
  allowDeselect: boolean
  itemKind: PaymentCardItemKind
}

function buildShareUrl(card: AdminPaymentCard, storefrontOrigin?: string | null): string | null {
  if (card.payment_url) return card.payment_url
  const path =
    card.share_path ||
    (card.access_token ? `/pay/${encodeURIComponent(card.access_token)}` : null)
  if (!path) return null
  const origin = (storefrontOrigin || getPublicStorefrontUrl()).replace(/\/+$/, '')
  return path.startsWith('/') ? `${origin}${path}` : path
}

function PaymentCardsContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()

  const [context, setContext] = React.useState<WorkbenchContext | null>(null)

  // Customer selection
  const [customerInput, setCustomerInput] = React.useState(searchParams.get('email') || '')
  const [customerResults, setCustomerResults] = React.useState<AdminCustomerSummary[]>([])
  const [searchingCustomers, setSearchingCustomers] = React.useState(false)
  const [selectedCustomerEmail, setSelectedCustomerEmail] = React.useState(
    searchParams.get('email') || ''
  )
  const [selectedCustomerId, setSelectedCustomerId] = React.useState<string | undefined>(undefined)

  // Payable items for selected customer
  const [loadingPayables, setLoadingPayables] = React.useState(false)
  const [payables, setPayables] = React.useState<SelectablePayableItem[]>([])

  // Reference products & inline draft form
  const [products, setProducts] = React.useState<AdminProductSummary[]>([])
  const [refProductId, setRefProductId] = React.useState<string>('none')
  const [pricingHint, setPricingHint] = React.useState<string | null>(null)
  const [draftTitle, setDraftTitle] = React.useState('')
  const [draftDepositMajor, setDraftDepositMajor] = React.useState('100.00')
  const [draftTotalMajor, setDraftTotalMajor] = React.useState('1000.00')
  const [draftShippingMajor, setDraftShippingMajor] = React.useState('0.00')
  const [draftNote, setDraftNote] = React.useState('')
  const [creatingDraft, setCreatingDraft] = React.useState(false)

  // Card generation
  const [expiresHours, setExpiresHours] = React.useState('72')
  const [exemptOcean, setExemptOcean] = React.useState(false)
  const [issuingCard, setIssuingCard] = React.useState(false)
  const [issuedCard, setIssuedCard] = React.useState<AdminPaymentCard | null>(null)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)

  // History list
  const [cardsScope, setCardsScope] = React.useState<'all' | 'customer'>('all')
  const [cardsStatus, setCardsStatus] = React.useState<'all' | 'open' | 'paid' | 'cancelled' | 'expired'>('all')
  const [cards, setCards] = React.useState<AdminPaymentCard[]>([])
  const [loadingCards, setLoadingCards] = React.useState(true)

  React.useEffect(() => {
    adminApi
      .getCustomContext()
      .then(setContext)
      .catch(() => {})
    adminApi
      .listProducts({ limit: 30 })
      .then(res => setProducts(res.products || []))
      .catch(() => {})
  }, [])

  const loadCustomerPayables = React.useCallback(async (email: string) => {
    const clean = email.trim().toLowerCase()
    if (!clean) {
      setPayables([])
      return
    }
    setLoadingPayables(true)
    try {
      const res = await adminApi.listCustomOrders({ customer_email: clean, limit: 50 })
      const eligible = (res.orders || []).filter(o => {
        const total = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
        const remaining = Math.max(0, total - (o.paid_total_cents || 0))
        return o.status !== 'cancelled' && o.status !== 'completed' && remaining > 0
      })
      setPayables(
        eligible.map(o => {
          const total = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
          const paid = o.paid_total_cents || 0
          const remaining = Math.max(0, total - paid)
          const isDraft = o.status === 'draft'
          const defaultSuggest = isDraft
            ? Math.min(remaining, Math.max(10000, Math.round(total * 0.1)))
            : remaining
          return {
            orderId: o.id,
            orderNo: o.order_no,
            title: o.title,
            status: o.status,
            isDraft,
            paidCents: paid,
            totalCents: total,
            remainingCents: remaining,
            selected: true,
            amountMajor: formatCentsToInput(defaultSuggest),
            allowDeselect: true,
            itemKind: isDraft
              ? 'new_draft_deposit'
              : o.current_stage >= 3
                ? 'active_order_balance'
                : 'active_order_installment',
          }
        })
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('无法加载客户待付款项', 'Failed to load payables'))
    } finally {
      setLoadingPayables(false)
    }
  }, [t])

  React.useEffect(() => {
    if (selectedCustomerEmail) {
      void loadCustomerPayables(selectedCustomerEmail)
    }
  }, [selectedCustomerEmail, loadCustomerPayables])

  const loadCards = React.useCallback(async () => {
    setLoadingCards(true)
    try {
      const res = await adminApi.listPaymentCards({
        ...(cardsScope === 'customer' && selectedCustomerEmail
          ? { customer_email: selectedCustomerEmail }
          : {}),
        ...(cardsStatus !== 'all' ? { status: cardsStatus } : {}),
        limit: 50,
      })
      setCards(res.payment_cards || [])
    } catch {
      setCards([])
    } finally {
      setLoadingCards(false)
    }
  }, [cardsScope, cardsStatus, selectedCustomerEmail])

  React.useEffect(() => {
    void loadCards()
  }, [loadCards])

  const handleSearchCustomers = async () => {
    const q = customerInput.trim()
    if (!q) return
    setSearchingCustomers(true)
    try {
      const res = await adminApi.listCustomers({ q, limit: 8 })
      setCustomerResults(res.customers || [])
      if (q.includes('@') && (!res.customers || res.customers.length === 0)) {
        setSelectedCustomerEmail(q.toLowerCase())
        setSelectedCustomerId(undefined)
      }
    } catch {
      if (q.includes('@')) {
        setSelectedCustomerEmail(q.toLowerCase())
        setSelectedCustomerId(undefined)
      }
    } finally {
      setSearchingCustomers(false)
    }
  }

  const selectCustomer = (c: AdminCustomerSummary) => {
    setSelectedCustomerEmail(c.email.toLowerCase())
    setSelectedCustomerId(c.id)
    setCustomerInput(c.email)
    setCustomerResults([])
    setIssuedCard(null)
  }

  const handleRefProductChange = async (productId: string) => {
    setRefProductId(productId)
    setPricingHint(null)
    if (productId === 'none') return
    const prod = products.find(p => p.id === productId)
    if (prod && !draftTitle.trim()) {
      setDraftTitle(prod.title)
    }
    try {
      const specRes = await adminApi.getProductPricingSpec(productId)
      const rp = specRes.resolved_pricing
      if (rp?.pricing_mode === 'custom_quote') {
        if (rp.deposit_cents) {
          setDraftDepositMajor(formatCentsToInput(rp.deposit_cents))
        }
        const est = rp.estimated_total_min_cents ?? rp.estimated_total_max_cents
        if (est) {
          setDraftTotalMajor(formatCentsToInput(est))
        }
        setPricingHint(
          t(
            `已自动带入 Item 233 定制参考定价：建议定金 ${formatMoney(rp.deposit_cents)}，预估区间 ${formatMoney(rp.estimated_total_min_cents)}–${formatMoney(rp.estimated_total_max_cents)}`,
            `Loaded Item 233 custom pricing: Deposit ${formatMoney(rp.deposit_cents)}, Est. ${formatMoney(rp.estimated_total_min_cents)}–${formatMoney(rp.estimated_total_max_cents)}`
          )
        )
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault()
    const targetEmail = (selectedCustomerEmail || customerInput).trim().toLowerCase()
    if (!targetEmail || !targetEmail.includes('@')) {
      toast.error(t('请先选择或输入有效的客户邮箱', 'Select or enter a valid customer email first'))
      return
    }
    const depositCents = parseMajorToCents(draftDepositMajor)
    const totalCents = parseMajorToCents(draftTotalMajor)
    const shippingCents = parseMajorToCents(draftShippingMajor, { allowZero: true }) ?? 0
    if (!draftTitle.trim() || !depositCents || !totalCents) {
      toast.error(t('请完善定制标题、首付金额与预估总价', 'Title, deposit, and estimated total are required'))
      return
    }
    setCreatingDraft(true)
    try {
      const created: CustomOrderRecord & { intended_deposit_cents?: number | null } =
        await adminApi.createCustomDraft({
          customer_email: targetEmail,
          customer_id: selectedCustomerId,
          title: draftTitle.trim(),
          estimated_product_total_cents: totalCents,
          shipping_fee_cents: shippingCents,
          intended_deposit_cents: depositCents,
          sku: context?.default_sku || undefined,
          specs:
            refProductId !== 'none'
              ? { reference_product_id: refProductId, note: draftNote.trim() || undefined }
              : { note: draftNote.trim() || undefined },
          note: draftNote.trim() || undefined,
        })

      setSelectedCustomerEmail(targetEmail)
      const grandTotal = (created.product_total_cents || totalCents) + (created.shipping_fee_cents || shippingCents)
      const newItem: SelectablePayableItem = {
        orderId: created.id,
        orderNo: created.order_no,
        title: created.title,
        status: created.status,
        isDraft: true,
        paidCents: created.paid_total_cents || 0,
        totalCents: grandTotal,
        remainingCents: Math.max(0, grandTotal - (created.paid_total_cents || 0)),
        selected: true,
        amountMajor: formatCentsToInput(created.intended_deposit_cents ?? depositCents),
        allowDeselect: true,
        itemKind: 'new_draft_deposit',
      }
      setPayables(prev => [newItem, ...prev.filter(i => i.orderId !== newItem.orderId)])
      setDraftTitle('')
      setDraftNote('')
      toast.success(
        t(
          `已新建轻量定制草稿 ${created.order_no} 并自动勾选`,
          `Created custom draft ${created.order_no} and selected it`
        )
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('创建定制草稿失败', 'Failed to create draft'))
    } finally {
      setCreatingDraft(false)
    }
  }

  const selectedItems = React.useMemo(() => payables.filter(p => p.selected), [payables])

  const selectedTotalCents = React.useMemo(() => {
    return selectedItems.reduce((sum, item) => {
      const cents = parseMajorToCents(item.amountMajor) ?? 0
      return sum + cents
    }, 0)
  }, [selectedItems])

  const oceanLimitCents = context?.ocean_policy?.limit_cents ?? 100_000 // $1,000 default
  const isOverOceanLimit = selectedTotalCents > oceanLimitCents

  const handleIssueCard = async () => {
    if (!selectedCustomerEmail) {
      toast.error(t('请先定位客户邮箱', 'Select a customer first'))
      return
    }
    if (selectedItems.length === 0) {
      toast.error(t('请至少勾选一项待付款项', 'Select at least one payable item'))
      return
    }
    const builtItems = []
    for (const item of selectedItems) {
      const cents = parseMajorToCents(item.amountMajor)
      if (!cents || cents > item.remainingCents) {
        toast.error(
          t(
            `${item.orderNo} 的收款金额无效或超过剩余待付金额`,
            `Invalid amount for ${item.orderNo}`
          )
        )
        return
      }
      builtItems.push({
        target_type: (item.isDraft ? 'custom_draft' : 'custom_order') as
          | 'custom_draft'
          | 'custom_order',
        custom_order_id: item.orderId,
        suggested_amount_cents: cents,
        item_kind: item.itemKind,
        allow_customer_deselect: item.allowDeselect,
        label: `${item.orderNo} · ${item.title}`,
      })
    }

    const hours = Math.max(1, Number(expiresHours) || 72)
    const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString()

    setIssuingCard(true)
    try {
      const card = await adminApi.createPaymentCard({
        customer_email: selectedCustomerEmail,
        customer_id: selectedCustomerId,
        currency_code: 'usd',
        expires_at: expiresAt,
        request_ocean_limit_exemption: exemptOcean && Boolean(context?.actor.can_exempt_ocean),
        items: builtItems,
      })
      setIssuedCard(card)
      toast.success(t(`已生成收款卡片 ${card.card_no}`, `Payment card ${card.card_no} issued`))
      void loadCards()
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
    try {
      await adminApi.cancelPaymentCard(card.id)
      toast.success(t(`已作废收款卡片 ${card.card_no}`, `Cancelled ${card.card_no}`))
      if (issuedCard?.id === card.id) setIssuedCard(null)
      void loadCards()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('作废失败', 'Failed to cancel card'))
    }
  }

  const issuedShareUrl = issuedCard
    ? buildShareUrl(issuedCard, context?.storefront_origin)
    : null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('收款卡片 & 建草稿', 'Payment Cards & Custom Drafts')}
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {t(
            '选客户 → 同页新建轻量定制草稿（默认挂靠实体合规 SKU）→ 自由混勾多项定金/补款/尾款 → 一键生成 /pay/<token> 结构化收款卡片。',
            'Select customer, create lightweight drafts inline, bundle multiple payables, and issue structured /pay/<token> cards.'
          )}
        </p>
      </div>

      {/* Main Two-Column Composer */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left 7 Cols: Customer + Payables + Inline Draft */}
        <div className="space-y-5 xl:col-span-7">
          {/* Step 1: Select Customer */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                {t('1. 选择或定位客户', '1. Select Customer')}
              </CardTitle>
              <CardDescription className="text-xs">
                {t(
                  '搜索 Medusa 客户或直接输入客户邮箱并回车定位该客户名下待付款项。',
                  'Search Medusa customers or enter an email to load pending drafts and orders.'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={customerInput}
                    onChange={e => setCustomerInput(e.target.value)}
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
                      onClick={() => selectCustomer(c)}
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
                    {t(`${payables.length} 项待付`, `${payables.length} payables`)}
                  </span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Step 2: Payable Custom Drafts & Orders */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                {t('2. 勾选待付定制草稿与补款项', '2. Select Payable Drafts & Balances')}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {loadingPayables ? (
                <div className="space-y-2">
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
              ) : payables.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                  {selectedCustomerEmail
                    ? t(
                        '该客户暂无待付定制单，可在下方直接同页新建轻量定制草稿。',
                        'No pending custom orders for this customer. Create a draft below.'
                      )
                    : t('请先选择或定位客户邮箱。', 'Select a customer above first.')}
                </div>
              ) : (
                <div className="space-y-2.5" data-testid="payables-list">
                  {payables.map(item => (
                    <div
                      key={item.orderId}
                      className="rounded-xl border border-border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-white"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Checkbox
                          checked={item.selected}
                          onCheckedChange={checked =>
                            setPayables(prev =>
                              prev.map(p =>
                                p.orderId === item.orderId ? { ...p, selected: checked === true } : p
                              )
                            )
                          }
                          data-testid={`payable-check-${item.orderNo}`}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold tabular-nums">
                              {item.orderNo}
                            </span>
                            <Badge variant={item.isDraft ? 'secondary' : 'outline'}>
                              {item.isDraft ? t('定制草稿', 'Draft') : t('进行中定制单', 'Active')}
                            </Badge>
                          </div>
                          <div className="text-xs font-medium text-foreground truncate">
                            {item.title}
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {t('已付', 'Paid')} {formatMoney(item.paidCents)} /{' '}
                            {formatMoney(item.totalCents)} · {t('剩余待付', 'Due')}{' '}
                            {formatMoney(item.remainingCents)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                        <Label className="text-[11px] text-muted-foreground whitespace-nowrap">
                          {t('本次收款 (USD)', 'Charge (USD)')}
                        </Label>
                        <Input
                          value={item.amountMajor}
                          onChange={e =>
                            setPayables(prev =>
                              prev.map(p =>
                                p.orderId === item.orderId
                                  ? { ...p, amountMajor: e.target.value }
                                  : p
                              )
                            )
                          }
                          className="w-28 h-8 text-xs tabular-nums"
                          data-testid={`payable-amount-${item.orderNo}`}
                        />
                      </div>
                    </div>
                  ))}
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
                <Badge variant="muted" className="font-mono text-[10px]">
                  SKU: {context?.default_sku || 'D4U-CUSTOM-GENERIC'}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                {t(
                  '自动挂靠通用实体 SKU 保障 iOS 结算合规，支持参考商品一键带入 Item 233 建议定金与预估总价。',
                  'Anchored to the physical generic SKU for iOS compliance. Reference products auto-fill Item 233 pricing.'
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateDraft} className="space-y-3.5" data-testid="inline-draft-form">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>{t('参考定制商品（选填）', 'Reference Product (Optional)')}</Label>
                    <Select value={refProductId} onValueChange={v => void handleRefProductChange(v)}>
                      <SelectTrigger data-testid="draft-ref-product-select">
                        <SelectValue placeholder={t('选择参考款自动带价...', 'Select reference product...')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{t('不关联参考款（手工填写）', 'None (manual)')}</SelectItem>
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
                      onChange={e => setDraftTitle(e.target.value)}
                      placeholder={t('例如：14K 白金定制名字吊坠', 'e.g. 14K Custom Name Pendant')}
                      data-testid="draft-title-input"
                    />
                  </div>
                </div>

                {pricingHint && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-800">
                    {pricingHint}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <Label>{t('首付 / 定金 (USD) *', 'Deposit (USD) *')}</Label>
                    <Input
                      value={draftDepositMajor}
                      onChange={e => setDraftDepositMajor(e.target.value)}
                      className="tabular-nums"
                      data-testid="draft-deposit-input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t('预估总价 (USD) *', 'Est. Total (USD) *')}</Label>
                    <Input
                      value={draftTotalMajor}
                      onChange={e => setDraftTotalMajor(e.target.value)}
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
                      {formatMoney(parseMajorToCents(item.amountMajor) ?? 0)}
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
                    {formatMoney(selectedTotalCents)}
                  </span>
                </div>
              </div>

              {isOverOceanLimit && (
                <Alert variant="warning" data-testid="ocean-limit-alert">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>
                    {t('超额风控提醒 (> $1,000)', 'Oceanpayment Limit Alert (> $1,000)')}
                  </AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>
                      {t(
                        `当前卡片金额超过信用卡单笔限额 ${formatMoney(oceanLimitCents)}。默认将优先引导客户使用 PayPal / 银行电汇，或分拆多笔支付。`,
                        `Amount exceeds ${formatMoney(oceanLimitCents)} card limit. Oceanpayment card checkout will be restricted unless exempted.`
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
                disabled={issuingCard || selectedItems.length === 0 || !selectedCustomerEmail}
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

              {issuedCard && issuedShareUrl && (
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
                      value={issuedShareUrl}
                      className="h-8 bg-white font-mono text-xs"
                      data-testid="issued-card-url-input"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-white shrink-0"
                      onClick={() => void handleCopy(issuedCard.id, issuedShareUrl)}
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
              {t('支持快速复制有效收款链接或作废未支付卡片。', 'Copy open links or cancel unpaid cards.')}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={cardsScope} onValueChange={v => setCardsScope(v as 'all' | 'customer')}>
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
            <Select value={cardsStatus} onValueChange={v => setCardsStatus(v as typeof cardsStatus)}>
              <SelectTrigger className="w-[120px] h-8">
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
                  <TableHead>{t('金额', 'Amount')}</TableHead>
                  <TableHead>{t('状态', 'Status')}</TableHead>
                  <TableHead>{t('过期时间', 'Expires At')}</TableHead>
                  <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cards.map(card => {
                  const shareUrl =
                    card.effective_status === 'open'
                      ? buildShareUrl(card, context?.storefront_origin)
                      : null
                  return (
                    <TableRow key={card.id}>
                      <TableCell className="font-semibold tabular-nums">{card.card_no}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {card.customer_email}
                      </TableCell>
                      <TableCell className="text-xs max-w-[220px] truncate">
                        {card.items?.map(i => i.custom_order_no).join(', ') || '—'}
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums">
                        {formatMoney(card.total_amount_cents, card.currency_code)}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone={
                            card.effective_status === 'open'
                              ? 'emerald'
                              : card.effective_status === 'paid'
                                ? 'blue'
                                : card.effective_status === 'expired'
                                  ? 'amber'
                                  : 'zinc'
                          }
                          label={
                            card.effective_status === 'open'
                              ? t('待支付', 'Open')
                              : card.effective_status === 'paid'
                                ? t('已支付', 'Paid')
                                : card.effective_status === 'expired'
                                  ? t('已过期', 'Expired')
                                  : t('已作废', 'Cancelled')
                          }
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(card.expires_at, locale)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {shareUrl && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void handleCopy(card.id, shareUrl)}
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
                              className="text-red-600 hover:text-red-700"
                              onClick={() => void handleCancelCard(card)}
                              data-testid={`cancel-card-${card.card_no}`}
                            >
                              <Ban className="h-3.5 w-3.5" />
                              <span>{t('作废', 'Void')}</span>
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
