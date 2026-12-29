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
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import { withBasePath } from '@/lib/base-path'
import { ADMIN_BRAND_ASSETS, ADMIN_BRAND_LOGO_INTRINSIC_SIZE } from '@/lib/brand-assets'
import type { StaffIamPublicConfig } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { useTheme } from '@/lib/theme-context'
import { sanitizeReturnTo } from '@/lib/bff/cookies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { PreferencesMenu } from '@/components/layout/preferences-menu'

/**
 * Official Feishu / Lark folded-wing multi-color brand mark (#00D6B9 / #3370FF / #1456F0).
 */
function FeishuLogoIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      data-testid="login-feishu-brand-icon"
    >
      <path
        d="M12.9238 12.8029C12.9427 12.784 12.9616 12.7682 12.9806 12.7493C13.0184 12.7146 13.0563 12.6767 13.091 12.6389L13.1667 12.5631L13.397 12.336L14.7315 11.0173L15.0659 10.686C15.129 10.6229 15.1952 10.563 15.2615 10.5031C15.3845 10.3926 15.5076 10.2854 15.6369 10.1813C15.7536 10.0866 15.8767 9.99514 15.9997 9.9068C16.1732 9.78376 16.3499 9.67019 16.5329 9.55977C16.7127 9.45251 16.8957 9.35471 17.085 9.26322C17.2616 9.17804 17.4415 9.09917 17.6276 9.02661C17.7317 8.9856 17.8326 8.94774 17.9399 8.91304C17.9935 8.89411 18.044 8.87834 18.0977 8.86256C17.6276 7.00439 16.7632 5.3008 15.5991 3.84959C15.3719 3.56566 15.0249 3.40161 14.6589 3.40161H5.0084C4.83489 3.40161 4.76233 3.6256 4.90114 3.72656C8.18528 6.13997 10.9236 9.24114 12.9017 12.825C12.908 12.8187 12.9175 12.8124 12.9238 12.8029Z"
        fill="#00D6B9"
      />
      <path
        d="M9.09696 21.2986C14.0815 21.2986 18.4225 18.5476 20.6877 14.4843C20.7666 14.3423 20.8454 14.1972 20.918 14.052C20.8044 14.2729 20.6751 14.4811 20.5394 14.6767C20.4889 14.7461 20.4385 14.8155 20.388 14.8818C20.3217 14.9669 20.2555 15.049 20.1861 15.1278C20.1324 15.1909 20.0757 15.2509 20.0189 15.3108C19.9021 15.4307 19.7823 15.5474 19.6561 15.6547C19.5867 15.7146 19.5141 15.7714 19.4415 15.8282C19.3564 15.8944 19.268 15.9575 19.1797 16.0143C19.1229 16.0522 19.0661 16.09 19.0093 16.1247C18.9494 16.1626 18.8895 16.1973 18.8264 16.232C18.7002 16.3014 18.574 16.3645 18.4446 16.4245C18.3311 16.4749 18.2175 16.5223 18.1008 16.5633C17.9746 16.6106 17.8452 16.6516 17.7159 16.6863C17.5234 16.7399 17.3247 16.7809 17.1259 16.8125C16.9808 16.8346 16.8357 16.8504 16.6874 16.863C16.5328 16.8724 16.3751 16.8787 16.2173 16.8756C16.0438 16.8724 15.8703 16.863 15.6936 16.844C15.5643 16.8314 15.435 16.8125 15.3056 16.7873C15.192 16.7683 15.0785 16.7431 14.9649 16.7178C14.9049 16.7021 14.845 16.6895 14.7851 16.6737C14.6179 16.6295 14.4538 16.5822 14.2898 16.5349C14.2077 16.5096 14.1257 16.4875 14.0437 16.4623C13.9206 16.4245 13.7976 16.3897 13.6777 16.3519C13.5768 16.3203 13.479 16.2888 13.378 16.2572C13.2834 16.2257 13.1887 16.1942 13.0941 16.1626C13.031 16.1405 12.9647 16.1184 12.9016 16.0964C12.8228 16.0711 12.7471 16.0427 12.6682 16.0143C12.6114 15.9954 12.5578 15.9765 12.501 15.9544C12.3906 15.9134 12.2802 15.8755 12.1729 15.8345C12.1098 15.8093 12.0467 15.7872 11.9836 15.7619C11.8984 15.7304 11.8132 15.6957 11.7312 15.6641C11.6429 15.6294 11.5514 15.5947 11.4631 15.5569C11.4063 15.5348 11.3463 15.5096 11.2895 15.4875C11.217 15.4591 11.1476 15.4275 11.075 15.3991C11.0214 15.3771 10.9646 15.3518 10.911 15.3297C10.8542 15.3045 10.7974 15.2793 10.7406 15.254C10.6901 15.2319 10.6428 15.2099 10.5923 15.1878C10.5482 15.1688 10.5008 15.1468 10.4567 15.1278C10.4094 15.1057 10.3652 15.0868 10.3179 15.0647C10.2705 15.0427 10.2232 15.0206 10.1759 14.9985C10.116 14.9701 10.056 14.9417 9.99608 14.9165C9.93299 14.8881 9.87304 14.8565 9.80995 14.8281C9.7437 14.7966 9.67745 14.765 9.6112 14.7303C9.55441 14.7019 9.49762 14.6735 9.44084 14.6483C6.45324 13.1592 3.80321 11.1717 1.54438 8.76145C1.43081 8.64157 1.23206 8.72044 1.23206 8.88449L1.23836 18.0933C1.23836 18.494 1.43712 18.8726 1.77153 19.0934C3.86631 20.4878 6.38699 21.2986 9.09696 21.2986Z"
        fill="#3370FF"
      />
      <path
        d="M23.7322 9.29488C22.7226 8.79642 21.5838 8.5188 20.3818 8.5188C19.6688 8.5188 18.9747 8.6166 18.3217 8.80273C18.246 8.82481 18.1703 8.8469 18.0977 8.86898C18.0441 8.88476 17.9905 8.90368 17.94 8.91946C17.8359 8.95416 17.7318 8.99202 17.6276 9.03303C17.4447 9.10559 17.2617 9.18446 17.085 9.26964C16.8957 9.36113 16.7128 9.45893 16.5329 9.56619C16.35 9.67345 16.1701 9.79018 15.9998 9.91322C15.8767 10.0016 15.7569 10.093 15.637 10.1877C15.5076 10.2918 15.3846 10.3991 15.2616 10.5095C15.1953 10.5694 15.1322 10.6325 15.066 10.6925L14.7315 11.0206L13.3939 12.3424L13.1636 12.5696L13.0879 12.6453C13.05 12.6831 13.0122 12.7178 12.9775 12.7557C12.9586 12.7746 12.9396 12.7904 12.9207 12.8093C12.8923 12.8377 12.8639 12.863 12.8355 12.8882C12.804 12.9166 12.7724 12.9481 12.7409 12.9765C11.9143 13.7368 10.9931 14.3899 9.99304 14.923C10.053 14.9514 10.1129 14.9798 10.1729 15.0051C10.2202 15.0271 10.2675 15.0492 10.3148 15.0713C10.359 15.0934 10.4063 15.1123 10.4536 15.1344C10.4978 15.1533 10.5451 15.1754 10.5893 15.1943C10.6398 15.2164 10.6871 15.2385 10.7376 15.2606C10.7944 15.2858 10.8511 15.3111 10.9079 15.3363C10.9616 15.3584 11.0184 15.3836 11.072 15.4057C11.1445 15.4373 11.2139 15.4657 11.2865 15.4941C11.3433 15.5193 11.4032 15.5414 11.46 15.5635C11.5484 15.5982 11.6367 15.636 11.7282 15.6707C11.8134 15.7023 11.8954 15.737 11.9806 15.7685C12.0437 15.7938 12.1068 15.8158 12.1699 15.8411C12.2803 15.8821 12.3875 15.9231 12.498 15.961C12.5547 15.9799 12.6084 16.002 12.6652 16.0209C12.744 16.0493 12.8197 16.0745 12.8986 16.1029C12.9617 16.125 13.028 16.1471 13.0911 16.1692C13.1857 16.2007 13.2803 16.2323 13.375 16.2638C13.4728 16.2954 13.5737 16.3269 13.6747 16.3585C13.7977 16.3963 13.9176 16.4342 14.0406 16.4689C14.1227 16.4941 14.2047 16.5162 14.2867 16.5414C14.4508 16.5888 14.618 16.6361 14.782 16.6803C14.842 16.696 14.9019 16.7118 14.9618 16.7244C15.0754 16.7528 15.189 16.7749 15.3026 16.7938C15.4319 16.8159 15.5613 16.8348 15.6906 16.8506C15.8673 16.8695 16.0408 16.8822 16.2143 16.8822C16.372 16.8853 16.5298 16.879 16.6844 16.8695C16.8326 16.8601 16.9778 16.8412 17.1229 16.8191C17.3248 16.7875 17.5204 16.7465 17.7128 16.6929C17.8422 16.6582 17.9715 16.6172 18.0977 16.5698C18.2144 16.5257 18.328 16.4815 18.4416 16.4279C18.5709 16.3679 18.7003 16.3048 18.8233 16.2354C18.8833 16.2007 18.9464 16.166 19.0063 16.1282C19.0631 16.0935 19.1199 16.0556 19.1767 16.0178C19.265 15.9578 19.3533 15.8947 19.4385 15.8316C19.5111 15.7748 19.5836 15.718 19.653 15.6581C19.7792 15.5508 19.8991 15.4341 20.0158 15.3142C20.0726 15.2543 20.1294 15.1943 20.183 15.1313C20.2524 15.0524 20.3187 14.9704 20.3849 14.8852C20.4354 14.8189 20.4859 14.7495 20.5364 14.6801C20.672 14.4845 20.7982 14.2763 20.9118 14.0586L21.0411 13.7999L22.2084 11.4748L22.2053 11.4812C22.5807 10.6578 23.1012 9.91953 23.7322 9.29488Z"
        fill="#1456F0"
      />
    </svg>
  )
}

function FeishuBadge() {
  return (
    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.16)] dark:bg-transparent dark:shadow-none">
      <FeishuLogoIcon className="h-4 w-4" />
    </span>
  )
}

export function LoginForm({ iamConfig }: { iamConfig: StaffIamPublicConfig | null }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { t } = useAdminI18n()
  const { resolvedTheme } = useTheme()

  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)
  const [pendingAccess, setPendingAccess] = React.useState(false)
  const [passwordDisabledNotice, setPasswordDisabledNotice] = React.useState(false)
  const [emergencyOpen, setEmergencyOpen] = React.useState(false)
  // Password submission requires the client-side JSON handler.
  const [hydrated, setHydrated] = React.useState(false)
  React.useEffect(() => setHydrated(true), [])

  const returnTo = sanitizeReturnTo(searchParams.get('returnTo'), '/')
  const iamError = searchParams.get('iam_error')
  const ssoError = searchParams.get('sso_error')

  const iamErrorCopy = React.useMemo(() => {
    if (!iamError || iamError === 'access_pending') return null
    switch (iamError) {
      case 'access_denied':
        return {
          title: t('访问被拒绝', 'Access Denied'),
          description: t(
            '365D IAM 登录被拒绝或当前账号无权访问后台，请确认飞书账号或联系超级管理员。',
            '365D IAM sign-in was denied or your account is not authorized for the console. Please verify your Feishu account or contact a superadmin.'
          ),
        }
      case 'invalid_state':
        return {
          title: t('登录校验已失效', 'Invalid Login State'),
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
  const showSsoErrorAlert = ssoError === '1'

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

  // Strictly gate clickable 365D IAM console button on `console_iam_enabled === true` (never fall back to global `enabled`)
  const showConsoleIamButton = iamConfig?.console_iam_enabled === true
  const showConsoleIamUnconfiguredWarning =
    iamConfig?.enabled === true && iamConfig?.console_iam_enabled !== true
  const showPasswordLogin = iamConfig?.password_login_enabled === true
  const showLegacyFeishuButton = Boolean(iamConfig?.legacy_feishu_enabled && !iamConfig.enabled)
  const noLoginMethodsAvailable = !showConsoleIamButton && !showPasswordLogin

  const brandLogoSrc =
    resolvedTheme === 'dark' ? ADMIN_BRAND_ASSETS.logoLight : ADMIN_BRAND_ASSETS.logoDark

  const subtitle = showConsoleIamButton || showLegacyFeishuButton
    ? t('使用企业飞书账号验证身份后进入', 'Verify your company Feishu account to continue')
    : showPasswordLogin
      ? t('使用管理员账号密码进入运营台', 'Enter your administrator credentials to continue')
      : null

  const iamStartHref = React.useMemo(() => {
    const params = new URLSearchParams()
    params.set('returnTo', returnTo || '/')
    return withBasePath(`/api/auth/iam/start?${params.toString()}`)
  }, [returnTo])

  const passwordFormNode = (
    <form method="post" onSubmit={handleSubmit} className="space-y-4" data-testid="login-form">
      <div className="space-y-1.5">
        <Label
          htmlFor="login-email"
          className="text-[12.5px] font-medium text-[#44403c] dark:text-foreground"
        >
          {t('管理员邮箱', 'Admin Email')}
        </Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a8a29e] dark:text-muted-foreground" />
          <Input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            placeholder="staff@365d4u.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="h-10 rounded-lg border-[#e7e5e4] bg-white pl-9 text-[13.5px] text-[#0b0b0b] shadow-none placeholder:text-[#a8a29e] focus-visible:border-[#0b0b0b] focus-visible:ring-[#0b0b0b]/10 dark:border-input dark:bg-background dark:text-foreground"
            disabled={!hydrated || submitting}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label
          htmlFor="login-password"
          className="text-[12.5px] font-medium text-[#44403c] dark:text-foreground"
        >
          {t('密码', 'Password')}
        </Label>
        <div className="relative">
          <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a8a29e] dark:text-muted-foreground" />
          <Input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            placeholder="••••••••"
            value={password}
            onChange={e => setPassword(e.target.value)}
            className="h-10 rounded-lg border-[#e7e5e4] bg-white pl-9 text-[13.5px] text-[#0b0b0b] shadow-none placeholder:text-[#a8a29e] focus-visible:border-[#0b0b0b] focus-visible:ring-[#0b0b0b]/10 dark:border-input dark:bg-background dark:text-foreground"
            disabled={!hydrated || submitting}
          />
        </div>
      </div>

      <Button
        type="submit"
        variant={showConsoleIamButton ? 'outline' : 'default'}
        className={
          showConsoleIamButton
            ? 'h-10 w-full rounded-lg border-[#d6d3d1] bg-white font-medium text-[#0b0b0b] shadow-none hover:bg-[#fafaf9] dark:border-border dark:bg-background dark:text-foreground dark:hover:bg-accent'
            : 'h-11 w-full rounded-xl bg-[#0b0b0b] font-medium text-white shadow-none hover:bg-[#1f1f1f] active:scale-[0.995] transition-all dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90'
        }
        disabled={!hydrated || submitting}
        data-testid="login-submit"
      >
        {submitting
          ? t('正在验证登录...', 'Signing in...')
          : showConsoleIamButton
            ? t('使用应急密码登录', 'Sign in with Emergency Password')
            : t('登录运营台', 'Sign in to Console')}
      </Button>
    </form>
  )

  return (
    <div className="min-h-screen w-full bg-[#ffffff] dark:bg-background flex flex-col items-center justify-center px-5 py-10 sm:py-14">
      <div className="w-full max-w-[416px] space-y-6">
        <header className="flex items-center justify-between px-1">
          <div className="flex items-center gap-3.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={brandLogoSrc}
              alt="365D4U"
              width={ADMIN_BRAND_LOGO_INTRINSIC_SIZE.width}
              height={ADMIN_BRAND_LOGO_INTRINSIC_SIZE.height}
              decoding="async"
              data-testid="login-brand-logo"
              className="block h-[36px] w-auto object-contain select-none"
            />
            <span
              aria-hidden="true"
              className="h-5 w-px bg-[#e7e5e4] dark:bg-border"
            />
            <span className="text-[13px] font-medium tracking-[0.06em] text-[#57534e] dark:text-muted-foreground">
              {t('运营台', 'Admin Console')}
            </span>
          </div>
          <PreferencesMenu
            triggerClassName="h-9 w-9 rounded-lg border border-transparent text-[#78716c] hover:border-[#e7e5e4] hover:bg-[#fafaf9] hover:text-[#0b0b0b] dark:text-muted-foreground dark:hover:border-border dark:hover:bg-accent dark:hover:text-foreground"
          />
        </header>

        <Card className="rounded-2xl border border-[#e7e5e4] bg-white shadow-[0_1px_2px_rgba(11,11,11,0.03),0_14px_36px_-16px_rgba(11,11,11,0.08)] dark:border-border dark:bg-card dark:shadow-none">
          <CardHeader className="space-y-1.5 px-7 pt-7 pb-5 sm:px-8 sm:pt-8 sm:pb-5">
            <CardTitle className="text-[19px] font-semibold tracking-[-0.015em] text-[#0b0b0b] dark:text-foreground">
              {t('员工身份登录', 'Staff Sign In')}
            </CardTitle>
            {subtitle && (
              <CardDescription className="text-[13px] leading-5 text-[#78716c] dark:text-muted-foreground">
                {subtitle}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-5 px-7 pt-0 pb-7 sm:px-8 sm:pb-8">
            {showPendingAlert && (
              <Alert variant="warning" data-testid="login-access-pending">
                <ShieldAlert className="h-4 w-4" />
                <AlertTitle>
                  {t('权限待开通', 'Admin Access Pending')}
                </AlertTitle>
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

            {showSsoErrorAlert && (
              <Alert variant="destructive" data-testid="login-sso-error">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{t('飞书登录受限', 'Feishu Sign-In Denied')}</AlertTitle>
                <AlertDescription>
                  {t(
                    '飞书账号尚未开通运营台访问权限，请联系管理员',
                    'Your Feishu account has not been granted access. Contact the administrator.'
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
                    '已启用飞书统一登录并关闭邮箱密码登录，请使用上方飞书入口登录。',
                    'Email/password login is disabled while Staff IAM is active. Use 365D IAM (Feishu) sign-in above.'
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

            {!iamConfig ? (
              <div className="space-y-3" data-testid="login-config-unavailable">
                <Alert variant="destructive" data-testid="login-config-error-alert">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>
                    {t('登录配置服务暂不可用', 'Authentication Config Unavailable')}
                  </AlertTitle>
                  <AlertDescription>
                    {t(
                      '暂时无法连接认证服务获取可用登录方式，请稍后点击下方按钮重试或联系系统管理员。',
                      'Unable to reach the authentication service to load sign-in options. Please retry below or contact an administrator.'
                    )}
                  </AlertDescription>
                </Alert>
                <Button
                  asChild
                  variant="outline"
                  className="h-10 w-full rounded-lg border-[#e7e5e4] text-[#0b0b0b] hover:bg-[#fafaf9] dark:border-border dark:text-foreground"
                >
                  <a
                    href={withBasePath(`/login?${searchParams.toString()}`)}
                    data-testid="login-config-retry-btn"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>{t('重试加载登录配置', 'Retry Loading Sign-In Config')}</span>
                  </a>
                </Button>
              </div>
            ) : (
              <>
                {showLegacyFeishuButton && (
                  <Button
                    asChild
                    className="h-12 w-full rounded-xl bg-[#0b0b0b] text-white shadow-none hover:bg-[#1f1f1f] active:scale-[0.995] transition-all font-medium dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
                  >
                    <a
                      href="/api/staff/feishu/start?target=admin"
                      data-testid="login-feishu-admin"
                      className="flex items-center justify-center gap-2.5"
                    >
                      <FeishuBadge />
                      <span className="text-[14px] tracking-[0.01em]">
                        {t('使用飞书登录', 'Sign in with Feishu')}
                      </span>
                    </a>
                  </Button>
                )}

                {showConsoleIamButton && (
                  <div data-testid="login-feishu-iam-section">
                    <Button
                      asChild
                      className="h-12 w-full rounded-xl bg-[#0b0b0b] text-white shadow-none hover:bg-[#1f1f1f] active:scale-[0.995] transition-all font-medium dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
                    >
                      <a
                        href={iamStartHref}
                        data-testid="login-feishu-iam-link"
                        className="flex items-center justify-center gap-2.5"
                      >
                        <FeishuBadge />
                        <span className="text-[14px] tracking-[0.01em]">
                          {t('使用 365D IAM（飞书）登录', 'Sign in with 365D IAM (Feishu)')}
                        </span>
                      </a>
                    </Button>
                  </div>
                )}

                {showConsoleIamUnconfiguredWarning && (
                  <Alert variant="warning" data-testid="login-console-iam-unconfigured">
                    <ShieldAlert className="h-4 w-4" />
                    <AlertTitle>
                      {t(
                        '365D IAM 独立运营台尚未完成配置',
                        '365D IAM Standalone Console Not Configured'
                      )}
                    </AlertTitle>
                    <AlertDescription>
                      {t(
                        '365D IAM 独立运营台登录尚未完成配置，请联系超级管理员检查后台配置。',
                        '365D IAM standalone console sign-in is not configured yet. Please contact a superadmin to check console settings.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {showConsoleIamButton && showPasswordLogin && (
                  <div className="pt-0.5" data-testid="login-emergency-password-section">
                    <Separator className="mb-4 bg-[#eceae6] dark:bg-border" />
                    <Collapsible open={emergencyOpen} onOpenChange={setEmergencyOpen}>
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          data-testid="login-emergency-password-toggle"
                          className="flex w-full items-center justify-between rounded-xl border border-[#e7e5e4] bg-[#fafaf9] px-3.5 py-2.5 text-[12.5px] font-medium text-[#57534e] transition-colors hover:border-[#d6d3d1] hover:bg-[#f5f5f4] hover:text-[#0b0b0b] dark:border-border dark:bg-muted/50 dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <KeyRound className="h-3.5 w-3.5 text-[#a8a29e] dark:text-muted-foreground" />
                            <span>
                              {t(
                                '应急管理员密码登录（仅限排障）',
                                'Emergency Admin Password Login (Troubleshooting Only)'
                              )}
                            </span>
                          </span>
                          {emergencyOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-[#a8a29e] dark:text-muted-foreground" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-[#a8a29e] dark:text-muted-foreground" />
                          )}
                        </button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="pt-4">
                        {passwordFormNode}
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                )}

                {!showConsoleIamButton && showPasswordLogin && passwordFormNode}

                {showConsoleIamButton && !showPasswordLogin && (
                  <Alert
                    className="border-[#e7e5e4] bg-[#fafaf9] text-[#57534e] dark:border-border dark:bg-muted/50 dark:text-muted-foreground"
                    data-testid="login-password-hidden-notice"
                  >
                    <Info className="h-4 w-4" />
                    <AlertDescription>
                      {t(
                        '当前仅支持 365D IAM（飞书）登录。',
                        '365D IAM (Feishu) sign-in only.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {noLoginMethodsAvailable && (
                  <Alert variant="destructive" data-testid="login-no-methods-available">
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>
                      {t('当前无可用登录方式', 'No Sign-In Methods Available')}
                    </AlertTitle>
                    <AlertDescription>
                      {t(
                        '当前运营台尚未启用任何可用登录方式，请联系超级管理员检查 IAM 与应急登录配置。',
                        'No sign-in methods are currently available for this console. Please contact a superadmin to verify IAM and fallback login settings.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <p className="text-center text-[11px] tracking-[0.06em] text-[#a8a29e] dark:text-muted-foreground/70">
          {t('365D4U · 内部运营台', '365D4U · Internal Console')}
        </p>
      </div>
    </div>
  )
}
