import type { StaffGrant, StaffRole, StaffSession } from './admin-types'

export type NavSectionId = 'operations' | 'finance_data' | 'settings'
export type StaffGrantOrSession = StaffGrant | StaffSession | null | undefined

export interface NavPermissions {
  hasActiveGrant: boolean
  isSuperAdmin: boolean
  canAccessOrders: boolean
  canAccessUnifiedOrders: boolean
  canClaimPaymentLinks: boolean
  canRecordManualRefund: boolean
  canAccessNativeOrders: boolean
  canAccessCustomOrders: boolean
  canAccessShortLinks: boolean
  canManageShortLinks: boolean
  canAccessShippingBills: boolean
  canRefundShippingBills: boolean
  canAccessPaymentBills: boolean
  canAccessManualInvoices: boolean
  canCreateManualInvoices: boolean
  canAccessPaymentWorkbench: boolean
  canAccessLegacyWp: boolean
  canAccessLegacyInvoices: boolean
  canAccessLegacyOrders: boolean
  canAccessProducts: boolean
  canAccessCustomers: boolean
  canAccessReviews: boolean
  canWriteNativeProducts: boolean
  canPublishProducts: boolean
  canWriteProductPricingSpec: boolean
  canWriteProductAttributesAndVideo: boolean
  canWriteCustomers: boolean
  canWriteStoreReviews: boolean
  canWriteProductReviews: boolean
  canAccessFinance: boolean
  canAdminCustomOrders: boolean
  canAccessAnalytics: boolean
  canAccessSettingsStaff: boolean
  canAccessSettingsStore: boolean
  canReadContactChannels: boolean
  canWriteContactChannels: boolean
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

function extractActiveGrant(input: StaffGrantOrSession): StaffGrant | null {
  if (!input) return null
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return null
    return input.grant?.enabled === true ? input.grant : null
  }
  return input.enabled === true ? input : null
}

export function canReadContactChannels(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('store-settings') || pages.includes('contact-channels-edit')
}

export function canWriteContactChannels(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('contact-channels-edit')
}

export function canPublishProducts(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('products-publish')
}

export function canAccessSettings(grant: StaffGrant | null | undefined): boolean {
  if (!grant?.enabled) return false
  if (grant.super_admin) return true
  return (
    grant.pages.includes('store-settings') ||
    grant.pages.includes('email-log') ||
    grant.pages.includes('contact-channels-edit')
  )
}

export function resolveNavPermissions(grant: StaffGrant | null | undefined): NavPermissions {
  if (!grant || grant.enabled !== true) {
    return {
      hasActiveGrant: false,
      isSuperAdmin: false,
      canAccessOrders: false,
      canAccessUnifiedOrders: false,
      canClaimPaymentLinks: false,
      canRecordManualRefund: false,
      canAccessNativeOrders: false,
      canAccessCustomOrders: false,
      canAccessShortLinks: false,
      canManageShortLinks: false,
      canAccessShippingBills: false,
      canRefundShippingBills: false,
      canAccessPaymentBills: false,
      canAccessManualInvoices: false,
      canCreateManualInvoices: false,
      canAccessPaymentWorkbench: false,
      canAccessLegacyWp: false,
      canAccessLegacyInvoices: false,
      canAccessLegacyOrders: false,
      canAccessProducts: false,
      canAccessCustomers: false,
      canAccessReviews: false,
      canWriteNativeProducts: false,
      canPublishProducts: false,
      canWriteProductPricingSpec: false,
      canWriteProductAttributesAndVideo: false,
      canWriteCustomers: false,
      canWriteStoreReviews: false,
      canWriteProductReviews: false,
      canAccessFinance: false,
      canAdminCustomOrders: false,
      canAccessAnalytics: false,
      canAccessSettingsStaff: false,
      canAccessSettingsStore: false,
      canReadContactChannels: false,
      canWriteContactChannels: false,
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
  const adminRole = superAdmin || role === 'admin'
  const analytics = superAdmin || pages.has('tracking')
  const nativeOrders = superAdmin || pages.has('orders')
  const customOrders = superAdmin || pages.has('custom-orders')
  const manageShortLinks = superAdmin || pages.has('short-links')
  const accessShortLinks = manageShortLinks || customOrders
  const unifiedOrders = superAdmin || pages.has('orders') || pages.has('custom-orders')
  const claimPaymentLinks =
    superAdmin || (finance && pages.has('invoices') && (pages.has('orders') || pages.has('custom-orders')))
  const recordManualRefund =
    superAdmin || (finance && (pages.has('orders') || pages.has('custom-orders')))
  const shippingBills = superAdmin || pages.has('orders') || pages.has('custom-orders')
  const legacyWp = superAdmin || pages.has('orders')
  const legacyInvoices = superAdmin || pages.has('invoices')
  const paymentBills = superAdmin || pages.has('invoices') || pages.has('orders') || pages.has('custom-orders')
  const createManualInvoices = superAdmin || (pages.has('invoices') && grant.create_invoices === true)
  const paymentWorkbench = customOrders || shippingBills || legacyInvoices
  const orders = superAdmin || pages.has('orders') || pages.has('custom-orders') || pages.has('invoices')
  const products = superAdmin || pages.has('products')
  const publishProducts = superAdmin || pages.has('products-publish')
  const customers = superAdmin || pages.has('customers')
  const reviews = superAdmin || pages.has('reviews') || pages.has('product-reviews')
  const settingsStore = superAdmin || pages.has('store-settings') || pages.has('email-log')
  const readContactChannels = superAdmin || pages.has('store-settings') || pages.has('contact-channels-edit')
  const writeContactChannels = superAdmin || pages.has('contact-channels-edit')

  return {
    hasActiveGrant: true,
    isSuperAdmin: superAdmin,
    canAccessOrders: orders,
    canAccessUnifiedOrders: unifiedOrders,
    canClaimPaymentLinks: claimPaymentLinks,
    canRecordManualRefund: recordManualRefund,
    canAccessNativeOrders: nativeOrders,
    canAccessCustomOrders: customOrders,
    canAccessShortLinks: accessShortLinks,
    canManageShortLinks: manageShortLinks,
    canAccessShippingBills: shippingBills,
    canRefundShippingBills: finance,
    canAccessPaymentBills: paymentBills,
    canAccessManualInvoices: legacyInvoices,
    canCreateManualInvoices: createManualInvoices,
    canAccessPaymentWorkbench: paymentWorkbench,
    canAccessLegacyWp: legacyWp,
    canAccessLegacyInvoices: legacyInvoices,
    canAccessLegacyOrders: legacyWp || legacyInvoices,
    canAccessProducts: products,
    canAccessCustomers: customers,
    canAccessReviews: reviews,
    // Strictly aligned with apps/backend/src/lib/staff-access.ts allowsStaffRequest:
    // Non-superadmin page holders can PUT product-specs and POST product-attributes/r2-video-upload,
    // `products-publish` unlocks ONLY status-only POST /admin/products/:id/status,
    // while native product/variant/category/upload/customer/review writes require super_admin.
    canWriteNativeProducts: superAdmin,
    canPublishProducts: publishProducts,
    canWriteProductPricingSpec: superAdmin || pages.has('products') || (pages.has('custom-orders') && role === 'admin'),
    canWriteProductAttributesAndVideo: superAdmin || pages.has('products'),
    canWriteCustomers: superAdmin,
    canWriteStoreReviews: superAdmin,
    canWriteProductReviews: superAdmin,
    canAccessFinance: finance,
    canAdminCustomOrders: adminRole,
    canAccessAnalytics: analytics,
    canAccessSettingsStaff: superAdmin,
    canAccessSettingsStore: settingsStore,
    canReadContactChannels: readContactChannels,
    canWriteContactChannels: writeContactChannels,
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
  if (
    perms.canAccessSettingsStaff ||
    perms.canAccessSettingsStore ||
    perms.canReadContactChannels
  ) {
    sections.push('settings')
  }
  return sections
}
