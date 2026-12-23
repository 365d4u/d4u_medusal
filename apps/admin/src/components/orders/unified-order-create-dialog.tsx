'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Check, Loader2, Search, UserCheck, X } from 'lucide-react'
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
const NO_POLICY_VALUE = '__none__'

export function UnifiedOrderCreateDialog({
  open,
  onOpenChange,
  onCreated,
}: UnifiedOrderCreateDialogProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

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

  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)

  const searchAbortRef = React.useRef<AbortController | null>(null)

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
    setSubmitting(false)
    setSubmitError(null)
  }, [])

  React.useEffect(() => {
    if (!open) {
      searchAbortRef.current?.abort()
      return
    }
    resetForm()
  }, [open, resetForm])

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitError(null)

    let payload
    try {
      payload = buildCreateUnifiedOrderPayload({
        customer_no: effectiveCustomerNo,
        title,
        fulfillment_mode: fulfillmentMode,
        product_total_usd: productTotalUsd,
        shipping_fee_usd: shippingFeeUsd,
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
        t(
          `已生成正式订单 ${res.order.order_no}`,
          `Created official order ${res.order.order_no}`
        )
      )
      onOpenChange(false)
      onCreated(res.order)
    } catch (err) {
      setSubmitError(formatUnifiedOrderError(err, locale))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-xl bg-background border-[#E5E2DC] dark:border-border"
        data-testid="unified-order-create-dialog"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            {t('新建 CD 订单', 'New CD Order')}
          </DialogTitle>
          <DialogDescription>
            {t(
              '选择活跃客户主档并登记产品总价与运费，提交后立即分配正式 CD 单号。',
              'Select an active CUS customer profile and enter pricing to issue an official CD order number.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Customer Picker */}
          <div className="space-y-2">
            <Label htmlFor="unified-order-customer-search">
              {t('归属活跃客户 (CUS)', 'Active Customer (CUS)')}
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
                    <div className="truncate text-xs font-medium text-foreground">
                      {selectedCustomer.display_name || t('未填写姓名', 'Unnamed')}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {selectedCustomer.primary_email || t('暂无主邮箱', 'No primary email')}
                    </div>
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
                      '搜索活跃 CUS 编号、姓名、邮箱或电话...',
                      'Search active CUS no, name, email, or phone...'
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
                        {t('正在检索活跃客户主档...', 'Searching active customer profiles...')}
                      </div>
                    ) : customerResults.length === 0 ? (
                      <div className="px-3 py-2.5 text-xs text-muted-foreground">
                        {t('未找到匹配的活跃 CUS 客户', 'No matching active CUS customer found')}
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
                            <span className="truncate text-xs font-medium text-foreground">
                              {profile.display_name || t('未填写姓名', 'Unnamed')}
                            </span>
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
                  placeholder={t('输入活跃客户编号，例如 CUS10001', 'Enter active CUS no, e.g. CUS10001')}
                  className="font-mono"
                  data-testid="create-order-cus-manual-input"
                />
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    '当前账号无客户主档搜索权限，可直接输入有效活跃 CUS 编号建单。',
                    'Enter an active CUS customer number directly.'
                  )}
                </p>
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
                '例如：18K 金定制莫桑钻古巴链 / 925 银现货吊坠',
                'e.g. 18K Custom Moissanite Cuban Link / 925 Silver Pendant'
              )}
              maxLength={256}
              required
              data-testid="create-order-title-input"
            />
          </div>

          {/* Fulfillment Mode */}
          <div className="space-y-1.5">
            <Label>{t('履约模式', 'Fulfillment Mode')}</Label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    value: 'bespoke',
                    title: t('定制 (Bespoke)', 'Bespoke'),
                    desc: t('含草图、3D、生产等定制里程碑', 'Includes sketch, 3D & production'),
                  },
                  {
                    value: 'standard',
                    title: t('现货 (Standard)', 'Standard'),
                    desc: t('现货配货、质检与直发交付', 'In-stock fulfillment & delivery'),
                  },
                ] as const
              ).map(opt => {
                const active = fulfillmentMode === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setFulfillmentMode(opt.value)}
                    data-testid={`create-order-mode-${opt.value}`}
                    className={
                      active
                        ? 'flex flex-col items-start rounded-lg border border-[#0B0B0B] bg-[#0B0B0B] px-3 py-2.5 text-left text-white transition-colors cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                        : 'flex flex-col items-start rounded-lg border border-[#E5E2DC] bg-card px-3 py-2.5 text-left text-foreground hover:bg-[#F7F6F3] transition-colors cursor-pointer dark:border-border dark:hover:bg-muted/40'
                    }
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      {active ? <Check className="h-3.5 w-3.5" /> : null}
                      {opt.title}
                    </span>
                    <span
                      className={
                        active
                          ? 'mt-0.5 text-[11px] text-white/75 dark:text-primary-foreground/75'
                          : 'mt-0.5 text-[11px] text-muted-foreground'
                      }
                    >
                      {opt.desc}
                    </span>
                  </button>
                )
              })}
            </div>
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
            <Label>{t('水位线模板（可选）', 'Threshold Policy Template (Optional)')}</Label>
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
            <p className="text-[11px] text-muted-foreground">
              {t(
                '实付进度按累计实付占产品总价的百分比计算，不限制收款笔数；发货前需结清全部产品款与运费。',
                'Payment progress is tracked against product total with unlimited installments; full settlement is required before shipment.'
              )}
            </p>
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
              disabled={submitting || !effectiveCustomerNo || !title.trim()}
              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
              data-testid="create-order-submit-btn"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {t('立即生成 CD 订单', 'Create CD Order')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
