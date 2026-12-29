// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export interface FlowTransitionCapabilities {
  order_progress_payment_enabled: boolean
  custom_order_admin_mutations_enabled: boolean
}

export const STAFF_PERMISSION_CODES = [
  'tracking', 'email-log', 'reviews', 'product-reviews', 'store-settings', 'invoices',
  'custom-orders', 'short-links', 'orders', 'products', 'products-publish', 'customers', 'inventory',
  'create_invoices', 'manage_payment_limit', 'custom_order.supervisor',
  'custom_order.finance', 'custom_order.admin', 'contact-channels-edit',
  'content-read',
  'category-preview', 'category-edit', 'category-publish',
  'for-you-select', 'for-you-manage',
  'stories-read', 'stories-edit', 'stories-publish',
  'catalog-read', 'landing-edit', 'landing-preview', 'promotions',
  'store-settings-edit', 'email-manage', 'tracking-manage',
  'pay-cli-read', 'pay-cli-create', 'pay-cli-manage',
] as const
export type StaffPermission = typeof STAFF_PERMISSION_CODES[number]
// Duties are independent of page entry and of one another, even when IAM projects a single role.
export function customOrderCapabilities(
  superAdmin: boolean,
  role: 'staff' | 'supervisor' | 'finance' | 'admin',
  canSupervise?: boolean,
  managePaymentLimit?: boolean,
) {
  const admin = superAdmin || role === 'admin'
  return {
    can_override_stage_1_to_3: admin || role === 'supervisor' || canSupervise === true,
    can_override_stage_4: admin,
    can_exempt_ocean: superAdmin || managePaymentLimit === true,
    can_finance: admin || role === 'finance',
    can_admin: admin,
  }
}

export type StaffProductStatus = 'published' | 'draft'
export interface StaffProductStatusResult {
  product: { id: string, status: StaffProductStatus }
}
export type StaffRevision = string
export interface StaffVersioned { revision: StaffRevision }
export interface StaffConflict extends StaffVersioned {
  code: 'STAFF_ACCESS_CONFLICT'
  message: string
}
export interface StaffDirectorySync {
  upstreamProvider: 'feishu'
  upstreamAppId: string
  directoryFresh: boolean
  departmentAccessEnabled: boolean
  snapshotAt: string | null
  lastSyncedAt: string | null
  lastTrustedAt: string | null
  nextSyncAt: string | null
  manualSyncAfter: string | null
  consecutiveFailures: number
  lastError: string | null
  maxAgeSeconds: number
}
export interface StaffDepartment {
  id: string
  name: string
  parentId: string | null
  directMemberCount: number
  totalMemberCount: number
}
export interface StaffDepartmentNode extends StaffDepartment { children: StaffDepartmentNode[] }
export interface StaffDirectoryPerson {
  openId: string
  name: string
  avatarUrl: string | null
  membershipsKnown: boolean
  departmentIds: string[]
  ancestorDepartmentIds: string[]
}
export interface StaffDirectory extends StaffVersioned {
  sync: StaffDirectorySync
  departments: StaffDepartmentNode[]
  people: StaffDirectoryPerson[]
}
export type StaffRoleSubject = { type: 'person' | 'department', id: string }
export interface StaffRoleInput {
  name: string
  description: string
  permissions: StaffPermission[]
  subjects: StaffRoleSubject[]
}
export interface StaffRole extends StaffRoleInput { id: string }
export interface StaffRoles extends StaffVersioned {
  roles: StaffRole[]
  permissionCodes: readonly StaffPermission[]
}
export interface StaffRoleDetail extends StaffVersioned { role: StaffRole }
export interface StaffDirectGrant {
  isSuperAdmin: boolean
  permissions: StaffPermission[]
}
export interface StaffEmployeeInput {
  roleIds: string[]
  directGrant: StaffDirectGrant
}
export type StaffPermissionSource =
  | { type: 'super_admin' | 'direct' }
  | { type: 'person', roleId: string }
  | { type: 'department', roleId: string, departmentId: string, viaDepartmentId: string }
export interface StaffEffectiveAccess {
  enabled: boolean
  isSuperAdmin: boolean
  permissions: StaffPermission[]
  sources: Partial<Record<StaffPermission, StaffPermissionSource[]>>
}
export interface StaffEmployee extends StaffDirectoryPerson, StaffEmployeeInput {
  userId: string | null
  lastLoginAt: string | null
  permissionVersion: number | null
  status: 'active' | 'departed' | 'unlisted'
  effective: StaffEffectiveAccess
}
export interface StaffEmployees extends StaffVersioned { employees: StaffEmployee[], self: string }
export interface StaffEmployeeDetail extends StaffVersioned { employee: StaffEmployee }
export type StaffChange = StaffVersioned & (
  | { action: 'createRole', role: StaffRoleInput }
  | { action: 'updateRole', roleId: string, role: StaffRoleInput }
  | { action: 'deleteRole', roleId: string }
  | { action: 'updateEmployee', openId: string, employee: StaffEmployeeInput }
)
export type StaffSaveRole = StaffVersioned & { role: StaffRoleInput }
export type StaffEmployeeLookup = { openId: string }
export type StaffSaveEmployee = StaffVersioned & StaffEmployeeLookup & { employee: StaffEmployeeInput }
export type StaffRevokeEmployee = StaffVersioned & StaffEmployeeLookup
export interface StaffImpact {
  openId: string
  name: string
  added: StaffPermission[]
  removed: StaffPermission[]
  superAdminBefore: boolean
  superAdminAfter: boolean
}
export interface StaffPreview extends StaffVersioned {
  totalAffected: number
  totalGained: number
  totalLost: number
  affected: StaffImpact[]
}
export interface StaffRevocation extends StaffVersioned { revoked: number }
export interface StaffSyncResult extends StaffVersioned { sync: StaffDirectorySync, changed: boolean }
