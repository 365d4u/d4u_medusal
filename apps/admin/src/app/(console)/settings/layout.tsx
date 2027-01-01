'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  CreditCard,
  FolderSync,
  Headset,
  Mail,
  Megaphone,
  Shield,
  UserCog,
} from 'lucide-react'
import { stripBasePath } from '@/lib/base-path'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  getVisibleSettingsNavGroups,
  type SettingsNavItemId,
} from '@/lib/settings-navigation'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'

function renderNavIcon(id: SettingsNavItemId) {
  switch (id) {
    case 'storefront':
      return <Megaphone className="h-4 w-4 shrink-0" />
    case 'contact-channels':
      return <Headset className="h-4 w-4 shrink-0" />
    case 'comms':
      return <Mail className="h-4 w-4 shrink-0" />
    case 'payments':
      return <CreditCard className="h-4 w-4 shrink-0" />
    case 'payment-gateways':
      return <Shield className="h-4 w-4 shrink-0" />
    case 'sync':
      return <FolderSync className="h-4 w-4 shrink-0" />
    case 'staff':
      return <UserCog className="h-4 w-4 shrink-0" />
  }
}

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const rawPathname = usePathname()
  const pathname = stripBasePath(rawPathname || '/settings')
  const { t } = useAdminI18n()
  const { permissions, loading } = useStaffSession()

  const visibleGroups = React.useMemo(
    () => getVisibleSettingsNavGroups(permissions),
    [permissions]
  )

  if (loading) {
    return (
      <div
        className="grid grid-cols-1 gap-6 lg:grid-cols-[216px_minmax(0,1fr)] lg:items-start"
        data-testid="settings-layout-loading"
      >
        <div className="hidden lg:block rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-4 w-20 mt-3" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    )
  }

  // If the staff account has zero settings permissions, omit the empty rail so
  // the landing page or subroute renders its own Forbidden card full-width.
  if (visibleGroups.length === 0) {
    return <div className="min-w-0">{children}</div>
  }

  return (
    <div
      className="grid grid-cols-1 gap-5 lg:grid-cols-[216px_minmax(0,1fr)] lg:items-start lg:gap-6"
      data-testid="settings-layout"
    >
      {/* Narrow Screen (<lg): Horizontal Scrollable Grouped Navigation Bar */}
      <nav
        aria-label={t('系统设置导航', 'Settings Navigation')}
        data-testid="settings-subnav-mobile"
        className="lg:hidden overflow-x-auto pb-1"
      >
        <div className="flex w-max min-w-full items-center gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-2 dark:border-zinc-800 dark:bg-zinc-950">
          {visibleGroups.map((group, groupIdx) => (
            <React.Fragment key={group.id}>
              {groupIdx > 0 && (
                <span
                  aria-hidden="true"
                  className="h-5 w-px shrink-0 bg-[#E5E2DC] dark:bg-zinc-800"
                />
              )}
              <div className="flex items-center gap-1">
                <span className="px-2 text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                  {t(group.labelZh, group.labelEn)}
                </span>
                {group.items.map(item => {
                  const active = item.matchPathname(pathname)
                  return (
                    <Link
                      key={item.id}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      data-testid={`settings-subnav-mobile-${item.id}`}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors',
                        active
                          ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                          : 'text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                      )}
                    >
                      {renderNavIcon(item.id)}
                      <span>{t(item.labelZh, item.labelEn)}</span>
                    </Link>
                  )
                })}
              </div>
            </React.Fragment>
          ))}
        </div>
      </nav>

      {/* Desktop (lg+): Sticky 216px Left Secondary Settings Navigation */}
      <aside
        aria-label={t('系统设置导航', 'Settings Navigation')}
        data-testid="settings-subnav"
        className="hidden lg:block sticky top-[78px] w-[216px] shrink-0 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-3 dark:border-zinc-800 dark:bg-zinc-950"
      >
        <div className="space-y-4">
          {visibleGroups.map((group, idx) => (
            <div
              key={group.id}
              className={cn(
                'space-y-1',
                idx > 0 && 'border-t border-[#E5E2DC] pt-3.5 dark:border-zinc-800'
              )}
              data-testid={`settings-subnav-group-${group.id}`}
            >
              <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground">
                {t(group.labelZh, group.labelEn)}
              </div>
              <ul className="space-y-0.5">
                {group.items.map(item => {
                  const active = item.matchPathname(pathname)
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        data-testid={`settings-subnav-${item.id}`}
                        className={cn(
                          'flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors',
                          active
                            ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                            : 'text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                        )}
                      >
                        {renderNavIcon(item.id)}
                        <span className="truncate">{t(item.labelZh, item.labelEn)}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      </aside>

      {/* Focused Right Content Area */}
      <div className="min-w-0">{children}</div>
    </div>
  )
}
