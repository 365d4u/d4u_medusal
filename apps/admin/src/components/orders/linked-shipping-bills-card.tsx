'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Check, Copy, CreditCard, Plus, ShieldAlert, Truck } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  ShippingFeeBillDTO,
  ShippingFeeBillSourceOrderType,
} from '@/lib/admin-types'
import { formatDateTime, formatMoney } from '@/lib/format'
import {
  buildPaymentCardShareTarget,
  buildShippingBillPaymentCardItem,
  translateShippingBillStatus,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  CreateShippingBillDialog,
  type BoundShippingBillOrder,
} from './create-shipping-bill-dialog'

export function LinkedShippingBillsCard({
  sourceOrderType,
  sourceOrderId,
  sourceOrderNo,
  customerEmail,
  customerId,
  refreshKey = 0,
}: {
  sourceOrderType: Extract<ShippingFeeBillSourceOrderType, 'native_order' | 'custom_order'>
  sourceOrderId: string
  sourceOrderNo: string
  customerEmail: string
  customerId?: string | null
  refreshKey?: number
}) {
  const { locale, t } = useAdminI18n()
  const { permissions, paymentCardsWorkbenchEnabled, publicStorefrontUrl } = useStaffSession()

  const [bills, setBills] = React.useState<ShippingFeeBillDTO[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadFailed, setLoadFailed] = React.useState(false)
  const [createOpen, setCreateOpen] = React.useState(false)
  const [issuingBillId, setIssuingBillId] = React.useState<string | null>(null)
  const [issuedUrls, setIssuedUrls] = React.useState<Record<string, string>>({})
  const [copiedBillId, setCopiedBillId] = React.useState<string | null>(null)
  const [localRefresh, setLocalRefresh] = React.useState(0)

  const seqRef = React.useRef(0)
  const cardSessionRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  const activeKeyRef = React.useRef(`${sourceOrderType}:${sourceOrderId}`)
  activeKeyRef.current = `${sourceOrderType}:${sourceOrderId}`

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cardSessionRef.current += 1
    }
  }, [])

  React.useEffect(() => {
    const seq = ++seqRef.current
    cardSessionRef.current += 1
    setIssuingBillId(null)
    const expectedKey = `${sourceOrderType}:${sourceOrderId}`
    const controller = new AbortController()

    if (!sourceOrderId || !permissions.canAccessShippingBills || !paymentCardsWorkbenchEnabled) {
      setBills([])
      setLoading(false)
      setLoadFailed(false)
      return
    }

    setLoading(true)
    setLoadFailed(false)
    setBills([])
    setIssuedUrls({})

    adminApi
      .listShippingFeeBills(
        {
          source_order_type: sourceOrderType,
          source_order_id: sourceOrderId,
          limit: 100,
        },
        controller.signal
      )
      .then(res => {
        if (controller.signal.aborted || seq !== seqRef.current || activeKeyRef.current !== expectedKey) {
          return
        }
        setBills(res.bills || [])
        setLoadFailed(false)
      })
      .catch(() => {
        if (controller.signal.aborted || seq !== seqRef.current || activeKeyRef.current !== expectedKey) {
          return
        }
        setBills([])
        setLoadFailed(true)
      })
      .finally(() => {
        if (seq === seqRef.current && activeKeyRef.current === expectedKey) {
          setLoading(false)
        }
      })

    return () => controller.abort()
  }, [
    sourceOrderType,
    sourceOrderId,
    permissions.canAccessShippingBills,
    paymentCardsWorkbenchEnabled,
    refreshKey,
    localRefresh,
  ])

  if (!permissions.canAccessShippingBills || !paymentCardsWorkbenchEnabled) return null

  const boundOrder: BoundShippingBillOrder = {
    source_order_type: sourceOrderType,
    source_order_id: sourceOrderId,
    source_order_no: sourceOrderNo,
    customer_email: customerEmail,
    customer_id: customerId,
  }

  const handleQuickIssueCard = async (bill: ShippingFeeBillDTO) => {
    if (!permissions.canAccessCustomOrders || issuingBillId) return
    const startSession = cardSessionRef.current
    const expectedKey = `${sourceOrderType}:${sourceOrderId}`
    setIssuingBillId(bill.id)
    try {
      const card = await adminApi.createPaymentCard({
        customer_email: bill.customer_email,
        ...(bill.customer_id ? { customer_id: bill.customer_id } : {}),
        currency_code: 'usd',
        items: [buildShippingBillPaymentCardItem(bill.id, false)],
      })
      // P1-6: Guard mount state AND active (sourceOrderType, sourceOrderId) session BEFORE touching clipboard or toast!
      if (!mountedRef.current || startSession !== cardSessionRef.current || activeKeyRef.current !== expectedKey) {
        return
      }
      const share = buildPaymentCardShareTarget(card, null, publicStorefrontUrl)
      if (share) {
        setIssuedUrls(prev => ({ ...prev, [bill.id]: share.url }))
        try {
          await navigator.clipboard.writeText(share.url)
          if (!mountedRef.current || startSession !== cardSessionRef.current || activeKeyRef.current !== expectedKey) {
            return
          }
          setCopiedBillId(bill.id)
          setTimeout(() => {
            if (mountedRef.current && cardSessionRef.current === startSession) {
              setCopiedBillId(prev => (prev === bill.id ? null : prev))
            }
          }, 2000)
          toast.success(t(`已生成收款卡 ${card.card_no} 并复制链接`, `Issued ${card.card_no} & copied link`))
        } catch {
          if (mountedRef.current && startSession === cardSessionRef.current && activeKeyRef.current === expectedKey) {
            toast.success(t(`已生成收款卡 ${card.card_no}`, `Issued card ${card.card_no}`))
          }
        }
      }
    } catch (err) {
      if (!mountedRef.current || startSession !== cardSessionRef.current || activeKeyRef.current !== expectedKey) {
        return
      }
      toast.error(err instanceof Error ? err.message : t('生成收款卡失败', 'Failed to issue card'))
    } finally {
      if (mountedRef.current && startSession === cardSessionRef.current && activeKeyRef.current === expectedKey) {
        setIssuingBillId(null)
      }
    }
  }

  const handleCopyUrl = async (billId: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedBillId(billId)
      toast.success(t('链接已复制', 'Link copied'))
      setTimeout(() => setCopiedBillId(prev => (prev === billId ? null : prev)), 2000)
    } catch {
      toast.info(url)
    }
  }

  return (
    <div className="space-y-2" data-testid="linked-shipping-bills-section">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Truck className="h-3.5 w-3.5 text-muted-foreground" />
          <span>
            {t('关联物流账单', 'Linked Shipping Bills')}
            {bills.length > 0 ? ` (${bills.length})` : ''}
          </span>
        </h4>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => setCreateOpen(true)}
          disabled={!customerEmail}
          data-testid="drawer-create-shipping-bill-btn"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{t('创建物流账单', 'New Shipping Bill')}</span>
        </Button>
      </div>

      {loading ? (
        <Skeleton className="h-14 w-full rounded-lg" />
      ) : loadFailed ? (
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between">
          <span>{t('物流账单暂不可用', 'Shipping bills unavailable')}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => setLocalRefresh(n => n + 1)}
          >
            {t('重试', 'Retry')}
          </Button>
        </div>
      ) : bills.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
          {t('暂无关联物流账单', 'No linked shipping bills')}
        </div>
      ) : (
        <div className="space-y-2" data-testid="linked-shipping-bills-list">
          {bills.map(bill => {
            const isPaid = bill.status === 'paid'
            const isUnpaid = bill.status === 'unpaid'
            const isMuted = bill.status === 'cancelled' || bill.status === 'refunded'
            const issuedUrl = issuedUrls[bill.id]

            return (
              <div
                key={bill.id}
                data-testid={`linked-shipping-bill-${bill.bill_no}`}
                className={
                  isPaid
                    ? 'rounded-lg border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/40 p-3 text-xs space-y-1.5'
                    : isUnpaid
                      ? 'rounded-lg border border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/30 p-3 text-xs space-y-1.5'
                      : 'rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1.5 opacity-80'
                }
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold tabular-nums text-foreground">
                        {bill.bill_no}
                      </span>
                      <Badge
                        variant={
                          isPaid ? 'success' : isUnpaid ? 'warning' : 'muted'
                        }
                        className="text-[10px]"
                      >
                        {translateShippingBillStatus(bill.status, locale)}
                      </Badge>
                    </div>
                    <div
                      className={
                        isPaid
                          ? 'font-medium text-emerald-900 dark:text-emerald-200'
                          : isMuted
                            ? 'text-muted-foreground'
                            : 'text-foreground'
                      }
                    >
                      {isPaid
                        ? t(
                            `已补收 ${formatMoney(bill.paid_total_cents, bill.currency_code)} · ${bill.requested_shipping_method}`,
                            `Paid ${formatMoney(bill.paid_total_cents, bill.currency_code)} · ${bill.requested_shipping_method}`
                          )
                        : bill.original_shipping_method
                          ? `${bill.original_shipping_method} → ${bill.requested_shipping_method}`
                          : bill.requested_shipping_method}
                    </div>
                    {bill.refunded_total_cents > 0 && (
                      <div className="text-[11px] text-muted-foreground tabular-nums">
                        {t('已退', 'Refunded')}: {formatMoney(bill.refunded_total_cents, bill.currency_code)}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-semibold tabular-nums text-foreground">
                      {formatMoney(bill.amount_cents, bill.currency_code)}
                    </span>
                    {isUnpaid && permissions.canAccessCustomOrders && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px] bg-background"
                        disabled={issuingBillId === bill.id}
                        onClick={() => void handleQuickIssueCard(bill)}
                        data-testid={`drawer-issue-card-${bill.bill_no}`}
                      >
                        <CreditCard className="h-3 w-3" />
                        <span>
                          {issuingBillId === bill.id
                            ? t('生成中...', 'Issuing...')
                            : t('发收款卡', 'Issue Card')}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>

                {issuedUrl && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <code className="flex-1 truncate rounded border border-border bg-background px-2 py-1 text-[11px] font-mono text-foreground">
                      {issuedUrl}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-[11px] bg-background shrink-0"
                      onClick={() => void handleCopyUrl(bill.id, issuedUrl)}
                    >
                      {copiedBillId === bill.id ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{t('复制', 'Copy')}</span>
                    </Button>
                  </div>
                )}

                {Array.isArray(bill.override_ship_audit_json) &&
                  bill.override_ship_audit_json.length > 0 && (
                    <div
                      className="mt-1.5 rounded border border-amber-300/70 dark:border-amber-800/70 bg-background/80 px-2.5 py-1.5 space-y-1"
                      data-testid={`override-audit-${bill.bill_no}`}
                    >
                      <div className="flex items-center gap-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                        <ShieldAlert className="h-3 w-3 shrink-0" />
                        <span>{t('强行放行发货审计', 'Force-Ship Override Audit')}</span>
                      </div>
                      {bill.override_ship_audit_json.map((entry, idx) => (
                        <div key={`${entry.action_id}-${idx}`} className="text-[11px] text-muted-foreground">
                          <span className="font-medium text-foreground">{entry.reason}</span>
                          {' · '}
                          <span className="font-mono">{entry.staff_id}</span>
                          {' · '}
                          <span className="tabular-nums">{formatDateTime(entry.at, locale)}</span>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            )
          })}
        </div>
      )}

      <CreateShippingBillDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        boundOrder={boundOrder}
        onCreated={() => setLocalRefresh(n => n + 1)}
      />
    </div>
  )
}
