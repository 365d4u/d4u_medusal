'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Check, Image as ImageIcon, Loader2, Package, RotateCcw, Search, UserCheck, X } from 'lucide-react'
import {
  customerProfilesApi,
  formatCustomerProfileError,
  type AdminCustomerProfileSummary,
} from '@/lib/customer-profiles-api'
import {
  buildCreateUnifiedOrderPayload,
  formatUnifiedOrderError,
  previewGrandTotalUsd,
  THRESHOLD_POLICY_OPTIONS,
  unifiedOrdersApi,
  type AdminOrderProductOption,
  type UnifiedFulfillmentMode,
  type UnifiedOrder,
} from '@/lib/unified-orders-api'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

interface UnifiedOrderCreateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (order: UnifiedOrder) => void
}

const CUSTOMER_SEARCH_DEBOUNCE_MS = 260
const PRODUCT_SEARCH_DEBOUNCE_MS = 260
const NO_POLICY_VALUE = '__none__'
const DEFAULT_VARIANT_VALUE = '__default__'

export function UnifiedOrderCreateDialog({
  open,
  onOpenChange,
  onCreated,
}: UnifiedOrderCreateDialogProps) {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  const [customerQuery, setCustomerQuery] = React.useState('')
  const [customerResults, setCustomerResults] = React.useState<AdminCustomerProfileSummary[]>([])
  const [searchingCustomers, setSearchingCustomers] = React.useState(false)
  const [customerSearchError, setCustomerSearchError] = React.useState<string | null>(null)
  const [selectedCustomer, setSelectedCustomer] = React.useState<AdminCustomerProfileSummary | null>(
    null
  )
  const [manualCustomerNo, setManualCustomerNo] = React.useState('')

  const [title, setTitle] = React.useState('')
  const [fulfillmentMode, setFulfillmentMode] = React.useState<UnifiedFulfillmentMode>('bespoke')
  const [productTotalUsd, setProductTotalUsd] = React.useState('')
  const [shippingFeeUsd, setShippingFeeUsd] = React.useState('0.00')
  const [thresholdPolicyCode, setThresholdPolicyCode] = React.useState<string>(NO_POLICY_VALUE)

  // Product Binding State
  const [selectedProduct, setSelectedProduct] = React.useState<AdminOrderProductOption | null>(null)
  const [selectedVariantId, setSelectedVariantId] = React.useState<string>(DEFAULT_VARIANT_VALUE)
  const [bespokeProductSearchOpen, setBespokeProductSearchOpen] = React.useState(false)
  const [productQuery, setProductQuery] = React.useState('')
  const [productResults, setProductResults] = React.useState<AdminOrderProductOption[]>([])
  const [searchingProducts, setSearchingProducts] = React.useState(false)
  const [productSearchError, setProductSearchError] = React.useState<string | null>(null)

  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)

  const searchAbortRef = React.useRef<AbortController | null>(null)
  const productSearchAbortRef = React.useRef<AbortController | null>(null)

  const resetForm = React.useCallback(() => {
    setCustomerQuery('')
    setCustomerResults([])
    setSearchingCustomers(false)
    setCustomerSearchError(null)
    setSelectedCustomer(null)
    setManualCustomerNo('')
    setTitle('')
    setFulfillmentMode('bespoke')
    setProductTotalUsd('')
    setShippingFeeUsd('0.00')
    setThresholdPolicyCode(NO_POLICY_VALUE)
    setSelectedProduct(null)
    setSelectedVariantId(DEFAULT_VARIANT_VALUE)
    setBespokeProductSearchOpen(false)
    setProductQuery('')
    setProductResults([])
    setSearchingProducts(false)
    setProductSearchError(null)
    setSubmitting(false)
    setSubmitError(null)
  }, [])

  React.useEffect(() => {
    if (!open) {
      searchAbortRef.current?.abort()
      productSearchAbortRef.current?.abort()
      return
    }
    resetForm()
  }, [open, resetForm])

  const shouldSearchProducts =
    open &&
    !selectedProduct &&
    (fulfillmentMode === 'standard' || bespokeProductSearchOpen)

  React.useEffect(() => {
    if (!shouldSearchProducts) {
      productSearchAbortRef.current?.abort()
      return
    }
    const trimmed = productQuery.trim()
    const controller = new AbortController()
    productSearchAbortRef.current?.abort()
    productSearchAbortRef.current = controller

    const timer = window.setTimeout(async () => {
      setSearchingProducts(true)
      setProductSearchError(null)
      try {
        const res = await unifiedOrdersApi.searchProducts(
          { q: trimmed || undefined, limit: 20 },
          controller.signal
        )
        if (!controller.signal.aborted) {
          setProductResults(res.products || [])
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setProductResults([])
          setProductSearchError(formatUnifiedOrderError(err, locale))
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchingProducts(false)
        }
      }
    }, trimmed ? PRODUCT_SEARCH_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [shouldSearchProducts, productQuery, locale])

  React.useEffect(() => {
    if (!open || !permissions.canAccessCustomers || selectedCustomer) return
    const trimmed = customerQuery.trim()
    const controller = new AbortController()
    searchAbortRef.current?.abort()
    searchAbortRef.current = controller

    const timer = window.setTimeout(async () => {
      setSearchingCustomers(true)
      setCustomerSearchError(null)
      try {
        const res = await customerProfilesApi.list(
          {
            q: trimmed || undefined,
            status: 'active',
            limit: 8,
            offset: 0,
          },
          controller.signal
        )
        if (!controller.signal.aborted) {
          setCustomerResults((res.profiles || []).filter(p => p.status === 'active'))
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setCustomerResults([])
          setCustomerSearchError(formatCustomerProfileError(err, locale))
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchingCustomers(false)
        }
      }
    }, trimmed ? CUSTOMER_SEARCH_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, permissions.canAccessCustomers, customerQuery, selectedCustomer, locale])

  const effectiveCustomerNo = selectedCustomer
    ? selectedCustomer.customer_no
    : manualCustomerNo.trim().toUpperCase()

  const previewGrandTotal = React.useMemo(
    () => previewGrandTotalUsd(productTotalUsd, shippingFeeUsd, locale),
    [productTotalUsd, shippingFeeUsd, locale]
  )

  const isStandardMissingProduct = fulfillmentMode === 'standard' && !selectedProduct

  const handleSelectProduct = (product: AdminOrderProductOption) => {
    setSelectedProduct(product)
    setBespokeProductSearchOpen(false)
    setSubmitError(null)
    if (product.variants.length === 1) {
      setSelectedVariantId(product.variants[0].id)
    } else {
      setSelectedVariantId(DEFAULT_VARIANT_VALUE)
    }
    if (!title.trim()) {
      setTitle(product.product_title)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customOrderMutationsEnabled) return
    setSubmitError(null)

    let payload
    try {
      payload = buildCreateUnifiedOrderPayload({
        customer_no: effectiveCustomerNo,
        title,
        fulfillment_mode: fulfillmentMode,
        product_total_usd: productTotalUsd,
        shipping_fee_usd: shippingFeeUsd,
        product_id: selectedProduct?.product_id ?? null,
        variant_id:
          selectedProduct && selectedVariantId !== DEFAULT_VARIANT_VALUE
            ? selectedVariantId
            : null,
        threshold_policy_code:
          thresholdPolicyCode === NO_POLICY_VALUE ? undefined : thresholdPolicyCode,
        locale,
      })
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : t('请检查表单输入', 'Check form inputs'))
      return
    }

    setSubmitting(true)
    try {
      const res = await unifiedOrdersApi.create(payload)
      toast.success(
        t(`已创建订单 ${res.order.order_no}`, `Created order ${res.order.order_no}`)
      )
      onOpenChange(false)
      onCreated(res.order)
    } catch (err) {
      setSubmitError(formatUnifiedOrderError(err, locale))
    } finally {
      setSubmitting(false)
    }
  }

  if (!customOrderMutationsEnabled) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-xl max-h-[90vh] overflow-y-auto bg-background border-[#E5E2DC] dark:border-border"
        data-testid="unified-order-create-dialog"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            {t('新建订单', 'New Order')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('新建订单', 'New Order')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Customer Picker */}
          <div className="space-y-2">
            <Label htmlFor="unified-order-customer-search">
              {t('客户编号', 'Customer')}
              <span className="ml-1 text-red-600">*</span>
            </Label>

            {selectedCustomer ? (
              <div
                className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 dark:border-border dark:bg-muted/40"
                data-testid="selected-cus-card"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserCheck className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span className="rounded bg-[#0B0B0B] px-2 py-0.5 font-mono text-xs font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                    {selectedCustomer.customer_no}
                  </span>
                  <div className="min-w-0">
                    {selectedCustomer.display_name ? (
                      <div className="truncate text-xs font-medium text-foreground">
                        {selectedCustomer.display_name}
                      </div>
                    ) : null}
                    {selectedCustomer.primary_email ? (
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {selectedCustomer.primary_email}
                      </div>
                    ) : null}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setSelectedCustomer(null)
                    setManualCustomerNo('')
                  }}
                  data-testid="clear-selected-cus-btn"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('重选', 'Change')}
                </Button>
              </div>
            ) : permissions.canAccessCustomers ? (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="unified-order-customer-search"
                    value={customerQuery}
                    onChange={e => {
                      const val = e.target.value
                      setCustomerQuery(val)
                      if (/^CUS\d+$/i.test(val.trim())) {
                        setManualCustomerNo(val.trim().toUpperCase())
                      } else {
                        setManualCustomerNo('')
                      }
                    }}
                    placeholder={t(
                      '搜索客户编号、姓名、邮箱或电话',
                      'Search customer no, name, email, or phone'
                    )}
                    className="pl-8"
                    data-testid="create-order-cus-search-input"
                  />
                </div>

                {customerSearchError ? (
                  <p className="text-xs text-red-600">{customerSearchError}</p>
                ) : (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E5E2DC] bg-card divide-y divide-border dark:border-border">
                    {searchingCustomers ? (
                      <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('搜索中...', 'Searching...')}
                      </div>
                    ) : customerResults.length === 0 ? (
                      <div className="px-3 py-2.5 text-xs text-muted-foreground">
                        {t('未找到匹配客户', 'No matching customer')}
                      </div>
                    ) : (
                      customerResults.map(profile => (
                        <button
                          key={profile.customer_no}
                          type="button"
                          onClick={() => {
                            setSelectedCustomer(profile)
                            setManualCustomerNo(profile.customer_no)
                          }}
                          data-testid={`pick-cus-${profile.customer_no}`}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-[#F7F6F3] dark:hover:bg-muted/50 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="rounded bg-[#0B0B0B] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                              {profile.customer_no}
                            </span>
                            {profile.display_name ? (
                              <span className="truncate text-xs font-medium text-foreground">
                                {profile.display_name}
                              </span>
                            ) : null}
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {profile.primary_email || ''}
                            </span>
                          </div>
                          <Badge variant="success" className="text-[10px]">
                            {t('活跃', 'Active')}
                          </Badge>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <Input
                  id="unified-order-customer-search"
                  value={manualCustomerNo}
                  onChange={e => setManualCustomerNo(e.target.value)}
                  placeholder={t('输入客户编号，例如 CUS10001', 'Enter customer no, e.g. CUS10001')}
                  className="font-mono"
                  data-testid="create-order-cus-manual-input"
                />
              </div>
            )}
          </div>

          {/* Product Title */}
          <div className="space-y-1.5">
            <Label htmlFor="unified-order-title">
              {t('产品标题', 'Product Title')}
              <span className="ml-1 text-red-600">*</span>
            </Label>
            <Input
              id="unified-order-title"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder={t(
                '例如：18K 金定制古巴链 / 925 银吊坠',
                'e.g. 18K Custom Cuban Link / 925 Silver Pendant'
              )}
              maxLength={256}
              required
              data-testid="create-order-title-input"
            />
          </div>

          {/* Fulfillment Mode */}
          <div className="space-y-1.5">
            <Label>{t('类型', 'Type')}</Label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    value: 'bespoke',
                    title: t('定制', 'Bespoke'),
                  },
                  {
                    value: 'standard',
                    title: t('标品', 'Standard'),
                  },
                ] as const
              ).map(opt => {
                const active = fulfillmentMode === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setFulfillmentMode(opt.value)
                      setSubmitError(null)
                      if (opt.value === 'bespoke') {
                        setBespokeProductSearchOpen(false)
                      }
                    }}
                    data-testid={`create-order-mode-${opt.value}`}
                    className={
                      active
                        ? 'flex items-center justify-center gap-1.5 rounded-lg border border-[#0B0B0B] bg-[#0B0B0B] px-3 py-2 text-xs font-semibold text-white transition-colors cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                        : 'flex items-center justify-center gap-1.5 rounded-lg border border-[#E5E2DC] bg-card px-3 py-2 text-xs font-medium text-foreground hover:bg-[#F7F6F3] transition-colors cursor-pointer dark:border-border dark:hover:bg-muted/40'
                    }
                  >
                    {active ? <Check className="h-3.5 w-3.5" /> : null}
                    {opt.title}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Product Binding Section */}
          <div className="space-y-2" data-testid="create-order-product-section">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="unified-order-product-search">
                {t('挂靠商品', 'Linked Product')}
                {fulfillmentMode === 'standard' ? (
                  <span className="ml-1 text-red-600">*</span>
                ) : (
                  <span className="ml-1 text-xs font-normal text-muted-foreground">
                    ({t('默认通用定制商品', 'defaults to generic custom product')})
                  </span>
                )}
              </Label>
              {fulfillmentMode === 'bespoke' && selectedProduct ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setSelectedProduct(null)
                    setSelectedVariantId(DEFAULT_VARIANT_VALUE)
                    setBespokeProductSearchOpen(false)
                  }}
                  data-testid="create-order-restore-generic-product-btn"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t('恢复默认通用商品', 'Restore Default')}
                </Button>
              ) : null}
            </div>

            {selectedProduct ? (
              <div
                className="space-y-2.5 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3 dark:border-border dark:bg-muted/40"
                data-testid="create-order-selected-product-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {selectedProduct.product_thumbnail ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={selectedProduct.product_thumbnail}
                        alt={selectedProduct.product_title}
                        className="h-10 w-10 shrink-0 rounded-md border border-[#E5E2DC] object-cover bg-white dark:border-border"
                      />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-[#E5E2DC] bg-white text-muted-foreground dark:border-border dark:bg-background">
                        <Package className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-foreground">
                        {selectedProduct.product_title}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {selectedProduct.variants.length > 0
                          ? t(
                              `${selectedProduct.variants.length} 个规格`,
                              `${selectedProduct.variants.length} variant(s)`
                            )
                          : t('已上架商品', 'Published product')}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs bg-background shrink-0"
                    onClick={() => {
                      setSelectedProduct(null)
                      setSelectedVariantId(DEFAULT_VARIANT_VALUE)
                      if (fulfillmentMode === 'bespoke') {
                        setBespokeProductSearchOpen(true)
                      }
                    }}
                    data-testid="create-order-change-product-btn"
                  >
                    {t('更换', 'Change')}
                  </Button>
                </div>

                {selectedProduct.variants.length > 1 ? (
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">
                      {t('选择规格（可选）', 'Variant (Optional)')}
                    </Label>
                    <Select value={selectedVariantId} onValueChange={setSelectedVariantId}>
                      <SelectTrigger
                        className="h-8 bg-background text-xs"
                        data-testid="create-order-variant-select"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_VARIANT_VALUE}>
                          {t('不指定具体规格', 'No specific variant')}
                        </SelectItem>
                        {selectedProduct.variants.map(v => (
                          <SelectItem key={v.id} value={v.id}>
                            {v.sku ? `${v.title} (${v.sku})` : v.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>
            ) : fulfillmentMode === 'bespoke' && !bespokeProductSearchOpen ? (
              <div
                className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 dark:border-border dark:bg-muted/40"
                data-testid="create-order-generic-product-default"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="muted" className="text-[11px] font-medium">
                      {t('通用定制商品（未上架）', 'Generic Custom Product (Unlisted)')}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      '定制订单默认自动挂靠此商品，也可按需搜索替换为已上架商品。',
                      'Bespoke orders automatically use this default unless replaced with a catalog product.'
                    )}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs bg-background shrink-0"
                  onClick={() => setBespokeProductSearchOpen(true)}
                  data-testid="create-order-replace-generic-product-btn"
                >
                  <Search className="h-3 w-3" />
                  {t('替换商品', 'Replace')}
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="unified-order-product-search"
                      value={productQuery}
                      onChange={e => setProductQuery(e.target.value)}
                      placeholder={t(
                        '搜索已上架商品名称 / 货号 SKU',
                        'Search published products by title or SKU'
                      )}
                      className="pl-8"
                      data-testid="create-order-product-search-input"
                    />
                  </div>
                  {fulfillmentMode === 'bespoke' ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-9 px-2.5 text-xs"
                      onClick={() => setBespokeProductSearchOpen(false)}
                    >
                      {t('用默认', 'Use Default')}
                    </Button>
                  ) : null}
                </div>

                {productSearchError ? (
                  <p className="text-xs text-red-600">{productSearchError}</p>
                ) : (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E5E2DC] bg-card divide-y divide-border dark:border-border">
                    {searchingProducts ? (
                      <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('搜索商品中...', 'Searching products...')}
                      </div>
                    ) : productResults.length === 0 ? (
                      <div className="px-3 py-2.5 text-xs text-muted-foreground">
                        {t('未找到匹配的已上架商品', 'No matching published products')}
                      </div>
                    ) : (
                      productResults.map(prod => (
                        <button
                          key={prod.product_id}
                          type="button"
                          onClick={() => handleSelectProduct(prod)}
                          data-testid={`pick-product-${prod.product_id}`}
                          className="flex w-full items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#F7F6F3] dark:hover:bg-muted/50 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {prod.product_thumbnail ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={prod.product_thumbnail}
                                alt={prod.product_title}
                                className="h-8 w-8 shrink-0 rounded border border-[#E5E2DC] object-cover bg-[#F7F6F3] dark:border-border"
                              />
                            ) : (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted">
                                <ImageIcon className="h-3.5 w-3.5" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-foreground">
                                {prod.product_title}
                              </div>
                              {prod.variants.length > 0 && prod.variants[0].sku ? (
                                <div className="truncate font-mono text-[10px] text-muted-foreground">
                                  SKU: {prod.variants[0].sku}
                                  {prod.variants.length > 1
                                    ? ` · +${prod.variants.length - 1}`
                                    : ''}
                                </div>
                              ) : null}
                            </div>
                          </div>
                          <Badge variant="outline" className="text-[10px] shrink-0">
                            {t('选择', 'Select')}
                          </Badge>
                        </button>
                      ))
                    )}
                  </div>
                )}

                {isStandardMissingProduct ? (
                  <p
                    className="text-[11px] font-medium text-amber-800 dark:text-amber-300"
                    data-testid="create-order-standard-product-required-hint"
                  >
                    {t(
                      '标品订单必须选择已上架商品后方可提交创建。',
                      'Please select a published product before creating a standard order.'
                    )}
                  </p>
                ) : null}
              </div>
            )}
          </div>

          {/* Pricing Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="unified-order-product-total">
                {t('产品总价 (USD)', 'Product Total (USD)')}
              </Label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  $
                </span>
                <Input
                  id="unified-order-product-total"
                  inputMode="decimal"
                  value={productTotalUsd}
                  onChange={e => setProductTotalUsd(e.target.value)}
                  placeholder={t('留空表示暂未定价，例如 1280.00', 'Leave empty if unpriced')}
                  className="pl-7 tabular-nums"
                  data-testid="create-order-product-total-input"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="unified-order-shipping-fee">
                {t('运费 (USD)', 'Shipping Fee (USD)')}
                <span className="ml-1 text-red-600">*</span>
              </Label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  $
                </span>
                <Input
                  id="unified-order-shipping-fee"
                  inputMode="decimal"
                  value={shippingFeeUsd}
                  onChange={e => setShippingFeeUsd(e.target.value)}
                  placeholder="0.00"
                  className="pl-7 tabular-nums"
                  required
                  data-testid="create-order-shipping-fee-input"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs dark:border-border dark:bg-muted/40">
            <span className="text-muted-foreground">
              {t('预计应付总额（产品总价 + 运费）', 'Estimated Grand Total (Product + Shipping)')}
            </span>
            <span className="font-semibold text-foreground tabular-nums">
              {previewGrandTotal ?? t('未定价', 'Unpriced')}
            </span>
          </div>

          {/* Optional Threshold Policy Template */}
          <div className="space-y-1.5">
            <Label>{t('水位线模板（可选）', 'Threshold Policy (Optional)')}</Label>
            <Select value={thresholdPolicyCode} onValueChange={setThresholdPolicyCode}>
              <SelectTrigger data-testid="create-order-policy-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {THRESHOLD_POLICY_OPTIONS.map(opt => (
                  <SelectItem
                    key={opt.code || NO_POLICY_VALUE}
                    value={opt.code || NO_POLICY_VALUE}
                  >
                    {locale === 'en' ? opt.labelEn : opt.labelZh}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {submitError ? (
            <Alert variant="destructive" data-testid="create-order-error-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('创建订单失败', 'Failed to Create Order')}</AlertTitle>
              <AlertDescription className="text-xs">{submitError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                submitting ||
                !effectiveCustomerNo ||
                !title.trim() ||
                isStandardMissingProduct
              }
              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
              data-testid="create-order-submit-btn"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {t('创建订单', 'Create Order')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
