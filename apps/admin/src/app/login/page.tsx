'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowUpRight, Lock, Mail, ShieldAlert } from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { StaffIamPublicConfig } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { sanitizeReturnTo } from '@/lib/bff/cookies'
import { getPublicMedusaAdminUrl } from '@/lib/bff/config'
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
  const [iamConfig, setIamConfig] = React.useState<StaffIamPublicConfig | null>(null)

  const returnTo = sanitizeReturnTo(searchParams.get('returnTo'), '/')
  const iamError = searchParams.get('iam_error')

  React.useEffect(() => {
    if (iamError === 'access_pending') {
      setPendingAccess(true)
    } else if (iamError) {
      setErrorMsg(
        t(
          '飞书 IAM 登录未完成，请重试或使用邮箱密码登录。',
          'Feishu IAM sign-in did not complete. Please retry or use email/password.'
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
        if (err.status === 403 || err.code === 'ADMIN_ACCESS_PENDING') {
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

  const medusaOrigin = React.useMemo(() => {
    try {
      return new URL(getPublicMedusaAdminUrl()).origin
    } catch {
      return 'http://localhost:9000'
    }
  }, [])

  const feishuIamHref = iamConfig?.enabled
    ? `${medusaOrigin}${iamConfig.start_path}?returnTo=${encodeURIComponent('/app/order-center')}`
    : null

  return (
    <div className="min-h-screen w-full bg-[#fafafa] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[400px] space-y-5">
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
            <CardTitle className="text-lg">
              {t('员工登录', 'Staff Sign In')}
            </CardTitle>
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
                    '您的员工账号已验证，但尚未分配运营台访问权限。请联系超级管理员在员工权限中启用账号与对应页面角色。',
                    'Your account is authenticated but has not been assigned console access yet. Ask a superadmin to enable your staff grant.'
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
              <>
                <Button asChild variant="outline" className="w-full h-10 justify-between">
                  <a href={feishuIamHref} rel="noreferrer">
                    <span className="font-medium">
                      {t('使用飞书 IAM 登录', 'Sign in with Feishu IAM')}
                    </span>
                    <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                  </a>
                </Button>
                <div className="relative flex items-center py-1">
                  <Separator className="flex-1" />
                  <span className="px-3 text-[11px] text-muted-foreground">
                    {t('或使用邮箱密码', 'or email & password')}
                  </span>
                  <Separator className="flex-1" />
                </div>
              </>
            )}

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
