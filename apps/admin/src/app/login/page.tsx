'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Info,
  KeyRound,
  Lock,
  Mail,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { StaffIamPublicConfig } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { sanitizeReturnTo } from '@/lib/bff/cookies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'

function FeishuIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M4.2 5.4L12.6 10.6L19.8 6.9C20.2 6.7 20.6 7.1 20.4 7.5L15.8 16.9C15.1 18.3 13.4 19 11.9 18.4L4.4 15.3C3.7 15 3.4 14.2 3.7 13.5L5.2 9.9L3.5 6.4C3.2 5.8 3.7 5.1 4.2 5.4Z"
        fill="currentColor"
      />
      <path
        d="M12.6 10.6L19.6 11.4C20.1 11.5 20.3 12.1 19.9 12.4L14.5 16.7L12.6 10.6Z"
        fill="currentColor"
        fillOpacity="0.65"
      />
    </svg>
  )
}

function LoginFormContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { locale, toggleLocale, t } = useAdminI18n()

  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)
  const [pendingAccess, setPendingAccess] = React.useState(false)
  const [passwordDisabledNotice, setPasswordDisabledNotice] = React.useState(false)
  const [emergencyOpen, setEmergencyOpen] = React.useState(false)
  const [iamConfig, setIamConfig] = React.useState<StaffIamPublicConfig | null>(null)
  const [configLoaded, setConfigLoaded] = React.useState(false)

  const returnTo = sanitizeReturnTo(searchParams.get('returnTo'), '/')
  const iamError = searchParams.get('iam_error')

  React.useEffect(() => {
    let active = true
    adminApi
      .getIamConfig()
      .then(cfg => {
        if (active) {
          setIamConfig(cfg)
          setConfigLoaded(true)
        }
      })
      .catch(() => {
        if (active) {
          setIamConfig({
            enabled: false,
            console_iam_enabled: false,
            password_login_enabled: true,
            legacy_feishu_enabled: false,
            start_path: '/auth/staff/iam/start',
            logout_path: '/auth/staff/iam/logout',
          })
          setConfigLoaded(true)
        }
      })
    return () => {
      active = false
    }
  }, [])

  const iamErrorCopy = React.useMemo(() => {
    if (!iamError || iamError === 'access_pending') return null
    switch (iamError) {
      case 'access_denied':
        return {
          title: t('访问被拒绝 · Access Denied', 'Access Denied'),
          description: t(
            '365D IAM 登录被拒绝或当前账号无权访问后台，请确认飞书账号或联系超级管理员。',
            '365D IAM sign-in was denied or your account is not authorized for the console. Please verify your Feishu account or contact a superadmin.'
          ),
        }
      case 'invalid_state':
        return {
          title: t('登录校验已失效 · Invalid State', 'Invalid Login State'),
          description: t(
            '登录会话状态校验失败或已过期，请重新点击下方按钮发起 365D IAM 登录。',
            'The login state verification failed or expired. Please start 365D IAM sign-in again below.'
          ),
        }
      case 'iam_unavailable':
        return {
          title: t('365D IAM 服务暂不可用', '365D IAM Unavailable'),
          description: t(
            '365D IAM 认证服务暂时不可达，请稍后重试或联系系统管理员。',
            '365D IAM authentication service is temporarily unreachable. Please try again later or contact an administrator.'
          ),
        }
      default:
        return {
          title: t('365D IAM 登录未完成', '365D IAM Sign-In Incomplete'),
          description: t(
            '365D IAM（飞书）登录未能完成，请重试或联系超级管理员。',
            '365D IAM (Feishu) sign-in did not complete. Please retry or contact a superadmin.'
          ),
        }
    }
  }, [iamError, t])

  const showPendingAlert = pendingAccess || iamError === 'access_pending'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMsg(null)
    setPendingAccess(false)
    setPasswordDisabledNotice(false)
    if (!email.trim() || !password) {
      setErrorMsg(t('请输入邮箱和密码。', 'Please enter your email and password.'))
      return
    }
    setSubmitting(true)
    try {
      await adminApi.login(email.trim(), password)
      router.replace(returnTo)
      router.refresh()
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.code === 'PASSWORD_LOGIN_DISABLED') {
          setPasswordDisabledNotice(true)
        } else if (err.code === 'ADMIN_ACCESS_PENDING') {
          setPendingAccess(true)
        } else {
          setErrorMsg(err.message)
        }
      } else {
        setErrorMsg(t('登录请求失败，请检查网络连接。', 'Login failed. Please check connectivity.'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const showIamLogin = Boolean(iamConfig?.console_iam_enabled || iamConfig?.enabled)
  const showPasswordLogin = iamConfig?.password_login_enabled === true

  const iamStartHref = React.useMemo(() => {
    const params = new URLSearchParams()
    if (returnTo && returnTo !== '/') {
      params.set('returnTo', returnTo)
    } else {
      params.set('returnTo', '/')
    }
    return `/api/auth/iam/start?${params.toString()}`
  }, [returnTo])

  const passwordFormNode = (
    <form onSubmit={handleSubmit} className="space-y-3.5" data-testid="login-form">
      <div className="space-y-1.5">
        <Label htmlFor="login-email">{t('管理员邮箱', 'Admin Email')}</Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            placeholder="staff@365d4u.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="pl-9"
            disabled={submitting}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="login-password">{t('密码', 'Password')}</Label>
        <div className="relative">
          <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            placeholder="••••••••"
            value={password}
            onChange={e => setPassword(e.target.value)}
            className="pl-9"
            disabled={submitting}
          />
        </div>
      </div>

      <Button
        type="submit"
        variant={showIamLogin ? 'outline' : 'default'}
        className={
          showIamLogin
            ? 'w-full h-10 border-zinc-300 text-foreground hover:bg-zinc-100'
            : 'w-full h-10 bg-[#18181b] hover:bg-zinc-800 text-white'
        }
        disabled={submitting}
        data-testid="login-submit"
      >
        {submitting
          ? t('正在验证登录...', 'Signing in...')
          : showIamLogin
            ? t('使用应急密码登录', 'Sign in with Emergency Password')
            : t('登录运营台', 'Sign in to Console')}
      </Button>
    </form>
  )

  return (
    <div className="min-h-screen w-full bg-[#fafafa] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 flex-col items-center justify-center rounded-lg bg-[#18181b] text-[10px] font-bold leading-none text-white tracking-tight">
              <span>365</span>
              <span>D4U</span>
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">
                {t('365D4U 运营台', '365D4U Console')}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t('独立后台 IAM · Headless Console', 'Standalone Staff IAM · Headless Console')}
              </div>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleLocale}
            data-testid="login-locale-toggle"
            className="h-8 px-2.5 text-xs"
          >
            {locale === 'zh-CN' ? 'EN' : '中文'}
          </Button>
        </div>

        <Card className="bg-white shadow-xs">
          <CardHeader className="space-y-1">
            <CardTitle className="text-lg">{t('员工身份登录', 'Staff Sign In')}</CardTitle>
            <CardDescription>
              {t(
                '登录 365D4U 独立运营控制台，管理定制履约、收款卡片与对账。',
                'Sign in to the standalone 365D4U console to manage custom orders, payment cards, and reconciliation.'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {showPendingAlert && (
              <Alert variant="warning" data-testid="login-access-pending">
                <ShieldAlert className="h-4 w-4" />
                <AlertTitle>{t('权限待开通 · Admin Access Pending', 'Admin Access Pending')}</AlertTitle>
                <AlertDescription>
                  {t(
                    '已通过 365D IAM 认证，但尚未分配后台页面权限，请联系超级管理员在员工权限中开通。',
                    'Authenticated via 365D IAM, but no admin page permissions have been assigned yet. Please ask a superadmin to enable your access in Staff Permissions.'
                  )}
                </AlertDescription>
              </Alert>
            )}

            {iamErrorCopy && (
              <Alert variant="destructive" data-testid="login-iam-error">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{iamErrorCopy.title}</AlertTitle>
                <AlertDescription>{iamErrorCopy.description}</AlertDescription>
              </Alert>
            )}

            {passwordDisabledNotice && (
              <Alert variant="warning" data-testid="login-password-disabled">
                <Info className="h-4 w-4" />
                <AlertTitle>
                  {t('当前已关闭邮箱密码登录', 'Password Login Disabled')}
                </AlertTitle>
                <AlertDescription>
                  {t(
                    '后端已启用统一 365D IAM 认证并关闭密码登录（PASSWORD_LOGIN_DISABLED），请使用上方 365D IAM（飞书）入口登录。',
                    'Email/password login is disabled while Staff IAM is active (PASSWORD_LOGIN_DISABLED). Use 365D IAM (Feishu) sign-in above.'
                  )}
                </AlertDescription>
              </Alert>
            )}

            {errorMsg && (
              <Alert variant="destructive" data-testid="login-error-alert">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{t('登录失败', 'Sign In Failed')}</AlertTitle>
                <AlertDescription>{errorMsg}</AlertDescription>
              </Alert>
            )}

            {!configLoaded ? (
              <div className="space-y-3 py-2" data-testid="login-config-loading">
                <Skeleton className="h-11 w-full rounded-md" />
                <Skeleton className="h-4 w-3/4 mx-auto rounded-md" />
              </div>
            ) : (
              <>
                {showIamLogin && (
                  <div className="space-y-2.5" data-testid="login-feishu-iam-section">
                    <Button
                      asChild
                      className="w-full h-11 bg-[#18181b] hover:bg-zinc-800 text-white font-medium"
                    >
                      <a
                        href={iamStartHref}
                        data-testid="login-feishu-iam-link"
                        className="flex items-center justify-center gap-2.5"
                      >
                        <FeishuIcon className="h-4 w-4 shrink-0" />
                        <span>
                          {t('使用 365D IAM（飞书）登录', 'Sign in with 365D IAM (Feishu)')}
                        </span>
                      </a>
                    </Button>
                    <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <span>
                        {t(
                          '后台人员独立 365D IAM 认证 · 与商城客户账号完全隔离',
                          'Dedicated 365D IAM staff auth · Completely isolated from storefront accounts'
                        )}
                      </span>
                    </div>
                  </div>
                )}

                {showIamLogin && showPasswordLogin && (
                  <div className="pt-1" data-testid="login-emergency-password-section">
                    <Separator className="mb-3" />
                    <Collapsible open={emergencyOpen} onOpenChange={setEmergencyOpen}>
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          data-testid="login-emergency-password-toggle"
                          className="flex w-full items-center justify-between rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
                            <span>
                              {t(
                                '应急管理员密码登录（仅限排障）',
                                'Emergency Admin Password Login (Troubleshooting Only)'
                              )}
                            </span>
                          </span>
                          {emergencyOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                          )}
                        </button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="pt-3.5">
                        {passwordFormNode}
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                )}

                {!showIamLogin && showPasswordLogin && passwordFormNode}

                {!showPasswordLogin && (
                  <Alert data-testid="login-password-hidden-notice">
                    <Info className="h-4 w-4" />
                    <AlertTitle>{t('仅启用 365D IAM 登录', '365D IAM Sign-In Only')}</AlertTitle>
                    <AlertDescription>
                      {t(
                        '当前环境已关闭应急密码登录，请使用上方 365D IAM（飞书）入口完成员工认证。',
                        'Emergency password login is disabled in this environment. Use 365D IAM (Feishu) above to sign in.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[11px] text-muted-foreground">
          {t(
            '独立员工会话通过服务端 HttpOnly Cookie 安全托管，绝不复用商城客户登录态。',
            'Staff sessions are isolated in server-side HttpOnly cookies via Next.js BFF and never share storefront customer state.'
          )}
        </p>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <React.Suspense
      fallback={
        <div className="min-h-screen w-full bg-[#fafafa] flex items-center justify-center text-sm text-muted-foreground">
          Loading...
        </div>
      }
    >
      <LoginFormContent />
    </React.Suspense>
  )
}
