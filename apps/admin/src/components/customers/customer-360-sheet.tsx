'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CreditCard,
  Loader2,
  MapPin,
  Package,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  User,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  AdminCustomerSummary,
  AdminPaymentCard,
  CustomOrderRecord,
  NativeMedusaOrderRecord,
} from '@/lib/admin-types'
import {
  computeNetPaidCents,
  formatDateTime,
  formatMinorAmount,
  formatMoney,
  getStageDisplayLabel,
  translateCustomerAccountType,
  translateOrderStatus,
  translatePaymentCardStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'

interface Customer360SheetProps {
  customerId: string | null
  initialSummary?: AdminCustomerSummary | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onCustomerUpdated: (customer: AdminCustomerSummary) => void
}

const ZERO_DECIMAL_CURRENCIES = new Set(['jpy', 'krw', 'vnd', 'clp', 'twd', 'bif', 'gnf'])
const THREE_DECIMAL_CURRENCIES = new Set(['bhd', 'jod', 'kwd', 'omr', 'tnd'])

function formatNativeOrderAmount(
  total: number | null | undefined,
  currencyCode: string | null | undefined = 'usd'
): string {
  if (total === null || total === undefined || !Number.isFinite(total)) return '—'
  const code = (currencyCode || 'usd').trim().toLowerCase()
  const digits = ZERO_DECIMAL_CURRENCIES.has(code)
    ? 0
    : THREE_DECIMAL_CURRENCIES.has(code)
      ? 3
      : 2
  const minor = Math.round(total * 10 ** digits)
  return formatMinorAmount(minor, code, digits)
}

function getCardBadgeVariant(
  status: string
): 'success' | 'info' | 'warning' | 'muted' | 'destructive' {
  switch (status) {
    case 'open':
      return 'success'
    case 'processing':
    case 'paid':
      return 'info'
    case 'expired':
      return 'warning'
    case 'cancelled':
    case 'canceled':
    default:
      return 'muted'
  }
}

export function Customer360Sheet({
  customerId,
  initialSummary,
  open,
  onOpenChange,
  onCustomerUpdated,
}: Customer360SheetProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)

  const [loadingProfile, setLoadingProfile] = React.useState(false)
  const [profileError, setProfileError] = React.useState<string | null>(null)
  const [customer, setCustomer] = React.useState<AdminCustomerSummary | null>(initialSummary ?? null)

  // Editable basic profile form
  const [firstName, setFirstName] = React.useState(initialSummary?.first_name ?? '')
  const [lastName, setLastName] = React.useState(initialSummary?.last_name ?? '')
  const [phone, setPhone] = React.useState(initialSummary?.phone ?? '')
  const [savingProfile, setSavingProfile] = React.useState(false)

  // Custom Orders slice
  const [loadingCustom, setLoadingCustom] = React.useState(false)
  const [customError, setCustomError] = React.useState<string | null>(null)
  const [customOrders, setCustomOrders] = React.useState<CustomOrderRecord[]>([])

  // Standard Native Orders slice
  const [loadingNative, setLoadingNative] = React.useState(false)
  const [nativeError, setNativeError] = React.useState<string | null>(null)
  const [nativeOrders, setNativeOrders] = React.useState<NativeMedusaOrderRecord[]>([])

  // Payment Cards slice
  const [loadingCards, setLoadingCards] = React.useState(false)
  const [cardsError, setCardsError] = React.useState<string | null>(null)
  const [paymentCards, setPaymentCards] = React.useState<AdminPaymentCard[]>([])

  const loadAllSlices = React.useCallback(
    async (targetId: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++reqSeqRef.current

      setLoadingProfile(true)
      setProfileError(null)
      setLoadingCustom(permissions.canAccessCustomOrders)
      setCustomError(null)
      setLoadingNative(permissions.canAccessNativeOrders)
      setNativeError(null)
      setLoadingCards(permissions.canAccessCustomOrders)
      setCardsError(null)

      const [profileRes, customRes, nativeRes, cardsRes] = await Promise.allSettled([
        adminApi.getCustomer(targetId, controller.signal),
        permissions.canAccessCustomOrders
          ? adminApi.listCustomOrders({ customer_id: targetId, limit: 50 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessNativeOrders
          ? adminApi.listNativeOrders({ customer_id: targetId, limit: 50 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessCustomOrders
          ? adminApi.listPaymentCards({ customer_id: targetId, limit: 50 }, controller.signal)
          : Promise.resolve(null),
      ])

      if (controller.signal.aborted || seq !== reqSeqRef.current) return

      if (profileRes.status === 'fulfilled') {
        const c = profileRes.value
        setCustomer(c)
        setFirstName(c.first_name ?? '')
        setLastName(c.last_name ?? '')
        setPhone(c.phone ?? '')
      } else {
        setProfileError(
          profileRes.reason instanceof Error
            ? profileRes.reason.message
            : 'Failed to load customer detail'
        )
      }
      setLoadingProfile(false)

      if (permissions.canAccessCustomOrders) {
        if (customRes.status === 'fulfilled' && customRes.value) {
          setCustomOrders(customRes.value.orders || [])
        } else if (customRes.status === 'rejected') {
          setCustomOrders([])
          setCustomError(
            customRes.reason instanceof Error
              ? customRes.reason.message
              : 'Failed to load custom orders'
          )
        }
      } else {
        setCustomOrders([])
      }
      setLoadingCustom(false)

      if (permissions.canAccessNativeOrders) {
        if (nativeRes.status === 'fulfilled' && nativeRes.value) {
          setNativeOrders(nativeRes.value.orders || [])
        } else if (nativeRes.status === 'rejected') {
          setNativeOrders([])
          setNativeError(
            nativeRes.reason instanceof Error
              ? nativeRes.reason.message
              : 'Failed to load standard orders'
          )
        }
      } else {
        setNativeOrders([])
      }
      setLoadingNative(false)

      if (permissions.canAccessCustomOrders) {
        if (cardsRes.status === 'fulfilled' && cardsRes.value) {
          setPaymentCards(cardsRes.value.payment_cards || [])
        } else if (cardsRes.status === 'rejected') {
          setPaymentCards([])
          setCardsError(
            cardsRes.reason instanceof Error
              ? cardsRes.reason.message
              : 'Failed to load payment cards'
          )
        }
      } else {
        setPaymentCards([])
      }
      setLoadingCards(false)
    },
    [permissions.canAccessCustomOrders, permissions.canAccessNativeOrders]
  )

  React.useEffect(() => {
    if (!open || !customerId) return
    void loadAllSlices(customerId)
    return () => {
      abortRef.current?.abort()
    }
  }, [open, customerId, loadAllSlices])

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customerId || savingProfile) return
    const seq = reqSeqRef.current
    setSavingProfile(true)
    try {
      const updated = await adminApi.updateCustomer(customerId, {
        first_name: firstName.trim() || null,
        last_name: lastName.trim() || null,
        phone: phone.trim() || null,
      })
      if (seq !== reqSeqRef.current) return
      setCustomer(prev => (prev ? { ...prev, ...updated } : updated))
      setFirstName(updated.first_name ?? '')
      setLastName(updated.last_name ?? '')
      setPhone(updated.phone ?? '')
      toast.success(t('客户基础资料已更新', 'Customer profile updated'))
      onCustomerUpdated(updated)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('更新客户资料失败', 'Failed to update profile'))
    } finally {
      if (seq === reqSeqRef.current) setSavingProfile(false)
    }
  }

  const displayName =
    [customer?.first_name, customer?.last_name].filter(Boolean).join(' ').trim() ||
    customer?.email ||
    customerId ||
    ''

  const paymentCardCreateHref = customer?.email
    ? `/orders/payment-cards?email=${encodeURIComponent(customer.email)}`
    : '/orders/payment-cards'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-3xl p-0 flex flex-col bg-background"
        data-testid="customer-360-sheet"
      >
        <SheetHeader className="shrink-0">
          <div className="flex flex-wrap items-start justify-between gap-3 pr-6">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle data-testid="customer-360-title">{displayName}</SheetTitle>
                <Badge variant={customer?.has_account ? 'success' : 'muted'}>
                  {translateCustomerAccountType(customer?.has_account, locale)}
                </Badge>
              </div>
              <SheetDescription className="mt-1 flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{customer?.email || '—'}</span>
                {customer?.id && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    · {customer.id}
                  </span>
                )}
              </SheetDescription>
            </div>

            {permissions.canAccessCustomOrders && (
              <Button size="sm" asChild data-testid="customer-create-card-link">
                <Link href={paymentCardCreateHref}>
                  <CreditCard className="h-3.5 w-3.5" />
                  {t('为此客户新建收款卡 →', 'New Payment Card →')}
                </Link>
              </Button>
            )}
          </div>
        </SheetHeader>

        <ScrollArea className="flex-1">
          <div className="space-y-6 p-6">
            {/* 1. Basic Profile & Addresses */}
            <section className="rounded-lg border border-border bg-white p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <User className="h-4 w-4 text-zinc-700" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('基础信息与联系方式', 'Basic Information')}
                  </h3>
                </div>
                {customer?.created_at && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t('建档于', 'Joined')} {formatDateTime(customer.created_at, locale)}
                  </span>
                )}
              </div>

              {profileError && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{profileError}</span>
                    {customerId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadAllSlices(customerId)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              {loadingProfile && !customer ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : (
                <form onSubmit={e => void handleSaveProfile(e)} className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-first-name">{t('名 (first_name)', 'First Name')}</Label>
                      <Input
                        id="cust-first-name"
                        data-testid="customer-first-name-input"
                        value={firstName}
                        onChange={e => setFirstName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-last-name">{t('姓 (last_name)', 'Last Name')}</Label>
                      <Input
                        id="cust-last-name"
                        data-testid="customer-last-name-input"
                        value={lastName}
                        onChange={e => setLastName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-phone">{t('电话 (phone)', 'Phone')}</Label>
                      <Input
                        id="cust-phone"
                        data-testid="customer-phone-input"
                        className="tabular-nums"
                        value={phone}
                        onChange={e => setPhone(e.target.value)}
                        placeholder="+1 ..."
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={savingProfile}
                      data-testid="save-customer-profile-btn"
                    >
                      {savingProfile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {t('保存基础资料', 'Save Profile')}
                    </Button>
                  </div>
                </form>
              )}

              <Separator />

              {/* Shipping Addresses */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <MapPin className="h-3.5 w-3.5 text-zinc-700" />
                  <span>{t('收货地址簿', 'Shipping Addresses')}</span>
                  <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                    {(customer?.addresses || []).length}
                  </Badge>
                </div>
                {(customer?.addresses || []).length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('暂无保存的收货地址。', 'No saved shipping addresses.')}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" data-testid="customer-addresses-list">
                    {(customer?.addresses || []).map(addr => (
                      <div
                        key={addr.id}
                        className="rounded-md border border-border bg-zinc-50 p-3 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                          <span>
                            {[addr.first_name, addr.last_name].filter(Boolean).join(' ') ||
                              addr.address_name ||
                              t('收件人', 'Recipient')}
                          </span>
                          {addr.is_default_shipping && (
                            <Badge variant="success" className="text-[10px] px-1.5 py-0">
                              {t('默认收货', 'Default Shipping')}
                            </Badge>
                          )}
                        </div>
                        <div className="text-muted-foreground">
                          {[addr.address_1, addr.address_2].filter(Boolean).join(', ')}
                        </div>
                        <div className="text-muted-foreground">
                          {[addr.city, addr.province, addr.postal_code, addr.country_code?.toUpperCase()]
                            .filter(Boolean)
                            .join(', ')}
                        </div>
                        {addr.phone && (
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {addr.phone}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* 2. Customer Custom Orders */}
            <section className="rounded-lg border border-border bg-white p-4 space-y-3" data-testid="customer-custom-orders-section">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-zinc-700" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('名下定制订单', 'Custom Orders')}
                  </h3>
                  <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                    {customOrders.length}
                  </Badge>
                </div>
              </div>

              {!permissions.canAccessCustomOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无定制订单查看权限。', 'No permission to view custom orders.')}
                </p>
              ) : loadingCustom ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : customError ? (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{customError}</AlertDescription>
                </Alert>
              ) : customOrders.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('该客户暂无定制订单。', 'No custom orders for this customer.')}
                </p>
              ) : (
                <div className="space-y-2">
                  {customOrders.map(ord => {
                    const grandTotal = (ord.product_total_cents || 0) + (ord.shipping_fee_cents || 0)
                    const netPaid = computeNetPaidCents(
                      ord.paid_total_cents,
                      ord.refunded_total_cents
                    )
                    return (
                      <Link
                        key={ord.id}
                        href={`/orders/custom?orderId=${encodeURIComponent(ord.id)}`}
                        data-testid={`customer-custom-order-${ord.id}`}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-zinc-50/70 px-3.5 py-2.5 transition-colors hover:bg-accent"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-foreground">
                              {ord.order_no}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {getStageDisplayLabel(ord.current_stage, locale)}
                            </Badge>
                            <Badge variant={ord.status === 'active' ? 'info' : 'muted'} className="text-[10px]">
                              {translateOrderStatus(ord.status, locale)}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground truncate max-w-[360px]">
                            {ord.title}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right tabular-nums">
                            <div className="text-xs font-semibold text-foreground">
                              {formatMoney(netPaid, ord.currency_code)} /{' '}
                              {formatMoney(grandTotal, ord.currency_code)}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('净收款 / 总价', 'Net Paid / Total')}
                            </div>
                          </div>
                          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                        </div>
                      </Link>
                    )
                  })}
                </div>
              )}
            </section>

            {/* 3. Customer Standard Orders */}
            <section className="rounded-lg border border-border bg-white p-4 space-y-3" data-testid="customer-standard-orders-section">
              <div className="flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-zinc-700" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t('名下标品订单', 'Standard Orders')}
                </h3>
                <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                  {nativeOrders.length}
                </Badge>
              </div>

              {!permissions.canAccessNativeOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无标品订单查看权限。', 'No permission to view standard orders.')}
                </p>
              ) : loadingNative ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : nativeError ? (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{nativeError}</AlertDescription>
                </Alert>
              ) : nativeOrders.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('该客户暂无标品订单。', 'No standard orders for this customer.')}
                </p>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                  {nativeOrders.map(ord => (
                    <div
                      key={ord.id}
                      data-testid={`customer-standard-order-${ord.id}`}
                      className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50/50 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <Package className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="font-mono font-semibold text-foreground">
                          {ord.display_id ? `#${ord.display_id}` : ord.id}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {translateOrderStatus(ord.status || 'active', locale)}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3 tabular-nums">
                        <span className="font-semibold text-foreground">
                          {formatNativeOrderAmount(ord.total, ord.currency_code)}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {formatDateTime(ord.created_at, locale)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 4. Customer Payment Cards */}
            <section className="rounded-lg border border-border bg-white p-4 space-y-3" data-testid="customer-payment-cards-section">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-zinc-700" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('名下收款卡片', 'Payment Cards')}
                  </h3>
                  <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                    {paymentCards.length}
                  </Badge>
                </div>
              </div>

              {!permissions.canAccessCustomOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无收款卡片查看权限。', 'No permission to view payment cards.')}
                </p>
              ) : loadingCards ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : cardsError ? (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>{cardsError}</AlertDescription>
                </Alert>
              ) : paymentCards.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('该客户暂无收款卡片记录。', 'No payment cards issued for this customer.')}
                </p>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                  {paymentCards.map(card => {
                    const effectiveStatus = card.effective_status || card.status
                    return (
                      <div
                        key={card.id}
                        data-testid={`customer-payment-card-${card.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50/50 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-foreground">
                            {card.card_no}
                          </span>
                          <Badge variant={getCardBadgeVariant(effectiveStatus)} className="text-[10px]">
                            {translatePaymentCardStatus(effectiveStatus, locale)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-3 tabular-nums">
                          <span className="font-semibold text-foreground">
                            {formatMoney(card.total_amount_cents, card.currency_code)}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTime(card.created_at, locale)}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
