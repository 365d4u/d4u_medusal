'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Search, Truck } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  ShippingFeeBillDTO,
  ShippingFeeBillSourceOrderType,
} from '@/lib/admin-types'
import {
  normalizeNativeSourceOrderNo,
  translateSourceOrderType,
  validateCreateShippingBillDraft,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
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
import { Textarea } from '@/components/ui/textarea'

export interface BoundShippingBillOrder {
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id?: string | null
  source_order_no: string
  customer_email: string
  customer_id?: string | null
}

interface OrderCandidate {
  id: string
  orderNo: string
  customerEmail: string
  customerId?: string | null
  subtitle?: string
}

export function CreateShippingBillDialog({
  open,
  onOpenChange,
  boundOrder,
  defaultCustomerEmail,
  defaultCustomerId,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  boundOrder?: BoundShippingBillOrder | null
  defaultCustomerEmail?: string
  defaultCustomerId?: string | null
  onCreated: (bill: ShippingFeeBillDTO) => void
}) {
  const { locale, t } = useAdminI18n()

  const [sourceType, setSourceType] = React.useState<ShippingFeeBillSourceOrderType>('native_order')
  const [sourceOrderId, setSourceOrderId] = React.useState('')
  const [sourceOrderNo, setSourceOrderNo] = React.useState('')
  const [customerEmail, setCustomerEmail] = React.useState('')
  const [customerId, setCustomerId] = React.useState<string | null>(null)
  const [originalMethod, setOriginalMethod] = React.useState('')
  const [requestedMethod, setRequestedMethod] = React.useState('DHL Express')
  const [amountUsd, setAmountUsd] = React.useState('')
  const [note, setNote] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)

  // Order lookup for unbound native / custom orders with strict AbortController + monotonic seq guards (P1-3)
  const [orderSearchQuery, setOrderSearchQuery] = React.useState('')
  const [searchingOrders, setSearchingOrders] = React.useState(false)
  const [orderCandidates, setOrderCandidates] = React.useState<OrderCandidate[]>([])
  const searchSeqRef = React.useRef(0)
  const searchAbortRef = React.useRef<AbortController | null>(null)
  const lookupSeqRef = React.useRef(0)
  const lookupAbortRef = React.useRef<AbortController | null>(null)
  const activeSourceTypeRef = React.useRef<ShippingFeeBillSourceOrderType>('native_order')
  const activeCandidateIdRef = React.useRef<string | null>(null)
  const mountedRef = React.useRef(true)
  const openSessionRef = React.useRef(0)
  const isOpenRef = React.useRef(open)
  isOpenRef.current = open

  const cancelAllLookups = React.useCallback(() => {
    searchAbortRef.current?.abort()
    searchAbortRef.current = null
    searchSeqRef.current += 1
    setSearchingOrders(false)
    lookupAbortRef.current?.abort()
    lookupAbortRef.current = null
    lookupSeqRef.current += 1
    activeCandidateIdRef.current = null
  }, [])

  const isBound = Boolean(boundOrder)

  React.useEffect(() => {
    openSessionRef.current += 1
    cancelAllLookups()
    setSubmitting(false)
    if (!open) return
    setFormError(null)
    setOrderSearchQuery('')
    setOrderCandidates([])
    if (boundOrder) {
      activeSourceTypeRef.current = boundOrder.source_order_type
      setSourceType(boundOrder.source_order_type)
      setSourceOrderId(boundOrder.source_order_id || '')
      setSourceOrderNo(
        boundOrder.source_order_type === 'native_order'
          ? normalizeNativeSourceOrderNo(null, boundOrder.source_order_no)
          : boundOrder.source_order_no
      )
      setCustomerEmail(boundOrder.customer_email || '')
      setCustomerId(boundOrder.customer_id || null)
    } else {
      activeSourceTypeRef.current = 'native_order'
      setSourceType('native_order')
      setSourceOrderId('')
      setSourceOrderNo('')
      setCustomerEmail((defaultCustomerEmail || '').trim().toLowerCase())
      setCustomerId(defaultCustomerId || null)
    }
    setOriginalMethod('')
    setRequestedMethod('DHL Express')
    setAmountUsd('')
    setNote('')
  }, [open, boundOrder, defaultCustomerEmail, defaultCustomerId, cancelAllLookups])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      isOpenRef.current = false
      openSessionRef.current += 1
      cancelAllLookups()
    }
  }, [cancelAllLookups])

  const handleSourceTypeChange = (next: ShippingFeeBillSourceOrderType) => {
    cancelAllLookups()
    activeSourceTypeRef.current = next
    setSourceType(next)
    setSourceOrderId('')
    setSourceOrderNo('')
    setCustomerId(null)
    setOrderSearchQuery('')
    setOrderCandidates([])
    setFormError(null)
  }

  const handleSearchOrders = async () => {
    searchAbortRef.current?.abort()
    const controller = new AbortController()
    searchAbortRef.current = controller
    const seq = ++searchSeqRef.current
    const expectedType = sourceType
    const q = orderSearchQuery.trim()
    setSearchingOrders(true)
    setFormError(null)
    try {
      if (expectedType === 'custom_order') {
        const cleanEmail = (q.includes('@') ? q : customerEmail).trim().toLowerCase()
        const res = await adminApi.listCustomOrders(
          {
            ...(cleanEmail && cleanEmail.includes('@') && !q ? { customer_email: cleanEmail } : {}),
            ...(q.includes('@') ? { customer_email: q.toLowerCase() } : {}),
            limit: 50,
          },
          controller.signal
        )
        if (
          controller.signal.aborted ||
          !isOpenRef.current ||
          seq !== searchSeqRef.current ||
          activeSourceTypeRef.current !== expectedType
        ) {
          return
        }
        const qLower = q.toLowerCase()
        const list = (res.orders || [])
          .filter(o => {
            if (!qLower) return true
            return (
              o.order_no.toLowerCase().includes(qLower) ||
              o.id.toLowerCase().includes(qLower) ||
              o.customer_email.toLowerCase().includes(qLower) ||
              o.title.toLowerCase().includes(qLower)
            )
          })
          .slice(0, 8)
          .map(o => ({
            id: o.id,
            orderNo: o.order_no,
            customerEmail: o.customer_email,
            customerId: o.customer_id,
            subtitle: o.title,
          }))
        setOrderCandidates(list)
      } else if (expectedType === 'native_order') {
        const res = await adminApi.listOrderCenterOrders(
          {
            order_kind: 'standard',
            ...(q ? { q } : {}),
            limit: 8,
          },
          controller.signal
        )
        if (
          controller.signal.aborted ||
          !isOpenRef.current ||
          seq !== searchSeqRef.current ||
          activeSourceTypeRef.current !== expectedType
        ) {
          return
        }
        const list: OrderCandidate[] = (res.orders || []).map(o => ({
          id: o.order_id,
          orderNo: normalizeNativeSourceOrderNo(null, o.order_no),
          customerEmail: '',
          customerId: null,
          subtitle: o.order_id,
        }))
        setOrderCandidates(list)
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        !isOpenRef.current ||
        seq !== searchSeqRef.current ||
        activeSourceTypeRef.current !== expectedType
      ) {
        return
      }
      setOrderCandidates([])
      setFormError(err instanceof Error ? err.message : t('搜索订单失败', 'Order lookup failed'))
    } finally {
      if (seq === searchSeqRef.current) setSearchingOrders(false)
    }
  }

  const handleSelectCandidate = async (candidate: OrderCandidate) => {
    lookupAbortRef.current?.abort()
    lookupAbortRef.current = null
    const seq = ++lookupSeqRef.current
    const expectedType = sourceType
    activeCandidateIdRef.current = candidate.id

    setSourceOrderId(candidate.id)
    setSourceOrderNo(candidate.orderNo)
    setOrderCandidates([])
    setFormError(null)
    if (candidate.customerEmail) {
      setCustomerEmail(candidate.customerEmail.toLowerCase())
      setCustomerId(candidate.customerId || null)
      return
    }
    // Clear stale customerId from any previously selected order/customer before async native lookup
    setCustomerId(null)
    if (expectedType === 'native_order') {
      const controller = new AbortController()
      lookupAbortRef.current = controller
      try {
        const nat = await adminApi.getNativeOrder(candidate.id, controller.signal)
        if (
          controller.signal.aborted ||
          !isOpenRef.current ||
          seq !== lookupSeqRef.current ||
          activeSourceTypeRef.current !== expectedType ||
          activeCandidateIdRef.current !== candidate.id
        ) {
          return
        }
        const exactNo = normalizeNativeSourceOrderNo(nat.display_id, candidate.orderNo)
        setSourceOrderNo(exactNo)
        const email = (nat.email || nat.customer?.email || '').trim().toLowerCase()
        if (email) setCustomerEmail(email)
        setCustomerId(nat.customer?.id || null)
      } catch {
        // Ignore aborted or failed lookup; staff can enter email manually
      }
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const check = validateCreateShippingBillDraft(
      {
        source_order_type: sourceType,
        source_order_id: sourceOrderId,
        source_order_no: sourceOrderNo,
        customer_email: customerEmail,
        customer_id: customerId,
        original_shipping_method: originalMethod,
        requested_shipping_method: requestedMethod,
        amount_usd: amountUsd,
        note,
      },
      locale
    )
    if (!check.ok) {
      setFormError(check.error)
      return
    }

    const submitSession = openSessionRef.current
    setSubmitting(true)
    setFormError(null)
    try {
      const { bill } = await adminApi.createShippingFeeBill(check.payload)
      // P1-4: Bind callback strictly to the active open dialog session!
      // If staff closed/reopened the dialog (or switched context) while POST was in flight,
      // do NOT call onCreated or close a newly opened dialog.
      if (!mountedRef.current || !isOpenRef.current || submitSession !== openSessionRef.current) {
        toast.info(
          t(
            `已创建物流账单 ${bill.bill_no}（原建单窗口已关闭）`,
            `Created shipping bill ${bill.bill_no} (dialog was closed)`
          )
        )
        return
      }
      toast.success(t(`已创建物流账单 ${bill.bill_no}`, `Created shipping bill ${bill.bill_no}`))
      onCreated(bill)
      onOpenChange(false)
    } catch (err) {
      if (!mountedRef.current || !isOpenRef.current || submitSession !== openSessionRef.current) {
        return
      }
      setFormError(
        err instanceof Error ? err.message : t('创建物流账单失败', 'Failed to create shipping bill')
      )
    } finally {
      if (mountedRef.current && isOpenRef.current && submitSession === openSessionRef.current) {
        setSubmitting(false)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="create-shipping-bill-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Truck className="h-4 w-4 text-muted-foreground" />
            <span>{t('新建物流账单', 'Create Shipping Fee Bill')}</span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {isBound && boundOrder ? (
            <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold tabular-nums">
                  {boundOrder.source_order_type === 'native_order' ? `#${sourceOrderNo}` : sourceOrderNo}
                </span>
                <Badge variant="outline">{translateSourceOrderType(sourceType, locale)}</Badge>
              </div>
              <div className="text-muted-foreground truncate">{customerEmail}</div>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label>{t('来源订单类型 *', 'Source Order Type *')}</Label>
                <Select
                  value={sourceType}
                  onValueChange={v => handleSourceTypeChange(v as ShippingFeeBillSourceOrderType)}
                >
                  <SelectTrigger data-testid="shipping-bill-source-type-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="native_order">{t('现货标品单', 'Standard Order')}</SelectItem>
                    <SelectItem value="custom_order">{t('定制单', 'Custom Order')}</SelectItem>
                    <SelectItem value="legacy_order">{t('老系统历史单', 'Legacy Order')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {sourceType !== 'legacy_order' && (
                <div className="space-y-2">
                  <Label>{t('检索来源订单', 'Find Source Order')}</Label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                      <Input
                        value={orderSearchQuery}
                        onChange={e => setOrderSearchQuery(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void handleSearchOrders()
                          }
                        }}
                        placeholder={
                          sourceType === 'native_order'
                            ? t('订单号或 Order ID', 'Order # or Order ID')
                            : t('定制单号、标题或客户邮箱', 'Custom order #, title, or email')
                        }
                        className="pl-8"
                        data-testid="shipping-bill-order-search-input"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void handleSearchOrders()}
                      disabled={searchingOrders}
                      data-testid="shipping-bill-order-search-btn"
                    >
                      {searchingOrders ? t('查询中...', 'Searching...') : t('查询', 'Search')}
                    </Button>
                  </div>

                  {orderCandidates.length > 0 && (
                    <div
                      className="max-h-40 overflow-y-auto rounded-lg border border-border divide-y divide-border bg-muted/30"
                      data-testid="shipping-bill-order-candidates"
                    >
                      {orderCandidates.map(c => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => void handleSelectCandidate(c)}
                          data-testid={`shipping-bill-order-option-${c.id}`}
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-accent cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold tabular-nums truncate">
                              {sourceType === 'native_order' ? `#${c.orderNo}` : c.orderNo}
                            </div>
                            <div className="text-[11px] text-muted-foreground truncate">
                              {c.customerEmail || c.subtitle || c.id}
                            </div>
                          </div>
                          <Badge variant="outline">{t('选择', 'Select')}</Badge>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>
                    {sourceType === 'legacy_order'
                      ? t('老系统单号 *', 'Legacy Order No *')
                      : t('来源订单号 *', 'Source Order No *')}
                  </Label>
                  <Input
                    value={sourceOrderNo}
                    onChange={e => {
                      lookupAbortRef.current?.abort()
                      lookupSeqRef.current += 1
                      activeCandidateIdRef.current = null
                      setSourceOrderNo(e.target.value)
                    }}
                    placeholder={
                      sourceType === 'legacy_order'
                        ? '55102'
                        : sourceType === 'native_order'
                          ? '1024'
                          : 'CO-20261216-018'
                    }
                    className="tabular-nums"
                    data-testid="shipping-bill-source-no-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>
                    {sourceType === 'legacy_order'
                      ? t('老系统 ID（选填）', 'Legacy ID (Optional)')
                      : t('来源订单主键 ID *', 'Source Order ID *')}
                  </Label>
                  <Input
                    value={sourceOrderId}
                    onChange={e => {
                      lookupAbortRef.current?.abort()
                      lookupSeqRef.current += 1
                      activeCandidateIdRef.current = null
                      setSourceOrderId(e.target.value)
                    }}
                    placeholder={sourceType === 'legacy_order' ? 'wc_55102' : 'order_... / co_...'}
                    className="font-mono text-xs"
                    data-testid="shipping-bill-source-id-input"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>{t('客户邮箱 *', 'Customer Email *')}</Label>
                <Input
                  type="email"
                  value={customerEmail}
                  onChange={e => {
                    // P1-3: Editing email invalidates in-flight detail lookup AND clears stale customer_id!
                    lookupAbortRef.current?.abort()
                    lookupSeqRef.current += 1
                    activeCandidateIdRef.current = null
                    setCustomerId(null)
                    setCustomerEmail(e.target.value)
                  }}
                  placeholder="customer@example.com"
                  data-testid="shipping-bill-email-input"
                />
              </div>
            </>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('原物流方式（选填）', 'Original Shipping (Optional)')}</Label>
              <Input
                value={originalMethod}
                onChange={e => setOriginalMethod(e.target.value)}
                placeholder="Standard Free"
                data-testid="shipping-bill-original-method-input"
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('目标物流方式 *', 'Requested Shipping *')}</Label>
              <Input
                value={requestedMethod}
                onChange={e => setRequestedMethod(e.target.value)}
                placeholder="DHL Express"
                data-testid="shipping-bill-requested-method-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('补收金额 (USD) *', 'Amount (USD) *')}</Label>
              <Input
                value={amountUsd}
                onChange={e => setAmountUsd(e.target.value)}
                placeholder="35.00"
                className="tabular-nums"
                data-testid="shipping-bill-amount-input"
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('结算币种', 'Currency')}</Label>
              <Input value="USD" disabled className="font-mono text-xs" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>{t('备注（选填，最多 1000 字）', 'Note (Optional, max 1000 chars)')}</Label>
            <Textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder={t('例如：客户升级加急 DHL', 'e.g. Customer requested DHL Express upgrade')}
              className="min-h-[64px]"
              data-testid="shipping-bill-note-input"
            />
          </div>

          {formError && (
            <div
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
              data-testid="shipping-bill-form-error"
            >
              {formError}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button type="submit" disabled={submitting} data-testid="shipping-bill-submit-btn">
              {submitting ? t('创建中...', 'Creating...') : t('创建物流账单', 'Create Bill')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
