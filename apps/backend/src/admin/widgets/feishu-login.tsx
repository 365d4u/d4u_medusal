import { useLocation } from 'react-router-dom'
import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, Text } from '@medusajs/ui'
import { ArrowRightOnRectangle, ShieldCheck } from '@medusajs/icons'
import { AdminLanguageSwitch } from '../components/AdminLanguageSwitch'
import { useAdminI18n } from '../lib/admin-i18n'
import {
  buildIamStartUrl,
  fetchStaffIamConfig,
  navigateTopWindow,
  resolveIamErrorMessage,
  sanitizeStaffReturnTo,
  type StaffIamPublicConfig,
} from '../lib/staff-iam'

const FeishuLogin = () => {
  const { t, locale } = useAdminI18n('login.title')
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
      iamError: resolveIamErrorMessage(params.get('iam_error'), locale),
      hasLegacySsoError: params.has('sso_error'),
      returnTo: sanitizeStaffReturnTo(params.get('returnTo') ?? previous),
    }
  }, [search, state, locale])

  const languageBar = (
    <div className="mb-3 flex w-full items-center justify-end">
      <AdminLanguageSwitch compact />
    </div>
  )

  if (!iamConfig) {
    return (
      <div className="mb-4 flex w-full flex-col gap-2">
        {languageBar}
        {iamError && (
          <Alert variant={iamError.variant} role="alert">
            <Text size="small" weight="plus">{iamError.title}</Text>
            <Text size="small">{iamError.message}</Text>
          </Alert>
        )}
        {iamConfig === undefined ? (
          <Text size="small" role="status">{t('d4u.login.loadingConfig')}</Text>
        ) : (
          <Alert variant="error" role="alert">
            <Text size="small">{t('d4u.login.loadConfigError')}</Text>
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => {
                setIamConfig(undefined)
                setAttempt(n => n + 1)
              }}
            >
              {t('d4u.common.retry')}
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
      <div className="mb-5 flex w-full flex-col">
        {languageBar}
        <div
          className="border-ui-border-base bg-ui-bg-subtle flex w-full flex-col gap-3 rounded-lg border p-4"
          data-testid="staff-iam-login-card"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="text-ui-fg-interactive h-4 w-4 shrink-0" />
              <Text size="small" weight="plus" className="text-ui-fg-base">
                {t('d4u.login.iamTitle')}
              </Text>
            </div>
            <Badge color="blue" size="2xsmall">
              {t('d4u.login.ssoBadge')}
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
            {navigating ? t('d4u.login.redirectingToIam') : t('d4u.login.signInWithIam')}
          </Button>

          {!iamConfig.password_login_enabled ? (
            <Alert variant="info" data-testid="staff-iam-password-disabled-notice">
              <Text size="small">
                {t('d4u.login.passwordDisabledNotice')}
              </Text>
            </Alert>
          ) : (
            <Text size="xsmall" className="text-ui-fg-subtle text-center">
              {t('d4u.login.passwordBreakGlassHint')}
            </Text>
          )}
        </div>
      </div>
    )
  }

  if (iamConfig.legacy_feishu_enabled) {
    return (
      <div className="mb-4 flex w-full flex-col gap-3" data-testid="legacy-feishu-login-card">
        {languageBar}
        {hasLegacySsoError && (
          <Alert variant="error" role="alert">
            <Text size="small">
              {t('d4u.login.legacyFeishuError')}
            </Text>
          </Alert>
        )}
        <Text size="small" className="text-ui-fg-subtle">
          {t('d4u.login.legacyFeishuHint')}
        </Text>
        <a
          href="/api/staff/feishu/start?target=admin"
          className="bg-ui-bg-base border-ui-border-base text-ui-fg-base hover:bg-ui-bg-base-hover block rounded-md border px-3 py-2 text-center text-sm font-medium transition-colors"
        >
          {t('d4u.login.signInWithFeishu')}
        </a>
      </div>
    )
  }

  return languageBar
}

export const config = defineWidgetConfig({ zone: 'login.before' })
export default FeishuLogin
