'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import {
  Archive,
  CreditCard,
  FolderKanban,
  LayoutDashboard,
  Scale,
  ShoppingBag,
  Search,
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
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await adminApi.listOrderCenterOrders({ q: trimmed, limit: 6 })
        if (!cancelled) setResults(res.orders || [])
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 220)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, query])

  const go = (href: string) => {
    onOpenChange(false)
    setQuery('')
    router.push(href)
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
          '输入订单号、客户邮箱，或快捷跳转页面...',
          'Search order no, customer email, or jump to a page...'
        )}
      />
      <CommandList>
        <CommandEmpty>
          {searching
            ? t('正在检索订单...', 'Searching orders...')
            : t('未找到匹配项，按 Enter 在全部订单中检索', 'No matches found')}
        </CommandEmpty>

        {query.trim().length >= 2 && (
          <CommandGroup heading={t('订单检索', 'Order Search')}>
            <CommandItem
              value={`search-orders-${query}`}
              onSelect={() => go(`/orders?q=${encodeURIComponent(query.trim())}`)}
            >
              <Search className="h-4 w-4 text-muted-foreground" />
              <span>
                {t(`在「全部订单」中搜索 "${query.trim()}"`, `Search "${query.trim()}" in All Orders`)}
              </span>
            </CommandItem>
            {results.map(order => (
              <CommandItem
                key={order.order_id}
                value={`${order.order_no} ${order.customer_email || ''} ${order.order_id}`}
                onSelect={() => go(`/orders?q=${encodeURIComponent(order.order_no)}`)}
              >
                <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                <div className="flex flex-1 items-center justify-between gap-2 min-w-0">
                  <span className="font-medium truncate">{order.order_no}</span>
                  <span className="text-xs text-muted-foreground truncate">
                    {order.customer_email || order.order_kind}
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
