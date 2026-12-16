'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowUpRight, Info, Lock, Mail, ShieldAlert } from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { StaffIamPublicConfig } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { sanitizeReturnTo } from '@/lib/bff/cookies'
import { resolveMedusaOrigin } from '@/lib/bff/config'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'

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
  const [iamConfig, setIamConfig] = React.useState<StaffIamPublicConfig | null>(null)

  const returnTo = sanitizeReturnTo(searchParams.get('returnTo'), '/')
  const iamError = searchParams.get('iam_error')

  React.useEffect(() => {
    if (iamError === 'access_pending') {
      setPendingAccess(true)
    } else if (iamError) {
      setErrorMsg(
        t(
          '飞书 IAM 登录未完成，请重试或联系管理员。',
          'Feishu IAM sign-in did not complete. Please retry or contact an administrator.'
        )
      )
    }
  }, [iamError, t])

  React.useEffect(() => {
    let active = true
    adminApi
      .getIamConfig()
      .then(cfg => {
        if (active) setIamConfig(cfg)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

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
        } else if (err.status === 403) {
          setErrorMsg(err.message)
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

  const medusaOrigin = React.useMemo(
    () => resolveMedusaOrigin(iamConfig?.medusa_admin_url),
    [iamConfig?.medusa_admin_url]
  )

  const feishuIamHref =
    iamConfig?.enabled && medusaOrigin
      ? `${medusaOrigin}${iamConfig.start_path}?returnTo=${encodeURIComponent('/app/order-center')}`
      : null

  const legacyFeishuHref =
    !iamConfig?.enabled && iamConfig?.legacy_feishu_enabled && medusaOrigin
      ? `${medusaOrigin}/app/login`
      : null

  const showPasswordForm = iamConfig === null ? true : iamConfig.password_login_enabled

  return (
    <div className="min-h-screen w-full bg-[#fafafa] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[410px] space-y-5">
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
              <div className="text-[11px] text-muted-foreground">Headless Console · shadcn/ui</div>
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
            <CardTitle className="text-lg">{t('员工登录', 'Staff Sign In')}</CardTitle>
            <CardDescription>
              {t(
                '登录 365D4U 无头运营控制台，管理定制履约、收款卡片与对账。',
                'Sign in to manage custom orders, payment cards, and finance reconciliation.'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {pendingAccess && (
              <Alert variant="warning" data-testid="login-access-pending">
                <ShieldAlert className="h-4 w-4" />
                <AlertTitle>{t('权限待开通 · Admin Access Pending', 'Admin Access Pending')}</AlertTitle>
                <AlertDescription>
                  {t(
                    '您的员工账号已验证，但尚未分配或启用运营台访问权限。请联系超级管理员配置角色与页面权限。',
                    'Your account is authenticated but has no active console grant yet. Ask a superadmin to enable your access.'
                  )}
                </AlertDescription>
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
                    '后端已启用统一飞书 IAM 认证并关闭密码登录（PASSWORD_LOGIN_DISABLED），请使用上方飞书入口登录。',
                    'Email/password login is disabled while Staff IAM is active (PASSWORD_LOGIN_DISABLED). Use Feishu IAM sign-in.'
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

            {feishuIamHref && (
              <div className="space-y-2" data-testid="login-feishu-iam-section">
                <Button asChild variant="outline" className="w-full h-10 justify-between">
                  <a href={feishuIamHref} rel="noreferrer" data-testid="login-feishu-iam-link">
                    <span className="font-medium">
                      {t('前往原生后台完成飞书 IAM 登录', 'Sign in with Feishu IAM (Native Admin)')}
                    </span>
                    <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                  </a>
                </Button>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {t(
                    '提示：当前飞书 IAM 回调指向原生 Medusa 后台（/app），尚未直连独立运营台回调。',
                    'Note: Feishu IAM currently completes callback on native Medusa Admin (/app) rather than returning directly to this console.'
                  )}
                </p>
              </div>
            )}

            {legacyFeishuHref && (
              <div className="space-y-2" data-testid="login-legacy-feishu-section">
                <Button asChild variant="outline" className="w-full h-10 justify-between">
                  <a href={legacyFeishuHref} rel="noreferrer">
                    <span className="font-medium">
                      {t('使用旧版飞书入口（原生后台）', 'Legacy Feishu Login (Native Admin)')}
                    </span>
                    <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                  </a>
                </Button>
              </div>
            )}

            {(feishuIamHref || legacyFeishuHref) && showPasswordForm && (
              <div className="relative flex items-center py-1">
                <Separator className="flex-1" />
                <span className="px-3 text-[11px] text-muted-foreground">
                  {t('或使用邮箱密码', 'or email & password')}
                </span>
                <Separator className="flex-1" />
              </div>
            )}

            {showPasswordForm ? (
              <form onSubmit={handleSubmit} className="space-y-4" data-testid="login-form">
                <div className="space-y-1.5">
                  <Label htmlFor="login-email">{t('工作邮箱', 'Work Email')}</Label>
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
                  className="w-full h-10 bg-[#18181b] hover:bg-zinc-800 text-white"
                  disabled={submitting}
                  data-testid="login-submit"
                >
                  {submitting
                    ? t('正在验证登录...', 'Signing in...')
                    : t('登录运营台', 'Sign in to Console')}
                </Button>
              </form>
            ) : (
              <Alert data-testid="login-password-hidden-notice">
                <Info className="h-4 w-4" />
                <AlertTitle>{t('仅启用飞书 IAM 登录', 'Feishu IAM Only')}</AlertTitle>
                <AlertDescription>
                  {t(
                    '当前后端已关闭密码登录（password_login_enabled=false），请点击上方飞书入口登录。',
                    'Password login is disabled on the backend (password_login_enabled=false). Use the Feishu sign-in entry above.'
                  )}
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[11px] text-muted-foreground">
          {t(
            '凭证仅通过服务端 HttpOnly Cookie 安全中转，不在浏览器暴露 Token。',
            'Credentials are isolated inside server-side HttpOnly cookies via Next.js BFF.'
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
