import type { StaffGrant, StaffRole } from './admin-types'

export type NavSectionId = 'operations' | 'finance_data' | 'settings'

export interface NavPermissions {
  isSuperAdmin: boolean
  canAccessOrders: boolean
  canAccessCustomOrders: boolean
  canAccessLegacyOrders: boolean
  canAccessProducts: boolean
  canAccessCustomers: boolean
  canAccessReviews: boolean
  canAccessFinance: boolean
  canAccessAnalytics: boolean
  canAccessSettingsStaff: boolean
  canAccessSettingsStore: boolean
  canOverrideStage1To3: boolean
  canOverrideStage4: boolean
  canExemptOcean: boolean
  roleLabelKey: 'superadmin' | 'admin' | 'finance' | 'supervisor' | 'staff'
}

export function isSuperAdmin(grant: StaffGrant | null | undefined): boolean {
  return grant?.enabled === true && grant.super_admin === true
}

export function canAccessFinance(grant: StaffGrant | null | undefined): boolean {
  if (!grant?.enabled) return false
  if (grant.super_admin) return true
  return grant.custom_order_role === 'finance' || grant.custom_order_role === 'admin'
}

export function canAccessAnalytics(grant: StaffGrant | null | undefined): boolean {
  if (!grant?.enabled) return false
  if (grant.super_admin) return true
  return grant.pages.includes('tracking')
}

export function canAccessSettings(grant: StaffGrant | null | undefined): boolean {
  if (!grant?.enabled) return false
  if (grant.super_admin) return true
  return grant.pages.includes('store-settings') || grant.pages.includes('email-log')
}

export function resolveNavPermissions(grant: StaffGrant | null | undefined): NavPermissions {
  if (!grant || !grant.enabled) {
    return {
      isSuperAdmin: false,
      canAccessOrders: false,
      canAccessCustomOrders: false,
      canAccessLegacyOrders: false,
      canAccessProducts: false,
      canAccessCustomers: false,
      canAccessReviews: false,
      canAccessFinance: false,
      canAccessAnalytics: false,
      canAccessSettingsStaff: false,
      canAccessSettingsStore: false,
      canOverrideStage1To3: false,
      canOverrideStage4: false,
      canExemptOcean: false,
      roleLabelKey: 'staff',
    }
  }

  const superAdmin = grant.super_admin === true
  const role: StaffRole = grant.custom_order_role ?? (superAdmin ? 'admin' : 'staff')
  const pages = new Set(grant.pages || [])

  const finance = superAdmin || role === 'finance' || role === 'admin'
  const analytics = superAdmin || pages.has('tracking')
  const orders = superAdmin || pages.has('orders') || pages.has('custom-orders') || pages.has('invoices')
  const customOrders = superAdmin || pages.has('custom-orders')
  const legacyOrders = superAdmin || pages.has('orders') || pages.has('invoices')
  const products = superAdmin || pages.has('products')
  const customers = superAdmin || pages.has('customers')
  const reviews = superAdmin || pages.has('reviews') || pages.has('product-reviews')
  const settingsStore = superAdmin || pages.has('store-settings') || pages.has('email-log')

  return {
    isSuperAdmin: superAdmin,
    canAccessOrders: orders,
    canAccessCustomOrders: customOrders,
    canAccessLegacyOrders: legacyOrders,
    canAccessProducts: products,
    canAccessCustomers: customers,
    canAccessReviews: reviews,
    canAccessFinance: finance,
    canAccessAnalytics: analytics,
    canAccessSettingsStaff: superAdmin,
    canAccessSettingsStore: settingsStore,
    canOverrideStage1To3: superAdmin || role === 'supervisor' || role === 'admin',
    canOverrideStage4: superAdmin,
    canExemptOcean: superAdmin || grant.manage_payment_limit === true || role === 'admin',
    roleLabelKey: superAdmin ? 'superadmin' : role,
  }
}

export function getVisibleNavSections(grant: StaffGrant | null | undefined): NavSectionId[] {
  const perms = resolveNavPermissions(grant)
  const sections: NavSectionId[] = ['operations']
  if (perms.canAccessFinance || perms.canAccessAnalytics) {
    sections.push('finance_data')
  }
  if (perms.canAccessSettingsStaff || perms.canAccessSettingsStore) {
    sections.push('settings')
  }
  return sections
}
