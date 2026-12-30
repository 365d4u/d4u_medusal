'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  BarChart3,
  Box,
  ChevronsUpDown,
  FolderSync,
  Headset,
  LayoutGrid,
  Link2,
  LogOut,
  Mail,
  MessageSquare,
  Plus,
  ReceiptText,
  Scale,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShoppingBag,
  Tag,
  Users,
  UserCog,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { useTheme } from '@/lib/theme-context'
import {
  ADMIN_BRAND_ASSETS,
  ADMIN_BRAND_LOGO_INTRINSIC_SIZE,
} from '@/lib/brand-assets'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getSafeAvatarUrl } from '@/lib/bff/cookies'
import { stripBasePath } from '@/lib/base-path'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { CommandSearch } from './command-search'
import { PreferencesMenuItems } from './preferences-menu'

function resolveBreadcrumbs(
  pathname: string,
  t: (zh: string, en: string) => string
): Array<{ label: string; href?: string }> {
  if (pathname === '/') return [{ label: t('工作台', 'Dashboard') }]
  if (pathname === '/payment-bills') return [{ label: t('交易与账单', 'Transactions & Bills') }]
  if (pathname === '/unified-orders') return [{ label: t('产品订单', 'Product Orders') }]
  if (pathname === '/orders') return [{ label: t('产品订单', 'Product Orders'), href: '/unified-orders' }, { label: t('历史订单视图', 'Legacy Orders') }]
  if (pathname === '/orders/custom') return [{ label: t('产品订单', 'Product Orders'), href: '/unified-orders' }, { label: t('定制履约看板', 'Custom Kanban') }]
  if (pathname === '/orders/payment-cards') return [{ label: t('产品订单', 'Product Orders'), href: '/unified-orders' }, { label: t('收款与账单工作台', 'Payment & Billing') }]
  if (pathname === '/orders/legacy') return [{ label: t('产品订单', 'Product Orders'), href: '/unified-orders' }, { label: t('历史归档（只读）', 'Legacy Archive') }]
  if (pathname.startsWith('/orders/')) return [{ label: t('产品订单', 'Product Orders'), href: '/unified-orders' }, { label: t('订单详情', 'Order Detail') }]
  if (pathname === '/order-progress' || pathname === '/progress-links')
    return [{ label: t('订单推进', 'Order Progress') }]
  if (pathname === '/short-links') return [{ label: t('短链管理', 'Short Links') }]
  if (pathname === '/products') return [{ label: t('日常运营', 'Operations') }, { label: t('商品与分类', 'Products') }]
  if (pathname === '/customers' || pathname === '/customer-profiles')
    return [{ label: t('日常运营', 'Operations') }, { label: t('客户', 'Customers') }]
  if (pathname === '/reviews') return [{ label: t('日常运营', 'Operations') }, { label: t('评价与问答', 'Reviews & Q&A') }]
  if (pathname === '/marketing/promotions') return [{ label: t('日常运营', 'Operations') }, { label: t('促销与特价', 'Promotions & Pricing') }]
  if (pathname === '/finance/reconciliation') return [{ label: t('财务与数据', 'Finance & Data') }, { label: t('收款对账与异常', 'Reconciliation') }]
  if (pathname === '/analytics/tracking') return [{ label: t('财务与数据', 'Finance & Data') }, { label: t('流量与归因', 'Traffic & Attribution') }]
  if (pathname === '/settings/staff') return [{ label: t('系统设置', 'Settings') }, { label: t('员工与权限', 'Staff & Roles') }]
  if (pathname === '/settings/contact-channels') return [{ label: t('系统设置', 'Settings') }, { label: t('联系渠道', 'Contact Channels') }]
  if (pathname === '/settings/comms') return [{ label: t('系统设置', 'Settings') }, { label: t('短信与邮件中心', 'SMS & Email Center') }]
  if (pathname === '/settings/media-sync') return [{ label: t('系统设置', 'Settings') }, { label: t('素材同步日志', 'Media Sync Logs') }]
  if (pathname === '/settings/store') return [{ label: t('系统设置', 'Settings') }, { label: t('店铺设置', 'Store Settings') }]
  return [{ label: t('运营台', 'Console') }]
}

function AdminSidebarBody() {
  const rawPathname = usePathname()
  const pathname = stripBasePath(rawPathname || '/')
  const router = useRouter()
  const { open, openMobile, setOpenMobile } = useSidebar()
  const isExpanded = open || openMobile
  const { t } = useAdminI18n()
  const { resolvedTheme } = useTheme()
  const { session, permissions, logout, sidebarCounts } = useStaffSession()
  const brandLogoSrc =
    resolvedTheme === 'dark' ? ADMIN_BRAND_ASSETS.logoLight : ADMIN_BRAND_ASSETS.logoDark

  const navigate = (href: string) => {
    setOpenMobile(false)
    router.push(href)
  }

  const displayName = React.useMemo(() => {
    if (session?.iam_profile?.display_name) return session.iam_profile.display_name
    const full = [session?.user?.first_name, session?.user?.last_name].filter(Boolean).join(' ').trim()
    if (full) return full
    const fallbackEmail = session?.iam_profile?.email || session?.user?.email
    if (fallbackEmail) return fallbackEmail.split('@')[0]
    return 'Staff'
  }, [session])

  const staffEmail = session?.iam_profile?.email || session?.user?.email || ''
  const safeAvatarUrl = React.useMemo(
    () => getSafeAvatarUrl(session?.iam_profile?.avatar_url),
    [session?.iam_profile?.avatar_url]
  )
  const initial = displayName.slice(0, 1).toUpperCase() || 'S'

  const roleBadgeLabel = React.useMemo(() => {
    switch (permissions.roleLabelKey) {
      case 'superadmin':
        return t('超管', 'Superadmin')
      case 'admin':
        return t('主管', 'Admin')
      case 'finance':
        return t('财务', 'Finance')
      case 'supervisor':
        return t('主管', 'Supervisor')
      default:
        return t('员工', 'Staff')
    }
  }, [permissions.roleLabelKey, t])

  const isOrdersSection = pathname.startsWith('/orders') || pathname.startsWith('/unified-orders')

  return (
    <>
      <SidebarHeader className={cn(!isExpanded && 'justify-center px-0')}>
        <Link
          href="/"
          aria-label={t('365D4U 运营管理台', '365D4U Admin')}
          className={cn(
            'flex items-center gap-2.5 min-w-0',
            !isExpanded && 'justify-center'
          )}
          onClick={() => setOpenMobile(false)}
          data-testid="sidebar-brand-link"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={brandLogoSrc}
            alt="365D4U"
            width={ADMIN_BRAND_LOGO_INTRINSIC_SIZE.width}
            height={ADMIN_BRAND_LOGO_INTRINSIC_SIZE.height}
            decoding="async"
            data-testid="sidebar-brand-logo"
            className="block h-[28px] w-auto shrink-0 object-contain select-none"
          />
          {isExpanded && (
            <>
              <span
                aria-hidden="true"
                className="h-4 w-px shrink-0 bg-sidebar-border"
              />
              <span className="min-w-0 truncate text-[12.5px] font-medium tracking-[0.04em] text-muted-foreground">
                {t('运营管理台', 'Admin')}
              </span>
            </>
          )}
        </Link>
      </SidebarHeader>

      <SidebarContent>
        {/* Daily Operations */}
        <SidebarGroup>
          <SidebarGroupLabel>{t('日常运营', 'Operations')}</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                active={pathname === '/'}
                tooltip={t('工作台', 'Dashboard')}
                onClick={() => navigate('/')}
                data-testid="nav-dashboard"
              >
                <LayoutGrid className="h-4 w-4 shrink-0" />
                {open && <span className="truncate">{t('工作台', 'Dashboard')}</span>}
              </SidebarMenuButton>
            </SidebarMenuItem>

            {permissions.canAccessUnifiedOrders && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={isOrdersSection}
                  tooltip={t('产品订单', 'Product Orders')}
                  onClick={() => navigate('/unified-orders')}
                  data-testid="nav-unified-orders"
                >
                  <ShoppingBag className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('产品订单', 'Product Orders')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessPaymentBills && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/payment-bills'}
                  tooltip={t('交易与账单', 'Transactions & Bills')}
                  onClick={() => navigate('/payment-bills')}
                  data-testid="nav-payment-bills"
                >
                  <ReceiptText className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('交易与账单', 'Transactions & Bills')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessUnifiedOrders && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/order-progress' || pathname === '/progress-links'}
                  tooltip={t('订单推进', 'Order Progress')}
                  onClick={() => navigate('/order-progress')}
                  data-testid="nav-order-progress"
                >
                  <Send className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('订单推进', 'Order Progress')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessShortLinks && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/short-links'}
                  tooltip={t('短链管理', 'Short Links')}
                  onClick={() => navigate('/short-links')}
                  data-testid="nav-short-links"
                >
                  <Link2 className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('短链管理', 'Short Links')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessProducts && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/products'}
                  tooltip={t('商品与分类', 'Products')}
                  onClick={() => navigate('/products')}
                >
                  <Box className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('商品与分类', 'Products')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessCustomers && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/customer-profiles' || pathname === '/customers'}
                  tooltip={t('客户', 'Customers')}
                  onClick={() => navigate('/customer-profiles')}
                  data-testid="nav-customer-profiles"
                >
                  <Users className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('客户', 'Customers')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessReviews && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/reviews'}
                  tooltip={t('评价与问答', 'Reviews & Q&A')}
                  onClick={() => navigate('/reviews')}
                >
                  <MessageSquare className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('评价与问答', 'Reviews & Q&A')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}

            {permissions.canAccessPromotions && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  active={pathname === '/marketing/promotions'}
                  tooltip={t('促销与特价', 'Promotions & Pricing')}
                  onClick={() => navigate('/marketing/promotions')}
                  data-testid="nav-marketing-promotions"
                >
                  <Tag className="h-4 w-4 shrink-0" />
                  {open && <span className="truncate">{t('促销与特价', 'Promotions')}</span>}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>

        {/* Finance & Data (role-gated) */}
        {(permissions.canAccessFinance || permissions.canAccessAnalytics) && (
          <SidebarGroup data-testid="nav-section-finance">
            <SidebarGroupLabel>{t('财务与数据', 'Finance & Data')}</SidebarGroupLabel>
            <SidebarMenu>
              {permissions.canAccessFinance && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/finance/reconciliation'}
                    tooltip={t('收款对账与异常', 'Reconciliation')}
                    onClick={() => navigate('/finance/reconciliation')}
                    data-testid="nav-finance-reconciliation"
                  >
                    <Scale className="h-4 w-4 shrink-0" />
                    {open && (
                      <>
                        <span className="flex-1 truncate text-left">
                          {t('收款对账与异常', 'Reconciliation')}
                        </span>
                        {typeof sidebarCounts.anomalies === 'number' &&
                          sidebarCounts.anomalies > 0 && (
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
                                pathname === '/finance/reconciliation'
                                  ? 'bg-sidebar-primary-foreground/15 text-sidebar-primary-foreground'
                                  : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                              )}
                            >
                              {sidebarCounts.anomalies}
                            </span>
                          )}
                      </>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {permissions.canAccessAnalytics && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/analytics/tracking'}
                    tooltip={t('流量与归因', 'Traffic & Attribution')}
                    onClick={() => navigate('/analytics/tracking')}
                  >
                    <BarChart3 className="h-4 w-4 shrink-0" />
                    {open && <span className="truncate">{t('流量与归因', 'Attribution')}</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroup>
        )}

        {/* Settings (role-gated) */}
        {(permissions.canAccessSettingsStaff ||
          permissions.canAccessSettingsStore ||
          permissions.canReadMediaSyncLogs ||
          permissions.canAccessComms ||
          permissions.canReadContactChannels) && (
          <SidebarGroup data-testid="nav-section-settings">
            <SidebarGroupLabel>{t('系统设置', 'Settings')}</SidebarGroupLabel>
            <SidebarMenu>
              {permissions.canAccessSettingsStaff && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/settings/staff'}
                    tooltip={t('员工与权限', 'Staff & Roles')}
                    onClick={() => navigate('/settings/staff')}
                    data-testid="nav-settings-staff"
                  >
                    <UserCog className="h-4 w-4 shrink-0" />
                    {open && <span className="truncate">{t('员工与权限', 'Staff & Roles')}</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {permissions.canReadContactChannels && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/settings/contact-channels'}
                    tooltip={t('联系渠道', 'Contact Channels')}
                    onClick={() => navigate('/settings/contact-channels')}
                    data-testid="nav-settings-contact-channels"
                  >
                    <Headset className="h-4 w-4 shrink-0" />
                    {open && <span className="truncate">{t('联系渠道', 'Contact Channels')}</span>}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {permissions.canAccessComms && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/settings/comms'}
                    tooltip={t('短信与邮件中心', 'SMS & Email Center')}
                    onClick={() => navigate('/settings/comms')}
                    data-testid="nav-settings-comms"
                  >
                    <Mail className="h-4 w-4 shrink-0" />
                    {open && (
                      <span className="truncate">{t('短信与邮件中心', 'SMS & Email Center')}</span>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {permissions.canReadMediaSyncLogs && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/settings/media-sync'}
                    tooltip={t('素材同步日志', 'Media Sync Logs')}
                    onClick={() => navigate('/settings/media-sync')}
                    data-testid="nav-settings-media-sync"
                  >
                    <FolderSync className="h-4 w-4 shrink-0" />
                    {open && (
                      <span className="truncate">{t('素材同步日志', 'Media Sync Logs')}</span>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {permissions.canAccessSettingsStore && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    active={pathname === '/settings/store'}
                    tooltip={t('店铺设置', 'Store Settings')}
                    onClick={() => navigate('/settings/store')}
                    data-testid="nav-settings-store"
                  >
                    <Settings className="h-4 w-4 shrink-0" />
                    {open && (
                      <span className="truncate">{t('店铺设置', 'Store Settings')}</span>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        <div
          className={cn(
            'flex items-center gap-2 rounded-lg p-1.5',
            !open && 'justify-center p-0'
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="staff-menu-trigger"
                aria-label={t('账号与偏好设置', 'Account & preferences')}
                title={
                  !isExpanded
                    ? `${displayName} · ${t('账号与偏好设置', 'Account & preferences')}`
                    : undefined
                }
                className={cn(
                  'flex flex-1 items-center gap-2.5 rounded-md p-1 text-left transition-colors hover:bg-sidebar-accent min-w-0 cursor-pointer',
                  !open && 'flex-none justify-center'
                )}
              >
                <Avatar className="h-8 w-8 shrink-0">
                  {safeAvatarUrl && <AvatarImage src={safeAvatarUrl} alt={displayName} />}
                  <AvatarFallback>{initial}</AvatarFallback>
                </Avatar>
                {open && (
                  <>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="flex items-center gap-1.5">
                        <span
                          data-testid="staff-profile-name"
                          className="truncate text-xs font-semibold text-foreground"
                        >
                          {displayName}
                        </span>
                        <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                          {roleBadgeLabel}
                        </Badge>
                      </div>
                      {staffEmail && (
                        <div
                          data-testid="staff-profile-email"
                          className="truncate text-[10px] text-muted-foreground mt-0.5"
                        >
                          {staffEmail}
                        </div>
                      )}
                    </div>
                    <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side={isExpanded ? 'top' : 'right'}
              align={isExpanded ? 'start' : 'end'}
              sideOffset={isExpanded ? 6 : 10}
              collisionPadding={8}
              className="w-56"
              data-testid="staff-menu-content"
            >
              <DropdownMenuLabel className="font-normal space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold">{displayName}</span>
                  <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                    {roleBadgeLabel}
                  </Badge>
                </div>
                {staffEmail && (
                  <div className="text-[11px] text-muted-foreground truncate">{staffEmail}</div>
                )}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <PreferencesMenuItems />
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={logout}
                data-testid="staff-logout-btn"
                className="text-red-600 focus:text-red-700 dark:text-red-400 dark:focus:text-red-300"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{t('退出登录', 'Sign out')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SidebarFooter>
    </>
  )
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const rawPathname = usePathname()
  const pathname = stripBasePath(rawPathname || '/')
  const router = useRouter()
  const { t } = useAdminI18n()
  const {
    session,
    loading,
    pendingAccess,
    error,
    permissions,
    paymentCardsWorkbenchEnabled,
    logout,
    refreshSession,
  } = useStaffSession()
  const [commandOpen, setCommandOpen] = React.useState(false)

  const crumbs = React.useMemo(() => resolveBreadcrumbs(pathname, t), [pathname, t])

  if (loading || (!session && !pendingAccess && !error)) {
    return (
      <div className="flex min-h-screen w-full bg-background">
        <div className="hidden lg:block w-[244px] border-r border-border bg-sidebar p-4 space-y-4">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-3/4" />
        </div>
        <div className="flex-1 p-6 space-y-6">
          <Skeleton className="h-8 w-48" />
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      </div>
    )
  }

  if (pendingAccess) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/40 p-6">
        <div className="max-w-md w-full rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-amber-700 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
            <h1 className="text-base font-semibold">
              {t('权限待开通', 'Admin Access Pending')}
            </h1>
          </div>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {t(
              '当前账号尚未分配运营台访问权限，请联系超级管理员为您配置角色与可用模块。',
              'Your account does not have active console permissions yet. Please ask a superadmin to enable your access.'
            )}
          </p>
          <div className="flex items-center gap-2 pt-2">
            <Button variant="outline" onClick={() => void refreshSession()}>
              {t('重新检测权限', 'Recheck Access')}
            </Button>
            <Button variant="default" onClick={() => void logout()}>
              {t('切换账号', 'Sign Out')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/40 p-6">
        <div className="max-w-md w-full rounded-xl border border-border bg-card p-6 space-y-4">
          <h1 className="text-base font-semibold text-foreground">
            {t('无法加载员工会话', 'Unable to Load Staff Session')}
          </h1>
          <p className="text-sm text-muted-foreground">{error}</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => void refreshSession()}>
              {t('重试', 'Retry')}
            </Button>
            <Button variant="default" onClick={() => router.replace('/login')}>
              {t('返回登录', 'Back to Login')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <SidebarProvider defaultOpen>
      <Sidebar>
        <AdminSidebarBody />
      </Sidebar>
      <SidebarInset>
        <header className="sticky top-0 z-30 flex h-[54px] shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-4 lg:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <SidebarTrigger />
            <Separator orientation="vertical" className="h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                {crumbs.map((c, idx) => {
                  const isLast = idx === crumbs.length - 1
                  return (
                    <React.Fragment key={`${c.label}-${idx}`}>
                      <BreadcrumbItem>
                        {!isLast && c.href ? (
                          <BreadcrumbLink asChild>
                            <Link href={c.href}>{c.label}</Link>
                          </BreadcrumbLink>
                        ) : isLast ? (
                          <BreadcrumbPage>{c.label}</BreadcrumbPage>
                        ) : (
                          <span>{c.label}</span>
                        )}
                      </BreadcrumbItem>
                      {!isLast && <BreadcrumbSeparator />}
                    </React.Fragment>
                  )
                })}
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              data-testid="global-search-trigger"
              className="hidden sm:flex h-9 w-[230px] md:w-[260px] items-center justify-between rounded-lg border border-input bg-muted/50 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted cursor-pointer"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {t('按单号 / ID 精确检索...', 'Exact order no / ID...')}
                </span>
              </span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                ⌘K
              </kbd>
            </button>

            {paymentCardsWorkbenchEnabled ? (
              permissions.canAccessCustomOrders && (
                <Button
                  asChild
                  size="sm"
                  className="h-9 bg-primary hover:bg-primary/90 text-primary-foreground px-3.5"
                  data-testid="header-new-payment-card"
                >
                  <Link href="/orders/payment-cards">
                    <Plus className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">
                      {t('新建定制草稿 / 发收款卡', 'New Draft / Card')}
                    </span>
                    <span className="md:hidden">{t('发收款卡', 'New Card')}</span>
                  </Link>
                </Button>
              )
            ) : (
              permissions.canCreateManualInvoices && (
                <Button
                  asChild
                  size="sm"
                  className="h-9 bg-primary hover:bg-primary/90 text-primary-foreground px-3.5"
                  data-testid="header-new-payment-bill"
                >
                  <Link href="/payment-bills?action=new">
                    <Plus className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">{t('新建支付账单', 'New Payment Bill')}</span>
                    <span className="md:hidden">{t('新建账单', 'New Bill')}</span>
                  </Link>
                </Button>
              )
            )}
          </div>
        </header>

        <main className="flex-1 min-w-0 px-4 py-6 lg:px-7 lg:py-6">{children}</main>
      </SidebarInset>

      <CommandSearch open={commandOpen} onOpenChange={setCommandOpen} />
    </SidebarProvider>
  )
}
