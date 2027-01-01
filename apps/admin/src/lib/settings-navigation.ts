import type { NavPermissions } from './permissions'

export type SettingsNavItemId =
  | 'storefront'
  | 'contact-channels'
  | 'comms'
  | 'payments'
  | 'payment-gateways'
  | 'sync'
  | 'staff'

export type SettingsNavGroupId = 'storefront_touchpoints' | 'payments_gateways' | 'sync_team'

export interface SettingsNavItem {
  id: SettingsNavItemId
  href: string
  labelZh: string
  labelEn: string
  isVisible: (perms: NavPermissions) => boolean
  matchPathname: (pathname: string) => boolean
}

export interface SettingsNavGroup {
  id: SettingsNavGroupId
  labelZh: string
  labelEn: string
  items: readonly SettingsNavItem[]
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'storefront_touchpoints',
    labelZh: '官网与触点',
    labelEn: 'Storefront & Touchpoints',
    items: [
      {
        id: 'storefront',
        href: '/settings/storefront',
        labelZh: '首页与公告装修',
        labelEn: 'Storefront & Banners',
        isVisible: perms => perms.canAccessSettingsStorefront,
        matchPathname: p => p === '/settings/storefront' || p.startsWith('/settings/storefront/'),
      },
      {
        id: 'contact-channels',
        href: '/settings/contact-channels',
        labelZh: '联系渠道',
        labelEn: 'Contact Channels',
        isVisible: perms => perms.canReadContactChannels,
        matchPathname: p =>
          p === '/settings/contact-channels' || p.startsWith('/settings/contact-channels/'),
      },
      {
        id: 'comms',
        href: '/settings/comms',
        labelZh: '短信与邮件中心',
        labelEn: 'SMS & Email Center',
        isVisible: perms => perms.canAccessComms,
        matchPathname: p => p === '/settings/comms' || p.startsWith('/settings/comms/'),
      },
    ],
  },
  {
    id: 'payments_gateways',
    labelZh: '支付与网关',
    labelEn: 'Payments & Gateways',
    items: [
      {
        id: 'payments',
        href: '/settings/payments',
        labelZh: '支付方式配置',
        labelEn: 'Payment Methods',
        isVisible: perms => perms.canAccessSettingsPayments,
        matchPathname: p => p === '/settings/payments' || p.startsWith('/settings/payments/'),
      },
      {
        id: 'payment-gateways',
        href: '/settings/payment-gateways',
        labelZh: '支付网关凭据',
        labelEn: 'Payment Gateways',
        isVisible: perms => perms.canAccessSettingsPayments,
        matchPathname: p =>
          p === '/settings/payment-gateways' || p.startsWith('/settings/payment-gateways/'),
      },
    ],
  },
  {
    id: 'sync_team',
    labelZh: '同步与团队',
    labelEn: 'Sync & Team',
    items: [
      {
        id: 'sync',
        href: '/settings/sync',
        labelZh: '数据与素材同步',
        labelEn: 'Data & Media Sync',
        isVisible: perms => perms.canAccessSettingsSync,
        matchPathname: p =>
          p === '/settings/sync' ||
          p.startsWith('/settings/sync/') ||
          p === '/settings/media-sync',
      },
      {
        id: 'staff',
        href: '/settings/staff',
        labelZh: '员工与权限',
        labelEn: 'Staff & Roles',
        isVisible: perms => perms.canAccessSettingsStaff,
        matchPathname: p => p === '/settings/staff' || p.startsWith('/settings/staff/'),
      },
    ],
  },
]

export function getVisibleSettingsNavGroups(perms: NavPermissions): Array<{
  id: SettingsNavGroupId
  labelZh: string
  labelEn: string
  items: SettingsNavItem[]
}> {
  const result: Array<{
    id: SettingsNavGroupId
    labelZh: string
    labelEn: string
    items: SettingsNavItem[]
  }> = []
  for (const group of SETTINGS_NAV_GROUPS) {
    const visibleItems = group.items.filter(item => item.isVisible(perms))
    if (visibleItems.length > 0) {
      result.push({
        id: group.id,
        labelZh: group.labelZh,
        labelEn: group.labelEn,
        items: visibleItems,
      })
    }
  }
  return result
}

export function resolveSettingsLandingPath(perms: NavPermissions): string | null {
  if (perms.canAccessSettingsStorefront) return '/settings/storefront'
  if (perms.canAccessSettingsPayments) return '/settings/payments'
  if (perms.canReadContactChannels) return '/settings/contact-channels'
  if (perms.canAccessComms) return '/settings/comms'
  if (perms.canAccessSettingsSync) return '/settings/sync'
  if (perms.canAccessSettingsStaff) return '/settings/staff'
  return null
}

export function resolveLegacyStoreRedirectTarget(
  tabParam: string | null | undefined,
  perms: NavPermissions
): string | null {
  const normalized = (tabParam || '').trim().toLowerCase()
  if (normalized === 'website') return '/settings/storefront'
  if (normalized === 'payments') return '/settings/payments'
  if (normalized === 'connections') return '/settings/payment-gateways'
  if (normalized === 'moderation') return '/reviews'
  if (normalized === 'email' || normalized === 'email-templates') return '/settings/comms'
  if (normalized === 'email-log') return '/settings/comms?tab=logs'

  if (perms.canAccessSettingsStorefront) return '/settings/storefront'
  if (perms.canAccessSettingsPayments) return '/settings/payments'
  if (perms.canAccessComms) return '/settings/comms'
  return null
}
