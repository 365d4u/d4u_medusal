import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Badge, Button, Container, Heading, Popover, Text } from '@medusajs/ui'
import {
  ArrowPath,
  ArrowRightOnRectangle,
  ArrowUpRightOnBox,
  SquaresPlus,
} from '@medusajs/icons'
import { useAdminI18n } from '../lib/admin-i18n'
import { clearCachedStaffAccess } from '../lib/staff-boundary'
import {
  DEFAULT_IAM_LOGOUT_PATH,
  fetchStaffIamApplications,
  navigateTopWindow,
  performStaffIamLogout,
  type StaffAccessMeResponse,
  type StaffIamApplication,
  type StaffIamProfile,
} from '../lib/staff-iam'

const FOCUS_COALESCE_MS = 150

const ProfileIamAppsWidget = () => {
  const { t, locale, isZh } = useAdminI18n()
  const [iamProfile, setIamProfile] = useState<StaffIamProfile | null>(null)
  const [appsOpen, setAppsOpen] = useState(false)
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsLoaded, setAppsLoaded] = useState(false)
  const [apps, setApps] = useState<StaffIamApplication[]>([])
  const [appsError, setAppsError] = useState<string | null>(null)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)

  const activeRef = useRef(false)
  const identityGenRef = useRef(0)
  const profileSeqRef = useRef(0)
  const profileReqRef = useRef<AbortController | null>(null)
  const pendingTrailingFocusRef = useRef(false)
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusCooldownUntilRef = useRef(0)
  const subjectRef = useRef<string | null>(null)
  const appsSeqRef = useRef(0)
  const signOutSeqRef = useRef(0)
  const signingOutRef = useRef(false)
  const signOutAbortRef = useRef<AbortController | null>(null)

  const resetIdentityState = useCallback(() => {
    ++identityGenRef.current
    ++appsSeqRef.current
    ++signOutSeqRef.current
    signingOutRef.current = false
    signOutAbortRef.current?.abort()
    signOutAbortRef.current = null
    setAppsOpen(false)
    setAppsLoading(false)
    setAppsLoaded(false)
    setApps([])
    setAppsError(null)
    setSigningOut(false)
    setLogoutError(null)
  }, [])

  const clearFocusTimer = useCallback(() => {
    if (focusTimerRef.current !== null) {
      clearTimeout(focusTimerRef.current)
      focusTimerRef.current = null
    }
  }, [])

  const refreshProfileRef = useRef<() => Promise<void>>(async () => {})

  const scheduleTrailingFocusRefresh = useCallback(
    (delayMs: number) => {
      if (!activeRef.current) return
      pendingTrailingFocusRef.current = true
      clearFocusTimer()
      focusTimerRef.current = setTimeout(() => {
        focusTimerRef.current = null
        if (!activeRef.current || !pendingTrailingFocusRef.current) return
        if (profileReqRef.current) return
        pendingTrailingFocusRef.current = false
        void refreshProfileRef.current()
      }, Math.max(0, delayMs))
    },
    [clearFocusTimer]
  )

  const refreshProfile = useCallback(async () => {
    if (!activeRef.current) return
    if (profileReqRef.current) {
      pendingTrailingFocusRef.current = true
      return
    }
    const seq = ++profileSeqRef.current
    const controller = new AbortController()
    profileReqRef.current = controller
    const isCurrent = () => activeRef.current && seq === profileSeqRef.current
    try {
      const res = await fetch('/admin/staff-access/me', {
        signal: controller.signal,
        credentials: 'include',
        cache: 'no-store',
      })
      if (!isCurrent()) return
      if (!res.ok) {
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          subjectRef.current = null
          setIamProfile(null)
          resetIdentityState()
        }
      } else {
        const payload = (await res.json().catch(() => null)) as StaffAccessMeResponse | null
        if (!isCurrent()) return
        if (payload?.auth_provider === 'staff-iam' && payload.iam_profile) {
          const nextSubject = payload.iam_profile.subject || ''
          if (subjectRef.current !== null && subjectRef.current !== nextSubject) {
            resetIdentityState()
          }
          subjectRef.current = nextSubject
          setIamProfile(payload.iam_profile)
        } else {
          subjectRef.current = null
          setIamProfile(null)
          resetIdentityState()
        }
      }
    } catch {
      // Quietly keep current state on network/abort errors so native Profile stays undisturbed.
    } finally {
      if (profileReqRef.current === controller) {
        profileReqRef.current = null
      }
      if (activeRef.current && pendingTrailingFocusRef.current && focusTimerRef.current === null) {
        const remaining = focusCooldownUntilRef.current - Date.now()
        if (remaining > 0) {
          scheduleTrailingFocusRefresh(remaining)
        } else {
          pendingTrailingFocusRef.current = false
          void refreshProfileRef.current()
        }
      }
    }
  }, [resetIdentityState, scheduleTrailingFocusRefresh])

  refreshProfileRef.current = refreshProfile

  useEffect(() => {
    activeRef.current = true
    void refreshProfile()
    const onFocus = () => {
      if (!activeRef.current) return
      const now = Date.now()
      if (
        profileReqRef.current ||
        now < focusCooldownUntilRef.current ||
        focusTimerRef.current !== null
      ) {
        focusCooldownUntilRef.current = now + FOCUS_COALESCE_MS
        scheduleTrailingFocusRefresh(FOCUS_COALESCE_MS)
        return
      }
      focusCooldownUntilRef.current = now + FOCUS_COALESCE_MS
      void refreshProfile()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      activeRef.current = false
      pendingTrailingFocusRef.current = false
      focusCooldownUntilRef.current = 0
      clearFocusTimer()
      ++identityGenRef.current
      ++profileSeqRef.current
      ++appsSeqRef.current
      ++signOutSeqRef.current
      signingOutRef.current = false
      profileReqRef.current?.abort()
      profileReqRef.current = null
      signOutAbortRef.current?.abort()
      signOutAbortRef.current = null
      window.removeEventListener('focus', onFocus)
    }
  }, [clearFocusTimer, refreshProfile, scheduleTrailingFocusRefresh])

  const fetchApps = useCallback(async () => {
    if (!iamProfile) return
    const seq = ++appsSeqRef.current
    setAppsLoading(true)
    setAppsError(null)
    try {
      const result = await fetchStaffIamApplications(fetch, locale)
      if (!activeRef.current || seq !== appsSeqRef.current) return
      if (result.ok) {
        setApps(result.applications)
        setAppsLoaded(true)
      } else {
        setAppsError(result.error || t('d4u.session.appsLoadFallback'))
      }
    } finally {
      if (activeRef.current && seq === appsSeqRef.current) {
        setAppsLoading(false)
      }
    }
  }, [iamProfile, locale, t])

  const handleOpenChange = (open: boolean) => {
    setAppsOpen(open)
    if (open && iamProfile && !appsLoaded && !appsLoading) {
      void fetchApps()
    }
  }

  const handleSignOut = async () => {
    if (!activeRef.current || !iamProfile || signingOutRef.current) return
    const gen = identityGenRef.current
    const seq = ++signOutSeqRef.current
    const controller = new AbortController()
    signOutAbortRef.current?.abort()
    signOutAbortRef.current = controller
    const isCurrent = () =>
      activeRef.current &&
      !controller.signal.aborted &&
      gen === identityGenRef.current &&
      seq === signOutSeqRef.current
    signingOutRef.current = true
    setSigningOut(true)
    setLogoutError(null)
    clearCachedStaffAccess()
    try {
      const result = await performStaffIamLogout(DEFAULT_IAM_LOGOUT_PATH, fetch, locale, {
        signal: controller.signal,
        isCurrent,
      })
      if (!isCurrent()) return
      clearCachedStaffAccess()
      if (result.ok) {
        navigateTopWindow(result.redirectUrl)
      } else {
        setLogoutError(result.error || t('d4u.session.logoutFallback'))
      }
    } finally {
      if (signOutAbortRef.current === controller) {
        signOutAbortRef.current = null
      }
      if (isCurrent()) {
        signingOutRef.current = false
        setSigningOut(false)
      }
    }
  }

  if (!iamProfile) return null

  const displayName =
    typeof iamProfile.display_name === 'string' && iamProfile.display_name.trim()
      ? iamProfile.display_name.trim()
      : t('d4u.staffAccess.unnamedStaff')
  const emailLabel =
    typeof iamProfile.email === 'string' && iamProfile.email.trim()
      ? iamProfile.email.trim()
      : t('d4u.staffAccess.noEmail')

  return (
    <Container className="divide-y p-0" data-testid="profile-iam-apps-widget">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Heading level="h2">{t('d4u.session.profileTitle')}</Heading>
            <Badge color="blue" size="2xsmall">
              365D IAM
            </Badge>
          </div>
          <Text className="mt-0.5 text-ui-fg-subtle" size="small">
            {t('d4u.session.profileDescription')}
          </Text>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Popover open={appsOpen} onOpenChange={handleOpenChange}>
            <Popover.Trigger asChild>
              <Button type="button" variant="secondary" size="small">
                <SquaresPlus className="h-3.5 w-3.5" />
                {t('d4u.session.switchApps')}
              </Button>
            </Popover.Trigger>
            <Popover.Content align="end" className="w-72 p-3">
              <div className="mb-2 flex items-center justify-between">
                <Text size="small" weight="plus" className="text-ui-fg-base">
                  {t('d4u.session.workspaceApps')}
                </Text>
                <Button
                  type="button"
                  variant="transparent"
                  size="small"
                  disabled={appsLoading}
                  onClick={() => void fetchApps()}
                >
                  <ArrowPath className="h-3.5 w-3.5" />
                  {t('d4u.common.refresh')}
                </Button>
              </div>

              {appsLoading ? (
                <Text size="xsmall" className="py-3 text-center text-ui-fg-subtle">
                  {t('d4u.session.loadingApps')}
                </Text>
              ) : appsError ? (
                <div className="flex flex-col gap-2">
                  <Alert variant="warning">
                    <Text size="xsmall">{appsError}</Text>
                  </Alert>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    onClick={() => void fetchApps()}
                  >
                    {t('d4u.session.retryLoad')}
                  </Button>
                </div>
              ) : apps.length === 0 ? (
                <Text size="xsmall" className="py-2 text-ui-fg-subtle">
                  {t('d4u.session.noOtherApps')}
                </Text>
              ) : (
                <ul className="flex flex-col gap-1" data-testid="staff-iam-applications-list">
                  {apps.map(app => {
                    const primaryName = isZh ? app.nameZh || app.name : app.name
                    const showEnglishSubtitle = isZh && Boolean(app.nameZh && app.nameZh !== app.name)
                    return (
                      <li key={app.id}>
                        {app.current ? (
                          <div className="flex items-center justify-between rounded-md bg-ui-bg-subtle px-2.5 py-2">
                            <div className="min-w-0">
                              <Text size="small" weight="plus" className="truncate text-ui-fg-base">
                                {primaryName}
                              </Text>
                              {showEnglishSubtitle && (
                                <Text size="xsmall" className="truncate text-ui-fg-subtle">
                                  {app.name}
                                </Text>
                              )}
                            </div>
                            <Badge color="green" size="2xsmall">
                              {t('d4u.session.currentApp')}
                            </Badge>
                          </div>
                        ) : (
                          <a
                            href={app.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between rounded-md px-2.5 py-2 transition-colors hover:bg-ui-bg-base-hover"
                          >
                            <div className="min-w-0">
                              <Text size="small" weight="plus" className="truncate text-ui-fg-base">
                                {primaryName}
                              </Text>
                              {showEnglishSubtitle && (
                                <Text size="xsmall" className="truncate text-ui-fg-subtle">
                                  {app.name}
                                </Text>
                              )}
                            </div>
                            <ArrowUpRightOnBox className="h-3.5 w-3.5 shrink-0 text-ui-fg-subtle" />
                          </a>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </Popover.Content>
          </Popover>

          <Button
            type="button"
            variant="secondary"
            size="small"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
          >
            <ArrowRightOnRectangle className="h-3.5 w-3.5" />
            {signingOut ? t('d4u.session.signingOut') : t('d4u.session.signOut')}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-y-1 px-6 py-4 sm:grid-cols-2 sm:items-center sm:gap-x-0">
        <Text size="small" leading="compact" weight="plus" className="text-ui-fg-subtle sm:pr-4">
          {t('d4u.session.profileNameLabel')}
        </Text>
        <Text
          size="small"
          leading="compact"
          data-testid="profile-iam-display-name"
          className="min-w-0 break-words text-ui-fg-base [overflow-wrap:anywhere]"
        >
          {displayName}
        </Text>
      </div>

      <div className="grid grid-cols-1 gap-y-1 px-6 py-4 sm:grid-cols-2 sm:items-center sm:gap-x-0">
        <Text size="small" leading="compact" weight="plus" className="text-ui-fg-subtle sm:pr-4">
          {t('d4u.session.profileEmailLabel')}
        </Text>
        <Text
          size="small"
          leading="compact"
          data-testid="profile-iam-email"
          className="min-w-0 break-words text-ui-fg-base [overflow-wrap:anywhere]"
        >
          {emailLabel}
        </Text>
      </div>

      {logoutError && (
        <div className="px-6 py-4">
          <Alert variant="error" role="alert">
            <Text size="xsmall">{logoutError}</Text>
          </Alert>
        </div>
      )}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: 'profile.details.after',
})

export default ProfileIamAppsWidget
