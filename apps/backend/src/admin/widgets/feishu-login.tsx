import '../lib/admin-ui.css'
import { useLocation } from 'react-router-dom'
import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Text } from '@medusajs/ui'
import { AdminLanguageSwitch } from '../components/AdminLanguageSwitch'
import { useAdminI18n } from '../lib/admin-i18n'
import { clearCachedStaffAccess } from '../lib/staff-boundary'
import {
  buildIamStartUrl,
  fetchStaffIamConfig,
  navigateTopWindow,
  resolveIamErrorMessage,
  sanitizeStaffReturnTo,
  type StaffIamPublicConfig,
} from '../lib/staff-iam'

const BrandMark365D4U = () => (
  <svg
    width="56"
    height="56"
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    data-testid="d4u-brand-mark"
  >
    <rect x="0.5" y="0.5" width="63" height="63" rx="15.5" fill="#0B0B0B" stroke="#262626" />
    {/* Geometric 365 upper monogram */}
    <path
      d="M11.5 16H21.2L16.6 22.3C20.4 22.3 22.9 24.6 22.9 27.6C22.9 30.7 20.3 32.8 16.7 32.8C13.9 32.8 11.8 31.4 11 29.4"
      stroke="#FFFFFF"
      strokeWidth="3.2"
      strokeLinecap="square"
      strokeLinejoin="round"
    />
    <path
      d="M34.2 15.6L27.5 24.4M32 22.5C35.3 22.5 37.8 24.7 37.8 27.7C37.8 30.7 35.3 32.8 32 32.8C28.7 32.8 26.2 30.7 26.2 27.7C26.2 24.7 28.7 22.5 32 22.5Z"
      stroke="#FFFFFF"
      strokeWidth="3.2"
      strokeLinecap="square"
      strokeLinejoin="round"
    />
    <path
      d="M52.5 16H43.6L42.1 22.9C43.3 22.2 44.7 21.9 46.3 21.9C50 21.9 52.8 24.2 52.8 27.5C52.8 30.7 50 32.8 46.3 32.8C43.5 32.8 41.5 31.5 40.7 29.5"
      stroke="#FFFFFF"
      strokeWidth="3.2"
      strokeLinecap="square"
      strokeLinejoin="round"
    />
    {/* Geometric D4U lower monogram */}
    <path
      d="M12.5 40.2H16.6C19.8 40.2 21.8 42.3 21.8 45.2C21.8 48.1 19.8 50.2 16.6 50.2H12.5V40.2Z"
      stroke="#FFFFFF"
      strokeWidth="2.3"
      strokeLinejoin="round"
    />
    <path
      d="M34.6 50.2V40.2L27.6 47.4H36.8"
      stroke="#FFFFFF"
      strokeWidth="2.3"
      strokeLinecap="square"
      strokeLinejoin="round"
    />
    <path
      d="M43.2 40.2V46C43.2 48.5 45 50.2 47.5 50.2C50 50.2 51.8 48.5 51.8 46V40.2"
      stroke="#FFFFFF"
      strokeWidth="2.3"
      strokeLinecap="square"
      strokeLinejoin="round"
    />
  </svg>
)

const FeishuLogoIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    data-testid="feishu-logo-svg"
  >
    <path
      fill="#00D6B9"
      d="M5.45 4.2h8.6c.42 0 .81.21 1.04.56 1.02 1.54 1.66 3.24 1.88 5.04l-4.55 2.75C10.72 9.48 8.38 6.66 5.45 4.2Z"
    />
    <path
      fill="#1456CC"
      d="M9.9 14.25c1.75-1.18 3.22-2.66 4.65-4.08 1.98-1.97 4.7-2.25 7.45-.86-.65.62-1.22 1.48-1.75 2.66-.78 1.72-1.64 3.22-3.05 4.02-1.85 1.04-4.4.4-7.3-1.74Z"
    />
    <path
      fill="#3370FF"
      d="M2 8.58c3.42 3.32 7.36 6.08 11.78 7.12 1.94.46 3.74.18 5.42-1.48-2.2 3.48-5.76 5.58-9.88 5.58-2.75 0-5.22-.86-7.08-2.2-.15-.11-.24-.29-.24-.48V8.58Z"
    />
  </svg>
)

const FeishuLogin = () => {
  const { t, locale } = useAdminI18n('login.title')
  // Undefined while loading, null on failure/timeout, including failed retries.
  const [iamConfig, setIamConfig] = useState<StaffIamPublicConfig | null>()
  const [attempt, setAttempt] = useState(0)
  const [navigating, setNavigating] = useState(false)
  const requestSeqRef = useRef(0)

  useEffect(clearCachedStaffAccess, [])

  useEffect(() => {
    const seq = ++requestSeqRef.current
    const controller = new AbortController()
    void fetchStaffIamConfig(fetch, { signal: controller.signal }).then(cfg => {
      if (requestSeqRef.current === seq && !controller.signal.aborted) {
        setIamConfig(cfg)
      }
    })
    return () => {
      controller.abort()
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

  // Hide the native password form during bounded initial loading and whenever SSO disables password login.
  const passwordDisabled =
    iamConfig === undefined ||
    (iamConfig !== null &&
      (iamConfig.enabled || iamConfig.legacy_feishu_enabled) &&
      !iamConfig.password_login_enabled)

  const renderEmergencyDivider = () => (
    <div
      className="mt-6 mb-4 flex w-full items-center gap-3"
      data-testid="d4u-emergency-password-divider"
    >
      <span className="h-px flex-1 bg-[#E5E2DC]" aria-hidden="true" />
      <span className="shrink-0 text-[11px] font-medium tracking-[0.04em] text-[#6E6A63]">
        {t('d4u.login.emergencyPasswordDivider')}
      </span>
      <span className="h-px flex-1 bg-[#E5E2DC]" aria-hidden="true" />
    </div>
  )

  return (
    <div
      className="flex w-full flex-col"
      data-d4u-login-shell="true"
      data-d4u-password-disabled={passwordDisabled ? 'true' : undefined}
    >
      {/* Top utility micro-bar */}
      <div className="mb-6 flex w-full items-center justify-end">
        <AdminLanguageSwitch compact />
      </div>

      {/* Brand header */}
      <div className="mb-7 flex flex-col items-center text-center">
        <BrandMark365D4U />
        <h1 className="mt-4 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[#0B0B0B]">
          {t('d4u.brand.name')}
        </h1>
        <p
          className="mt-1.5 text-[13px] leading-relaxed text-[#6E6A63]"
          style={{ textWrap: 'balance' }}
        >
          {t('d4u.login.brandSubtitle')}
        </p>
      </div>

      {/* Config loading / fetch error inside brand card */}
      {!iamConfig && (
        <div className="flex w-full flex-col gap-3">
          {iamError && (
            <Alert variant={iamError.variant} role="alert" data-testid="staff-iam-error-alert">
              <div className="flex flex-col gap-1">
                <Text size="small" weight="plus">{iamError.title}</Text>
                <Text size="small">{iamError.message}</Text>
              </div>
            </Alert>
          )}
          {iamConfig === undefined ? (
            <div
              className="flex min-h-[48px] w-full items-center justify-center rounded-[10px] border border-[#E5E2DC] bg-[#F7F6F3] px-4"
              role="status"
            >
              <Text size="small" className="text-[#6E6A63]">
                {t('d4u.login.loadingConfig')}
              </Text>
            </div>
          ) : (
            <Alert variant="error" role="alert">
              <div className="flex flex-col gap-2.5">
                <Text size="small">{t('d4u.login.loadConfigError')}</Text>
                <div>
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
                </div>
              </div>
            </Alert>
          )}
        </div>
      )}

      {/* Primary IAM (Feishu SSO) login */}
      {iamConfig?.enabled && (() => {
        const startHref = buildIamStartUrl(iamConfig.start_path, returnTo)
        const handleIamSignIn = () => {
          if (navigating) return
          setNavigating(true)
          navigateTopWindow(startHref)
        }

        return (
          <div className="flex w-full flex-col" data-testid="staff-iam-login-card">
            {iamError && (
              <div className="mb-4">
                <Alert variant={iamError.variant} role="alert" data-testid="staff-iam-error-alert">
                  <div className="flex flex-col gap-1">
                    <Text size="small" weight="plus">
                      {iamError.title}
                    </Text>
                    <Text size="small">{iamError.message}</Text>
                  </div>
                </Alert>
              </div>
            )}

            <button
              type="button"
              className="d4u-login-feishu-btn"
              disabled={navigating}
              data-iam-start-url={startHref}
              onClick={handleIamSignIn}
            >
              <span className="d4u-login-feishu-badge">
                <FeishuLogoIcon />
              </span>
              <span>
                {navigating ? t('d4u.login.redirectingToFeishu') : t('d4u.login.signInWithFeishu')}
              </span>
            </button>

            {iamConfig.password_login_enabled && renderEmergencyDivider()}
          </div>
        )
      })()}

      {/* Legacy Feishu fallback when IAM is disabled */}
      {iamConfig && !iamConfig.enabled && iamConfig.legacy_feishu_enabled && (
        <div className="flex w-full flex-col" data-testid="legacy-feishu-login-card">
          {hasLegacySsoError && (
            <div className="mb-4">
              <Alert variant="error" role="alert">
                <Text size="small">
                  {t('d4u.login.legacyFeishuError')}
                </Text>
              </Alert>
            </div>
          )}
          <a
            href="/api/staff/feishu/start?target=admin"
            className="d4u-login-feishu-btn"
          >
            <span className="d4u-login-feishu-badge">
              <FeishuLogoIcon />
            </span>
            <span>{t('d4u.login.signInWithFeishu')}</span>
          </a>
          <p className="mt-3 text-center text-[12px] leading-relaxed text-[#6E6A63]">
            {t('d4u.login.legacyFeishuHint')}
          </p>
          {iamConfig.password_login_enabled && renderEmergencyDivider()}
        </div>
      )}
    </div>
  )
}

export const config = defineWidgetConfig({ zone: 'login.before' })
export default FeishuLogin
