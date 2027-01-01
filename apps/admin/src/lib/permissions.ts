import { customOrderCapabilities } from '@d4u/contracts/staff-access'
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
  canAccessPromotions: boolean
  canAdjustInventory: boolean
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
  canWriteWebsite: boolean
  canAccessComms: boolean
  canManageEmail: boolean
  canManageTracking: boolean
  canAccessAnalytics: boolean
  canAccessSettings: boolean
  canAccessSettingsStaff: boolean
  canAccessSettingsStore: boolean
  canAccessSettingsStorefront: boolean
  canAccessSettingsPayments: boolean
  canAccessSettingsSync: boolean
  canReadMediaSyncLogs: boolean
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
  return grant.pages.includes('tracking') || grant.pages.includes('tracking-manage')
}

function extractActiveGrant(input: StaffGrantOrSession): StaffGrant | null {
  if (!input) return null
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return null
    return input.grant?.enabled === true ? input.grant : null
  }
  return input.enabled === true ? input : null
}

export function canReadComms(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('email-log') || pages.includes('email-manage')
}

export function canManageComms(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('email-manage')
}

export function canReadContactChannels(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('store-settings-edit') || pages.includes('store-settings') || pages.includes('contact-channels-edit')
}

export function canReadStorefront(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('store-settings') || pages.includes('store-settings-edit')
}

export function canReadPaymentSettings(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  if (canAccessFinance(grant)) return true
  const pages = grant.pages || []
  return pages.includes('store-settings') || pages.includes('store-settings-edit')
}

export function canReadMediaSyncLogs(input: StaffGrantOrSession): boolean {
  const grant = extractActiveGrant(input)
  if (!grant) return false
  if (grant.super_admin === true) return true
  const pages = grant.pages || []
  return pages.includes('store-settings') || pages.includes('store-settings-edit')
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
    canAccessFinance(grant) || grant.pages.includes('email-manage') || grant.pages.includes('store-settings-edit') ||
    grant.pages.includes('store-settings') ||
    grant.pages.includes('email-log') ||
    grant.pages.includes('contact-channels-edit')
  )
}

const nonConsolePages = new Set([
  'catalog-read', 'content-read', 'stories-read', 'stories-edit', 'stories-publish',
  'for-you-select', 'for-you-manage', 'pay-cli-read', 'pay-cli-create', 'pay-cli-manage',
])

export function hasConsoleAccess(grant: StaffGrant | null | undefined): grant is StaffGrant {
  if (grant?.enabled !== true) return false
  if (grant.super_admin === true || grant.create_invoices === true || grant.manage_payment_limit === true ||
      grant.can_supervise === true || grant.custom_order_role === 'supervisor' ||
      grant.custom_order_role === 'finance' || grant.custom_order_role === 'admin') return true
  return Array.isArray(grant.pages) && grant.pages.some(page => !nonConsolePages.has(page))
}

export function resolveNavPermissions(grant: StaffGrant | null | undefined): NavPermissions {
  if (!hasConsoleAccess(grant)) {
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
      canAccessPromotions: false,
      canAdjustInventory: false,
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
      canWriteWebsite: false,
      canAccessComms: false,
      canManageEmail: false,
      canManageTracking: false,
      canAccessAnalytics: false,
      canAccessSettings: false,
      canAccessSettingsStaff: false,
      canAccessSettingsStore: false,
      canAccessSettingsStorefront: false,
      canAccessSettingsPayments: false,
      canAccessSettingsSync: false,
      canReadMediaSyncLogs: false,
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

  const duties = customOrderCapabilities(superAdmin, role, grant.can_supervise, grant.manage_payment_limit)
  const finance = duties.can_finance
  const adminRole = duties.can_admin
  const analytics = canAccessAnalytics(grant)
  const nativeOrders = superAdmin || pages.has('orders')
  const customOrders = superAdmin || pages.has('custom-orders')
  const manageShortLinks = superAdmin || pages.has('short-links')
  const accessShortLinks = manageShortLinks || nativeOrders || customOrders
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
  const writeWebsite = superAdmin || pages.has('store-settings-edit')
  const accessComms = superAdmin || pages.has('email-log') || pages.has('email-manage')
  const settingsStorefront = superAdmin || pages.has('store-settings') || pages.has('store-settings-edit')
  const settingsPayments = superAdmin || finance || settingsStorefront
  const settingsStore = settingsStorefront || settingsPayments
  const readMediaSyncLogs = canReadMediaSyncLogs(grant)
  const settingsSync = readMediaSyncLogs || writeWebsite
  const readContactChannels = canReadContactChannels(grant)
  const writeContactChannels = superAdmin || pages.has('contact-channels-edit')
  const accessSettings =
    superAdmin ||
    settingsStorefront ||
    settingsPayments ||
    readContactChannels ||
    accessComms ||
    settingsSync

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
    canAccessPromotions: superAdmin || pages.has('promotions'),
    canAdjustInventory: superAdmin || pages.has('inventory'),
    canAccessProducts: products,
    canAccessCustomers: customers,
    canAccessReviews: reviews,
    canWriteNativeProducts: products,
    canWriteWebsite: writeWebsite,
    canAccessComms: accessComms,
    canManageEmail: superAdmin || pages.has('email-manage'),
    canManageTracking: superAdmin || pages.has('tracking-manage'),
    canPublishProducts: publishProducts,
    canWriteProductPricingSpec: superAdmin || pages.has('products') || (pages.has('custom-orders') && role === 'admin'),
    canWriteProductAttributesAndVideo: superAdmin || pages.has('products'),
    canWriteCustomers: customers,
    canWriteStoreReviews: superAdmin || pages.has('reviews'),
    canWriteProductReviews: superAdmin || pages.has('product-reviews'),
    canAccessFinance: finance,
    canAdminCustomOrders: adminRole,
    canAccessAnalytics: analytics,
    canAccessSettings: accessSettings,
    canAccessSettingsStaff: superAdmin,
    canAccessSettingsStore: settingsStore,
    canAccessSettingsStorefront: settingsStorefront,
    canAccessSettingsPayments: settingsPayments,
    canAccessSettingsSync: settingsSync,
    canReadMediaSyncLogs: readMediaSyncLogs,
    canReadContactChannels: readContactChannels,
    canWriteContactChannels: writeContactChannels,
    canOverrideStage1To3: duties.can_override_stage_1_to_3,
    canOverrideStage4: duties.can_override_stage_4,
    canExemptOcean: duties.can_exempt_ocean,
    roleLabelKey: superAdmin ? 'superadmin' : role,
  }
}

export function getVisibleNavSections(grant: StaffGrant | null | undefined): NavSectionId[] {
  const perms = resolveNavPermissions(grant)
  const sections: NavSectionId[] = ['operations']
  if (perms.canAccessFinance || perms.canAccessAnalytics) {
    sections.push('finance_data')
  }
  if (perms.canAccessSettings) {
    sections.push('settings')
  }
  return sections
}
