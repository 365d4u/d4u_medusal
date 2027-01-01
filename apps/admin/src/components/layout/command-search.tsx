'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  BarChart3,
  Box,
  CreditCard,
  FolderSync,
  Headset,
  LayoutDashboard,
  Link2,
  Mail,
  Megaphone,
  MessageSquare,
  ReceiptText,
  Scale,
  Send,
  Shield,
  ShoppingBag,
  Tag,
  UserCog,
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
    if (permissions.canAccessUnifiedOrders) {
      items.push({
        label: t('产品订单', 'Product Orders'),
        keywords: 'orders product bespoke standard 产品订单 订单 定制 标品 建单',
        href: '/unified-orders',
        icon: <ShoppingBag className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessPaymentBills) {
      items.push({
        label: t('交易与账单', 'Transactions & Bills'),
        keywords: 'payment bills transactions invoices 交易 账单 支付账单 收款 认领',
        href: '/payment-bills',
        icon: <ReceiptText className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessUnifiedOrders) {
      items.push({
        label: t('订单推进', 'Order Progress'),
        keywords: 'order-progress progress track shortlink 订单推进 进度 通知 短链 收款',
        href: '/order-progress',
        icon: <Send className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessProducts) {
      items.push({
        label: t('商品与分类', 'Products'),
        keywords: 'products catalog categories sku variants 商品 分类 选项 库存',
        href: '/products',
        icon: <Box className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessCustomers) {
      items.push({
        label: t('客户', 'Customers'),
        keywords: 'customers profiles crm merge 客户 客户档案 客户编号 合并 邮箱',
        href: '/customer-profiles',
        icon: <Users className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessReviews) {
      items.push({
        label: t('评价与问答', 'Reviews & Q&A'),
        keywords: 'reviews comments qa moderation 评价 评论 问答 审核 敏感词',
        href: '/reviews',
        icon: <MessageSquare className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessPromotions) {
      items.push({
        label: t('促销与特价', 'Promotions & Pricing'),
        keywords: 'promotions discounts pricing 促销 优惠码 特价 价目表',
        href: '/marketing/promotions',
        icon: <Tag className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessShortLinks) {
      items.push({
        label: t('短链管理', 'Short Links'),
        keywords: 'short links url redirect 短链 短链管理 收款链接 推广',
        href: '/short-links',
        icon: <Link2 className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessFinance) {
      items.push({
        label: t('收款对账与异常', 'Payment Reconciliation'),
        keywords: 'finance reconciliation refund outbox 财务 对账 异常 退款',
        href: '/finance/reconciliation',
        icon: <Scale className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessAnalytics) {
      items.push({
        label: t('流量与归因', 'Traffic & Attribution'),
        keywords: 'analytics tracking attribution ga4 meta feeds 流量 归因 追踪 事件 渠道',
        href: '/analytics/tracking',
        icon: <BarChart3 className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessSettingsStorefront) {
      items.push({
        label: t('首页与公告装修', 'Storefront & Banners'),
        keywords: 'settings storefront banners top ads livestream website 首页 公告 装修 轮播 直播 官网配置',
        href: '/settings/storefront',
        icon: <Megaphone className="h-4 w-4 text-muted-foreground" />,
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
    if (permissions.canAccessComms) {
      items.push({
        label: t('短信与邮件中心', 'SMS & Email Center'),
        keywords: 'comms sms email templates telnyx opt out stop delivery logs 短信 邮件 消息中心 模板 退订 发送记录',
        href: '/settings/comms',
        icon: <Mail className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessSettingsPayments) {
      items.push({
        label: t('支付方式配置', 'Payment Methods'),
        keywords: 'settings payment methods checkout paypal card apple pay 支付方式 结账 排序 开关',
        href: '/settings/payments',
        icon: <CreditCard className="h-4 w-4 text-muted-foreground" />,
      })
      items.push({
        label: t('支付网关凭据', 'Payment Gateways'),
        keywords: 'settings payment gateways connections paypal oceanpayment apple pay webhook 支付网关 凭据 密钥 回调',
        href: '/settings/payment-gateways',
        icon: <Shield className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessSettingsSync) {
      items.push({
        label: t('数据与素材同步', 'Data & Media Sync'),
        keywords: 'settings sync media logs drive daily shipments feishu 数据同步 素材同步日志 网盘 飞书 每日出货',
        href: '/settings/sync',
        icon: <FolderSync className="h-4 w-4 text-muted-foreground" />,
      })
    }
    if (permissions.canAccessSettingsStaff) {
      items.push({
        label: t('员工与权限', 'Staff & Roles'),
        keywords: 'settings staff roles permissions audit 员工 权限 角色 审计日志',
        href: '/settings/staff',
        icon: <UserCog className="h-4 w-4 text-muted-foreground" />,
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
          <CommandGroup heading={t('订单检索', 'Order Lookup')}>
            <CommandItem
              value={`search-unified-orders-${query}`}
              onSelect={() => go(`/unified-orders?q=${encodeURIComponent(query.trim())}`)}
              data-testid="command-search-unified-orders"
            >
              <ShoppingBag className="h-4 w-4 text-muted-foreground" />
              <span>
                {t(
                  `在「订单」中检索 "${query.trim()}"`,
                  `Search "${query.trim()}" in Orders`
                )}
              </span>
            </CommandItem>
          </CommandGroup>
        )}

        {query.trim().length >= 2 && permissions.canAccessUnifiedOrders && <CommandSeparator />}

        {query.trim().length >= 2 && permissions.canAccessCustomers && (
          <CommandGroup heading={t('客户检索', 'Customer Lookup')}>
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
              <Users className="h-4 w-4 text-muted-foreground" />
              <span>
                {/^CUS\d+$/i.test(query.trim())
                  ? t(
                      `打开客户 ${query.trim().toUpperCase()}`,
                      `Open Customer ${query.trim().toUpperCase()}`
                    )
                  : t(
                      `在「客户」中检索 "${query.trim()}"`,
                      `Search "${query.trim()}" in Customers`
                    )}
              </span>
            </CommandItem>
          </CommandGroup>
        )}

        {query.trim().length >= 2 && permissions.canAccessCustomers && <CommandSeparator />}

        {query.trim().length >= 2 && (
          <CommandGroup heading={t('精确单号直达', 'Exact Order Match')}>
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
