import { getIntlLocale, translateAdmin } from './admin-i18n'

export const DEFAULT_STAFF_RETURN_TO = '/app/order-center'
export const DEFAULT_IAM_START_PATH = '/auth/staff/iam/start'
export const DEFAULT_IAM_LOGOUT_PATH = '/auth/staff/iam/logout'
export const DEFAULT_LOGIN_PATH = '/app/login'
export const DEFAULT_IAM_CONFIG_TIMEOUT_MS = 8000

export const VALID_CUSTOM_ORDER_ROLES = ['staff', 'supervisor', 'finance', 'admin'] as const
export type CustomOrderRole = (typeof VALID_CUSTOM_ORDER_ROLES)[number]

export function getCustomOrderRoleOptions(locale?: string | null): readonly { value: CustomOrderRole; label: string }[] {
  return VALID_CUSTOM_ORDER_ROLES.map(role => ({
    value: role,
    label: translateAdmin(`d4u.staffAccess.roles.${role}`, undefined, locale),
  }))
}

export function getStaffPageLabel(pageId: string, fallback?: string, locale?: string | null): string {
  const key = `d4u.staffAccess.pages.${pageId}`
  const translated = translateAdmin(key, undefined, locale)
  return translated !== key ? translated : (fallback || pageId)
}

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
  locale?: string | null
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

export function sanitizeStaffReturnTo(
  value: unknown,
  fallback: string = DEFAULT_STAFF_RETURN_TO
): string {
  if (typeof value !== 'string') return fallback
  if (!/^\/app(?:[/?#]|$)/.test(value) || UNSAFE_RETURN_PATTERN.test(value)) {
    return fallback
  }
  if (/\/(?:\.|%2e){2}(?:[/?#]|$)/i.test(value.split(/[?#]/, 1)[0])) return fallback
  const parsed = parseUrlSafe(value, 'https://staff.invalid')
  if (!parsed || parsed.origin !== 'https://staff.invalid') return fallback
  if (!/^\/app(?:\/|$)/.test(parsed.pathname)) return fallback
  if (/^\/app\/login(?:\/|$)/i.test(parsed.pathname)) return fallback
  return value
}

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

export function buildLoginRedirectTarget(routerPathname: string, routerSearch = ''): string {
  const normalizedInner = routerPathname.replace(/^\/app(?=\/|$)/, '') || '/'
  if (/^\/login(?:\/|$)/.test(normalizedInner)) {
    return '/login'
  }
  const appPath = normalizedInner === '/' ? '/app' : `/app${normalizedInner}`
  const safeReturnTo = sanitizeStaffReturnTo(`${appPath}${routerSearch || ''}`)
  return `/login?returnTo=${encodeURIComponent(safeReturnTo)}`
}

export function resolveIamErrorMessage(
  code: string | null | undefined,
  locale?: string | null
): IamErrorNotice | null {
  if (typeof code !== 'string') return null
  const normalized = code.trim()
  if (!normalized) return null

  switch (normalized) {
    case 'access_denied':
      return {
        code: 'access_denied',
        title: translateAdmin('d4u.login.errors.access_denied.title', undefined, locale),
        message: translateAdmin('d4u.login.errors.access_denied.message', undefined, locale),
        variant: 'error',
      }
    case 'invalid_state':
      return {
        code: 'invalid_state',
        title: translateAdmin('d4u.login.errors.invalid_state.title', undefined, locale),
        message: translateAdmin('d4u.login.errors.invalid_state.message', undefined, locale),
        variant: 'error',
      }
    case 'access_pending':
      return {
        code: 'access_pending',
        title: translateAdmin('d4u.login.errors.access_pending.title', undefined, locale),
        message: translateAdmin('d4u.login.errors.access_pending.message', undefined, locale),
        variant: 'warning',
      }
    default:
      return {
        code: 'unknown',
        title: translateAdmin('d4u.login.errors.unknown.title', undefined, locale),
        message: translateAdmin('d4u.login.errors.unknown.message', undefined, locale),
        variant: 'error',
      }
  }
}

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

export interface FetchStaffIamConfigOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export async function fetchStaffIamConfig(
  fetchFn: typeof fetch = fetch,
  options?: FetchStaffIamConfigOptions
): Promise<StaffIamPublicConfig | null> {
  const rawTimeout = options?.timeoutMs
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : DEFAULT_IAM_CONFIG_TIMEOUT_MS
  const externalSignal = options?.signal
  if (externalSignal?.aborted) return null

  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const abortedPromise = new Promise<null>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const requestPromise = (async (): Promise<StaffIamPublicConfig | null> => {
      const res = await fetchFn('/auth/staff/iam/config', {
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || !res.ok) return null
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (controller.signal.aborted || !body || typeof body.enabled !== 'boolean') return null
      return {
        enabled: body.enabled === true,
        password_login_enabled: body.password_login_enabled === true,
        legacy_feishu_enabled: body.legacy_feishu_enabled === true,
        start_path: sanitizeRelativeEndpointPath(body.start_path, DEFAULT_IAM_START_PATH),
        logout_path: sanitizeRelativeEndpointPath(body.logout_path, DEFAULT_IAM_LOGOUT_PATH),
      }
    })().catch(() => null)

    return await Promise.race([requestPromise, abortedPromise])
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

export interface StaffIamApplicationsResult {
  ok: boolean
  applications: StaffIamApplication[]
  error?: string
}

export async function fetchStaffIamApplications(
  fetchFn: typeof fetch = fetch,
  locale?: string | null
): Promise<StaffIamApplicationsResult> {
  try {
    const res = await fetchFn('/admin/staff-access/me?include_applications=true', {
      credentials: 'include',
      cache: 'no-store',
    })
    if (!res.ok) {
      return {
        ok: false,
        applications: [],
        error:
          res.status === 503
            ? translateAdmin('d4u.boundary.appsUnavailable503', undefined, locale)
            : translateAdmin('d4u.boundary.appsLoadFailed', { status: res.status }, locale),
      }
    }
    const payload = (await res.json().catch(() => null)) as StaffAccessMeResponse | null
    return {
      ok: true,
      applications: filterSafeIamApplications(payload?.applications),
    }
  } catch {
    return {
      ok: false,
      applications: [],
      error: translateAdmin('d4u.boundary.appsNetworkError', undefined, locale),
    }
  }
}

export interface PerformStaffIamLogoutOptions {
  signal?: AbortSignal
  isCurrent?: () => boolean
}

export async function performStaffIamLogout(
  logoutPath: string = DEFAULT_IAM_LOGOUT_PATH,
  fetchFn: typeof fetch = fetch,
  locale?: string | null,
  options?: PerformStaffIamLogoutOptions
): Promise<StaffLogoutResult> {
  const safePath = sanitizeRelativeEndpointPath(logoutPath, DEFAULT_IAM_LOGOUT_PATH)
  const isStale = () =>
    Boolean(options?.signal?.aborted) || (options?.isCurrent ? !options.isCurrent() : false)
  if (isStale()) {
    return {
      ok: false,
      redirectUrl: DEFAULT_LOGIN_PATH,
      endSessionUrl: null,
    }
  }
  try {
    const res = await fetchFn(safePath, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      ...(options?.signal ? { signal: options.signal } : {}),
    })

    if (isStale()) {
      return {
        ok: false,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
      }
    }

    if (res.status === 404) {
      const session = await fetchFn('/auth/session', {
        method: 'DELETE',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        ...(options?.signal ? { signal: options.signal } : {}),
      })
      if (isStale()) {
        return {
          ok: false,
          redirectUrl: DEFAULT_LOGIN_PATH,
          endSessionUrl: null,
        }
      }
      const ok = session.ok || session.status === 401 || session.status === 404
      return {
        ok,
        redirectUrl: DEFAULT_LOGIN_PATH,
        endSessionUrl: null,
        status: session.status,
        error: ok
          ? undefined
          : translateAdmin('d4u.staffAccess.messages.logoutFailedHttp', { status: session.status }, locale),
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
        error: translateAdmin('d4u.staffAccess.messages.logoutForbidden', undefined, locale),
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
            ? translateAdmin('d4u.staffAccess.messages.logoutUnavailable503', undefined, locale)
            : translateAdmin('d4u.staffAccess.messages.logoutFailedHttp', { status: res.status }, locale),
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
      error: translateAdmin('d4u.staffAccess.messages.logoutNetwork', undefined, locale),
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
  identity: Pick<StaffIamIdentityRecord, 'display_name' | 'email' | 'subject'>,
  locale?: string | null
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
      : subject || translateAdmin('d4u.staffAccess.unnamedStaff', undefined, locale)
  const cleanEmail = typeof identity.email === 'string' ? identity.email.trim() : ''
  return {
    name,
    emailLabel: cleanEmail || translateAdmin('d4u.staffAccess.noEmail', undefined, locale),
    hasEmail: cleanEmail.length > 0,
    subject,
  }
}

export function formatStaffUserDisplay(
  user: Pick<StaffUserRecord, 'id' | 'email' | 'first_name' | 'last_name'>,
  locale?: string | null
): {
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
    emailLabel: email || translateAdmin('d4u.staffAccess.noEmail', undefined, locale),
  }
}

export function formatStaffDateTime(
  value: string | null | undefined,
  locale?: string | null
): string {
  if (!value) return '—'
  const ts = Date.parse(value)
  if (!Number.isFinite(ts)) return '—'
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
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
  locale?: string | null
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
      reason: translateAdmin('d4u.staffAccess.messages.selfRebindBlocked', undefined, params.locale),
      isSelfAccount: true,
      isSelfIamIdentity: true,
    }
  }

  if (isSelfAccount && (!params.enabled || !params.superAdmin)) {
    return {
      blocked: true,
      reason: translateAdmin('d4u.staffAccess.messages.selfDowngradeBlocked', undefined, params.locale),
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
  const locale = input.locale
  const role = VALID_CUSTOM_ORDER_ROLES.includes(input.customOrderRole as CustomOrderRole)
    ? (input.customOrderRole as CustomOrderRole)
    : null
  if (!role) {
    return { ok: false, error: translateAdmin('d4u.staffAccess.messages.invalidCustomRole', undefined, locale) }
  }

  const uniquePages = [...new Set(input.pages.filter(p => typeof p === 'string' && p.trim()))]
  if (input.validPageIds && uniquePages.some(p => !input.validPageIds!.includes(p))) {
    return { ok: false, error: translateAdmin('d4u.staffAccess.messages.invalidPageIds', undefined, locale) }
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
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.identityAlreadyBound', undefined, locale) }
    }
    if (!bindingId) {
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.selectPendingIam', undefined, locale) }
    }
    const guard = checkSelfLockoutGuard({
      selfUserId: input.selfUserId,
      targetUserId: '',
      selectedIamIdentity: input.selectedIamIdentity,
      enabled: input.enabled,
      superAdmin: input.superAdmin,
      locale,
    })
    if (guard.blocked) {
      return {
        ok: false,
        error: guard.reason || translateAdmin('d4u.staffAccess.messages.noSelfModify', undefined, locale),
      }
    }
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
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.selectIam', undefined, locale) }
    }
    if (!targetUserId) {
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.selectBindTarget', undefined, locale) }
    }
    const guard = checkSelfLockoutGuard({
      selfUserId: input.selfUserId,
      targetUserId,
      selectedIamIdentity: input.selectedIamIdentity,
      enabled: input.enabled,
      superAdmin: input.superAdmin,
      locale,
    })
    if (guard.blocked) {
      return {
        ok: false,
        error: guard.reason || translateAdmin('d4u.staffAccess.messages.noSelfRebindOrDowngrade', undefined, locale),
      }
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
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.iamEnabledNoLegacy', undefined, locale) }
    }
    if (!legacyId) {
      return { ok: false, error: translateAdmin('d4u.staffAccess.messages.selectLegacyFeishu', undefined, locale) }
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
    return { ok: false, error: translateAdmin('d4u.staffAccess.messages.selectAccountToEdit', undefined, locale) }
  }
  const guard = checkSelfLockoutGuard({
    selfUserId: input.selfUserId,
    targetUserId,
    enabled: input.enabled,
    superAdmin: input.superAdmin,
    locale,
  })
  if (guard.blocked) {
    return {
      ok: false,
      error: guard.reason || translateAdmin('d4u.staffAccess.messages.noSelfModify', undefined, locale),
    }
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
  fallback?: string,
  locale?: string | null
): string {
  const effectiveFallback =
    fallback ?? translateAdmin('d4u.staffAccess.messages.defaultError', undefined, locale)
  if (status === 401) {
    return translateAdmin('d4u.staffAccess.messages.error401', undefined, locale)
  }
  if (status === 403) {
    return translateAdmin('d4u.staffAccess.messages.error403', undefined, locale)
  }
  if (status === 503 || body?.code === 'IAM_UNAVAILABLE') {
    return translateAdmin('d4u.staffAccess.messages.error503', undefined, locale)
  }
  const raw = typeof body?.message === 'string' ? body.message.trim() : ''
  if (/Use another super administrator/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverSelfLockout', undefined, locale)
  }
  if (/Choose (one|a verified) IAM identity/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverInvalidIam', undefined, locale)
  }
  if (/Administrator account not found/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverAccountNotFound', undefined, locale)
  }
  if (/Invalid page selection/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverInvalidPages', undefined, locale)
  }
  if (/Invalid custom order role/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverInvalidRole', undefined, locale)
  }
  if (/Staff IAM is disabled/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverIamDisabled', undefined, locale)
  }
  if (/Use a verified IAM identity/i.test(raw)) {
    return translateAdmin('d4u.staffAccess.messages.serverNoLegacyFeishu', undefined, locale)
  }
  return raw || effectiveFallback
}
