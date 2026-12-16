'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CreditCard,
  Loader2,
  Lock,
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
  formatMoney,
  getStageDisplayLabel,
  translateCustomerAccountType,
  translateOrderStatus,
  translatePaymentCardStatus,
} from '@/lib/format'
import { formatNativeOrderMajorAmount } from '@/lib/phase2-domains'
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

const SLICE_PAGE_SIZE = 50

// P1-6: Module-level per-customerId in-flight save map (prevents stale reopen GET & stuck locks)
const inFlightCustomerSaves = new Map<string, Promise<AdminCustomerSummary>>()

interface Customer360SheetProps {
  customerId: string | null
  initialSummary?: AdminCustomerSummary | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onCustomerUpdated: (customer: AdminCustomerSummary) => void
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
  const canWriteCustomer = permissions.canWriteCustomers

  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Profile & Addresses slice (P2-1 distinct status)
  const [profileStatus, setProfileStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [profileError, setProfileError] = React.useState<string | null>(null)
  const [customer, setCustomer] = React.useState<AdminCustomerSummary | null>(initialSummary ?? null)
  const [firstName, setFirstName] = React.useState(initialSummary?.first_name ?? '')
  const [lastName, setLastName] = React.useState(initialSummary?.last_name ?? '')
  const [phone, setPhone] = React.useState(initialSummary?.phone ?? '')
  const [savingProfile, setSavingProfile] = React.useState(false)

  // Custom Orders slice (P2-1 & P2-2: status + count + load more)
  const [customStatus, setCustomStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [customError, setCustomError] = React.useState<string | null>(null)
  const [customOrders, setCustomOrders] = React.useState<CustomOrderRecord[]>([])
  const [customCount, setCustomCount] = React.useState<number | null>(null)
  const [loadingMoreCustom, setLoadingMoreCustom] = React.useState(false)

  // Standard Orders slice (P1-4, P2-1, P2-2)
  const [nativeStatus, setNativeStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [nativeError, setNativeError] = React.useState<string | null>(null)
  const [nativeOrders, setNativeOrders] = React.useState<NativeMedusaOrderRecord[]>([])
  const [nativeCount, setNativeCount] = React.useState<number | null>(null)
  const [loadingMoreNative, setLoadingMoreNative] = React.useState(false)

  // Payment Cards slice (P2-1 & P2-2)
  const [cardsStatus, setCardsStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [cardsError, setCardsError] = React.useState<string | null>(null)
  const [paymentCards, setPaymentCards] = React.useState<AdminPaymentCard[]>([])
  const [cardsCount, setCardsCount] = React.useState<number | null>(null)
  const [loadingMoreCards, setLoadingMoreCards] = React.useState(false)

  const loadProfileSlice = React.useCallback(async (targetId: string, signal?: AbortSignal) => {
    const seq = reqSeqRef.current
    setProfileStatus('loading')
    setProfileError(null)

    // P1-6: Wait for any in-flight save on this customerId before loading baseline
    const pendingSave = inFlightCustomerSaves.get(targetId)
    if (pendingSave) {
      setSavingProfile(true)
      try {
        await pendingSave
      } catch {
        // Continue to fetch latest server baseline
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setSavingProfile(inFlightCustomerSaves.has(targetId))
        }
      }
    }

    if (signal?.aborted || seq !== reqSeqRef.current) return

    try {
      const c = await adminApi.getCustomer(targetId, signal)
      if (signal?.aborted || seq !== reqSeqRef.current) return
      setCustomer(c)
      setFirstName(c.first_name ?? '')
      setLastName(c.last_name ?? '')
      setPhone(c.phone ?? '')
      setProfileStatus('loaded')
    } catch (err) {
      if (signal?.aborted || seq !== reqSeqRef.current) return
      setProfileStatus('error')
      setProfileError(
        err instanceof Error ? err.message : 'Failed to load customer detail'
      )
    }
  }, [])

  const loadCustomOrdersSlice = React.useCallback(
    async (targetId: string, signal?: AbortSignal) => {
      if (!permissions.canAccessCustomOrders) {
        setCustomStatus('loaded')
        setCustomOrders([])
        setCustomCount(0)
        return
      }
      const seq = reqSeqRef.current
      setCustomStatus('loading')
      setCustomError(null)
      try {
        const res = await adminApi.listCustomOrders(
          { customer_id: targetId, limit: SLICE_PAGE_SIZE, offset: 0 },
          signal
        )
        if (signal?.aborted || seq !== reqSeqRef.current) return
        const rows = res.orders || []
        setCustomOrders(rows)
        setCustomCount(res.count ?? rows.length)
        setCustomStatus('loaded')
      } catch (err) {
        if (signal?.aborted || seq !== reqSeqRef.current) return
        setCustomOrders([])
        setCustomCount(null)
        setCustomError(err instanceof Error ? err.message : 'Failed to load custom orders')
        setCustomStatus('error')
      }
    },
    [permissions.canAccessCustomOrders]
  )

  const loadNativeOrdersSlice = React.useCallback(
    async (targetId: string, signal?: AbortSignal) => {
      if (!permissions.canAccessNativeOrders) {
        setNativeStatus('loaded')
        setNativeOrders([])
        setNativeCount(0)
        return
      }
      const seq = reqSeqRef.current
      setNativeStatus('loading')
      setNativeError(null)
      try {
        const res = await adminApi.listNativeOrders(
          { customer_id: targetId, limit: SLICE_PAGE_SIZE, offset: 0 },
          signal
        )
        if (signal?.aborted || seq !== reqSeqRef.current) return
        const rows = res.orders || []
        setNativeOrders(rows)
        setNativeCount(res.count ?? rows.length)
        setNativeStatus('loaded')
      } catch (err) {
        if (signal?.aborted || seq !== reqSeqRef.current) return
        setNativeOrders([])
        setNativeCount(null)
        setNativeError(err instanceof Error ? err.message : 'Failed to load standard orders')
        setNativeStatus('error')
      }
    },
    [permissions.canAccessNativeOrders]
  )

  const loadPaymentCardsSlice = React.useCallback(
    async (targetId: string, signal?: AbortSignal) => {
      if (!permissions.canAccessCustomOrders) {
        setCardsStatus('loaded')
        setPaymentCards([])
        setCardsCount(0)
        return
      }
      const seq = reqSeqRef.current
      setCardsStatus('loading')
      setCardsError(null)
      try {
        const res = await adminApi.listPaymentCards(
          { customer_id: targetId, limit: SLICE_PAGE_SIZE, offset: 0 },
          signal
        )
        if (signal?.aborted || seq !== reqSeqRef.current) return
        const rows = res.payment_cards || []
        setPaymentCards(rows)
        setCardsCount(res.count ?? rows.length)
        setCardsStatus('loaded')
      } catch (err) {
        if (signal?.aborted || seq !== reqSeqRef.current) return
        setPaymentCards([])
        setCardsCount(null)
        setCardsError(err instanceof Error ? err.message : 'Failed to load payment cards')
        setCardsStatus('error')
      }
    },
    [permissions.canAccessCustomOrders]
  )

  const loadAllSlices = React.useCallback(
    async (targetId: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      reqSeqRef.current += 1

      await Promise.all([
        loadProfileSlice(targetId, controller.signal),
        loadCustomOrdersSlice(targetId, controller.signal),
        loadNativeOrdersSlice(targetId, controller.signal),
        loadPaymentCardsSlice(targetId, controller.signal),
      ])
    },
    [loadProfileSlice, loadCustomOrdersSlice, loadNativeOrdersSlice, loadPaymentCardsSlice]
  )

  React.useEffect(() => {
    if (!open || !customerId) return
    void loadAllSlices(customerId)
    return () => {
      abortRef.current?.abort()
    }
  }, [open, customerId, loadAllSlices])

  const handleLoadMoreCustom = async () => {
    if (!customerId || loadingMoreCustom || customCount === null || customOrders.length >= customCount) return
    const seq = reqSeqRef.current
    setLoadingMoreCustom(true)
    try {
      const res = await adminApi.listCustomOrders({
        customer_id: customerId,
        limit: SLICE_PAGE_SIZE,
        offset: customOrders.length,
      })
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      const extra = res.orders || []
      setCustomOrders(prev => {
        const seen = new Set(prev.map(o => o.id))
        return [...prev, ...extra.filter(o => !seen.has(o.id))]
      })
      if (typeof res.count === 'number') setCustomCount(res.count)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('加载更多定制订单失败', 'Failed to load more custom orders'))
    } finally {
      if (mountedRef.current) setLoadingMoreCustom(false)
    }
  }

  const handleLoadMoreNative = async () => {
    if (!customerId || loadingMoreNative || nativeCount === null || nativeOrders.length >= nativeCount) return
    const seq = reqSeqRef.current
    setLoadingMoreNative(true)
    try {
      const res = await adminApi.listNativeOrders({
        customer_id: customerId,
        limit: SLICE_PAGE_SIZE,
        offset: nativeOrders.length,
      })
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      const extra = res.orders || []
      setNativeOrders(prev => {
        const seen = new Set(prev.map(o => o.id))
        return [...prev, ...extra.filter(o => !seen.has(o.id))]
      })
      if (typeof res.count === 'number') setNativeCount(res.count)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('加载更多标品订单失败', 'Failed to load more standard orders'))
    } finally {
      if (mountedRef.current) setLoadingMoreNative(false)
    }
  }

  const handleLoadMoreCards = async () => {
    if (!customerId || loadingMoreCards || cardsCount === null || paymentCards.length >= cardsCount) return
    const seq = reqSeqRef.current
    setLoadingMoreCards(true)
    try {
      const res = await adminApi.listPaymentCards({
        customer_id: customerId,
        limit: SLICE_PAGE_SIZE,
        offset: paymentCards.length,
      })
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      const extra = res.payment_cards || []
      setPaymentCards(prev => {
        const seen = new Set(prev.map(c => c.id))
        return [...prev, ...extra.filter(c => !seen.has(c.id))]
      })
      if (typeof res.count === 'number') setCardsCount(res.count)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('加载更多收款卡片失败', 'Failed to load more payment cards'))
    } finally {
      if (mountedRef.current) setLoadingMoreCards(false)
    }
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customerId || !canWriteCustomer || profileStatus !== 'loaded') return
    if (savingProfile || inFlightCustomerSaves.has(customerId)) return

    const seq = reqSeqRef.current
    const targetId = customerId
    const savePromise = adminApi
      .updateCustomer(targetId, {
        first_name: firstName.trim() || null,
        last_name: lastName.trim() || null,
        phone: phone.trim() || null,
      })
      .finally(() => {
        if (inFlightCustomerSaves.get(targetId) === savePromise) {
          inFlightCustomerSaves.delete(targetId)
        }
      })

    inFlightCustomerSaves.set(targetId, savePromise)
    setSavingProfile(true)

    try {
      const updated = await savePromise
      onCustomerUpdated(updated)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setCustomer(prev => (prev ? { ...prev, ...updated } : updated))
      setFirstName(updated.first_name ?? '')
      setLastName(updated.last_name ?? '')
      setPhone(updated.phone ?? '')
      toast.success(t('客户基础资料已更新', 'Customer profile updated'))
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err instanceof Error ? err.message : t('更新客户资料失败', 'Failed to update profile'))
      }
    } finally {
      if (mountedRef.current) {
        setSavingProfile(inFlightCustomerSaves.has(targetId))
      }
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

              {!canWriteCustomer && (
                <Alert variant="warning" data-testid="customer-readonly-alert">
                  <Lock className="h-4 w-4" />
                  <AlertDescription>
                    {t('当前账号对客户基础资料为只读模式，修改联系方式需超级管理员权限。', 'Read-only profile: editing customer details requires superadmin.')}
                  </AlertDescription>
                </Alert>
              )}

              {profileStatus === 'error' ? (
                <Alert variant="destructive" data-testid="customer-profile-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('客户详情加载失败', 'Failed to load customer details')}</AlertTitle>
                  <AlertDescription className="mt-2 flex items-center justify-between gap-2">
                    <span>{profileError}</span>
                    {customerId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadProfileSlice(customerId)}
                        data-testid="customer-profile-retry-btn"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              ) : profileStatus === 'loading' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="customer-profile-loading">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : (
                <form onSubmit={e => void handleSaveProfile(e)} className="space-y-4">
                  <fieldset
                    disabled={!canWriteCustomer || savingProfile}
                    className="grid grid-cols-1 gap-3 sm:grid-cols-3 border-0 p-0 m-0 min-w-0"
                  >
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-first-name">{t('名字', 'First Name')}</Label>
                      <Input
                        id="cust-first-name"
                        data-testid="customer-first-name-input"
                        value={firstName}
                        onChange={e => setFirstName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-last-name">{t('姓氏', 'Last Name')}</Label>
                      <Input
                        id="cust-last-name"
                        data-testid="customer-last-name-input"
                        value={lastName}
                        onChange={e => setLastName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cust-phone">{t('联系电话', 'Phone')}</Label>
                      <Input
                        id="cust-phone"
                        data-testid="customer-phone-input"
                        className="tabular-nums"
                        value={phone}
                        onChange={e => setPhone(e.target.value)}
                        placeholder="+1 ..."
                      />
                    </div>
                  </fieldset>
                  {canWriteCustomer && (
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
                  )}
                </form>
              )}

              <Separator />

              {/* Shipping Addresses (P2-1: never render fake empty when profile GET errored) */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <MapPin className="h-3.5 w-3.5 text-zinc-700" />
                  <span>{t('收货地址簿', 'Shipping Addresses')}</span>
                  {profileStatus === 'loaded' && (
                    <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                      {(customer?.addresses || []).length}
                    </Badge>
                  )}
                </div>
                {profileStatus === 'loading' ? (
                  <Skeleton className="h-16 w-full" />
                ) : profileStatus === 'error' ? (
                  <p className="text-xs text-red-600" data-testid="customer-addresses-error">
                    {t('地址簿随客户详情加载失败，请点击上方重试。', 'Addresses unavailable due to profile load error.')}
                  </p>
                ) : (customer?.addresses || []).length === 0 ? (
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
            <section
              className="rounded-lg border border-border bg-white p-4 space-y-3"
              data-testid="customer-custom-orders-section"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-zinc-700" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('名下定制订单', 'Custom Orders')}
                  </h3>
                  {customStatus === 'loaded' && customCount !== null && (
                    <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                      {customCount}
                    </Badge>
                  )}
                </div>
              </div>

              {!permissions.canAccessCustomOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无定制订单查看权限。', 'No permission to view custom orders.')}
                </p>
              ) : customStatus === 'loading' ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : customStatus === 'error' ? (
                <Alert variant="destructive" data-testid="customer-custom-orders-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{customError}</span>
                    {customerId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadCustomOrdersSlice(customerId)}
                        data-testid="customer-custom-orders-retry"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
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
                  {customCount !== null && customOrders.length < customCount && (
                    <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {t(
                          `已加载 ${customOrders.length} / 共 ${customCount} 笔`,
                          `Showing ${customOrders.length} of ${customCount}`
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingMoreCustom}
                        onClick={() => void handleLoadMoreCustom()}
                      >
                        {t('加载更多', 'Load More')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 3. Customer Standard Orders (P1-4: explicit currency_code, never guess USD) */}
            <section
              className="rounded-lg border border-border bg-white p-4 space-y-3"
              data-testid="customer-standard-orders-section"
            >
              <div className="flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-zinc-700" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t('名下标品订单', 'Standard Orders')}
                </h3>
                {nativeStatus === 'loaded' && nativeCount !== null && (
                  <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                    {nativeCount}
                  </Badge>
                )}
              </div>

              {!permissions.canAccessNativeOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无标品订单查看权限。', 'No permission to view standard orders.')}
                </p>
              ) : nativeStatus === 'loading' ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : nativeStatus === 'error' ? (
                <Alert variant="destructive" data-testid="customer-standard-orders-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{nativeError}</span>
                    {customerId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadNativeOrdersSlice(customerId)}
                        data-testid="customer-standard-orders-retry"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              ) : nativeOrders.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('该客户暂无标品订单。', 'No standard orders for this customer.')}
                </p>
              ) : (
                <div className="space-y-2">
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
                            {translateOrderStatus(ord.status || 'pending', locale)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-3 tabular-nums">
                          <span className="font-semibold text-foreground">
                            {formatNativeOrderMajorAmount(ord.total, ord.currency_code, locale)}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTime(ord.created_at, locale)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  {nativeCount !== null && nativeOrders.length < nativeCount && (
                    <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {t(
                          `已加载 ${nativeOrders.length} / 共 ${nativeCount} 笔`,
                          `Showing ${nativeOrders.length} of ${nativeCount}`
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingMoreNative}
                        onClick={() => void handleLoadMoreNative()}
                      >
                        {t('加载更多', 'Load More')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 4. Customer Payment Cards */}
            <section
              className="rounded-lg border border-border bg-white p-4 space-y-3"
              data-testid="customer-payment-cards-section"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-zinc-700" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t('名下收款卡片', 'Payment Cards')}
                  </h3>
                  {cardsStatus === 'loaded' && cardsCount !== null && (
                    <Badge variant="muted" className="text-[10px] px-1.5 py-0 tabular-nums">
                      {cardsCount}
                    </Badge>
                  )}
                </div>
              </div>

              {!permissions.canAccessCustomOrders ? (
                <p className="text-xs text-muted-foreground">
                  {t('当前账号无收款卡片查看权限。', 'No permission to view payment cards.')}
                </p>
              ) : cardsStatus === 'loading' ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : cardsStatus === 'error' ? (
                <Alert variant="destructive" data-testid="customer-payment-cards-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex items-center justify-between gap-2">
                    <span>{cardsError}</span>
                    {customerId && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadPaymentCardsSlice(customerId)}
                        data-testid="customer-payment-cards-retry"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              ) : paymentCards.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('该客户暂无收款卡片记录。', 'No payment cards issued for this customer.')}
                </p>
              ) : (
                <div className="space-y-2">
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
                  {cardsCount !== null && paymentCards.length < cardsCount && (
                    <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {t(
                          `已加载 ${paymentCards.length} / 共 ${cardsCount} 张`,
                          `Showing ${paymentCards.length} of ${cardsCount}`
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingMoreCards}
                        onClick={() => void handleLoadMoreCards()}
                      >
                        {t('加载更多', 'Load More')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
