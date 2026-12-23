'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  Archive,
  Contact,
  CreditCard,
  FolderKanban,
  Headset,
  Layers,
  LayoutDashboard,
  ReceiptText,
  Scale,
  Search,
  ShoppingBag,
  Users,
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
import { buildLegacyInvoiceSearchParam, resolveCustomOrderId } from '@/lib/order-id-resolver'

export function CommandSearch({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const { t } = useAdminI18n()
  const { permissions, paymentCardsWorkbenchEnabled } = useStaffSession()
  const [query, setQuery] = React.useState('')
  const [results, setResults] = React.useState<OrderCenterSummary[]>([])
  const [searching, setSearching] = React.useState(false)
  const [resolvingId, setResolvingId] = React.useState<string | null>(null)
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
    }, 200)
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

  // P1-08 + Wave 2: Respect paymentCardsWorkbenchEnabled & permissions before routing to hidden custom workbench
  const routeToOrder = async (order: OrderCenterSummary) => {
    if (order.order_kind === 'custom') {
      if (!paymentCardsWorkbenchEnabled || !permissions.canAccessCustomOrders) {
        go(`/orders/${encodeURIComponent(order.order_id)}`)
        return
      }
      setResolvingId(order.order_id)
      try {
        const customId = await resolveCustomOrderId({
          nativeOrderId: order.order_id,
          orderNo: order.order_no,
        })
        if (!customId) {
          go(`/orders/${encodeURIComponent(order.order_id)}`)
          return
        }
        go(`/orders/custom?orderId=${encodeURIComponent(customId)}`)
      } finally {
        setResolvingId(null)
      }
      return
    }
    if (order.order_kind === 'invoice') {
      const invoiceRef = buildLegacyInvoiceSearchParam(order.order_no, order.order_id)
      if (/^\d+$/.test(invoiceRef)) {
        go(`/payment-bills?bill=${encodeURIComponent(`medusa_invoice:${invoiceRef}`)}`)
      } else {
        go(`/payment-bills?q=${encodeURIComponent(order.order_no)}`)
      }
      return
    }
    go(`/orders?q=${encodeURIComponent(order.order_no)}&openId=${encodeURIComponent(order.order_id)}`)
  }

  const trimmedQuery = query.trim().toLowerCase()

  const navItems = React.useMemo(() => {
    const items: Array<{ label: string; keywords: string; href: string; icon: React.ReactNode }> = [
      {
        label: t('工作台', 'Dashboard'),
        keywords: 'dashboard home 工作台 首页',
        href: '/',
        icon: <LayoutDashboard className="h-4 w-4 text-muted-foreground" />,
      },
    ]
    if (permissions.canAccessOrders) {
      items.push({
        label: t('全部订单', 'All Orders'),
        keywords: 'orders all 全部订单 订单',
        href: '/orders',
        icon: <ShoppingBag className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessUnifiedOrders) {
      items.push({
        label: t('统一订单 (CD)', 'Unified Orders (CD)'),
        keywords: 'unified orders cd product order bespoke standard 统一订单 产品订单 建单 里程碑',
        href: '/unified-orders',
        icon: <Layers className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessPaymentBills) {
      items.push({
        label: t('支付账单', 'Payment Bills'),
        keywords: 'payment bills invoices 支付账单 账单 收款',
        href: '/payment-bills',
        icon: <ReceiptText className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders) {
      items.push(
        {
          label: t('定制履约看板', 'Custom Order Kanban'),
          keywords: 'custom kanban 定制 履约 看板',
          href: '/orders/custom',
          icon: <FolderKanban className="h-4 w-4 text-muted-foreground" />,
        },
        {
          label: t('收款卡片 & 建草稿', 'Payment Cards & Drafts'),
          keywords: 'payment cards draft 收款 卡片 草稿',
          href: '/orders/payment-cards',
          icon: <CreditCard className="h-4 w-4 text-muted-foreground" />,
        }
      )
    }
    if (permissions.canAccessLegacyOrders) {
      items.push({
        label: t('历史归档（只读）', 'Legacy Archive (Read-Only)'),
        keywords: 'legacy archive wp invoice 历史 归档 老账单',
        href: '/orders/legacy',
        icon: <Archive className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessCustomers) {
      items.push(
        {
          label: t('客户', 'Customers'),
          keywords: 'customers 客户 档案 预览',
          href: '/customers',
          icon: <Users className="h-4 w-4 text-muted-foreground" />,
        },
        {
          label: t('客户主档 (CUS)', 'Customer Master (CUS)'),
          keywords: 'customer profiles master cus crm merge 客户主档 客户编号 合并 邮箱',
          href: '/customer-profiles',
          icon: <Contact className="h-4 w-4 text-muted-foreground" />,
        }
      )
    }
    if (permissions.canAccessFinance) {
      items.push({
        label: t('收款对账与异常', 'Payment Reconciliation'),
        keywords: 'finance reconciliation refund outbox 财务 对账 异常 退款',
        href: '/finance/reconciliation',
        icon: <Scale className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canReadContactChannels) {
      items.push({
        label: t('联系渠道', 'Contact Channels'),
        keywords: 'contact channels crisp live chat sms whatsapp phone email social 联系渠道 客服 在线聊天 号码池',
        href: '/settings/contact-channels',
        icon: <Headset className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (!trimmedQuery) return items
    return items.filter(
      i => i.label.toLowerCase().includes(trimmedQuery) || i.keywords.toLowerCase().includes(trimmedQuery)
    )
  }, [permissions, paymentCardsWorkbenchEnabled, t, trimmedQuery])

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      shouldFilter={false}
      title={t('全局快捷搜索', 'Global Quick Search')}
    >
      <CommandInput
        data-testid="command-search-input"
        value={query}
        onValueChange={setQuery}
        placeholder={t(
          '按精确订单号 / 订单 ID / 别名检索，或快捷跳转页面...',
          'Exact order no / ID / alias lookup, or jump to a page...'
        )}
      />
      <CommandList>
        {query.trim().length >= 2 && permissions.canAccessUnifiedOrders && (
          <CommandGroup heading={t('统一订单快捷检索 (CD)', 'Unified Orders Lookup (CD)')}>
            <CommandItem
              value={`search-unified-orders-${query}`}
              onSelect={() => go(`/unified-orders?q=${encodeURIComponent(query.trim())}`)}
              data-testid="command-search-unified-orders"
            >
              <Layers className="h-4 w-4 text-muted-foreground" />
              <span>
                {t(
                  `在「统一订单 (CD)」中检索 "${query.trim()}"`,
                  `Search "${query.trim()}" in Unified Orders (CD)`
                )}
              </span>
            </CommandItem>
          </CommandGroup>
        )}

        {query.trim().length >= 2 && permissions.canAccessUnifiedOrders && <CommandSeparator />}

        {query.trim().length >= 2 && permissions.canAccessCustomers && (
          <CommandGroup heading={t('客户主档快捷检索 (CUS)', 'Customer Master Lookup')}>
            <CommandItem
              value={`search-customer-profiles-${query}`}
              onSelect={() => {
                const trimmed = query.trim()
                if (/^CUS\d+$/i.test(trimmed)) {
                  go(`/customer-profiles?cus=${encodeURIComponent(trimmed.toUpperCase())}`)
                } else {
                  go(`/customer-profiles?q=${encodeURIComponent(trimmed)}`)
                }
              }}
              data-testid="command-search-customer-profiles"
            >
              <Contact className="h-4 w-4 text-muted-foreground" />
              <span>
                {/^CUS\d+$/i.test(query.trim())
                  ? t(
                      `直接打开客户主档 ${query.trim().toUpperCase()}`,
                      `Open Customer Profile ${query.trim().toUpperCase()}`
                    )
                  : t(
                      `在「客户主档 (CUS)」中检索 "${query.trim()}"`,
                      `Search "${query.trim()}" in Customer Master (CUS)`
                    )}
              </span>
            </CommandItem>
          </CommandGroup>
        )}

        {query.trim().length >= 2 && permissions.canAccessCustomers && <CommandSeparator />}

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

            {searching && (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                {t('正在精确检索订单...', 'Looking up order...')}
              </div>
            )}

            {searchError && (
              <div className="px-3 py-2 text-xs text-red-600">{searchError}</div>
            )}

            {!searching && !searchError && results.length === 0 && (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                {t('服务端未命中该精确单号/别名', 'No exact server match')}
              </div>
            )}

            {results.map(order => (
              <CommandItem
                key={order.order_id}
                value={order.order_id}
                disabled={resolvingId === order.order_id}
                onSelect={() => void routeToOrder(order)}
                data-testid={`command-hit-${order.order_no}`}
              >
                <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                <div className="flex flex-1 items-center justify-between gap-2 min-w-0">
                  <span className="font-medium truncate tabular-nums">{order.order_no}</span>
                  <span className="text-xs text-muted-foreground truncate">
                    {resolvingId === order.order_id
                      ? t('解析中...', 'Resolving...')
                      : order.order_kind === 'custom'
                        ? paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders
                          ? t('定制单 → 履约看板', 'Custom → Kanban')
                          : t('高定订单 → 订单详情', 'Custom → Detail')
                        : order.order_kind === 'invoice'
                          ? t('支付账单 → 账单详情', 'Payment Bill → Detail')
                          : t('现货单 → 订单详情', 'Standard → Detail')}
                  </span>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {query.trim().length >= 2 && navItems.length > 0 && <CommandSeparator />}

        {navItems.length > 0 && (
          <CommandGroup heading={t('快捷页面', 'Quick Navigation')}>
            {navItems.map(item => (
              <CommandItem key={item.href} value={item.href} onSelect={() => go(item.href)}>
                {item.icon}
                <span>{item.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {query.trim().length < 2 && navItems.length === 0 && (
          <CommandEmpty>{t('未找到匹配项', 'No matches found')}</CommandEmpty>
        )}
      </CommandList>
    </CommandDialog>
  )
}
