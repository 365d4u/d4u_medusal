import { useLocation } from 'react-router-dom'
import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Text } from '@medusajs/ui'
import { ArrowRightOnRectangle, ShieldCheck } from '@medusajs/icons'
import {
  buildIamStartUrl,
  fetchStaffIamConfig,
  navigateTopWindow,
  resolveIamErrorMessage,
  sanitizeStaffReturnTo,
  type StaffIamPublicConfig,
} from '../lib/staff-iam'

const FeishuLogin = () => {
  // Undefined while loading, null on failure, including failed retries.
  const [iamConfig, setIamConfig] = useState<StaffIamPublicConfig | null>()
  const [attempt, setAttempt] = useState(0)
  const [navigating, setNavigating] = useState(false)

  useEffect(() => {
    let active = true
    void fetchStaffIamConfig().then(cfg => {
      if (active) setIamConfig(cfg)
    })
    return () => {
      active = false
    }
  }, [attempt])

  const { search, state } = useLocation()
  const { iamError, hasLegacySsoError, returnTo } = useMemo(() => {
    const params = new URLSearchParams(search)
    // Medusa can redirect before StaffBoundary mounts. Its state.from omits the /app basename.
    const from = state?.from
    const previous = typeof from?.pathname === 'string' && from.pathname !== '/'
      ? `/app${from.pathname}${from.search || ''}${from.hash || ''}`
      : null
    return {
      iamError: resolveIamErrorMessage(params.get('iam_error')),
      hasLegacySsoError: params.has('sso_error'),
      returnTo: sanitizeStaffReturnTo(params.get('returnTo') ?? previous),
    }
  }, [search, state])

  if (!iamConfig) {
    return (
      <div className="mb-4 flex w-full flex-col gap-2">
        {iamError && (
          <Alert variant={iamError.variant} role="alert">
            <Text size="small" weight="plus">{iamError.title}</Text>
            <Text size="small">{iamError.message}</Text>
          </Alert>
        )}
        {iamConfig === undefined ? (
          <Text size="small" role="status">正在加载登录配置…</Text>
        ) : (
          <Alert variant="error" role="alert">
            <Text size="small">无法加载 365D IAM 登录配置，请检查网络后重试。</Text>
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => {
                setIamConfig(undefined)
                setAttempt(n => n + 1)
              }}
            >
              重试
            </Button>
          </Alert>
        )}
      </div>
    )
  }

  if (iamConfig.enabled) {
    const startHref = buildIamStartUrl(iamConfig.start_path, returnTo)
    const handleIamSignIn = () => {
      if (navigating) return
      setNavigating(true)
      navigateTopWindow(startHref)
    }

    return (
      <div
        className="border-ui-border-base bg-ui-bg-subtle mb-5 flex w-full flex-col gap-3 rounded-lg border p-4"
        data-testid="staff-iam-login-card"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="text-ui-fg-interactive h-4 w-4 shrink-0" />
            <Text size="small" weight="plus" className="text-ui-fg-base">
              365D 统一身份认证
            </Text>
          </div>
          <Badge color="blue" size="2xsmall">
            SSO
          </Badge>
        </div>

        {iamError && (
          <Alert variant={iamError.variant} role="alert" data-testid="staff-iam-error-alert">
            <div className="flex flex-col gap-1">
              <Text size="small" weight="plus">
                {iamError.title}
              </Text>
              <Text size="small">{iamError.message}</Text>
            </div>
          </Alert>
        )}

        <Button
          type="button"
          variant="primary"
          size="large"
          className="w-full"
          disabled={navigating}
          data-iam-start-url={startHref}
          onClick={handleIamSignIn}
        >
          <ArrowRightOnRectangle className="h-4 w-4" />
          {navigating ? '正在跳转至 365D IAM…' : '使用 365D IAM 登录（Sign in with 365D IAM）'}
        </Button>

        {!iamConfig.password_login_enabled ? (
          <Alert variant="info" data-testid="staff-iam-password-disabled-notice">
            <Text size="small">
              当前后台已启用 365D IAM 统一登录，账号密码登录已关闭，请通过上方按钮登录。
            </Text>
          </Alert>
        ) : (
          <Text size="xsmall" className="text-ui-fg-subtle text-center">
            仅在应急维护场景下可使用下方账号密码登录。
          </Text>
        )}
      </div>
    )
  }

  if (iamConfig.legacy_feishu_enabled) {
    return (
      <div className="mb-4 flex w-full flex-col gap-3" data-testid="legacy-feishu-login-card">
        {hasLegacySsoError && (
          <Alert variant="error" role="alert">
            <Text size="small">
              Feishu sign-in could not be completed. Please try again from the Feishu application.
            </Text>
          </Alert>
        )}
        <Text size="small" className="text-ui-fg-subtle">
          Sign in with Feishu to create and view invoices. No account assignment is required.
        </Text>
        <a
          href="/api/staff/feishu/start?target=admin"
          className="bg-ui-bg-base border-ui-border-base text-ui-fg-base hover:bg-ui-bg-base-hover block rounded-md border px-3 py-2 text-center text-sm font-medium transition-colors"
        >
          Sign in with Feishu
        </a>
      </div>
    )
  }

  return null
}

export const config = defineWidgetConfig({ zone: 'login.before' })
export default FeishuLogin
