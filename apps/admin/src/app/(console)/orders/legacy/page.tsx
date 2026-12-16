'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { AlertTriangle, Archive, Lock, RefreshCw, Search, ShieldAlert } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { LegacyInvoiceRecord } from '@/lib/admin-types'
import { formatDateTime, formatMajorMoney, translateLegacyStatus } from '@/lib/format'
import {
  normalizeLegacyWpOrder,
  type NormalizedLegacyWpOrder,
} from '@/lib/legacy-wp-adapter'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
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
import { StatusDotPill } from '@/components/orders/order-visuals'

const PAGE_SIZE = 20

function LegacyArchiveContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const canWp = permissions.canAccessLegacyWp
  const canInv = permissions.canAccessLegacyInvoices

  const initialTab = React.useMemo<'wp' | 'invoices'>(() => {
    const param = searchParams.get('tab')
    if (param === 'invoices' && canInv) return 'invoices'
    if (canWp) return 'wp'
    return 'invoices'
  }, [searchParams, canWp, canInv])

  const [activeTab, setActiveTab] = React.useState<'wp' | 'invoices'>(initialTab)
  const prevUrlTabRef = React.useRef<string | null>(searchParams.get('tab'))
  const prevUrlSearchRef = React.useRef<string | null>(searchParams.get('search'))

  // P1-08: Sync URL tab & search additions, updates, AND removals (e.g. browser Back)
  React.useEffect(() => {
    const paramTab = searchParams.get('tab')
    const paramSearch = searchParams.get('search')
    if (paramTab === 'invoices' && canInv) {
      setActiveTab('invoices')
    } else if (paramTab === 'wp' && canWp) {
      setActiveTab('wp')
    } else if (paramTab === null && prevUrlTabRef.current !== null) {
      setActiveTab(canWp ? 'wp' : 'invoices')
    }
    if (paramSearch !== null) {
      setInvQuery(paramSearch)
      setInvOffset(0)
    } else if (prevUrlSearchRef.current !== null) {
      setInvQuery('')
      setInvOffset(0)
    }
    prevUrlTabRef.current = paramTab
    prevUrlSearchRef.current = paramSearch
  }, [searchParams, canWp, canInv])

  React.useEffect(() => {
    if (activeTab === 'wp' && !canWp && canInv) setActiveTab('invoices')
    if (activeTab === 'invoices' && !canInv && canWp) setActiveTab('wp')
  }, [activeTab, canWp, canInv])

  // WP Legacy Orders
  const [wpQuery, setWpQuery] = React.useState('')
  const [wpOffset, setWpOffset] = React.useState(0)
  const [wpOrders, setWpOrders] = React.useState<NormalizedLegacyWpOrder[]>([])
  const [wpCount, setWpCount] = React.useState<number | null>(null)
  const [wpLoading, setWpLoading] = React.useState(canWp)
  const [wpError, setWpError] = React.useState<string | null>(null)
  const [selectedWp, setSelectedWp] = React.useState<NormalizedLegacyWpOrder | null>(null)

  // Legacy Invoices
  const [invQuery, setInvQuery] = React.useState(searchParams.get('search') || '')
  const [invOffset, setInvOffset] = React.useState(0)
  const [invoices, setInvoices] = React.useState<LegacyInvoiceRecord[]>([])
  const [invCount, setInvCount] = React.useState<number | null>(null)
  const [invLoading, setInvLoading] = React.useState(canInv)
  const [invError, setInvError] = React.useState<string | null>(null)
  const [selectedInvoice, setSelectedInvoice] = React.useState<LegacyInvoiceRecord | null>(null)

  const loadWp = React.useCallback(async () => {
    if (!canWp) return
    setWpLoading(true)
    setWpError(null)
    try {
      const res = await adminApi.listLegacyOrders({
        id: wpQuery.trim() || undefined,
        limit: PAGE_SIZE,
        offset: wpOffset,
      })
      setWpOrders((res.orders || []).map(normalizeLegacyWpOrder))
      setWpCount(res.count ?? 0)
    } catch (err) {
      setWpOrders([])
      setWpCount(null)
      setWpError(err instanceof Error ? err.message : 'Failed to load legacy WP orders')
    } finally {
      setWpLoading(false)
    }
  }, [canWp, wpQuery, wpOffset])

  const loadInvoices = React.useCallback(async () => {
    if (!canInv) return
    setInvLoading(true)
    setInvError(null)
    try {
      const res = await adminApi.listLegacyInvoices({
        search: invQuery.trim() || undefined,
        limit: PAGE_SIZE,
        offset: invOffset,
      })
      setInvoices(res.invoices || [])
      setInvCount(res.count ?? 0)
    } catch (err) {
      setInvoices([])
      setInvCount(null)
      setInvError(err instanceof Error ? err.message : 'Failed to load legacy invoices')
    } finally {
      setInvLoading(false)
    }
  }, [canInv, invQuery, invOffset])

  React.useEffect(() => {
    if (canWp) void loadWp()
  }, [canWp, loadWp])

  React.useEffect(() => {
    if (canInv) void loadInvoices()
  }, [canInv, loadInvoices])

  if (!canWp && !canInv) {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <div className="flex items-center gap-2 text-amber-700">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无历史归档访问权限', 'Legacy Archive Access Denied')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '需要 orders 或 invoices 页面权限才可查阅历史归档。',
              'Requires orders or invoices page permission to view archived records.'
            )}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              {t('历史归档（只读）', 'Legacy Archive (Read-Only)')}
            </h1>
            <Badge variant="muted" className="gap-1">
              <Lock className="h-3 w-3" />
              <span>{t('只读归档', 'Read-Only')}</span>
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t(
              '用于过渡期核查老 WooCommerce 历史订单与历史 Invoice 账单，严禁在此新建老账单。',
              'Transitional read-only archive for historical WooCommerce orders and legacy invoices.'
            )}
          </p>
        </div>
      </div>

      <Alert data-testid="legacy-readonly-banner">
        <Archive className="h-4 w-4" />
        <AlertTitle>
          {t(
            '过渡期只读历史归档（老 WooCommerce 订单 & 老 Invoice 账单）',
            'Transitional Read-Only Archive (Legacy WooCommerce & Legacy Invoices)'
          )}
        </AlertTitle>
        <AlertDescription>
          {t(
            '本页面严格锁定为只读模式，仅支持按编号检索、分页浏览与抽屉查看历史详情。如需向客户发起新收款，请统一前往「收款卡片 & 建草稿」。',
            'Strictly read-only for lookup and reconciliation. Creating legacy invoices is disabled; use Payment Cards & Drafts for all new collections.'
          )}
        </AlertDescription>
      </Alert>

      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as 'wp' | 'invoices')}>
        <TabsList>
          {canWp && (
            <TabsTrigger value="wp" data-testid="tab-legacy-wp">
              {t(
                `老 WP 历史单 (${wpCount !== null ? wpCount : '—'})`,
                `Legacy WP Orders (${wpCount !== null ? wpCount : '—'})`
              )}
            </TabsTrigger>
          )}
          {canInv && (
            <TabsTrigger value="invoices" data-testid="tab-legacy-invoices">
              {t(
                `老 Invoice 账单 (${invCount !== null ? invCount : '—'})`,
                `Legacy Invoices (${invCount !== null ? invCount : '—'})`
              )}
            </TabsTrigger>
          )}
        </TabsList>

        {/* WP Legacy Orders Tab (P1-09: real HPOS/history adapter) */}
        {canWp && (
          <TabsContent value="wp">
            <div className="rounded-xl border border-border bg-white overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
                <div className="relative w-full max-w-xs">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={wpQuery}
                    onChange={e => {
                      setWpOffset(0)
                      setWpQuery(e.target.value)
                    }}
                    placeholder={t('按老 WP 订单号精确查询...', 'Filter by WP Order ID...')}
                    className="pl-8 h-9 text-xs"
                  />
                </div>
                <Button variant="outline" size="sm" onClick={() => void loadWp()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>

              {wpLoading ? (
                <div className="p-5 space-y-2.5">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : wpError ? (
                <div className="p-6 text-center text-xs text-red-700 space-y-2">
                  <div className="flex items-center justify-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" />
                    <span>{wpError}</span>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => void loadWp()}>
                    {t('重试', 'Retry')}
                  </Button>
                </div>
              ) : wpOrders.length === 0 ? (
                <div className="p-10 text-center text-xs text-muted-foreground">
                  {t('未查询到匹配的老 WP 历史单。', 'No legacy WP orders found.')}
                </div>
              ) : (
                <Table data-testid="legacy-wp-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('WP 单号', 'WP Order #')}</TableHead>
                      <TableHead>{t('客户邮箱', 'Customer')}</TableHead>
                      <TableHead>{t('商品项', 'Items')}</TableHead>
                      <TableHead>{t('金额', 'Total')}</TableHead>
                      <TableHead>{t('状态', 'Status')}</TableHead>
                      <TableHead>{t('下单时间 (GMT)', 'Created (GMT)')}</TableHead>
                      <TableHead className="text-right">{t('详情', 'View')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {wpOrders.map(o => (
                      <TableRow
                        key={o.id}
                        onClick={() => setSelectedWp(o)}
                        data-testid={`legacy-wp-row-${o.displayNumber}`}
                        className="cursor-pointer"
                      >
                        <TableCell className="font-semibold tabular-nums">
                          #{o.displayNumber}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {o.billingEmail}
                        </TableCell>
                        <TableCell className="text-xs max-w-[240px] truncate">
                          {o.lineItems.length > 0
                            ? o.lineItems.map(i => `${i.name} × ${i.quantity}`).join(', ')
                            : '—'}
                        </TableCell>
                        <TableCell className="font-semibold tabular-nums">
                          {formatMajorMoney(o.totalAmount, o.currency)}
                        </TableCell>
                        <TableCell>
                          <StatusDotPill
                            tone={o.status === 'completed' ? 'emerald' : 'zinc'}
                            label={translateLegacyStatus(o.status, locale)}
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(o.createdAtGmt, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="outline" size="sm">
                            {t('只读查看', 'Inspect')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}

              <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {wpCount !== null
                    ? t(`共 ${wpCount} 条历史记录`, `${wpCount} legacy records`)
                    : t('记录数未知', 'Count unavailable')}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={wpOffset === 0 || wpLoading}
                    onClick={() => setWpOffset(Math.max(0, wpOffset - PAGE_SIZE))}
                  >
                    {t('上一页', 'Prev')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={wpCount === null || wpOffset + PAGE_SIZE >= wpCount || wpLoading}
                    onClick={() => setWpOffset(wpOffset + PAGE_SIZE)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            </div>
          </TabsContent>
        )}

        {/* Legacy Invoices Tab */}
        {canInv && (
          <TabsContent value="invoices">
            <div className="rounded-xl border border-border bg-white overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-border p-3.5">
                <div className="relative w-full max-w-xs">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={invQuery}
                    onChange={e => {
                      setInvOffset(0)
                      setInvQuery(e.target.value)
                    }}
                    placeholder={t('按老账单号 / Order ID 检索...', 'Search invoice # or order ID...')}
                    className="pl-8 h-9 text-xs"
                  />
                </div>
                <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>

              {invLoading ? (
                <div className="p-5 space-y-2.5">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : invError ? (
                <div className="p-6 text-center text-xs text-red-700 space-y-2">
                  <div className="flex items-center justify-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" />
                    <span>{invError}</span>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
                    {t('重试', 'Retry')}
                  </Button>
                </div>
              ) : invoices.length === 0 ? (
                <div className="p-10 text-center text-xs text-muted-foreground">
                  {t('未查询到老 Invoice 账单记录。', 'No legacy invoices found.')}
                </div>
              ) : (
                <Table data-testid="legacy-invoices-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('账单编号', 'Invoice #')}</TableHead>
                      <TableHead>{t('客户邮箱', 'Email')}</TableHead>
                      <TableHead>{t('账单项目', 'Items')}</TableHead>
                      <TableHead>{t('金额', 'Amount')}</TableHead>
                      <TableHead>{t('状态', 'Status')}</TableHead>
                      <TableHead>{t('创建时间', 'Created')}</TableHead>
                      <TableHead className="text-right">{t('详情', 'View')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map(inv => (
                      <TableRow
                        key={inv.id}
                        onClick={() => setSelectedInvoice(inv)}
                        className="cursor-pointer"
                      >
                        <TableCell className="font-semibold tabular-nums">
                          #{inv.display_id}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {inv.email || inv.invoice_email || '—'}
                        </TableCell>
                        <TableCell className="text-xs max-w-[240px] truncate">
                          {inv.items?.map(i => i.title).join(', ') || '—'}
                        </TableCell>
                        <TableCell className="font-semibold tabular-nums">
                          {formatMajorMoney(inv.amount, inv.currency_code)}
                        </TableCell>
                        <TableCell>
                          <StatusDotPill
                            tone={
                              inv.status === 'paid'
                                ? 'emerald'
                                : inv.status === 'canceled'
                                  ? 'zinc'
                                  : 'amber'
                            }
                            label={translateLegacyStatus(inv.status, locale)}
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(inv.created_at, locale)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="outline" size="sm">
                            {t('只读查看', 'Inspect')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}

              <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {invCount !== null
                    ? t(`共 ${invCount} 条老账单记录`, `${invCount} legacy invoices`)
                    : t('记录数未知', 'Count unavailable')}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={invOffset === 0 || invLoading}
                    onClick={() => setInvOffset(Math.max(0, invOffset - PAGE_SIZE))}
                  >
                    {t('上一页', 'Prev')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={invCount === null || invOffset + PAGE_SIZE >= invCount || invLoading}
                    onClick={() => setInvOffset(invOffset + PAGE_SIZE)}
                  >
                    {t('下一页', 'Next')}
                  </Button>
                </div>
              </div>
            </div>
          </TabsContent>
        )}
      </Tabs>

      {/* Read-Only WP Detail Sheet */}
      <Sheet open={Boolean(selectedWp)} onOpenChange={open => !open && setSelectedWp(null)}>
        <SheetContent
          side="right"
          className="sm:max-w-lg p-0 flex flex-col"
          data-testid="legacy-wp-detail-sheet"
        >
          <SheetHeader>
            <SheetTitle className="tabular-nums">WP #{selectedWp?.displayNumber}</SheetTitle>
            <SheetDescription>
              {t('老 WooCommerce 历史订单（只读快照）', 'Legacy WooCommerce Snapshot (Read-Only)')}
            </SheetDescription>
          </SheetHeader>
          <ScrollArea className="flex-1 px-6 py-5">
            {selectedWp && (
              <div className="space-y-4 text-xs">
                <div className="rounded-lg border border-border p-3.5 space-y-1.5">
                  <div>
                    <span className="text-muted-foreground">{t('状态：', 'Status: ')}</span>
                    <span className="font-medium">
                      {translateLegacyStatus(selectedWp.status, locale)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('客户邮箱：', 'Email: ')}</span>
                    <span className="font-medium">{selectedWp.billingEmail}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('订单总额：', 'Total: ')}</span>
                    <span className="font-semibold tabular-nums">
                      {formatMajorMoney(selectedWp.totalAmount, selectedWp.currency)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('创建时间：', 'Created: ')}</span>
                    <span className="tabular-nums">
                      {formatDateTime(selectedWp.createdAtGmt, locale)}
                    </span>
                  </div>
                  {selectedWp.transactionId && (
                    <div>
                      <span className="text-muted-foreground">{t('支付流水号：', 'Transaction: ')}</span>
                      <span className="font-mono">{selectedWp.transactionId}</span>
                    </div>
                  )}
                </div>

                {selectedWp.shippingAddress && (
                  <div className="space-y-1.5">
                    <div className="font-semibold">{t('收货地址', 'Shipping Address')}</div>
                    <div className="rounded-lg border border-border p-3 text-zinc-700 leading-relaxed">
                      <div>
                        {[selectedWp.shippingAddress.first_name, selectedWp.shippingAddress.last_name]
                          .filter(Boolean)
                          .join(' ')}
                      </div>
                      <div>{selectedWp.shippingAddress.address_1}</div>
                      <div>
                        {[
                          selectedWp.shippingAddress.city,
                          selectedWp.shippingAddress.state,
                          selectedWp.shippingAddress.postcode,
                          selectedWp.shippingAddress.country,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="font-semibold">{t('商品明细', 'Line Items')}</div>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {selectedWp.lineItems.length > 0 ? (
                      selectedWp.lineItems.map(item => (
                        <div key={item.id} className="flex justify-between px-3 py-2 gap-2">
                          <span>
                            {item.name} × {item.quantity}
                          </span>
                          <span className="tabular-nums font-medium shrink-0">
                            {formatMajorMoney(item.total, selectedWp.currency)}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="px-3 py-2 text-muted-foreground">—</div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Read-Only Invoice Detail Sheet */}
      <Sheet
        open={Boolean(selectedInvoice)}
        onOpenChange={open => !open && setSelectedInvoice(null)}
      >
        <SheetContent side="right" className="sm:max-w-lg p-0 flex flex-col">
          <SheetHeader>
            <SheetTitle className="tabular-nums">
              Invoice #{selectedInvoice?.display_id}
            </SheetTitle>
            <SheetDescription>
              {t('历史 Invoice 账单（只读核查）', 'Legacy Invoice Snapshot (Read-Only)')}
            </SheetDescription>
          </SheetHeader>
          <ScrollArea className="flex-1 px-6 py-5">
            {selectedInvoice && (
              <div className="space-y-4 text-xs">
                <div className="rounded-lg border border-border p-3.5 space-y-1.5">
                  <div>
                    <span className="text-muted-foreground">{t('状态：', 'Status: ')}</span>
                    <span className="font-medium">
                      {translateLegacyStatus(selectedInvoice.status, locale)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('客户邮箱：', 'Email: ')}</span>
                    <span className="font-medium">
                      {selectedInvoice.email || selectedInvoice.invoice_email || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('金额：', 'Amount: ')}</span>
                    <span className="font-semibold tabular-nums">
                      {formatMajorMoney(selectedInvoice.amount, selectedInvoice.currency_code)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('备注：', 'Note: ')}</span>
                    <span>{selectedInvoice.customer_note || selectedInvoice.note || '—'}</span>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="font-semibold">{t('账单项目', 'Invoice Items')}</div>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {(selectedInvoice.items || []).map((item, idx) => (
                      <div key={idx} className="flex justify-between px-3 py-2">
                        <span>
                          {item.title} × {item.quantity}
                        </span>
                        <span className="tabular-nums font-medium">
                          {formatMajorMoney(
                            item.unit_price * item.quantity,
                            selectedInvoice.currency_code
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>
    </div>
  )
}

export default function LegacyArchivePage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      }
    >
      <LegacyArchiveContent />
    </React.Suspense>
  )
}
