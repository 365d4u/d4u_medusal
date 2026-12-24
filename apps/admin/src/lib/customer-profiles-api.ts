import type {
  AdminCustomerIdentity,
  AdminCustomerIdentityAddRequest,
  AdminCustomerIdentityResponse,
  AdminCustomerIdentityRevokeRequest,
  AdminCustomerMergeLog,
  AdminCustomerMergePreviewRequest,
  AdminCustomerMergePreviewResponse,
  AdminCustomerMergeRequest,
  AdminCustomerMergeResponse,
  AdminCustomerProfileCreateRequest,
  AdminCustomerProfileDetail,
  AdminCustomerProfileDetailResponse,
  AdminCustomerProfileFields,
  AdminCustomerProfileListResponse,
  AdminCustomerProfileMutationResponse,
  AdminCustomerProfileQuery,
  AdminCustomerProfileSummary,
  AdminCustomerProfileUpdateRequest,
  CustomerIdentityStatus,
  CustomerProfileStatus,
} from '@d4u/contracts'
import type { CustomerSearchItem, OrderKind, StaffSession } from './admin-types'
import { adminApi, AdminApiError } from './api-client'
import type { AdminLocale } from './i18n'
import {
  resolveNavPermissions,
  type NavPermissions,
  type StaffGrantOrSession,
} from './permissions'
import { normalizeTransitionCapabilities } from './transition-capabilities'

export type {
  AdminCustomerIdentity,
  AdminCustomerIdentityAddRequest,
  AdminCustomerIdentityResponse,
  AdminCustomerIdentityRevokeRequest,
  AdminCustomerMergeLog,
  AdminCustomerMergePreviewRequest,
  AdminCustomerMergePreviewResponse,
  AdminCustomerMergeRequest,
  AdminCustomerMergeResponse,
  AdminCustomerProfileCreateRequest,
  AdminCustomerProfileDetail,
  AdminCustomerProfileDetailResponse,
  AdminCustomerProfileFields,
  AdminCustomerProfileListResponse,
  AdminCustomerProfileMutationResponse,
  AdminCustomerProfileQuery,
  AdminCustomerProfileSummary,
  AdminCustomerProfileUpdateRequest,
  CustomerIdentityStatus,
  CustomerProfileStatus,
}

export interface LocalizedErrorMessage {
  zh: string
  en: string
}

export const CUSTOMER_PROFILE_ERROR_MESSAGES: Record<string, LocalizedErrorMessage> = {
  CRM_ID_CONFLICT: {
    zh: '双方客户绑定了不同的 CRM 编号，无法直接合并，请先核实归属。',
    en: 'Cannot merge customers linked to different CRM IDs. Verify ownership first.',
  },
  CUSTOMER_VERSION_CONFLICT: {
    zh: '客户资料已被他人更新，请刷新最新资料后重新提交。',
    en: 'Customer profile was modified elsewhere. Refresh and try again.',
  },
  VERSION_CONFLICT: {
    zh: '客户资料已被他人更新，请刷新最新资料后重新提交。',
    en: 'Customer profile was modified elsewhere. Refresh and try again.',
  },
  CUSTOMER_IDENTITY_CONFLICT: {
    zh: '该邮箱已归属其他客户或存在账号冲突，无法绑定或迁移。',
    en: 'This email belongs to another customer or has an account conflict.',
  },
  EMAIL_CONFLICT: {
    zh: '该邮箱已归属其他客户或存在账号冲突，无法绑定或迁移。',
    en: 'This email belongs to another customer or has an account conflict.',
  },
  CUSTOMER_SELF_MERGE: {
    zh: '不能将客户合并到自身，请选择另一位活跃客户。',
    en: 'Cannot merge a customer into itself.',
  },
  SELF_MERGE: {
    zh: '不能将客户合并到自身，请选择另一位活跃客户。',
    en: 'Cannot merge a customer into itself.',
  },
  CYCLE_DETECTED: {
    zh: '检测到合并循环，操作已阻止，请核查双方合并记录。',
    en: 'Merge cycle detected. Operation blocked.',
  },
  CUSTOMER_NOT_ACTIVE: {
    zh: '当前客户不是活跃状态，仅活跃客户可执行该操作。',
    en: 'Only active customers support this operation.',
  },
  ALREADY_MERGED: {
    zh: '该客户已完成合并，请前往目标客户继续操作。',
    en: 'This customer is already merged. Continue on the target customer.',
  },
  IDENTITY_ALREADY_REVOKED: {
    zh: '该邮箱已撤销，无需重复操作。',
    en: 'This email is already revoked.',
  },
  MERGE_REQUEST_CONFLICT: {
    zh: '本次合并请求已被用于其他参数，请刷新后重新发起合并。',
    en: 'This merge request ID was already used with different parameters. Refresh and retry.',
  },
  INVALID_MERGE: {
    zh: '合并参数不完整或格式无效，请检查源客户、目标客户与合并原因。',
    en: 'Invalid merge payload. Check source, target, and merge reason.',
  },
  INVALID_CUSTOMER_REQUEST: {
    zh: '填写内容格式无效，请检查邮箱与必填项后重试。',
    en: 'Invalid request parameters. Check email format and required fields.',
  },
  CUSTOMER_NOT_FOUND: {
    zh: '未找到对应的客户或邮箱记录。',
    en: 'Customer or email record not found.',
  },
  CUSTOMER_ACCESS_DENIED: {
    zh: '当前账号无权操作客户，请联系超级管理员开通「客户」权限。',
    en: 'You do not have permission to manage customers.',
  },
  CUSTOMER_MASTER_UNAVAILABLE: {
    zh: '客户服务暂时不可用，请稍后重试。',
    en: 'Customer service is temporarily unavailable. Please try again.',
  },
  IAM_LOGIN_REQUIRED: {
    zh: '登录会话已失效，请重新登录后重试。',
    en: 'Staff session expired. Please sign in again.',
  },
  TRANSITION_MANAGED_BY_FLOW: {
    zh: '当前暂不支持在此手工合并客户，请前往原订单管理系统处理；客户查询、邮箱管理与合并记录查看不受影响。',
    en: 'Manual customer merges are currently managed in the external order system. Viewing customers, managing emails, and viewing merge history remain available here.',
  },
  NETWORK_ERROR: {
    zh: '网络连接异常，重试将自动复用本次请求编号以避免重复执行。',
    en: 'Network error. Retrying will safely reuse the same request ID.',
  },
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL_BASIC_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

export function getCustomerProfileErrorMessage(
  code: string | undefined,
  locale: AdminLocale = 'zh-CN',
  fallback?: string
): string {
  if (code) {
    const mapped = CUSTOMER_PROFILE_ERROR_MESSAGES[code]
    if (mapped) {
      return locale === 'en' ? mapped.en : mapped.zh
    }
  }
  if (fallback && fallback.trim()) return fallback.trim()
  return locale === 'en' ? 'Operation failed. Please try again.' : '操作失败，请稍后重试。'
}

export function formatCustomerProfileError(
  err: unknown,
  locale: AdminLocale = 'zh-CN',
  fallback?: string
): string {
  if (err instanceof AdminApiError) {
    if (err.code && CUSTOMER_PROFILE_ERROR_MESSAGES[err.code]) {
      return getCustomerProfileErrorMessage(err.code, locale)
    }
    if (err.message) return err.message
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return getCustomerProfileErrorMessage(undefined, locale, fallback)
}

export function isCustomerProfileVersionConflict(err: unknown): boolean {
  if (!(err instanceof AdminApiError)) return false
  return err.code === 'CUSTOMER_VERSION_CONFLICT' || err.code === 'VERSION_CONFLICT'
}

export function isCustomerMergeTransitionDenied(err: unknown): boolean {
  return (
    err instanceof AdminApiError &&
    err.status === 403 &&
    err.code === 'TRANSITION_MANAGED_BY_FLOW'
  )
}

export function getCustomerMergeTransitionDeniedMessage(
  locale: AdminLocale = 'zh-CN'
): string {
  return getCustomerProfileErrorMessage('TRANSITION_MANAGED_BY_FLOW', locale)
}

export function canAccessCustomerProfiles(input: StaffGrantOrSession): boolean {
  if (!input) return false
  if ('grant' in input) {
    if (input.authenticated !== true || input.pending_access === true) return false
    return resolveNavPermissions(input.grant).canAccessCustomers
  }
  return resolveNavPermissions(input).canAccessCustomers
}

export interface CustomerMergeAccessInput {
  session?: Pick<
    StaffSession,
    'authenticated' | 'pending_access' | 'grant' | 'transition_capabilities'
  > | null
  permissions?: Pick<NavPermissions, 'canAccessCustomers'> | null
  transitionCapabilities?: unknown
  loading?: boolean
  pendingAccess?: boolean
  error?: string | null
  profileStatus?: CustomerProfileStatus | string | null
}

export interface CustomerMergeAccessState {
  canMerge: boolean
  canAbsorbOther: boolean
  canMergeIntoOther: boolean
  mutationsEnabled: boolean
}

/**
 * Resolves whether manual customer merge actions and dialog submission are open.
 * Strictly fails closed (`false`) on loading, pending access, error, missing/non-boolean
 * `transition_capabilities.custom_order_admin_mutations_enabled`, missing staff permission,
 * or non-active profile status.
 */
export function resolveCustomerMergeAccess(
  input: CustomerMergeAccessInput | null | undefined
): CustomerMergeAccessState {
  if (!input || input.loading === true || input.pendingAccess === true || Boolean(input.error)) {
    return {
      canMerge: false,
      canAbsorbOther: false,
      canMergeIntoOther: false,
      mutationsEnabled: false,
    }
  }

  const hasSessionAccess = (
    s: CustomerMergeAccessInput['session']
  ): boolean => {
    if (!s || s.authenticated !== true || s.pending_access === true) return false
    return resolveNavPermissions(s.grant).canAccessCustomers
  }

  const hasStaffAccess =
    input.permissions !== undefined && input.permissions !== null
      ? input.permissions.canAccessCustomers === true &&
        (input.session === undefined || hasSessionAccess(input.session))
      : hasSessionAccess(input.session)

  if (!hasStaffAccess) {
    return {
      canMerge: false,
      canAbsorbOther: false,
      canMergeIntoOther: false,
      mutationsEnabled: false,
    }
  }

  const rawCapabilities =
    input.transitionCapabilities !== undefined
      ? input.transitionCapabilities
      : input.session?.transition_capabilities
  const mutationsEnabled =
    normalizeTransitionCapabilities(rawCapabilities).custom_order_admin_mutations_enabled === true &&
    (input.session?.transition_capabilities === undefined ||
      normalizeTransitionCapabilities(input.session.transition_capabilities)
        .custom_order_admin_mutations_enabled === true)

  const profileActive =
    input.profileStatus === undefined ? true : input.profileStatus === 'active'

  const canMerge = mutationsEnabled && profileActive
  return {
    canMerge,
    canAbsorbOther: canMerge,
    canMergeIntoOther: canMerge,
    mutationsEnabled,
  }
}

export function createMergeRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export interface MergeAttemptFingerprintInput {
  from_customer_no: string
  to_customer_no: string
  from_version: number
  to_version: number
  reason: string
  evidence_ref?: string | null
}

export interface StableMergeRequestState {
  fingerprint: string
  request_id: string
}

export function buildMergeFingerprint(input: MergeAttemptFingerprintInput): string {
  return JSON.stringify({
    from_customer_no: input.from_customer_no.trim().toUpperCase(),
    to_customer_no: input.to_customer_no.trim().toUpperCase(),
    from_version: input.from_version,
    to_version: input.to_version,
    reason: input.reason.trim(),
    evidence_ref: input.evidence_ref?.trim() || null,
  })
}

/**
 * Generates a stable UUID request_id for a given merge parameter set, reusing the exact
 * same request_id on retry when parameters are unchanged and issuing a new UUID whenever
 * any target, version, reason, or evidence changes.
 */
export function resolveStableMergeRequestId(
  previous: StableMergeRequestState | null,
  input: MergeAttemptFingerprintInput,
  uuidGenerator: () => string = createMergeRequestId
): StableMergeRequestState {
  const fingerprint = buildMergeFingerprint(input)
  if (previous && previous.fingerprint === fingerprint && UUID_V4_RE.test(previous.request_id)) {
    return previous
  }
  return {
    fingerprint,
    request_id: uuidGenerator(),
  }
}

function normalizeOptionalProfileField(
  raw: string | null | undefined,
  maxLength: number,
  label: string
): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLength || CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(`${label}长度不能超过 ${maxLength} 个字符且不能包含控制字符 / ${label} must be <= ${maxLength} chars.`)
  }
  return trimmed
}

export function buildCreateProfilePayload(input: {
  display_name?: string | null
  phone?: string | null
  contact_channel?: string | null
  email?: string | null
}): AdminCustomerProfileCreateRequest {
  const payload: AdminCustomerProfileCreateRequest = {}
  const displayName = normalizeOptionalProfileField(input.display_name, 200, '客户姓名')
  const phone = normalizeOptionalProfileField(input.phone, 64, '联系电话')
  const contactChannel = normalizeOptionalProfileField(input.contact_channel, 128, '联系渠道')

  if (displayName) payload.display_name = displayName
  if (phone) payload.phone = phone
  if (contactChannel) payload.contact_channel = contactChannel

  const rawEmail = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (rawEmail) {
    if (rawEmail.length > 254 || CONTROL_CHAR_RE.test(rawEmail) || !EMAIL_BASIC_RE.test(rawEmail)) {
      throw new Error('请输入有效的邮箱地址 / Please enter a valid email address.')
    }
    payload.email = rawEmail
  }

  if (Object.keys(payload).length === 0) {
    throw new Error('请至少填写姓名、邮箱、电话或联系渠道中的一项 / Provide at least one field.')
  }

  return payload
}

export function buildUpdateProfilePayload(input: {
  version: number
  display_name?: string | null
  phone?: string | null
  contact_channel?: string | null
}): AdminCustomerProfileUpdateRequest {
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new Error('当前版本号无效，请刷新后重试 / Invalid version.')
  }

  const payload: AdminCustomerProfileUpdateRequest = { version: input.version }
  let hasField = false

  if (Object.prototype.hasOwnProperty.call(input, 'display_name') && input.display_name !== undefined) {
    payload.display_name = normalizeOptionalProfileField(input.display_name, 200, '客户姓名') ?? null
    hasField = true
  }
  if (Object.prototype.hasOwnProperty.call(input, 'phone') && input.phone !== undefined) {
    payload.phone = normalizeOptionalProfileField(input.phone, 64, '联系电话') ?? null
    hasField = true
  }
  if (
    Object.prototype.hasOwnProperty.call(input, 'contact_channel') &&
    input.contact_channel !== undefined
  ) {
    payload.contact_channel =
      normalizeOptionalProfileField(input.contact_channel, 128, '联系渠道') ?? null
    hasField = true
  }

  if (!hasField) {
    throw new Error('请至少修改一项客户资料 / Modify at least one profile field.')
  }

  return payload
}

export function buildAddIdentityPayload(input: {
  email: string
  version: number
  is_primary?: boolean
}): AdminCustomerIdentityAddRequest {
  const email = input.email.trim().toLowerCase()
  if (!email || email.length > 254 || CONTROL_CHAR_RE.test(email) || !EMAIL_BASIC_RE.test(email)) {
    throw new Error('请输入有效的邮箱地址 / Please enter a valid email address.')
  }
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new Error('当前版本号无效，请刷新后重试 / Invalid version.')
  }
  const payload: AdminCustomerIdentityAddRequest = {
    email,
    version: input.version,
  }
  if (input.is_primary !== undefined) {
    payload.is_primary = Boolean(input.is_primary)
  }
  return payload
}

export function buildRevokeIdentityPayload(version: number): AdminCustomerIdentityRevokeRequest {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error('当前版本号无效，请刷新后重试 / Invalid version.')
  }
  return { version }
}

export function buildMergePreviewPayload(input: {
  from_customer_no: string
  to_customer_no: string
  from_version: number
  to_version: number
}): AdminCustomerMergePreviewRequest {
  const from_customer_no = input.from_customer_no.trim().toUpperCase()
  const to_customer_no = input.to_customer_no.trim().toUpperCase()

  if (!from_customer_no || !to_customer_no) {
    throw new Error('请选择源客户与目标客户 / Source and target customers are required.')
  }
  if (from_customer_no === to_customer_no) {
    throw new Error(getCustomerProfileErrorMessage('CUSTOMER_SELF_MERGE', 'zh-CN'))
  }
  if (!Number.isSafeInteger(input.from_version) || input.from_version < 1) {
    throw new Error('源客户版本号无效，请刷新后重试 / Invalid source version.')
  }
  if (!Number.isSafeInteger(input.to_version) || input.to_version < 1) {
    throw new Error('目标客户版本号无效，请刷新后重试 / Invalid target version.')
  }

  return {
    from_customer_no,
    to_customer_no,
    from_version: input.from_version,
    to_version: input.to_version,
  }
}

export function buildMergeCustomersPayload(input: {
  request_id: string
  from_customer_no: string
  to_customer_no: string
  from_version: number
  to_version: number
  reason: string
  evidence_ref?: string | null
}): AdminCustomerMergeRequest {
  const base = buildMergePreviewPayload(input)
  const request_id = input.request_id.trim()
  const reason = input.reason.trim()
  const evidence = input.evidence_ref?.trim() || null

  if (!request_id || request_id.length > 128 || CONTROL_CHAR_RE.test(request_id)) {
    throw new Error('缺少合法的合并请求编号 / Missing merge request ID.')
  }
  if (!reason) {
    throw new Error('请填写合并原因 / Merge reason is required.')
  }
  if (reason.length > 1000 || CONTROL_CHAR_RE.test(reason)) {
    throw new Error('合并原因不能超过 1000 个字符 / Merge reason must be at most 1000 characters.')
  }
  if (evidence && (evidence.length > 500 || CONTROL_CHAR_RE.test(evidence))) {
    throw new Error('凭证备注不能超过 500 个字符 / Evidence reference must be at most 500 characters.')
  }

  return {
    ...base,
    request_id,
    reason,
    evidence_ref: evidence,
  }
}

export interface CustomerMergePrecheckResult {
  canSubmit: boolean
  blockingCode?: 'SELF_MERGE' | 'ALREADY_MERGED' | 'CUSTOMER_NOT_ACTIVE' | 'CRM_ID_CONFLICT'
  blockingMessage?: string
  warnings: string[]
  movableIdentities: AdminCustomerIdentity[]
  unmovedIdentities: AdminCustomerIdentity[]
  overlappingEmails: string[]
  resultingCrmId: string | null
}

const MOVABLE_IDENTITY_STATUSES: ReadonlySet<CustomerIdentityStatus> = new Set([
  'active',
  'pending',
  'hold',
])

export function evaluateCustomerMergePrecheck(
  source: Pick<AdminCustomerProfileDetail, 'customer_no' | 'status' | 'crm_id' | 'identities'> | null,
  target: Pick<AdminCustomerProfileDetail, 'customer_no' | 'status' | 'crm_id' | 'identities'> | null,
  locale: AdminLocale = 'zh-CN'
): CustomerMergePrecheckResult {
  if (!source || !target) {
    return {
      canSubmit: false,
      warnings: [],
      movableIdentities: [],
      unmovedIdentities: [],
      overlappingEmails: [],
      resultingCrmId: null,
    }
  }

  const sourceDirectIdentities = source.identities.filter(i => i.customer_no === source.customer_no)
  const targetDirectIdentities = target.identities.filter(i => i.customer_no === target.customer_no)
  const movableIdentities = sourceDirectIdentities.filter(i => MOVABLE_IDENTITY_STATUSES.has(i.status))
  const unmovedIdentities = sourceDirectIdentities.filter(i => !MOVABLE_IDENTITY_STATUSES.has(i.status))

  const targetEmailSet = new Set(targetDirectIdentities.map(i => i.email_normalized))
  const overlappingEmails = movableIdentities
    .filter(i => targetEmailSet.has(i.email_normalized))
    .map(i => i.email_normalized)

  const resultingCrmId = target.crm_id || source.crm_id || null
  const warnings: string[] = []

  if (source.customer_no === target.customer_no) {
    return {
      canSubmit: false,
      blockingCode: 'SELF_MERGE',
      blockingMessage: getCustomerProfileErrorMessage('CUSTOMER_SELF_MERGE', locale),
      warnings,
      movableIdentities,
      unmovedIdentities,
      overlappingEmails,
      resultingCrmId,
    }
  }

  if (source.status === 'merged' || target.status === 'merged') {
    return {
      canSubmit: false,
      blockingCode: 'ALREADY_MERGED',
      blockingMessage: getCustomerProfileErrorMessage('ALREADY_MERGED', locale),
      warnings,
      movableIdentities,
      unmovedIdentities,
      overlappingEmails,
      resultingCrmId,
    }
  }

  if (source.status !== 'active' || target.status !== 'active') {
    return {
      canSubmit: false,
      blockingCode: 'CUSTOMER_NOT_ACTIVE',
      blockingMessage: getCustomerProfileErrorMessage('CUSTOMER_NOT_ACTIVE', locale),
      warnings,
      movableIdentities,
      unmovedIdentities,
      overlappingEmails,
      resultingCrmId,
    }
  }

  if (source.crm_id && target.crm_id && source.crm_id !== target.crm_id) {
    return {
      canSubmit: false,
      blockingCode: 'CRM_ID_CONFLICT',
      blockingMessage: getCustomerProfileErrorMessage('CRM_ID_CONFLICT', locale),
      warnings,
      movableIdentities,
      unmovedIdentities,
      overlappingEmails,
      resultingCrmId: null,
    }
  }

  if (!target.crm_id && source.crm_id) {
    warnings.push(
      locale === 'en'
        ? `Target has no CRM ID; source CRM ID (${source.crm_id}) will be carried over to ${target.customer_no}.`
        : `目标客户暂无 CRM 编号，合并后将自动继承源客户的 CRM 编号（${source.crm_id}）。`
    )
  }

  if (overlappingEmails.length > 0) {
    warnings.push(
      locale === 'en'
        ? `${overlappingEmails.length} overlapping email(s) detected; stricter status will be preserved.`
        : `检测到 ${overlappingEmails.length} 个重复邮箱，合并时将保留目标记录并沿用更严格状态。`
    )
  }

  if (unmovedIdentities.length > 0) {
    warnings.push(
      locale === 'en'
        ? `${unmovedIdentities.length} conflict/revoked email record(s) on source will remain archived on ${source.customer_no}.`
        : `源客户存在 ${unmovedIdentities.length} 条冲突/已撤销邮箱记录，不会迁移至目标客户，仅保留历史记录。`
    )
  }

  return {
    canSubmit: true,
    warnings,
    movableIdentities,
    unmovedIdentities,
    overlappingEmails,
    resultingCrmId,
  }
}

export function translateCustomerProfileStatus(
  status: CustomerProfileStatus | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (status) {
    case 'active':
      return locale === 'en' ? 'Active' : '活跃'
    case 'hold':
      return locale === 'en' ? 'On Hold' : '待核'
    case 'merged':
      return locale === 'en' ? 'Merged' : '已合并'
    default:
      return status || '—'
  }
}

export function translateCustomerIdentityStatus(
  status: CustomerIdentityStatus | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (status) {
    case 'active':
      return locale === 'en' ? 'Active' : '正常'
    case 'pending':
      return locale === 'en' ? 'Pending' : '待验证'
    case 'conflict':
      return locale === 'en' ? 'Conflict' : '冲突'
    case 'hold':
      return locale === 'en' ? 'On Hold' : '待核'
    case 'revoked':
      return locale === 'en' ? 'Revoked' : '已撤销'
    default:
      return status || '—'
  }
}

export function translateCustomerProfileSource(
  source: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  switch (source) {
    case 'website':
      return locale === 'en' ? 'Website' : '官网'
    case 'website_auth':
      return locale === 'en' ? 'Website' : '官网'
    case 'legacy_flow_migration':
      return locale === 'en' ? 'Imported' : '历史导入'
    case 'admin_manual':
      return locale === 'en' ? 'Manual' : '手动创建'
    default:
      return source || '—'
  }
}

export interface CustomerStorefrontPreviewAccess {
  canPreview: boolean
  authorizedOrderKinds: OrderKind[]
  allowedStudioOrders: boolean
  allowedChatHistory: boolean
}

/**
 * Mirrors backend `previewPermissions()` in `apps/backend/src/lib/staff-access.ts`:
 * requires `customers` access AND at least one order kind (`orders` / `custom-orders` / `invoices`).
 */
export function resolveStorefrontPreviewAccess(
  permissions: Pick<
    NavPermissions,
    | 'canAccessCustomers'
    | 'canAccessNativeOrders'
    | 'canAccessCustomOrders'
    | 'canAccessManualInvoices'
  >
): CustomerStorefrontPreviewAccess {
  if (!permissions.canAccessCustomers) {
    return {
      canPreview: false,
      authorizedOrderKinds: [],
      allowedStudioOrders: false,
      allowedChatHistory: false,
    }
  }
  const authorizedOrderKinds: OrderKind[] = []
  if (permissions.canAccessNativeOrders) authorizedOrderKinds.push('standard')
  if (permissions.canAccessCustomOrders) authorizedOrderKinds.push('custom')
  if (permissions.canAccessManualInvoices) authorizedOrderKinds.push('invoice')

  return {
    canPreview: authorizedOrderKinds.length > 0,
    authorizedOrderKinds,
    allowedStudioOrders: authorizedOrderKinds.includes('custom'),
    allowedChatHistory: authorizedOrderKinds.length > 0,
  }
}

/**
 * Resolves the active storefront customer ID for a customer profile.
 * Returns null for non-active (merged / hold) profiles or profiles without any linked storefront account.
 */
export function resolveCustomerProfilePreviewCustomerId(
  profile:
    | (Pick<
        AdminCustomerProfileSummary,
        'status' | 'primary_medusa_customer_id' | 'preview_medusa_customer_id'
      > & { identities?: readonly Pick<AdminCustomerIdentity, 'status' | 'is_primary' | 'medusa_customer_id'>[] })
    | null
    | undefined
): string | null {
  if (!profile || profile.status !== 'active') return null
  const direct =
    profile.preview_medusa_customer_id?.trim() || profile.primary_medusa_customer_id?.trim()
  if (direct) return direct
  if (Array.isArray(profile.identities)) {
    const primaryActive = profile.identities.find(
      i => i.status === 'active' && i.is_primary && i.medusa_customer_id?.trim()
    )
    if (primaryActive?.medusa_customer_id) return primaryActive.medusa_customer_id.trim()
    const anyActive = profile.identities.find(
      i => i.status === 'active' && i.medusa_customer_id?.trim()
    )
    if (anyActive?.medusa_customer_id) return anyActive.medusa_customer_id.trim()
  }
  return null
}

/**
 * Adapts a customer profile into the CustomerSearchItem shape expected by StorefrontOrdersDialog.
 */
export function toStorefrontPreviewCustomerItem(
  profile:
    | (AdminCustomerProfileSummary & {
        identities?: readonly Pick<AdminCustomerIdentity, 'status' | 'is_primary' | 'medusa_customer_id'>[]
      })
    | null
    | undefined
): CustomerSearchItem | null {
  const customerId = resolveCustomerProfilePreviewCustomerId(profile)
  if (!profile || !customerId) return null
  return {
    id: customerId,
    email: profile.primary_email,
    first_name: profile.display_name,
    last_name: null,
    phone: profile.phone,
    company_name: null,
    has_account: true,
    created_at: profile.created_at,
    updated_at: profile.updated_at,
    order_count: typeof profile.order_count === 'number' ? profile.order_count : null,
  }
}

export const customerProfilesApi = {
  list(
    params: AdminCustomerProfileQuery = {},
    signal?: AbortSignal
  ): Promise<AdminCustomerProfileListResponse> {
    return adminApi.listCustomerProfiles(params, signal)
  },
  getDetail(
    customerNo: string,
    signal?: AbortSignal
  ): Promise<AdminCustomerProfileDetailResponse> {
    return adminApi.getCustomerProfileDetail(customerNo, signal)
  },
  create(input: {
    display_name?: string | null
    phone?: string | null
    contact_channel?: string | null
    email?: string | null
  }): Promise<AdminCustomerProfileMutationResponse> {
    const payload = buildCreateProfilePayload(input)
    return adminApi.createCustomerProfile(payload)
  },
  update(
    customerNo: string,
    input: {
      version: number
      display_name?: string | null
      phone?: string | null
      contact_channel?: string | null
    }
  ): Promise<AdminCustomerProfileMutationResponse> {
    const payload = buildUpdateProfilePayload(input)
    return adminApi.updateCustomerProfile(customerNo, payload)
  },
  addIdentity(
    customerNo: string,
    input: { email: string; version: number; is_primary?: boolean }
  ): Promise<AdminCustomerIdentityResponse> {
    const payload = buildAddIdentityPayload(input)
    return adminApi.addCustomerProfileIdentity(customerNo, payload)
  },
  revokeIdentity(
    customerNo: string,
    identityId: string,
    version: number
  ): Promise<AdminCustomerIdentityResponse> {
    const payload = buildRevokeIdentityPayload(version)
    return adminApi.revokeCustomerProfileIdentity(customerNo, identityId, payload)
  },
  previewMerge(
    input: {
      from_customer_no: string
      to_customer_no: string
      from_version: number
      to_version: number
    },
    signal?: AbortSignal
  ): Promise<AdminCustomerMergePreviewResponse> {
    const payload = buildMergePreviewPayload(input)
    return adminApi.previewCustomerProfilesMerge(payload, signal)
  },
  merge(input: {
    request_id: string
    from_customer_no: string
    to_customer_no: string
    from_version: number
    to_version: number
    reason: string
    evidence_ref?: string | null
  }): Promise<AdminCustomerMergeResponse> {
    const payload = buildMergeCustomersPayload(input)
    return adminApi.mergeCustomerProfiles(payload)
  },
}
