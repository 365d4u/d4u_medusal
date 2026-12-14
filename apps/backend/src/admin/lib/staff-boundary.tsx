import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { Alert, Badge, Button, Container, Heading, Text } from '@medusajs/ui'
import { ArrowPath, ArrowRightOnRectangle, ExclamationCircleSolid, ShieldCheck } from '@medusajs/icons'
import {
  DEFAULT_IAM_LOGOUT_PATH,
  DEFAULT_LOGIN_PATH,
  buildLoginRedirectTarget,
  classifyStaffAccessStatus,
  filterSafeIamApplications,
  navigateTopWindow,
  performStaffIamLogout,
  type StaffAccessErrorKind,
  type StaffAccessMeResponse,
  type StaffGrant,
  type StaffIamApplication,
  type StaffIamProfile,
  type StaffLogoutResult,
} from './staff-iam'

export interface StaffAccessContextValue extends StaffAccessMeResponse {
  grant: StaffGrant
  auth_provider: string | null
  iam_profile: StaffIamProfile | null
  signOut: () => Promise<StaffLogoutResult>
  refreshAccess: () => Promise<void>
  loadApplications: () => Promise<{
    ok: boolean
    applications: StaffIamApplication[]
    error?: string
  }>
  [key: string]: any
}

const Access = createContext<StaffAccessContextValue | null>(null)

function allowed(data: StaffAccessMeResponse | null | undefined, path: string): boolean {
  if (!data?.grant?.enabled) return false
  if (data.grant.super_admin || path === '/staff-home') return true
  return (
    Array.isArray(data.pages) &&
    Array.isArray(data.grant.pages) &&
    data.pages.some(
      p =>
        data.grant!.pages.includes(p.id) &&
        Array.isArray(p.paths) &&
        p.paths.some((prefix: string) => path === prefix || path.startsWith(prefix + '/'))
    )
  )
}

function defaultLanding(data: StaffAccessMeResponse | null | undefined): { path: string; label: string } {
  if (data?.grant?.super_admin) return { path: '/orders', label: 'Orders' }
  const granted = Array.isArray(data?.grant?.pages) ? data.grant.pages : []
  const pages = Array.isArray(data?.pages) ? data.pages : []
  for (const page of pages) {
    if (granted.includes(page.id) && Array.isArray(page.paths)) {
      const firstPath = page.paths.find((p): p is string => typeof p === 'string' && p.startsWith('/'))
      if (firstPath) return { path: firstPath, label: page.label || page.id }
    }
  }
  return { path: '/billing', label: 'Invoices' }
}

interface BoundaryErrorState {
  kind: StaffAccessErrorKind
  status: number
  code?: string
}

function BoundaryStateCard({
  badge,
  badgeColor,
  title,
  description,
  children,
  logoutError,
  testId,
}: {
  badge: string
  badgeColor: 'red' | 'orange' | 'grey'
  title: string
  description: string
  children: ReactNode
  logoutError?: string | null
  testId: string
}) {
  return (
    <div
      className="bg-ui-bg-subtle flex min-h-[60vh] w-full items-center justify-center p-6"
      data-testid={testId}
    >
      <Container className="flex w-full max-w-lg flex-col gap-4 p-6">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ExclamationCircleSolid className="text-ui-fg-error h-5 w-5 shrink-0" />
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              {title}
            </Heading>
          </div>
          <Badge color={badgeColor} size="2xsmall">
            {badge}
          </Badge>
        </div>

        <Text size="small" className="text-ui-fg-subtle leading-relaxed">
          {description}
        </Text>

        {logoutError && (
          <Alert variant="error" role="alert">
            <Text size="small">{logoutError}</Text>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">{children}</div>
      </Container>
    </div>
  )
}

// A modal dialog also makes content rendered through portals inert.
function UnavailableOverlay({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label="认证服务暂时不可用"
      onCancel={event => event.preventDefault()}
      className="bg-ui-bg-subtle"
      style={{ margin: 0, padding: 0, border: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none' }}
    >
      {children}
    </dialog>
  )
}

export function StaffBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  const [data, setData] = useState<StaffAccessMeResponse | null>(null)
  const [errorState, setErrorState] = useState<BoundaryErrorState | null>(null)
  const [checking, setChecking] = useState(true)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const reqSeqRef = useRef(0)
  const activeRef = useRef(false)
  const requestRef = useRef<AbortController | null>(null)

  const refreshAccess = useCallback(async () => {
    if (!activeRef.current) return
    const seq = ++reqSeqRef.current
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    const isCurrent = () => activeRef.current && seq === reqSeqRef.current
    setChecking(true)
    try {
      const response = await fetch('/admin/staff-access/me', {
        signal: controller.signal,
        credentials: 'include',
        cache: 'no-store',
      })
      if (!isCurrent()) return
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          code?: string
          message?: string
        } | null
        if (!isCurrent()) return
        const kind = classifyStaffAccessStatus(response.status, body?.code)
        // On 503 / IAM_UNAVAILABLE, preserve cookies and do NOT redirect to /login.
        if (kind !== 'unavailable') {
          setData(null)
        }
        setErrorState({
          kind,
          status: response.status,
          code: typeof body?.code === 'string' ? body.code : undefined,
        })
        return
      }
      const payload = (await response.json()) as StaffAccessMeResponse
      if (!isCurrent()) return
      setData(payload)
      setErrorState(null)
      setLogoutError(null)
    } catch {
      if (!isCurrent()) return
      setErrorState({ kind: 'unavailable', status: 503, code: 'IAM_UNAVAILABLE' })
    } finally {
      if (isCurrent()) {
        requestRef.current = null
        setChecking(false)
      }
    }
  }, [])

  useEffect(() => {
    activeRef.current = true
    const run = () => void refreshAccess()
    run()
    window.addEventListener('focus', run)
    return () => {
      activeRef.current = false
      ++reqSeqRef.current
      requestRef.current?.abort()
      window.removeEventListener('focus', run)
    }
  }, [location.pathname, refreshAccess])

  const signOut = useCallback(async (): Promise<StaffLogoutResult> => {
    setSigningOut(true)
    setLogoutError(null)
    try {
      const result = await performStaffIamLogout(DEFAULT_IAM_LOGOUT_PATH)
      if (result.ok) {
        navigateTopWindow(result.redirectUrl)
      } else {
        setLogoutError(result.error || '退出登录失败，请稍后重试。')
      }
      return result
    } finally {
      setSigningOut(false)
    }
  }, [])

  const authProvider = data?.auth_provider ?? null
  const identityKey = `${authProvider}:${data?.iam_profile?.subject ?? ''}`

  const loadApplications = useCallback(async (): Promise<{
    ok: boolean
    applications: StaffIamApplication[]
    error?: string
  }> => {
    if (authProvider !== 'staff-iam') {
      return { ok: true, applications: [] }
    }
    try {
      const res = await fetch('/admin/staff-access/me?include_applications=true', {
        credentials: 'include',
        cache: 'no-store',
      })
      if (!res.ok) {
        return {
          ok: false,
          applications: [],
          error:
            res.status === 503
              ? '365D IAM 应用目录暂时不可用（503），请稍后重试。'
              : `暂无法加载 365D 应用列表（HTTP ${res.status}）。`,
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
        error: '网络异常，暂无法加载 365D 应用列表，请稍后重试。',
      }
    }
  }, [authProvider])

  const contextValue = useMemo<StaffAccessContextValue | null>(() => {
    if (!data?.grant) return null
    return {
      ...data,
      grant: data.grant,
      auth_provider: data.auth_provider ?? null,
      iam_profile: data.iam_profile ?? null,
      signOut,
      refreshAccess,
      loadApplications,
    }
  }, [data, signOut, refreshAccess, loadApplications])

  if (errorState?.kind === 'unauthorized') {
    const loginTarget = buildLoginRedirectTarget(location.pathname, location.search)
    return <Navigate to={loginTarget} replace />
  }

  const unavailable = errorState?.kind === 'unavailable' ? (
    <BoundaryStateCard
      testId="staff-boundary-unavailable"
      badge={errorState.code ? `HTTP ${errorState.status} · ${errorState.code}` : `HTTP ${errorState.status}`}
      badgeColor="orange"
      title="认证服务暂时不可用（503）"
      description="认证服务暂时不可用（503），当前登录状态已保留，请稍后重试。无需重新登录，服务恢复后点击下方按钮即可继续。"
    >
      <Button
        type="button"
        variant="primary"
        size="small"
        disabled={checking}
        onClick={() => void refreshAccess()}
      >
        <ArrowPath className="h-4 w-4" />
        {checking ? '检测中…' : '重新检测'}
      </Button>
    </BoundaryStateCard>
  ) : null

  const path = location.pathname.replace(/^\/app(?=\/|$)/, '') || '/'
  if (unavailable && (!allowed(data, path) || path === '/' || path === '/staff-home')) {
    return unavailable
  }

  if (errorState?.kind === 'forbidden') {
    return (
      <BoundaryStateCard
        testId="staff-boundary-forbidden"
        badge="HTTP 403"
        badgeColor="red"
        title="暂未分配后台权限"
        description="你的账号暂未分配后台权限，请联系超级管理员在「员工权限管理（Staff Access）」中为你配置后重试。"
        logoutError={logoutError}
      >
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          <ArrowRightOnRectangle className="h-4 w-4" />
          {signingOut ? '退出中…' : '安全退出'}
        </Button>
        <a
          href={DEFAULT_LOGIN_PATH}
          className="text-ui-fg-interactive hover:underline text-sm font-medium"
        >
          返回登录页
        </a>
      </BoundaryStateCard>
    )
  }

  if (!data) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center p-8" data-testid="staff-boundary-loading">
        <div className="flex items-center gap-2 text-sm text-ui-fg-subtle">
          <ShieldCheck className="h-4 w-4" />
          <Text size="small">正在校验员工后台权限…</Text>
        </div>
      </div>
    )
  }

  if (!data.grant?.enabled || !contextValue) {
    return (
      <BoundaryStateCard
        testId="staff-boundary-disabled"
        badge="未授权"
        badgeColor="red"
        title="暂未分配后台权限"
        description="你的账号暂未分配后台权限或已被停用，请联系超级管理员在「员工权限管理（Staff Access）」中启用并分配页面。"
        logoutError={logoutError}
      >
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          <ArrowRightOnRectangle className="h-4 w-4" />
          {signingOut ? '退出中…' : '安全退出'}
        </Button>
        <a
          href={DEFAULT_LOGIN_PATH}
          className="text-ui-fg-interactive hover:underline text-sm font-medium"
        >
          返回登录页
        </a>
      </BoundaryStateCard>
    )
  }

  const landing = defaultLanding(data)
  if (path === '/' || path === '/staff-home') {
    if (allowed(data, landing.path)) return <Navigate to={landing.path} replace />
    return (
      <BoundaryStateCard
        testId="staff-boundary-no-pages"
        badge="无可用页面"
        badgeColor="grey"
        title="未分配可访问的后台页面"
        description="你的账号暂未分配任何后台页面，请联系超级管理员配置权限。"
        logoutError={logoutError}
      >
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          <ArrowRightOnRectangle className="h-4 w-4" />
          {signingOut ? '退出中…' : '安全退出'}
        </Button>
      </BoundaryStateCard>
    )
  }

  if (!allowed(data, path)) {
    return (
      <BoundaryStateCard
        testId="staff-boundary-page-denied"
        badge="页面无权限"
        badgeColor="red"
        title="当前页面未授权访问"
        description="你的账号尚未获得该页面的访问权限。如需使用请联系超级管理员。"
        logoutError={logoutError}
      >
        {allowed(data, landing.path) && (
          <Link
            to={landing.path}
            className="text-ui-fg-interactive hover:underline text-sm font-medium"
          >
            前往 {landing.label}
          </Link>
        )}
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          <ArrowRightOnRectangle className="h-4 w-4" />
          {signingOut ? '退出中…' : '安全退出'}
        </Button>
      </BoundaryStateCard>
    )
  }

  // Keep drafts through a temporary outage, but never across login identities.
  return (
    <Access.Provider key={identityKey} value={contextValue}>
      {children}
      {unavailable && <UnavailableOverlay>{unavailable}</UnavailableOverlay>}
    </Access.Provider>
  )
}

export function StaffNav({ component: Component, ...props }: any) {
  const access = useContext(Access)
  const hidden = (to: string) =>
    ['/promotions', '/campaigns', '/price-lists', '/staff-home', '/order-management', '/legacy-orders'].some(
      p => to === p || to?.startsWith(p + '/')
    )
  if (hidden(props.to)) return null
  if (!allowed(access, props.to)) return null
  return (
    <Component
      {...props}
      items={props.items?.filter((item: any) => !hidden(item.to) && allowed(access, item.to))}
    />
  )
}

export function useStaffAccess(): StaffAccessContextValue | null {
  return useContext(Access)
}
