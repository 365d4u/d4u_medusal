export const DEFAULT_STAFF_RETURN_TO = '/app/order-center'
export const DEFAULT_IAM_START_PATH = '/auth/staff/iam/start'
export const DEFAULT_IAM_LOGOUT_PATH = '/auth/staff/iam/logout'
export const DEFAULT_LOGIN_PATH = '/app/login'

export const CUSTOM_ORDER_ROLE_OPTIONS = [
  { value: 'staff', label: '客服 / 跟单（staff）— 建单、发卡、上传交付物' },
  { value: 'supervisor', label: '业务主管（supervisor）— 含第 1–3 阶欠款特批放行' },
  { value: 'finance', label: '财务专员（finance）— 含录款、退款、第 4 阶取消审批' },
  { value: 'admin', label: '定制管理员（admin）— 含滞留退款人工结案与 Outbox 手动重推' },
] as const

export type CustomOrderRole = (typeof CUSTOM_ORDER_ROLE_OPTIONS)[number]['value']

export const VALID_CUSTOM_ORDER_ROLES: readonly CustomOrderRole[] = [
  'staff',
  'supervisor',
  'finance',
  'admin',
]

export interface StaffIamPublicConfig {
  enabled: boolean
  password_login_enabled: boolean
  legacy_feishu_enabled: boolean
  start_path: string
  logout_path: string
}

export interface StaffIamProfile {
  subject: string
  display_name: string
  email: string | null
  avatar_url: string | null
}

export interface StaffIamApplication {
  id: string
  name: string
  nameZh?: string | null
  url: string
  logoUrl: string | null
  current: boolean
}

export interface StaffGrant {
  enabled: boolean
  super_admin: boolean
  pages: string[]
  create_invoices: boolean
  manage_payment_limit: boolean
  custom_order_role?: CustomOrderRole
  updated_by?: string
  updated_at?: string
}

export interface StaffPageDefinition {
  id: string
  label: string
  paths?: string[]
}

export interface StaffAccessMeResponse {
  grant: StaffGrant | null
  auth_provider?: string | null
  iam_profile?: StaffIamProfile | null
  applications?: StaffIamApplication[]
  automatic?: boolean
  pages: StaffPageDefinition[]
}

export interface StaffIamIdentityRecord {
  id: string
  issuer: string
  subject: string
  display_name: string | null
  email: string | null
  avatar_url: string | null
  upstream_provider: string | null
  upstream_subject: string | null
  user_id: string | null
  last_login_at: string | null
  grant: StaffGrant | null
}

export interface StaffUserRecord {
  id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  grant: StaffGrant | null
}

export interface LegacyFeishuIdentityRecord {
  identity: string
  user: {
    name?: string
    open_id?: string
    union_id?: string
    user_id?: string
  }
  binding?: {
    user_id?: string
    enabled?: boolean
  } | null
}

export interface StaffAccessListResponse {
  iam_enabled: boolean
  iam_identities: StaffIamIdentityRecord[]
  automatic: boolean
  users: StaffUserRecord[]
  identities: LegacyFeishuIdentityRecord[]
  pages: StaffPageDefinition[]
  self: string
}

export interface IamErrorNotice {
  code: 'access_denied' | 'invalid_state' | 'access_pending' | 'unknown'
  title: string
  message: string
  variant: 'error' | 'warning'
}

export type StaffAccessErrorKind = 'unauthorized' | 'forbidden' | 'unavailable'

export interface StaffLogoutResult {
  ok: boolean
  redirectUrl: string
  endSessionUrl: string | null
  status?: number
  error?: string
}

export interface SelfLockoutCheckResult {
  blocked: boolean
  reason: string | null
  isSelfAccount: boolean
  isSelfIamIdentity: boolean
}

export interface StaffAccessSubmitInput {
  iamEnabled: boolean
  selfUserId: string
  mode: 'iam_create' | 'iam_bind' | 'user_edit' | 'legacy_feishu_create'
  userId: string
  iamBindingId: string
  selectedIamIdentity?: StaffIamIdentityRecord | null
  legacyIdentity?: string
  enabled: boolean
  superAdmin: boolean
  pages: string[]
  customOrderRole: string
  createInvoices: boolean
  managePaymentLimit: boolean
  validPageIds?: readonly string[]
}

export type StaffAccessSubmitBuildResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: string }

const UNSAFE_RETURN_PATTERN = /[\\\s\x00-\x1f\x7f]|\/\/|%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function parseUrlSafe(value: string, base?: string): URL | null {
  try {
    return base ? new URL(value, base) : new URL(value)
  } catch {
    return null
  }
}

/**
 * Strictly validates that `returnTo` is a safe relative path within `/app`
 * (excluding `/app/login` to prevent redirect loops). Any unsafe, external,
 * protocol-relative, backslash, traversal, or non-`/app` value falls back to `/app/order-center`.
 */
export function sanitizeStaffReturnTo(
  value: unknown,
  fallback: string = DEFAULT_STAFF_RETURN_TO
): string {
  if (typeof value !== 'string') return fallback
  if (!/^\/app(?:[/?#]|$)/.test(value) || UNSAFE_RETURN_PATTERN.test(value)) {
    return fallback
  }
  // URL normalizes dot segments before we can check the original path.
  if (/\/(?:\.|%2e){2}(?:[/?#]|$)/i.test(value.split(/[?#]/, 1)[0])) return fallback
  const parsed = parseUrlSafe(value, 'https://staff.invalid')
  if (!parsed || parsed.origin !== 'https://staff.invalid') return fallback
  if (!/^\/app(?:\/|$)/.test(parsed.pathname)) return fallback
  if (/^\/app\/login(?:\/|$)/i.test(parsed.pathname)) return fallback
  return value
}

/**
 * Validates that a relative backend endpoint path (e.g. start_path / logout_path)
 * is a safe same-origin path before navigating or fetching.
 */
export function sanitizeRelativeEndpointPath(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    UNSAFE_RETURN_PATTERN.test(trimmed)
  ) {
    return fallback
  }
  const parsed = parseUrlSafe(trimmed, 'https://staff.invalid')
  if (!parsed || parsed.origin !== 'https://staff.invalid') return fallback
  return parsed.pathname
}

export function buildIamStartUrl(
  startPath: unknown,
  returnTo: unknown,
  options?: { reauth?: boolean }
): string {
  const safeStart = sanitizeRelativeEndpointPath(startPath, DEFAULT_IAM_START_PATH)
  const safeTarget = sanitizeStaffReturnTo(returnTo, DEFAULT_STAFF_RETURN_TO)
  const params = new URLSearchParams({ returnTo: safeTarget })
  if (options?.reauth) {
    params.set('reauth', '1')
  }
  return `${safeStart}?${params.toString()}`
}

/**
 * Builds the React Router target for 401 redirect to `/login`, preserving a safe
 * `/app/...` returnTo parameter when the current route is not already `/login`.
 */
export function buildLoginRedirectTarget(routerPathname: string, routerSearch = ''): string {
  const normalizedInner = routerPathname.replace(/^\/app(?=\/|$)/, '') || '/'
  if (/^\/login(?:\/|$)/.test(normalizedInner)) {
    return '/login'
  }
  const appPath = normalizedInner === '/' ? '/app' : `/app${normalizedInner}`
  const safeReturnTo = sanitizeStaffReturnTo(`${appPath}${routerSearch || ''}`)
  return `/login?returnTo=${encodeURIComponent(safeReturnTo)}`
}

/**
 * Allowlist mapping for `?iam_error=` query parameters.
 * Never reflects or interpolates untrusted query strings into UI copy.
 */
export function resolveIamErrorMessage(code: string | null | undefined): IamErrorNotice | null {
  if (typeof code !== 'string') return null
  const normalized = code.trim()
  if (!normalized) return null

  switch (normalized) {
    case 'access_denied':
      return {
        code: 'access_denied',
        title: '365D IAM 登录未完成',
        message: '已取消或未通过 365D IAM 认证，请重试或联系管理员。',
        variant: 'error',
      }
    case 'invalid_state':
      return {
        code: 'invalid_state',
        title: '登录请求已过期或失效',
        message: '登录请求已过期或失效，请重新发起 365D IAM 登录。',
        variant: 'error',
      }
    case 'access_pending':
      return {
        code: 'access_pending',
        title: '后台权限待分配',
        message:
          '已完成 365D IAM 身份验证，但你的后台页面权限尚未分配；请联系超级管理员在「员工权限管理（Staff Access）」中为你分配后重新登录。',
        variant: 'warning',
      }
    default:
      return {
        code: 'unknown',
        title: '365D IAM 登录失败',
        message: '无法完成 365D IAM 统一登录，请重试或联系超级管理员。',
        variant: 'error',
      }
  }
}

/**
 * Strict HTTPS validator for 365D application links and logos (rejects credentials & non-HTTPS).
 */
export function toSafeHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = parseUrlSafe(trimmed)
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null
  }
  return parsed.href
}

/**
 * Validates `end_session_url` returned by `POST /auth/staff/iam/logout`.
 * Allows HTTPS without credentials, or loopback HTTP for local development/testing.
 */
export function toSafeEndSessionUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = parseUrlSafe(trimmed)
  if (!parsed || parsed.username || parsed.password) return null
  if (parsed.protocol === 'https:') return parsed.href
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.href
  }
  return null
}

export function filterSafeIamApplications(raw: unknown): StaffIamApplication[] {
  if (!Array.isArray(raw)) return []
  const result: StaffIamApplication[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    const safeUrl = toSafeHttpsUrl(record.url)
    if (!id || !name || !safeUrl) continue
    const nameZh =
      typeof record.nameZh === 'string' && record.nameZh.trim() ? record.nameZh.trim() : null
    const logoUrl = toSafeHttpsUrl(record.logoUrl)
    result.push({
      id,
      name,
      nameZh,
      url: safeUrl,
      logoUrl,
      current: record.current === true,
    })
  }
  return result
}

export function classifyStaffAccessStatus(
  status: number,
  code?: string | null
): StaffAccessErrorKind {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 503 || code === 'IAM_UNAVAILABLE') return 'unavailable'
  return 'unavailable'
}

export function navigateTopWindow(url: string): void {
  try {
    if (window.top && window.top !== window) {
      window.top.location.assign(url)
      return
    }
  } catch {
    // Fall back to current window when cross-origin frame access is restricted.
  }
  window.location.assign(url)
}

export async function fetchStaffIamConfig(
  fetchFn: typeof fetch = fetch
): Promise<StaffIamPublicConfig | null> {
  try {
    const res = await fetchFn('/auth/staff/iam/config', {
      credentials: 'include',
      cache: 'no-store',
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body.enabled !== 'boolean') return null
    return {
      enabled: body.enabled === true,
      password_login_enabled: body.password_login_enabled === true,
      legacy_feishu_enabled: body.legacy_feishu_enabled === true,
      start_path: sanitizeRelativeEndpointPath(body.start_path, DEFAULT_IAM_START_PATH),
      logout_path: sanitizeRelativeEndpointPath(body.logout_path, DEFAULT_IAM_LOGOUT_PATH),
    }
  } catch {
    return null
  }
}

export async function performStaffIamLogout(
  logoutPath: string = DEFAULT_IAM_LOGOUT_PATH,
  fetchFn: typeof fetch = fetch
): Promise<StaffLogoutResult> {
  const safePath = sanitizeRelativeEndpointPath(logoutPath, DEFAULT_IAM_LOGOUT_PATH)
  try {
    const res = await fetchFn(safePath, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
    })

    if (res.status === 404) {
      // IAM disabled (e.g. legacy password/Feishu session): clear standard Medusa session.
      const session = await fetchFn('/auth/session', {
        method: 'DELETE',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
      })
      const ok = session.ok || session.status === 401 || session.status === 404
      return {
        ok,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
        status: session.status,
        error: ok ? undefined : `退出登录失败（HTTP ${session.status}），请稍后重试。`,
      }
    }

    if (res.status === 401) {
      return {
        ok: true,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
        status: 401,
      }
    }

    if (res.status === 403) {
      return {
        ok: false,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
        status: 403,
        error: '退出登录请求被拒绝（403），请确认从同源后台页面发起操作。',
      }
    }

    if (!res.ok) {
      return {
        ok: false,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
        status: res.status,
        error:
          res.status === 503
            ? '认证服务暂时不可用（503），退出未完成，请稍后重试。'
            : `退出登录失败（HTTP ${res.status}），请稍后重试。`,
      }
    }

    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    const endSessionUrl = toSafeEndSessionUrl(body?.end_session_url)
    return {
      ok: true,
      redirectUrl: endSessionUrl ?? DEFAULT_LOGIN_PATH,
      endSessionUrl,
      status: res.status,
    }
  } catch {
    return {
      ok: false,
      redirectUrl: DEFAULT_LOGIN_PATH,
      endSessionUrl: null,
      status: 503,
      error: '网络连接异常，退出未完成，请稍后重试。',
    }
  }
}

export function sortIamIdentities(
  identities: readonly StaffIamIdentityRecord[]
): StaffIamIdentityRecord[] {
  return [...identities].sort((a, b) => {
    const aPending = !a.user_id
    const bPending = !b.user_id
    if (aPending !== bPending) return aPending ? -1 : 1
    const aTime = a.last_login_at ? Date.parse(a.last_login_at) : 0
    const bTime = b.last_login_at ? Date.parse(b.last_login_at) : 0
    const safeATime = Number.isFinite(aTime) ? aTime : 0
    const safeBTime = Number.isFinite(bTime) ? bTime : 0
    if (safeBTime !== safeATime) return safeBTime - safeATime
    return a.subject.localeCompare(b.subject)
  })
}

export function formatIamIdentityDisplay(
  identity: Pick<StaffIamIdentityRecord, 'display_name' | 'email' | 'subject'>
): {
  name: string
  emailLabel: string
  hasEmail: boolean
  subject: string
} {
  const subject = typeof identity.subject === 'string' ? identity.subject.trim() : ''
  const name =
    typeof identity.display_name === 'string' && identity.display_name.trim()
      ? identity.display_name.trim()
      : subject || '未命名员工'
  const cleanEmail = typeof identity.email === 'string' ? identity.email.trim() : ''
  return {
    name,
    emailLabel: cleanEmail || '无邮箱',
    hasEmail: cleanEmail.length > 0,
    subject,
  }
}

export function formatStaffUserDisplay(user: Pick<StaffUserRecord, 'id' | 'email' | 'first_name' | 'last_name'>): {
  name: string
  emailLabel: string
} {
  const fullName = [user.first_name, user.last_name]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
    .trim()
  const email = typeof user.email === 'string' && user.email.trim() ? user.email.trim() : ''
  return {
    name: fullName || email || user.id,
    emailLabel: email || '无邮箱',
  }
}

export function formatStaffDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const ts = Date.parse(value)
  if (!Number.isFinite(ts)) return '—'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace('T', ' ')
  }
}

export function checkSelfLockoutGuard(params: {
  selfUserId: string
  targetUserId: string
  selectedIamIdentity?: StaffIamIdentityRecord | null
  enabled: boolean
  superAdmin: boolean
}): SelfLockoutCheckResult {
  const selfId = params.selfUserId.trim()
  const targetId = params.targetUserId.trim()
  const bindingUserId = params.selectedIamIdentity?.user_id?.trim() || ''
  const resolvedUserId = targetId || bindingUserId
  const isSelfIamIdentity = Boolean(selfId && bindingUserId && bindingUserId === selfId)
  const isSelfAccount = Boolean(selfId && resolvedUserId && resolvedUserId === selfId)

  if (isSelfIamIdentity && resolvedUserId && resolvedUserId !== selfId) {
    return {
      blocked: true,
      reason: '为防止超级管理员自锁，不能将当前登录超管的 365D IAM 身份改绑给其他账号。',
      isSelfAccount: true,
      isSelfIamIdentity: true,
    }
  }

  if (isSelfAccount && (!params.enabled || !params.superAdmin)) {
    return {
      blocked: true,
      reason:
        '为防止超级管理员自锁，不能禁用当前登录账号或取消自身的超级管理员权限；请由其他超级管理员操作。',
      isSelfAccount: true,
      isSelfIamIdentity,
    }
  }

  return {
    blocked: false,
    reason: null,
    isSelfAccount,
    isSelfIamIdentity,
  }
}

export function buildStaffAccessSubmitPayload(
  input: StaffAccessSubmitInput
): StaffAccessSubmitBuildResult {
  const role = VALID_CUSTOM_ORDER_ROLES.includes(input.customOrderRole as CustomOrderRole)
    ? (input.customOrderRole as CustomOrderRole)
    : null
  if (!role) {
    return { ok: false, error: '请选择有效的定制单角色（staff / supervisor / finance / admin）。' }
  }

  const uniquePages = [...new Set(input.pages.filter(p => typeof p === 'string' && p.trim()))]
  if (input.validPageIds && uniquePages.some(p => !input.validPageIds!.includes(p))) {
    return { ok: false, error: '包含无效的页面权限标识，请刷新后重试。' }
  }

  const baseGrant = {
    enabled: input.enabled === true,
    super_admin: input.superAdmin === true,
    pages: uniquePages,
    custom_order_role: role,
    create_invoices: input.createInvoices === true,
    manage_payment_limit: input.managePaymentLimit === true,
  }

  if (input.mode === 'iam_create') {
    const bindingId = input.iamBindingId.trim()
    if (input.selectedIamIdentity?.user_id) {
      return { ok: false, error: '该身份已绑定账号，请载入最新状态后重新确认。' }
    }
    if (!bindingId) {
      return { ok: false, error: '请先选择一位待分配的 365D IAM 员工身份。' }
    }
    const guard = checkSelfLockoutGuard({
      selfUserId: input.selfUserId,
      targetUserId: '',
      selectedIamIdentity: input.selectedIamIdentity,
      enabled: input.enabled,
      superAdmin: input.superAdmin,
    })
    if (guard.blocked) {
      return { ok: false, error: guard.reason || '不允许修改当前登录超级管理员自身权限。' }
    }
    // Omit user_id so backend creates a new passwordless SSO-only account (or reuses existing binding).
    return {
      ok: true,
      payload: {
        iam_binding_id: bindingId,
        ...baseGrant,
      },
    }
  }

  if (input.mode === 'iam_bind') {
    const bindingId = input.iamBindingId.trim()
    const targetUserId = input.userId.trim()
    if (!bindingId) {
      return { ok: false, error: '请先选择一位 365D IAM 员工身份。' }
    }
    if (!targetUserId) {
      return { ok: false, error: '请选择要绑定的既有 Medusa 员工账号。' }
    }
    const guard = checkSelfLockoutGuard({
      selfUserId: input.selfUserId,
      targetUserId,
      selectedIamIdentity: input.selectedIamIdentity,
      enabled: input.enabled,
      superAdmin: input.superAdmin,
    })
    if (guard.blocked) {
      return { ok: false, error: guard.reason || '不允许改绑或降权当前登录超级管理员。' }
    }
    return {
      ok: true,
      payload: {
        iam_binding_id: bindingId,
        user_id: targetUserId,
        ...baseGrant,
      },
    }
  }

  if (input.mode === 'legacy_feishu_create') {
    const legacyId = (input.legacyIdentity || '').trim()
    if (input.iamEnabled) {
      return { ok: false, error: '当前已启用 365D IAM，请使用 365D IAM 员工身份进行分配。' }
    }
    if (!legacyId) {
      return { ok: false, error: '请选择已验证的飞书身份以创建新账号。' }
    }
    return {
      ok: true,
      payload: {
        user_id: '',
        identity: legacyId,
        ...baseGrant,
      },
    }
  }

  // user_edit
  const targetUserId = input.userId.trim()
  if (!targetUserId) {
    return { ok: false, error: '请选择要配置权限的后台员工账号。' }
  }
  const guard = checkSelfLockoutGuard({
    selfUserId: input.selfUserId,
    targetUserId,
    enabled: input.enabled,
    superAdmin: input.superAdmin,
  })
  if (guard.blocked) {
    return { ok: false, error: guard.reason || '不允许修改当前登录超级管理员自身权限。' }
  }
  const legacyId = !input.iamEnabled ? (input.legacyIdentity || '').trim() : ''
  return {
    ok: true,
    payload: {
      user_id: targetUserId,
      ...(legacyId ? { identity: legacyId } : {}),
      ...baseGrant,
    },
  }
}

export function mapStaffAccessErrorMessage(
  status: number,
  body?: { code?: string; message?: string } | null,
  fallback = '操作失败，请稍后重试。'
): string {
  if (status === 401) {
    return '登录会话已失效（401），请重新登录。'
  }
  if (status === 403) {
    return '权限不足或同源校验未通过（403）：仅超级管理员可管理员工权限。'
  }
  if (status === 503 || body?.code === 'IAM_UNAVAILABLE') {
    return '365D IAM 认证服务暂时不可用（503），当前登录状态已保留，请稍后重试。'
  }
  const raw = typeof body?.message === 'string' ? body.message.trim() : ''
  if (/Use another super administrator/i.test(raw)) {
    return '为防止超级管理员自锁，不能取消自身的超级管理员权限或改绑自身身份，请由其他超级管理员操作。'
  }
  if (/Choose (one|a verified) IAM identity/i.test(raw)) {
    return '所选 365D IAM 员工身份无效或不存在，请刷新列表后重试。'
  }
  if (/Administrator account not found/i.test(raw)) {
    return '目标 Medusa 员工账号不存在或已被删除，请刷新列表后重试。'
  }
  if (/Invalid page selection/i.test(raw)) {
    return '所选页面权限无效，请刷新页面后重试。'
  }
  if (/Invalid custom order role/i.test(raw)) {
    return '所选定制单角色无效，请重新选择。'
  }
  if (/Staff IAM is disabled/i.test(raw)) {
    return '当前后端未启用 365D IAM，请刷新页面后重试。'
  }
  if (/Use a verified IAM identity/i.test(raw)) {
    return '当前已启用 365D IAM，不再接受旧飞书直连身份分配。'
  }
  return raw || fallback
}
