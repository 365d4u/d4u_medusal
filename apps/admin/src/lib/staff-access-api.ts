import { AdminApiError } from './api-client'
import { stripBasePath, withBasePath } from './base-path'
import type { AdminLocale } from './i18n'

// ============================================================================
// Wave 1 Staff Directory & RBAC Contracts (1:1 parity with packages/contracts/src/staff-access.ts)
// ============================================================================

export const STAFF_PERMISSION_CODES = [
  'tracking',
  'email-log',
  'reviews',
  'product-reviews',
  'store-settings',
  'invoices',
  'custom-orders',
  'short-links',
  'orders',
  'products',
  'products-publish',
  'customers',
  'inventory',
  'create_invoices',
  'manage_payment_limit',
  'custom_order.supervisor',
  'custom_order.finance',
  'custom_order.admin',
  'contact-channels-edit',
  'content-read',
  'category-preview',
  'category-edit',
  'category-publish',
  'catalog-read',
  'landing-edit',
  'landing-preview',
] as const

export type StaffPermission = (typeof STAFF_PERMISSION_CODES)[number]
export type StaffRevision = string

export interface StaffVersioned {
  revision: StaffRevision
}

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

export interface StaffDepartmentNode extends StaffDepartment {
  children: StaffDepartmentNode[]
}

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

export type StaffRoleSubject = {
  type: 'person' | 'department'
  id: string
}

export interface StaffRoleInput {
  name: string
  description: string
  permissions: StaffPermission[]
  subjects: StaffRoleSubject[]
}

export interface StaffRole extends StaffRoleInput {
  id: string
}

export interface StaffRoles extends StaffVersioned {
  roles: StaffRole[]
  permissionCodes: readonly StaffPermission[]
}

export interface StaffRoleDetail extends StaffVersioned {
  role: StaffRole
}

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
  | { type: 'person'; roleId: string }
  | { type: 'department'; roleId: string; departmentId: string; viaDepartmentId: string }

export interface StaffEffectiveAccess {
  enabled: boolean
  isSuperAdmin: boolean
  permissions: StaffPermission[]
  sources: Partial<Record<StaffPermission, StaffPermissionSource[]>>
}

export type StaffEmployeeStatus = 'active' | 'departed' | 'unlisted'

export interface StaffEmployee extends StaffDirectoryPerson, StaffEmployeeInput {
  userId: string | null
  lastLoginAt: string | null
  permissionVersion: number | null
  status: StaffEmployeeStatus
  effective: StaffEffectiveAccess
}

export interface StaffEmployees extends StaffVersioned {
  employees: StaffEmployee[]
  self: string
}

export interface StaffEmployeeDetail extends StaffVersioned {
  employee: StaffEmployee
}

export type StaffChange = StaffVersioned &
  (
    | { action: 'createRole'; role: StaffRoleInput }
    | { action: 'updateRole'; roleId: string; role: StaffRoleInput }
    | { action: 'deleteRole'; roleId: string }
    | { action: 'updateEmployee'; openId: string; employee: StaffEmployeeInput }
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

export interface StaffRevocation extends StaffVersioned {
  revoked: number
}

export interface StaffSyncResult extends StaffVersioned {
  sync: StaffDirectorySync
  changed: boolean
}

export interface StaffWorkspaceSnapshot {
  revision: StaffRevision
  directory: StaffDirectory
  roles: StaffRole[]
  permissionCodes: readonly StaffPermission[]
  employees: StaffEmployee[]
  selfUserId: string
}

// ============================================================================
// Specialized Error Handling (409 Conflict, 429 Cooldown, 503 Unavailable)
// ============================================================================

export type StaffValidationReason =
  | 'DUPLICATE_ROLE_NAME'
  | 'SELF_DEMOTION'
  | 'INACTIVE_EMPLOYEE'
  | 'INVALID_SUBJECT'
  | 'UNKNOWN_ROLE'

export class StaffAccessApiError extends AdminApiError {
  readonly retryAfterSeconds: number | null
  readonly serverRevision: string | null
  readonly validationReason: StaffValidationReason | null

  constructor(
    status: number,
    message: string,
    options: {
      code?: string
      retryAfterSeconds?: number | null
      serverRevision?: string | null
      validationReason?: StaffValidationReason | null
    } = {}
  ) {
    super(status, message, options.code)
    this.name = 'StaffAccessApiError'
    this.retryAfterSeconds = options.retryAfterSeconds ?? null
    this.serverRevision = options.serverRevision ?? null
    this.validationReason = options.validationReason ?? null
  }
}

function classifyValidationReason(status: number, rawMessage: string): StaffValidationReason | null {
  if (status !== 400) return null
  if (/Role name already in use/i.test(rawMessage)) return 'DUPLICATE_ROLE_NAME'
  if (/Another administrator must remove/i.test(rawMessage)) return 'SELF_DEMOTION'
  if (/Only active employees can receive access/i.test(rawMessage)) return 'INACTIVE_EMPLOYEE'
  if (/Unknown or inactive assignment/i.test(rawMessage)) return 'INVALID_SUBJECT'
  if (/Unknown role/i.test(rawMessage)) return 'UNKNOWN_ROLE'
  return null
}

export function isStaffConflictError(err: unknown): err is StaffAccessApiError {
  return (
    err instanceof StaffAccessApiError &&
    (err.status === 409 || err.code === 'STAFF_ACCESS_CONFLICT')
  )
}

export function isDirectorySyncRateLimitError(err: unknown): err is StaffAccessApiError {
  return (
    err instanceof StaffAccessApiError &&
    (err.status === 429 ||
      err.code === 'DIRECTORY_COOLDOWN' ||
      err.code === 'DIRECTORY_UNAVAILABLE')
  )
}

type UnauthorizedHandler = () => void
let staffAccessUnauthorizedHandler: UnauthorizedHandler | null = null

export function registerStaffAccessUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  staffAccessUnauthorizedHandler = handler
}

export function notifyStaffAccessUnauthorized() {
  staffAccessUnauthorizedHandler?.()
}

function parseRetryAfterSeconds(
  bodyValue: unknown,
  headerValue: string | null
): number | null {
  if (typeof bodyValue === 'number' && Number.isFinite(bodyValue) && bodyValue >= 0) {
    return Math.ceil(bodyValue)
  }
  if (headerValue) {
    const trimmed = headerValue.trim()
    const asNumber = Number(trimmed)
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.ceil(asNumber)
    }
    const asDate = Date.parse(trimmed)
    if (Number.isFinite(asDate)) {
      const diff = Math.ceil((asDate - Date.now()) / 1000)
      return diff > 0 ? diff : 0
    }
  }
  return null
}

async function staffRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    body?: unknown
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const url = withBasePath(`/api/admin/staff-access${path}`)
  const hasBody = body !== undefined
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    body: hasBody ? JSON.stringify(body) : undefined,
  })

  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      const raw = JSON.parse(text)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>
      } else {
        parsed = { message: text }
      }
    } catch {
      parsed = { message: text }
    }
  }

  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const rawMessage = typeof parsed.message === 'string' ? parsed.message.trim() : ''
    const validationReason = classifyValidationReason(res.status, rawMessage)
    const retryAfterSeconds = parseRetryAfterSeconds(
      parsed.retryAfter,
      res.headers.get('retry-after')
    )
    const serverRevision = typeof parsed.revision === 'string' ? parsed.revision : null

    if (res.status === 401 && stripBasePath(url).startsWith('/api/admin/')) {
      staffAccessUnauthorizedHandler?.()
    }

    // Never leak raw upstream error messages (e.g. stack traces, table names, openId) into UI or error text.
    throw new StaffAccessApiError(res.status, `HTTP ${res.status}`, {
      code,
      retryAfterSeconds,
      serverRevision,
      validationReason,
    })
  }

  return parsed as T
}

// ============================================================================
// Payload Builders (strictly matching Wave 1 contract: strip action / path roleId)
// ============================================================================

export function buildSaveRoleBody(revision: StaffRevision, role: StaffRoleInput): StaffSaveRole {
  return {
    revision,
    role: {
      name: role.name.trim(),
      description: role.description.trim(),
      permissions: [...new Set(role.permissions)],
      subjects: dedupeRoleSubjects(role.subjects),
    },
  }
}

export function buildDeleteRoleBody(revision: StaffRevision): StaffVersioned {
  return { revision }
}

export function buildSaveEmployeeBody(
  revision: StaffRevision,
  openId: string,
  employee: StaffEmployeeInput
): StaffSaveEmployee {
  return {
    revision,
    openId,
    employee: {
      roleIds: [...new Set(employee.roleIds)],
      directGrant: {
        isSuperAdmin: employee.directGrant.isSuperAdmin === true,
        permissions: [...new Set(employee.directGrant.permissions)],
      },
    },
  }
}

export function buildPreviewPayload(change: StaffChange): StaffChange {
  if (change.action === 'createRole') {
    const clean = buildSaveRoleBody(change.revision, change.role)
    return { action: 'createRole', revision: clean.revision, role: clean.role }
  }
  if (change.action === 'updateRole') {
    const clean = buildSaveRoleBody(change.revision, change.role)
    return {
      action: 'updateRole',
      roleId: change.roleId,
      revision: clean.revision,
      role: clean.role,
    }
  }
  if (change.action === 'deleteRole') {
    return { action: 'deleteRole', roleId: change.roleId, revision: change.revision }
  }
  const clean = buildSaveEmployeeBody(change.revision, change.openId, change.employee)
  return {
    action: 'updateEmployee',
    revision: clean.revision,
    openId: clean.openId,
    employee: clean.employee,
  }
}

// ============================================================================
// API Client
// ============================================================================

export const staffAccessApi = {
  getDirectory(signal?: AbortSignal): Promise<StaffDirectory> {
    return staffRequest<StaffDirectory>('/directory', { signal })
  },
  syncDirectory(): Promise<StaffSyncResult> {
    return staffRequest<StaffSyncResult>('/directory/sync', {
      method: 'POST',
      body: {},
    })
  },
  getRoles(signal?: AbortSignal): Promise<StaffRoles> {
    return staffRequest<StaffRoles>('/roles', { signal })
  },
  getRole(roleId: string, signal?: AbortSignal): Promise<StaffRoleDetail> {
    return staffRequest<StaffRoleDetail>(`/roles/${encodeURIComponent(roleId)}`, { signal })
  },
  createRole(revision: StaffRevision, role: StaffRoleInput): Promise<StaffRoleDetail> {
    return staffRequest<StaffRoleDetail>('/roles', {
      method: 'POST',
      body: buildSaveRoleBody(revision, role),
    })
  },
  updateRole(
    roleId: string,
    revision: StaffRevision,
    role: StaffRoleInput
  ): Promise<StaffRoleDetail> {
    return staffRequest<StaffRoleDetail>(`/roles/${encodeURIComponent(roleId)}`, {
      method: 'PUT',
      body: buildSaveRoleBody(revision, role),
    })
  },
  deleteRole(roleId: string, revision: StaffRevision): Promise<StaffVersioned> {
    return staffRequest<StaffVersioned>(`/roles/${encodeURIComponent(roleId)}`, {
      method: 'DELETE',
      body: buildDeleteRoleBody(revision),
    })
  },
  getEmployees(signal?: AbortSignal): Promise<StaffEmployees> {
    return staffRequest<StaffEmployees>('/employees', { signal })
  },
  getEmployeeDetail(openId: string, signal?: AbortSignal): Promise<StaffEmployeeDetail> {
    return staffRequest<StaffEmployeeDetail>('/employees/detail', {
      method: 'POST',
      body: { openId } satisfies StaffEmployeeLookup,
      signal,
    })
  },
  updateEmployee(
    revision: StaffRevision,
    openId: string,
    employee: StaffEmployeeInput
  ): Promise<StaffEmployeeDetail> {
    return staffRequest<StaffEmployeeDetail>('/employees', {
      method: 'PUT',
      body: buildSaveEmployeeBody(revision, openId, employee),
    })
  },
  revokeEmployeeSessions(revision: StaffRevision, openId: string): Promise<StaffRevocation> {
    return staffRequest<StaffRevocation>('/employees/revoke', {
      method: 'POST',
      body: { revision, openId } satisfies StaffRevokeEmployee,
    })
  },
  previewChange(change: StaffChange): Promise<StaffPreview> {
    return staffRequest<StaffPreview>('/preview', {
      method: 'POST',
      body: buildPreviewPayload(change),
    })
  },
}

/**
 * Loads directory, roles, and employees in parallel and enforces contract rule 1:
 * if parallel responses have mismatched revisions, automatically re-read up to `maxAttempts`
 * until a consistent snapshot is obtained.
 */
export async function loadStaffWorkspaceSnapshot(
  options: { signal?: AbortSignal; maxAttempts?: number } = {}
): Promise<StaffWorkspaceSnapshot> {
  const { signal, maxAttempts = 3 } = options
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const [directory, rolesRes, employeesRes] = await Promise.all([
      staffAccessApi.getDirectory(signal),
      staffAccessApi.getRoles(signal),
      staffAccessApi.getEmployees(signal),
    ])
    if (
      directory.revision === rolesRes.revision &&
      directory.revision === employeesRes.revision
    ) {
      return {
        revision: directory.revision,
        directory,
        roles: rolesRes.roles,
        permissionCodes: rolesRes.permissionCodes,
        employees: employeesRes.employees,
        selfUserId: employeesRes.self,
      }
    }
    if (attempt === maxAttempts) {
      throw new StaffAccessApiError(
        409,
        '数据正在更新，请点击刷新获取一致的最新目录与权限快照。',
        { code: 'STAFF_ACCESS_CONFLICT', serverRevision: employeesRes.revision }
      )
    }
  }
  throw new StaffAccessApiError(500, 'Failed to load staff workspace snapshot.')
}

// ============================================================================
// Permission Metadata, Grouping & Localization
// ============================================================================

export type PermissionGroupKey =
  | 'orders_fulfillment'
  | 'catalog_customers'
  | 'analytics_settings'
  | 'actions_custom_roles'

export interface PermissionMeta {
  code: StaffPermission
  group: PermissionGroupKey
  zh: string
  en: string
  zhDesc: string
  enDesc: string
}

export const PERMISSION_GROUP_META: Array<{
  key: PermissionGroupKey
  zh: string
  en: string
  zhHint?: string
  enHint?: string
}> = [
  {
    key: 'orders_fulfillment',
    zh: '订单与履约页面',
    en: 'Orders & Fulfillment',
  },
  {
    key: 'catalog_customers',
    zh: '商品与客户运营页面',
    en: 'Catalog & Customer Ops',
  },
  {
    key: 'analytics_settings',
    zh: '数据与店铺设置页面',
    en: 'Analytics & Store Settings',
  },
  {
    key: 'actions_custom_roles',
    zh: '关键业务操作与定制单职责',
    en: 'Key Actions & Custom Order Roles',
    zhHint: '注：定制单主管与定制单财务同时勾选不会自动获得定制单管理员权限。',
    enHint: 'Note: Combining Supervisor and Finance does not grant Custom Order Admin.',
  },
]

export const STAFF_PERMISSION_META: Record<StaffPermission, PermissionMeta> = {
  orders: {
    code: 'orders',
    group: 'orders_fulfillment',
    zh: '全部订单',
    en: 'All Orders',
    zhDesc: '查看与处理标准订单及综合订单中心',
    enDesc: 'View and process standard orders in order center',
  },
  'custom-orders': {
    code: 'custom-orders',
    group: 'orders_fulfillment',
    zh: '定制履约',
    en: 'Custom Orders',
    zhDesc: '查看与推进定制订单履约阶段与收款卡',
    enDesc: 'Manage custom order stages and payment cards',
  },
  'short-links': {
    code: 'short-links',
    group: 'orders_fulfillment',
    zh: '短链管理',
    en: 'Short Links',
    zhDesc: '查看、创建与停用收款链接、订单推进及通用推广短链',
    enDesc: 'View, create, and revoke payment, order progress, and general short links',
  },
  invoices: {
    code: 'invoices',
    group: 'orders_fulfillment',
    zh: '账单与发票',
    en: 'Invoices & Billing',
    zhDesc: '查看收款账单、手工发票及支付记录',
    enDesc: 'View billing records, manual invoices and payment links',
  },
  'catalog-read': {
    code: 'catalog-read',
    group: 'catalog_customers',
    zh: '商品目录只读',
    en: 'Catalog Read-Only',
    zhDesc: '只读查询当前渠道的公开商品与目录信息',
    enDesc: 'Read-only access to public catalog products in the current sales channel',
  },
  'category-preview': {
    code: 'category-preview',
    group: 'catalog_customers',
    zh: '分类页预览',
    en: 'Category Page Preview',
    zhDesc: '只读查看分类页草稿内容、变更对比及受保护预览页面',
    enDesc: 'View category page drafts, diffs, and protected preview pages (read-only)',
  },
  'category-edit': {
    code: 'category-edit',
    group: 'catalog_customers',
    zh: '分类页编辑',
    en: 'Category Page Edit',
    zhDesc: '上传分类素材、创建、编辑及撤销分类页草稿与受保护预览链接（不可直接发布上线）',
    enDesc: 'Upload category assets and create, edit, or revoke category page drafts and preview links (cannot publish live)',
  },
  'category-publish': {
    code: 'category-publish',
    group: 'catalog_customers',
    zh: '分类页发布',
    en: 'Category Page Publish',
    zhDesc: '正式发布新版分类页、回滚历史版本、恢复默认模板及刷新前台缓存',
    enDesc: 'Publish live category pages, roll back releases, reset to default template, and revalidate storefront cache',
  },
  'landing-edit': {
    code: 'landing-edit',
    group: 'catalog_customers',
    zh: '落地页草稿编辑',
    en: 'Landing Draft Edit',
    zhDesc: '读取站点配置，创建、编辑、刷新及撤销落地页草稿与预览链接',
    enDesc: 'Read storefront settings and create, edit, refresh, or revoke landing drafts and preview links',
  },
  'landing-preview': {
    code: 'landing-preview',
    group: 'catalog_customers',
    zh: '落地页草稿预览',
    en: 'Landing Draft Preview',
    zhDesc: '只读查看落地页草稿内容及受保护预览页面',
    enDesc: 'View landing drafts and protected landing preview pages (read-only)',
  },
  products: {
    code: 'products',
    group: 'catalog_customers',
    zh: '商品与分类',
    en: 'Products & Categories',
    zhDesc: '查看与维护商品目录、分类与标签',
    enDesc: 'Manage catalog products, categories and tags',
  },
  'products-publish': {
    code: 'products-publish',
    group: 'catalog_customers',
    zh: '商品上架/下架',
    en: 'Product Publish / Unpublish',
    zhDesc: '仅允许切换非内部商品的上架与草稿状态（不可修改标题、价格、规格或删除商品）',
    enDesc: 'Toggle non-internal products between published and draft only (no title, price, variant, or delete edits)',
  },
  inventory: {
    code: 'inventory',
    group: 'catalog_customers',
    zh: '库存管理',
    en: 'Inventory',
    zhDesc: '查看与调整商品库存数量与库位',
    enDesc: 'View and update stock quantities and locations',
  },
  customers: {
    code: 'customers',
    group: 'catalog_customers',
    zh: '客户管理',
    en: 'Customers',
    zhDesc: '查看与维护客户档案及历史订单',
    enDesc: 'View and maintain customer profiles and order history',
  },
  'content-read': {
    code: 'content-read',
    group: 'catalog_customers',
    zh: '内容只读查阅（CLI）',
    en: 'Read-only content access (CLI)',
    zhDesc: '仅允许通过 d4u CLI 只读查阅商品、分类、Daily 与 Customer Say，不含写入与发布权限',
    enDesc: 'View products, categories, Daily and Customer Say through the d4u CLI only. No writing or publishing.',
  },
  reviews: {
    code: 'reviews',
    group: 'catalog_customers',
    zh: '店铺评价',
    en: 'Store Reviews',
    zhDesc: '审核与回复店铺评价内容',
    enDesc: 'Moderate and reply to store reviews',
  },
  'product-reviews': {
    code: 'product-reviews',
    group: 'catalog_customers',
    zh: '商品评价与问答',
    en: 'Product Reviews & Q&A',
    zhDesc: '审核与回复商品详情页评论及问答',
    enDesc: 'Moderate and answer product reviews and questions',
  },
  tracking: {
    code: 'tracking',
    group: 'analytics_settings',
    zh: '流量与归因',
    en: 'Traffic & Attribution',
    zhDesc: '查看广告归因事件与回传投递状态',
    enDesc: 'View attribution events and delivery status',
  },
  'store-settings': {
    code: 'store-settings',
    group: 'analytics_settings',
    zh: '店铺设置',
    en: 'Store Settings',
    zhDesc: '查看店铺支付方式、公告栏、站点配置及联系渠道（只读）',
    enDesc: 'View store payment methods, banners, site settings, and contact channels (read-only)',
  },
  'contact-channels-edit': {
    code: 'contact-channels-edit',
    group: 'analytics_settings',
    zh: '编辑联系渠道',
    en: 'Edit Contact Channels',
    zhDesc: '查看并发布前台联系渠道、在线聊天开关、SMS / WhatsApp 号码池与展示顺序（不含其他站点写权限）',
    enDesc: 'View and publish storefront contact channels, live chat toggle, SMS / WhatsApp pools, and surface ordering (no other site writes)',
  },
  'email-log': {
    code: 'email-log',
    group: 'analytics_settings',
    zh: '邮件日志',
    en: 'Email Log',
    zhDesc: '查看客户通知邮件发送记录与模板',
    enDesc: 'View customer notification email logs and templates',
  },
  create_invoices: {
    code: 'create_invoices',
    group: 'actions_custom_roles',
    zh: '开具发票',
    en: 'Create Invoices',
    zhDesc: '允许创建手工发票（需配合「账单与发票」页面权限）',
    enDesc: 'Allow creating manual invoices (requires Invoices page)',
  },
  manage_payment_limit: {
    code: 'manage_payment_limit',
    group: 'actions_custom_roles',
    zh: '支付限额豁免',
    en: 'Payment Limit Override',
    zhDesc: '允许为大额订单申请或批准支付通道限额豁免',
    enDesc: 'Allow overriding payment gateway amount limits',
  },
  'custom_order.supervisor': {
    code: 'custom_order.supervisor',
    group: 'actions_custom_roles',
    zh: '定制单主管',
    en: 'Custom Order Supervisor',
    zhDesc: '具备定制单阶段特批放行与生产监督权限',
    enDesc: 'Approve custom order stage overrides and production checks',
  },
  'custom_order.finance': {
    code: 'custom_order.finance',
    group: 'actions_custom_roles',
    zh: '定制单财务',
    en: 'Custom Order Finance',
    zhDesc: '具备收款对账、退款审批与异常账目处理权限',
    enDesc: 'Access reconciliation, refund approvals and payment anomalies',
  },
  'custom_order.admin': {
    code: 'custom_order.admin',
    group: 'actions_custom_roles',
    zh: '定制单管理员',
    en: 'Custom Order Admin',
    zhDesc: '具备定制履约全阶段管理、发货特批与退款结案权限',
    enDesc: 'Full custom fulfillment administration and closure authority',
  },
}

export function getPermissionLabel(
  code: string,
  locale: AdminLocale = 'zh-CN',
  fallbackLabel?: string
): string {
  const meta = STAFF_PERMISSION_META[code as StaffPermission]
  if (meta) return locale === 'en' ? meta.en : meta.zh
  return fallbackLabel || code
}

export function getPermissionDescription(
  code: string,
  locale: AdminLocale = 'zh-CN'
): string {
  const meta = STAFF_PERMISSION_META[code as StaffPermission]
  if (!meta) return ''
  return locale === 'en' ? meta.enDesc : meta.zhDesc
}

export function groupPermissionCodes(
  codes: readonly StaffPermission[] = STAFF_PERMISSION_CODES
): Array<{
  key: PermissionGroupKey
  zh: string
  en: string
  zhHint?: string
  enHint?: string
  items: PermissionMeta[]
}> {
  const allowed = new Set<StaffPermission>(codes)
  return PERMISSION_GROUP_META.map(group => ({
    ...group,
    items: (Object.values(STAFF_PERMISSION_META) as PermissionMeta[]).filter(
      item => item.group === group.key && allowed.has(item.code)
    ),
  })).filter(group => group.items.length > 0)
}

// ============================================================================
// Department Tree & Subject Helpers
// ============================================================================

export function dedupeRoleSubjects(subjects: readonly StaffRoleSubject[]): StaffRoleSubject[] {
  const seen = new Set<string>()
  const out: StaffRoleSubject[] = []
  for (const s of subjects) {
    if (!s || (s.type !== 'department' && s.type !== 'person') || typeof s.id !== 'string' || !s.id) {
      continue
    }
    const key = `${s.type}:${s.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ type: s.type, id: s.id })
  }
  return out
}

export function flattenDepartmentMap(
  roots: readonly StaffDepartmentNode[]
): Map<string, StaffDepartmentNode> {
  const map = new Map<string, StaffDepartmentNode>()
  const visit = (nodes: readonly StaffDepartmentNode[], visited: Set<string>) => {
    for (const node of nodes) {
      if (typeof node.id !== 'string' || node.id.length === 0 || visited.has(node.id)) {
        continue
      }
      visited.add(node.id)
      map.set(node.id, node)
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children, visited)
      }
    }
  }
  visit(roots, new Set<string>())
  return map
}

export function collectDepartmentIds(roots: readonly StaffDepartmentNode[]): string[] {
  return [...flattenDepartmentMap(roots).keys()]
}

export function filterDepartmentTree(
  roots: readonly StaffDepartmentNode[],
  rawQuery: string
): { nodes: StaffDepartmentNode[]; expandedIds: Set<string> } {
  const query = rawQuery.trim().toLowerCase()
  const expandedIds = new Set<string>()
  if (!query) {
    return { nodes: [...roots], expandedIds }
  }

  const walk = (
    nodes: readonly StaffDepartmentNode[],
    visited: Set<string>
  ): StaffDepartmentNode[] => {
    const matched: StaffDepartmentNode[] = []
    for (const node of nodes) {
      if (visited.has(node.id)) continue
      const nextVisited = new Set(visited)
      nextVisited.add(node.id)
      const selfMatches = node.name.toLowerCase().includes(query)
      const filteredChildren = walk(node.children || [], nextVisited)
      if (selfMatches || filteredChildren.length > 0) {
        if (filteredChildren.length > 0) {
          expandedIds.add(node.id)
        }
        matched.push({
          ...node,
          children: selfMatches ? node.children : filteredChildren,
        })
      }
    }
    return matched
  }

  return { nodes: walk(roots, new Set<string>()), expandedIds }
}

export function employeeMatchesDepartment(
  person: Pick<StaffDirectoryPerson, 'departmentIds' | 'ancestorDepartmentIds'>,
  departmentId: string | null
): boolean {
  if (departmentId === null) return true
  return (
    person.departmentIds.includes(departmentId) ||
    person.ancestorDepartmentIds.includes(departmentId)
  )
}

export function resolveDepartmentNames(
  departmentIds: readonly string[],
  departmentMap: ReadonlyMap<string, StaffDepartmentNode>
): string[] {
  const names: string[] = []
  for (const id of departmentIds) {
    const dept = departmentMap.get(id)
    if (dept?.name) names.push(dept.name)
  }
  return names
}

// ============================================================================
// Validation, Dirty Checking, Cooldown & Error Formatting
// ============================================================================

export function validateRoleDraft(params: {
  draft: StaffRoleInput
  existingRoles: readonly StaffRole[]
  editingRoleId: string | null
  locale?: AdminLocale
}): string | null {
  const isEn = params.locale === 'en'
  const trimmedName = params.draft.name.trim()
  if (!trimmedName) {
    return isEn ? 'Role name is required.' : '请输入角色名称。'
  }
  if (trimmedName.length > 100) {
    return isEn ? 'Role name must be 100 characters or fewer.' : '角色名称不能超过 100 个字符。'
  }
  if (params.draft.description.trim().length > 1000) {
    return isEn
      ? 'Role description must be 1000 characters or fewer.'
      : '角色描述不能超过 1000 个字符。'
  }
  const duplicate = params.existingRoles.some(
    role => role.id !== params.editingRoleId && role.name.trim() === trimmedName
  )
  if (duplicate) {
    return isEn
      ? `Role name "${trimmedName}" is already in use.`
      : `角色名称「${trimmedName}」已存在，请更换名称。`
  }
  return null
}

export function validateEmployeeDraft(params: {
  employee: StaffEmployee
  draft: StaffEmployeeInput
  selfUserId: string
  locale?: AdminLocale
}): string | null {
  const isEn = params.locale === 'en'
  const isSelf = Boolean(params.selfUserId && params.employee.userId === params.selfUserId)
  if (isSelf && !params.draft.directGrant.isSuperAdmin) {
    return isEn
      ? 'Another super administrator must remove your super administrator access.'
      : '为防止失去管理权限，不可撤销当前登录账号的超级管理员身份，请由其他超级管理员操作。'
  }
  if (
    params.employee.status !== 'active' &&
    (params.draft.roleIds.length > 0 ||
      params.draft.directGrant.isSuperAdmin ||
      params.draft.directGrant.permissions.length > 0)
  ) {
    return isEn
      ? 'Inactive or departed staff cannot receive new permissions; only clearing all access is allowed.'
      : '非在职员工不能保留或新增授权，仅支持清空全部权限。'
  }
  return null
}

export function isRoleDraftDirty(
  draft: StaffRoleInput,
  baseline: StaffRoleInput | null
): boolean {
  if (!baseline) {
    return (
      draft.name.trim().length > 0 ||
      draft.description.trim().length > 0 ||
      draft.permissions.length > 0 ||
      draft.subjects.length > 0
    )
  }
  if (draft.name.trim() !== baseline.name.trim()) return true
  if (draft.description.trim() !== baseline.description.trim()) return true
  const pA = [...new Set(draft.permissions)].sort()
  const pB = [...new Set(baseline.permissions)].sort()
  if (pA.length !== pB.length || pA.some((v, idx) => v !== pB[idx])) return true
  const sA = dedupeRoleSubjects(draft.subjects)
    .map(s => `${s.type}:${s.id}`)
    .sort()
  const sB = dedupeRoleSubjects(baseline.subjects)
    .map(s => `${s.type}:${s.id}`)
    .sort()
  if (sA.length !== sB.length || sA.some((v, idx) => v !== sB[idx])) return true
  return false
}

export function isEmployeeDraftDirty(
  draft: StaffEmployeeInput,
  baseline: StaffEmployeeInput
): boolean {
  if (draft.directGrant.isSuperAdmin !== baseline.directGrant.isSuperAdmin) return true
  const rA = [...new Set(draft.roleIds)].sort()
  const rB = [...new Set(baseline.roleIds)].sort()
  if (rA.length !== rB.length || rA.some((v, idx) => v !== rB[idx])) return true
  const pA = [...new Set(draft.directGrant.permissions)].sort()
  const pB = [...new Set(baseline.directGrant.permissions)].sort()
  if (pA.length !== pB.length || pA.some((v, idx) => v !== pB[idx])) return true
  return false
}

/**
 * Extracts inherited roles for display ONLY. Never merge these into `employee.roleIds`!
 */
export function getEmployeeInheritedRoles(params: {
  employee: StaffEmployee
  roles: readonly StaffRole[]
  departmentMap: ReadonlyMap<string, StaffDepartmentNode>
  departmentAccessEnabled: boolean
}): Array<{
  roleId: string
  roleName: string
  departmentNames: string[]
  active: boolean
}> {
  const { employee, roles, departmentMap, departmentAccessEnabled } = params
  const roleById = new Map(roles.map(r => [r.id, r]))
  const activeDeptSet = new Set([...employee.departmentIds, ...employee.ancestorDepartmentIds])

  const grouped = new Map<string, Set<string>>()
  for (const role of roles) {
    for (const subj of role.subjects) {
      if (subj.type === 'department' && activeDeptSet.has(subj.id)) {
        if (!grouped.has(role.id)) grouped.set(role.id, new Set<string>())
        const deptName = departmentMap.get(subj.id)?.name || '未知部门'
        grouped.get(role.id)!.add(deptName)
      }
    }
  }

  return [...grouped.entries()].map(([roleId, deptNames]) => ({
    roleId,
    roleName: roleById.get(roleId)?.name || '已删除角色',
    departmentNames: [...deptNames],
    active:
      departmentAccessEnabled &&
      employee.membershipsKnown &&
      employee.status === 'active',
  }))
}

export function formatPermissionSourceBadge(
  source: StaffPermissionSource,
  context: {
    roleNameById: ReadonlyMap<string, string>
    departmentMap: ReadonlyMap<string, StaffDepartmentNode>
    locale: AdminLocale
  }
): string {
  const isEn = context.locale === 'en'
  if (source.type === 'super_admin') {
    return isEn ? 'Super Admin' : '超级管理员'
  }
  if (source.type === 'direct') {
    return isEn ? 'Direct Grant' : '个人直授'
  }
  if (source.type === 'person') {
    const roleName = context.roleNameById.get(source.roleId) || (isEn ? 'Role' : '已命名角色')
    return isEn ? `Role: ${roleName}` : `角色：${roleName}`
  }
  if (source.type !== 'department') {
    return isEn ? 'Direct Grant' : '个人直授'
  }
  const roleName = context.roleNameById.get(source.roleId) || (isEn ? 'Role' : '角色')
  const deptName = context.departmentMap.get(source.departmentId)?.name || (isEn ? 'Department' : '部门')
  const viaName =
    source.viaDepartmentId && source.viaDepartmentId !== source.departmentId
      ? context.departmentMap.get(source.viaDepartmentId)?.name
      : null
  if (viaName) {
    return isEn
      ? `Inherited from ${deptName} (via ${viaName}) · ${roleName}`
      : `继承自 ${deptName}（经由 ${viaName}）· ${roleName}`
  }
  return isEn
    ? `Inherited from ${deptName} · ${roleName}`
    : `继承自 ${deptName} 部门 · ${roleName}`
}

export function computeCooldownRemainingSeconds(
  manualSyncAfterIso: string | null,
  overrideCooldownUntilMs: number | null,
  nowMs = Date.now()
): number {
  let untilMs = 0
  if (manualSyncAfterIso) {
    const parsed = Date.parse(manualSyncAfterIso)
    if (Number.isFinite(parsed)) untilMs = Math.max(untilMs, parsed)
  }
  if (overrideCooldownUntilMs && Number.isFinite(overrideCooldownUntilMs)) {
    untilMs = Math.max(untilMs, overrideCooldownUntilMs)
  }
  if (untilMs <= nowMs) return 0
  return Math.ceil((untilMs - nowMs) / 1000)
}

// ============================================================================
// Baseline-Aware 3-Way Merge Helpers (P1-2: Never Overwrite Concurrent Edits)
// ============================================================================

export interface MergeFieldConflict {
  field: 'name' | 'description' | 'isSuperAdmin'
  label: string
  localDisplay: string
  remoteDisplay: string
  remoteValue: string | boolean
}

export interface RoleMergeResult {
  merged: StaffRoleInput
  newBaseline: StaffRoleInput
  conflicts: MergeFieldConflict[]
  remoteChanges: string[]
}

export interface EmployeeMergeResult {
  merged: StaffEmployeeInput
  newBaseline: StaffEmployeeInput
  conflicts: MergeFieldConflict[]
  remoteChanges: string[]
}

function cloneRoleInput(role: StaffRoleInput): StaffRoleInput {
  return {
    name: role.name,
    description: role.description,
    permissions: [...new Set(role.permissions)],
    subjects: dedupeRoleSubjects(role.subjects),
  }
}

function cloneEmployeeInput(emp: StaffEmployeeInput): StaffEmployeeInput {
  return {
    roleIds: [...new Set(emp.roleIds)],
    directGrant: {
      isSuperAdmin: emp.directGrant.isSuperAdmin === true,
      permissions: [...new Set(emp.directGrant.permissions)],
    },
  }
}

export function mergeRoleDraftOnRefresh(params: {
  baseline: StaffRoleInput
  draft: StaffRoleInput
  remote: StaffRoleInput
  existingConflicts?: readonly MergeFieldConflict[]
  locale?: AdminLocale
}): RoleMergeResult {
  const isEn = params.locale === 'en'
  const { baseline, draft, remote } = params
  const existing = params.existingConflicts || []
  const hasUnresolvedName = existing.some(c => c.field === 'name')
  const hasUnresolvedDesc = existing.some(c => c.field === 'description')
  const conflicts: MergeFieldConflict[] = []
  const remoteChanges: string[] = []

  // 1. Name 3-way merge (preserve unresolved conflicts across repeated refreshes until resolved or converged)
  const localNameChanged = draft.name.trim() !== baseline.name.trim()
  const remoteNameChanged = remote.name.trim() !== baseline.name.trim()
  let mergedName = remote.name
  let baselineName = remote.name
  if (hasUnresolvedName) {
    if (draft.name.trim() === remote.name.trim()) {
      mergedName = remote.name
      baselineName = remote.name
    } else {
      mergedName = draft.name
      baselineName = baseline.name
      conflicts.push({
        field: 'name',
        label: isEn ? 'Role Name' : '角色名称',
        localDisplay: draft.name.trim() || (isEn ? '(empty)' : '（空）'),
        remoteDisplay: remote.name.trim() || (isEn ? '(empty)' : '（空）'),
        remoteValue: remote.name,
      })
    }
  } else if (!localNameChanged) {
    mergedName = remote.name
    if (remoteNameChanged) {
      remoteChanges.push(
        isEn ? `Role name updated to "${remote.name}"` : `角色名称已同步为「${remote.name}」`
      )
    }
  } else if (!remoteNameChanged) {
    mergedName = draft.name
  } else if (draft.name.trim() === remote.name.trim()) {
    mergedName = remote.name
  } else {
    mergedName = draft.name
    baselineName = baseline.name
    conflicts.push({
      field: 'name',
      label: isEn ? 'Role Name' : '角色名称',
      localDisplay: draft.name.trim() || (isEn ? '(empty)' : '（空）'),
      remoteDisplay: remote.name.trim() || (isEn ? '(empty)' : '（空）'),
      remoteValue: remote.name,
    })
  }

  // 2. Description 3-way merge (preserve unresolved conflicts across repeated refreshes until resolved or converged)
  const localDescChanged = draft.description.trim() !== baseline.description.trim()
  const remoteDescChanged = remote.description.trim() !== baseline.description.trim()
  let mergedDescription = remote.description
  let baselineDescription = remote.description
  if (hasUnresolvedDesc) {
    if (draft.description.trim() === remote.description.trim()) {
      mergedDescription = remote.description
      baselineDescription = remote.description
    } else {
      mergedDescription = draft.description
      baselineDescription = baseline.description
      conflicts.push({
        field: 'description',
        label: isEn ? 'Description' : '角色职责说明',
        localDisplay: draft.description.trim() || (isEn ? '(empty)' : '（空）'),
        remoteDisplay: remote.description.trim() || (isEn ? '(empty)' : '（空）'),
        remoteValue: remote.description,
      })
    }
  } else if (!localDescChanged) {
    mergedDescription = remote.description
    if (remoteDescChanged) {
      remoteChanges.push(
        isEn ? 'Role description updated from server' : '角色职责说明已保留他人最新修改'
      )
    }
  } else if (!remoteDescChanged) {
    mergedDescription = draft.description
  } else if (draft.description.trim() === remote.description.trim()) {
    mergedDescription = remote.description
  } else {
    mergedDescription = draft.description
    baselineDescription = baseline.description
    conflicts.push({
      field: 'description',
      label: isEn ? 'Description' : '角色职责说明',
      localDisplay: draft.description.trim() || (isEn ? '(empty)' : '（空）'),
      remoteDisplay: remote.description.trim() || (isEn ? '(empty)' : '（空）'),
      remoteValue: remote.description,
    })
  }

  // 3. Permissions set 3-way merge
  const basePerms = new Set(baseline.permissions)
  const draftPerms = new Set(draft.permissions)
  const remotePerms = new Set(remote.permissions)
  const mergedPerms = new Set(remotePerms)

  for (const p of draftPerms) {
    if (!basePerms.has(p)) mergedPerms.add(p)
  }
  for (const p of basePerms) {
    if (!draftPerms.has(p)) mergedPerms.delete(p)
  }

  const remotePermAdded = [...remotePerms].filter(p => !basePerms.has(p))
  const remotePermRemoved = [...basePerms].filter(p => !remotePerms.has(p))
  if (remotePermAdded.length > 0 || remotePermRemoved.length > 0) {
    remoteChanges.push(
      isEn
        ? `Merged ${remotePermAdded.length} added / ${remotePermRemoved.length} removed role permissions from server`
        : `已合并远端角色权限变更（+${remotePermAdded.length} / -${remotePermRemoved.length}）`
    )
  }

  // 4. Subjects set 3-way merge
  const keyOf = (s: StaffRoleSubject) => `${s.type}:${s.id}`
  const baseSubjMap = new Map(dedupeRoleSubjects(baseline.subjects).map(s => [keyOf(s), s]))
  const draftSubjMap = new Map(dedupeRoleSubjects(draft.subjects).map(s => [keyOf(s), s]))
  const remoteSubjMap = new Map(dedupeRoleSubjects(remote.subjects).map(s => [keyOf(s), s]))
  const mergedSubjMap = new Map(remoteSubjMap)

  for (const [k, s] of draftSubjMap) {
    if (!baseSubjMap.has(k)) mergedSubjMap.set(k, s)
  }
  for (const k of baseSubjMap.keys()) {
    if (!draftSubjMap.has(k)) mergedSubjMap.delete(k)
  }

  const remoteSubjChanged =
    [...remoteSubjMap.keys()].some(k => !baseSubjMap.has(k)) ||
    [...baseSubjMap.keys()].some(k => !remoteSubjMap.has(k))
  if (remoteSubjChanged) {
    remoteChanges.push(
      isEn
        ? 'Merged concurrent subject assignment changes from server'
        : '已合并远端授权对象变更'
    )
  }

  return {
    merged: {
      name: mergedName,
      description: mergedDescription,
      permissions: [...mergedPerms],
      subjects: [...mergedSubjMap.values()],
    },
    newBaseline: {
      ...cloneRoleInput(remote),
      name: baselineName,
      description: baselineDescription,
    },
    conflicts,
    remoteChanges,
  }
}

export function mergeEmployeeDraftOnRefresh(params: {
  baseline: StaffEmployeeInput
  draft: StaffEmployeeInput
  remote: StaffEmployeeInput
  existingConflicts?: readonly MergeFieldConflict[]
  locale?: AdminLocale
}): EmployeeMergeResult {
  const isEn = params.locale === 'en'
  const { baseline, draft, remote } = params
  const existing = params.existingConflicts || []
  const hasUnresolvedSuper = existing.some(c => c.field === 'isSuperAdmin')
  const conflicts: MergeFieldConflict[] = []
  const remoteChanges: string[] = []

  // 1. Personal roleIds set 3-way merge
  const baseRoles = new Set(baseline.roleIds)
  const draftRoles = new Set(draft.roleIds)
  const remoteRoles = new Set(remote.roleIds)
  const mergedRoles = new Set(remoteRoles)
  for (const r of draftRoles) {
    if (!baseRoles.has(r)) mergedRoles.add(r)
  }
  for (const r of baseRoles) {
    if (!draftRoles.has(r)) mergedRoles.delete(r)
  }
  const remoteRoleAdded = [...remoteRoles].filter(r => !baseRoles.has(r))
  const remoteRoleRemoved = [...baseRoles].filter(r => !remoteRoles.has(r))
  if (remoteRoleAdded.length > 0 || remoteRoleRemoved.length > 0) {
    remoteChanges.push(
      isEn
        ? `Merged personal role updates (+${remoteRoleAdded.length} / -${remoteRoleRemoved.length})`
        : `已合并远端个人角色变更（+${remoteRoleAdded.length} / -${remoteRoleRemoved.length}）`
    )
  }

  // 2. Direct grant permissions set 3-way merge
  const baseDirect = new Set(baseline.directGrant.permissions)
  const draftDirect = new Set(draft.directGrant.permissions)
  const remoteDirect = new Set(remote.directGrant.permissions)
  const mergedDirect = new Set(remoteDirect)
  for (const p of draftDirect) {
    if (!baseDirect.has(p)) mergedDirect.add(p)
  }
  for (const p of baseDirect) {
    if (!draftDirect.has(p)) mergedDirect.delete(p)
  }
  const remoteDirectAdded = [...remoteDirect].filter(p => !baseDirect.has(p))
  const remoteDirectRemoved = [...baseDirect].filter(p => !remoteDirect.has(p))
  if (remoteDirectAdded.length > 0 || remoteDirectRemoved.length > 0) {
    remoteChanges.push(
      isEn
        ? `Merged direct grant updates (+${remoteDirectAdded.length} / -${remoteDirectRemoved.length})`
        : `已合并远端个人直授变更（+${remoteDirectAdded.length} / -${remoteDirectRemoved.length}）`
    )
  }

  // 3. SuperAdmin boolean 3-way merge (preserve unresolved conflict across repeated refreshes)
  const localSuperChanged = draft.directGrant.isSuperAdmin !== baseline.directGrant.isSuperAdmin
  const remoteSuperChanged = remote.directGrant.isSuperAdmin !== baseline.directGrant.isSuperAdmin
  let mergedSuper = remote.directGrant.isSuperAdmin
  let baselineSuper = remote.directGrant.isSuperAdmin
  if (hasUnresolvedSuper) {
    if (draft.directGrant.isSuperAdmin === remote.directGrant.isSuperAdmin) {
      mergedSuper = remote.directGrant.isSuperAdmin
      baselineSuper = remote.directGrant.isSuperAdmin
    } else {
      mergedSuper = draft.directGrant.isSuperAdmin
      baselineSuper = baseline.directGrant.isSuperAdmin
      conflicts.push({
        field: 'isSuperAdmin',
        label: isEn ? 'Super Administrator' : '超级管理员开关',
        localDisplay: draft.directGrant.isSuperAdmin
          ? isEn
            ? 'Enabled'
            : '开启'
          : isEn
            ? 'Disabled'
            : '关闭',
        remoteDisplay: remote.directGrant.isSuperAdmin
          ? isEn
            ? 'Enabled'
            : '开启'
          : isEn
            ? 'Disabled'
            : '关闭',
        remoteValue: remote.directGrant.isSuperAdmin,
      })
    }
  } else if (!localSuperChanged) {
    mergedSuper = remote.directGrant.isSuperAdmin
    if (remoteSuperChanged) {
      remoteChanges.push(
        isEn
          ? `Super administrator status updated to ${remote.directGrant.isSuperAdmin ? 'Enabled' : 'Disabled'}`
          : `超级管理员状态已同步为「${remote.directGrant.isSuperAdmin ? '已开启' : '未开启'}」`
      )
    }
  } else if (!remoteSuperChanged) {
    mergedSuper = draft.directGrant.isSuperAdmin
  } else if (draft.directGrant.isSuperAdmin === remote.directGrant.isSuperAdmin) {
    mergedSuper = remote.directGrant.isSuperAdmin
  } else {
    mergedSuper = draft.directGrant.isSuperAdmin
    baselineSuper = baseline.directGrant.isSuperAdmin
    conflicts.push({
      field: 'isSuperAdmin',
      label: isEn ? 'Super Administrator' : '超级管理员开关',
      localDisplay: draft.directGrant.isSuperAdmin
        ? isEn
          ? 'Enabled'
          : '开启'
        : isEn
          ? 'Disabled'
          : '关闭',
      remoteDisplay: remote.directGrant.isSuperAdmin
        ? isEn
          ? 'Enabled'
          : '开启'
        : isEn
          ? 'Disabled'
          : '关闭',
      remoteValue: remote.directGrant.isSuperAdmin,
    })
  }

  return {
    merged: {
      roleIds: [...mergedRoles],
      directGrant: {
        isSuperAdmin: mergedSuper,
        permissions: [...mergedDirect],
      },
    },
    newBaseline: {
      ...cloneEmployeeInput(remote),
      directGrant: {
        ...cloneEmployeeInput(remote).directGrant,
        isSuperAdmin: baselineSuper,
      },
    },
    conflicts,
    remoteChanges,
  }
}

export function formatStaffAccessError(err: unknown, locale: AdminLocale = 'zh-CN'): string {
  const isEn = locale === 'en'
  if (err instanceof StaffAccessApiError) {
    if (err.status === 409 || err.code === 'STAFF_ACCESS_CONFLICT') {
      return isEn
        ? 'Permissions or directory changed on the server. Refresh latest data to merge your draft and preview again.'
        : '权限配置或组织目录已在服务端更新，请先刷新最新数据合并草稿，核对后再重新预览并保存。'
    }
    if (err.status === 429 || err.code === 'DIRECTORY_COOLDOWN') {
      const wait = err.retryAfterSeconds
      return isEn
        ? wait
          ? `Directory sync is cooling down. Please retry in ${wait}s.`
          : 'Directory sync is cooling down. Please retry shortly.'
        : wait
          ? `组织架构同步处于冷却期，请 ${wait} 秒后再试。`
          : '组织架构同步处于冷却期，请稍后再试。'
    }
    if (err.code === 'DIRECTORY_UNAVAILABLE') {
      const wait = err.retryAfterSeconds
      return isEn
        ? wait
          ? `Organization directory service is temporarily unavailable. Retry in ${wait}s.`
          : 'Organization directory service is temporarily unavailable.'
        : wait
          ? `组织架构同步服务暂不可用，请 ${wait} 秒后再试。`
          : '组织架构同步服务暂不可用，请稍后再试。'
    }
    if (err.status === 503) {
      const wait = err.retryAfterSeconds
      return isEn
        ? wait
          ? `Service is temporarily unavailable. Please retry in ${wait}s.`
          : 'Service is temporarily unavailable. Please retry shortly.'
        : wait
          ? `服务暂不可用，请 ${wait} 秒后再试。`
          : '服务暂不可用，请稍后重试。'
    }
    if (err.status === 401) {
      return isEn ? 'Session expired. Please sign in again.' : '登录会话已失效，请重新登录。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Only super administrators can perform this operation.'
        : '仅超级管理员可执行此操作。'
    }
    if (err.status === 404) {
      return isEn
        ? 'The requested record does not exist or directory access is disabled.'
        : '目标记录不存在或当前环境未启用组织目录权限。'
    }
    if (err.status === 400) {
      switch (err.validationReason) {
        case 'DUPLICATE_ROLE_NAME':
          return isEn ? 'Role name is already in use.' : '角色名称已存在，请使用其他名称。'
        case 'SELF_DEMOTION':
          return isEn
            ? 'Another super administrator must remove your administrator access.'
            : '不可撤销自己的超级管理员身份，请由其他超级管理员操作。'
        case 'INACTIVE_EMPLOYEE':
          return isEn
            ? 'Only active employees can be granted access.'
            : '仅在职员工可被授予权限，非在职人员只可清空授权。'
        case 'INVALID_SUBJECT':
          return isEn
            ? 'Selection includes an unknown department or inactive employee. Refresh the directory and retry.'
            : '所选授权对象包含已移除部门或非在职员工，请刷新组织目录后重试。'
        case 'UNKNOWN_ROLE':
          return isEn
            ? 'One or more selected roles no longer exist. Please refresh and retry.'
            : '所选角色已不存在，请刷新最新数据后重试。'
        default:
          return isEn ? 'Invalid input. Please verify your selection.' : '提交的参数无效，请检查后重试。'
      }
    }
    if (err.status >= 500) {
      return isEn
        ? 'Server error while processing the request. Please retry later.'
        : '服务端处理异常，请稍后重试。'
    }
    return isEn
      ? 'Request could not be completed. Please retry later.'
      : '请求未能完成，请稍后重试。'
  }
  if (err instanceof AdminApiError) {
    if (err.status === 401) {
      return isEn ? 'Session expired. Please sign in again.' : '登录会话已失效，请重新登录。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Only super administrators can perform this operation.'
        : '仅超级管理员可执行此操作。'
    }
    if (err.status === 503) {
      return isEn
        ? 'Service is temporarily unavailable. Please retry shortly.'
        : '服务暂不可用，请稍后重试。'
    }
    if (err.status >= 500) {
      return isEn
        ? 'Server error while processing the request. Please retry later.'
        : '服务端处理异常，请稍后重试。'
    }
  }
  return isEn
    ? 'Network request failed. Please check your connection and try again.'
    : '网络请求失败，请检查服务连接后重试。'
}

export function getInitials(name: string): string {
  const clean = name.replace(/[（(][^）)]*[）)]/g, '').trim() || name.trim()
  if (!clean) return '员'
  // If Chinese characters, take last 2 chars (e.g., 陈奕廷 -> 奕廷, 吴远 -> 吴远)
  if (/[\u4e00-\u9fff]/.test(clean)) {
    const cjk = clean.replace(/[^\u4e00-\u9fff]/g, '')
    if (cjk.length >= 2) return cjk.slice(-2)
    if (cjk.length === 1) return cjk
  }
  const parts = clean.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  return clean.slice(0, 2).toUpperCase()
}
