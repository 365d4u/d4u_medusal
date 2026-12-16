'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import {
  Archive,
  CreditCard,
  FolderKanban,
  LayoutDashboard,
  Scale,
  Search,
  ShoppingBag,
} from 'lucide-react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { adminApi } from '@/lib/api-client'
import type { OrderCenterSummary } from '@/lib/admin-types'

export function CommandSearch({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const [query, setQuery] = React.useState('')
  const [results, setResults] = React.useState<OrderCenterSummary[]>([])
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange])

  React.useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      setResults([])
      setSearchError(null)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      setSearchError(null)
      try {
        const res = await adminApi.listOrderCenterOrders(
          { q: trimmed, limit: 8 },
          controller.signal
        )
        if (!controller.signal.aborted) {
          setResults(res.orders || [])
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setResults([])
          setSearchError(err instanceof Error ? err.message : 'Search failed')
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false)
      }
    }, 220)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [open, query])

  const go = (href: string) => {
    onOpenChange(false)
    setQuery('')
    router.push(href)
  }

  const routeToOrder = (order: OrderCenterSummary) => {
    if (order.order_kind === 'custom') {
      go(`/orders/custom?orderId=${encodeURIComponent(order.order_id)}`)
      return
    }
    if (order.order_kind === 'invoice') {
      go(`/orders/legacy?tab=invoices&search=${encodeURIComponent(order.order_no.replace(/^#/, ''))}`)
      return
    }
    go(`/orders?q=${encodeURIComponent(order.order_no)}&openId=${encodeURIComponent(order.order_id)}`)
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('全局快捷搜索', 'Global Quick Search')}
    >
      <CommandInput
        data-testid="command-search-input"
        value={query}
        onValueChange={setQuery}
        placeholder={t(
          '按精确订单号 / 订单 ID 检索，或快捷跳转页面...',
          'Exact order no / order ID lookup, or jump to a page...'
        )}
      />
      <CommandList>
        <CommandEmpty>
          {searching
            ? t('正在精确检索订单...', 'Looking up order...')
            : searchError
              ? searchError
              : t(
                  '未找到匹配单号（后端支持订单号、订单 ID 与别名精确匹配）',
                  'No matching order found (exact order no, ID, or alias match)'
                )}
        </CommandEmpty>

        {query.trim().length >= 2 && (
          <CommandGroup heading={t('订单精确检索（单号 / ID / 别名）', 'Exact Order Lookup')}>
            <CommandItem
              value={`search-orders-${query}`}
              onSelect={() => go(`/orders?q=${encodeURIComponent(query.trim())}`)}
            >
              <Search className="h-4 w-4 text-muted-foreground" />
              <span>
                {t(`在「全部订单」中检索 "${query.trim()}"`, `Query "${query.trim()}" in All Orders`)}
              </span>
            </CommandItem>
            {results.map(order => (
              <CommandItem
                key={order.order_id}
                value={`${order.order_no} ${order.order_id} ${order.order_kind}`}
                onSelect={() => routeToOrder(order)}
                data-testid={`command-hit-${order.order_no}`}
              >
                <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                <div className="flex flex-1 items-center justify-between gap-2 min-w-0">
                  <span className="font-medium truncate tabular-nums">{order.order_no}</span>
                  <span className="text-xs text-muted-foreground truncate">
                    {order.order_kind === 'custom'
                      ? t('定制单 → 履约看板', 'Custom → Kanban')
                      : order.order_kind === 'invoice'
                        ? t('老账单 → 历史归档', 'Invoice → Legacy')
                        : t('现货单 → 订单详情', 'Standard → Detail')}
                  </span>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        <CommandSeparator />

        <CommandGroup heading={t('快捷页面', 'Quick Navigation')}>
          <CommandItem onSelect={() => go('/')}>
            <LayoutDashboard className="h-4 w-4 text-muted-foreground" />
            <span>{t('工作台', 'Dashboard')}</span>
          </CommandItem>
          {permissions.canAccessOrders && (
            <CommandItem onSelect={() => go('/orders')}>
              <ShoppingBag className="h-4 w-4 text-muted-foreground" />
              <span>{t('全部订单', 'All Orders')}</span>
            </CommandItem>
          )}
          {permissions.canAccessCustomOrders && (
            <>
              <CommandItem onSelect={() => go('/orders/custom')}>
                <FolderKanban className="h-4 w-4 text-muted-foreground" />
                <span>{t('定制履约看板', 'Custom Order Kanban')}</span>
              </CommandItem>
              <CommandItem onSelect={() => go('/orders/payment-cards')}>
                <CreditCard className="h-4 w-4 text-muted-foreground" />
                <span>{t('收款卡片 & 建草稿', 'Payment Cards & Drafts')}</span>
              </CommandItem>
            </>
          )}
          {permissions.canAccessLegacyOrders && (
            <CommandItem onSelect={() => go('/orders/legacy')}>
              <Archive className="h-4 w-4 text-muted-foreground" />
              <span>{t('历史归档（只读）', 'Legacy Archive (Read-Only)')}</span>
            </CommandItem>
          )}
          {permissions.canAccessFinance && (
            <CommandItem onSelect={() => go('/finance/reconciliation')}>
              <Scale className="h-4 w-4 text-muted-foreground" />
              <span>{t('收款对账与异常', 'Payment Reconciliation')}</span>
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
