'use client'

import * as React from 'react'
import { Archive, Lock, RefreshCw, Search } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { LegacyInvoiceRecord, LegacyWpOrderRecord } from '@/lib/admin-types'
import { formatDateTime, formatMajorMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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

export default function LegacyArchivePage() {
  const { locale, t } = useAdminI18n()
  const [activeTab, setActiveTab] = React.useState<'wp' | 'invoices'>('wp')

  // WP Legacy Orders
  const [wpQuery, setWpQuery] = React.useState('')
  const [wpOffset, setWpOffset] = React.useState(0)
  const [wpOrders, setWpOrders] = React.useState<LegacyWpOrderRecord[]>([])
  const [wpCount, setWpCount] = React.useState(0)
  const [wpLoading, setWpLoading] = React.useState(true)
  const [selectedWp, setSelectedWp] = React.useState<LegacyWpOrderRecord | null>(null)

  // Legacy Invoices
  const [invQuery, setInvQuery] = React.useState('')
  const [invOffset, setInvOffset] = React.useState(0)
  const [invoices, setInvoices] = React.useState<LegacyInvoiceRecord[]>([])
  const [invCount, setInvCount] = React.useState(0)
  const [invLoading, setInvLoading] = React.useState(true)
  const [selectedInvoice, setSelectedInvoice] = React.useState<LegacyInvoiceRecord | null>(null)

  const PAGE_SIZE = 20

  const loadWp = React.useCallback(async () => {
    setWpLoading(true)
    try {
      const res = await adminApi.listLegacyOrders({
        id: wpQuery.trim() || undefined,
        limit: PAGE_SIZE,
        offset: wpOffset,
      })
      setWpOrders(res.orders || [])
      setWpCount(res.count || 0)
    } catch {
      setWpOrders([])
    } finally {
      setWpLoading(false)
    }
  }, [wpQuery, wpOffset])

  const loadInvoices = React.useCallback(async () => {
    setInvLoading(true)
    try {
      const res = await adminApi.listLegacyInvoices({
        search: invQuery.trim() || undefined,
        limit: PAGE_SIZE,
        offset: invOffset,
      })
      setInvoices(res.invoices || [])
      setInvCount(res.count || 0)
    } catch {
      setInvoices([])
    } finally {
      setInvLoading(false)
    }
  }, [invQuery, invOffset])

  React.useEffect(() => {
    void loadWp()
  }, [loadWp])

  React.useEffect(() => {
    void loadInvoices()
  }, [loadInvoices])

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
          <TabsTrigger value="wp" data-testid="tab-legacy-wp">
            {t(`老 WP 历史单 (${wpCount})`, `Legacy WP Orders (${wpCount})`)}
          </TabsTrigger>
          <TabsTrigger value="invoices" data-testid="tab-legacy-invoices">
            {t(`老 Invoice 账单 (${invCount})`, `Legacy Invoices (${invCount})`)}
          </TabsTrigger>
        </TabsList>

        {/* WP Legacy Orders Tab */}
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
                    <TableHead>{t('下单时间', 'Created')}</TableHead>
                    <TableHead className="text-right">{t('详情', 'View')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {wpOrders.map(o => (
                    <TableRow
                      key={String(o.id)}
                      onClick={() => setSelectedWp(o)}
                      className="cursor-pointer"
                    >
                      <TableCell className="font-semibold tabular-nums">
                        #{o.number || o.id}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {o.billing?.email || '—'}
                      </TableCell>
                      <TableCell className="text-xs max-w-[240px] truncate">
                        {o.line_items?.map(i => i.name || i.title).join(', ') || '—'}
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums">
                        {formatMajorMoney(o.total, o.currency || 'usd')}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone={o.status === 'completed' ? 'emerald' : 'zinc'}
                          label={o.status || 'archived'}
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(o.date_created, locale)}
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
                {t(`共 ${wpCount} 条历史记录`, `${wpCount} legacy records`)}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={wpOffset === 0}
                  onClick={() => setWpOffset(Math.max(0, wpOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Prev')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={wpOffset + PAGE_SIZE >= wpCount}
                  onClick={() => setWpOffset(wpOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>

        {/* Legacy Invoices Tab */}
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
                          label={inv.status}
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
                {t(`共 ${invCount} 条老账单记录`, `${invCount} legacy invoices`)}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={invOffset === 0}
                  onClick={() => setInvOffset(Math.max(0, invOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Prev')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={invOffset + PAGE_SIZE >= invCount}
                  onClick={() => setInvOffset(invOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Read-Only WP Detail Sheet */}
      <Sheet open={Boolean(selectedWp)} onOpenChange={open => !open && setSelectedWp(null)}>
        <SheetContent side="right" className="sm:max-w-lg p-0 flex flex-col">
          <SheetHeader>
            <SheetTitle className="tabular-nums">
              WP #{selectedWp?.number || selectedWp?.id}
            </SheetTitle>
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
                    <span className="font-medium">{selectedWp.status}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('客户邮箱：', 'Email: ')}</span>
                    <span className="font-medium">{selectedWp.billing?.email || '—'}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('订单总额：', 'Total: ')}</span>
                    <span className="font-semibold tabular-nums">
                      {formatMajorMoney(selectedWp.total, selectedWp.currency || 'usd')}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('创建时间：', 'Created: ')}</span>
                    <span className="tabular-nums">
                      {formatDateTime(selectedWp.date_created, locale)}
                    </span>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="font-semibold">{t('商品明细', 'Line Items')}</div>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {(selectedWp.line_items || []).map((item, idx) => (
                      <div key={idx} className="flex justify-between px-3 py-2">
                        <span>
                          {item.name || item.title} × {item.quantity || 1}
                        </span>
                        <span className="tabular-nums font-medium">
                          {formatMajorMoney(item.total, selectedWp.currency || 'usd')}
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
                    <span className="font-medium">{selectedInvoice.status}</span>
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
