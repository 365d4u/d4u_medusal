import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Badge, Button, Popover, Text } from '@medusajs/ui'
import {
  ArrowPath,
  ArrowRightOnRectangle,
  ArrowUpRightOnBox,
  SquaresPlus,
  User,
} from '@medusajs/icons'
import { useStaffAccess } from '../../lib/staff-boundary'
import {
  formatIamIdentityDisplay,
  type StaffIamApplication,
} from '../../lib/staff-iam'

export function StaffSessionBar() {
  const access = useStaffAccess()
  const [appsOpen, setAppsOpen] = useState(false)
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsLoaded, setAppsLoaded] = useState(false)
  const [apps, setApps] = useState<StaffIamApplication[]>([])
  const [appsError, setAppsError] = useState<string | null>(null)
  // StaffBoundary remounts this bar (and its cache) on provider/subject changes.
  const appsSeq = useRef(0)
  useEffect(() => () => { ++appsSeq.current }, [])
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)

  const isIamSession = access?.auth_provider === 'staff-iam'
  const iamProfile = access?.iam_profile ?? null
  const display = iamProfile
    ? formatIamIdentityDisplay({
        display_name: iamProfile.display_name,
        email: iamProfile.email,
        subject: iamProfile.subject,
      })
    : null

  const fetchApps = useCallback(async () => {
    if (!access || !isIamSession) return
    const seq = ++appsSeq.current
    setAppsLoading(true)
    setAppsError(null)
    try {
      const result = await access.loadApplications()
      if (seq !== appsSeq.current) return
      if (result.ok) {
        setApps(result.applications)
        setAppsLoaded(true)
      } else {
        setAppsError(result.error || '暂无法获取 365D 应用列表，请稍后重试。')
      }
    } finally {
      if (seq === appsSeq.current) setAppsLoading(false)
    }
  }, [access, isIamSession])

  const handleOpenChange = (open: boolean) => {
    setAppsOpen(open)
    if (open && isIamSession && !appsLoaded && !appsLoading) {
      void fetchApps()
    }
  }

  const handleSignOut = async () => {
    if (!access || signingOut) return
    setSigningOut(true)
    setLogoutError(null)
    try {
      const result = await access.signOut()
      if (!result.ok) {
        setLogoutError(result.error || '退出登录失败，请稍后重试。')
      }
    } finally {
      setSigningOut(false)
    }
  }

  if (!access) return null

  return (
    <div className="flex flex-col items-end gap-2" data-testid="staff-session-bar">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {isIamSession && display ? (
          <div className="border-ui-border-base bg-ui-bg-subtle flex items-center gap-2 rounded-md border px-2.5 py-1.5">
            <User className="text-ui-fg-subtle h-3.5 w-3.5 shrink-0" />
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <Text size="xsmall" weight="plus" className="text-ui-fg-base leading-tight">
                  {display.name}
                </Text>
                <Badge color="blue" size="2xsmall">
                  365D IAM
                </Badge>
              </div>
              <Text size="xsmall" className="text-ui-fg-subtle font-mono leading-tight">
                {display.emailLabel} · {display.subject}
              </Text>
            </div>
          </div>
        ) : (
          <Badge color="grey" size="2xsmall">
            本地后台会话
          </Badge>
        )}

        {isIamSession && (
          <Popover open={appsOpen} onOpenChange={handleOpenChange}>
            <Popover.Trigger asChild>
              <Button type="button" variant="secondary" size="small">
                <SquaresPlus className="h-3.5 w-3.5" />
                切换 365D 应用
              </Button>
            </Popover.Trigger>
            <Popover.Content align="end" className="w-72 p-3">
              <div className="mb-2 flex items-center justify-between">
                <Text size="small" weight="plus" className="text-ui-fg-base">
                  365D 工作台应用
                </Text>
                <Button
                  type="button"
                  variant="transparent"
                  size="small"
                  disabled={appsLoading}
                  onClick={() => void fetchApps()}
                >
                  <ArrowPath className="h-3.5 w-3.5" />
                  刷新
                </Button>
              </div>

              {appsLoading ? (
                <Text size="xsmall" className="text-ui-fg-subtle py-3 text-center">
                  正在加载应用列表…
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
                    重试加载
                  </Button>
                </div>
              ) : apps.length === 0 ? (
                <Text size="xsmall" className="text-ui-fg-subtle py-2">
                  暂无可切换的其他 365D 应用。
                </Text>
              ) : (
                <ul className="flex flex-col gap-1" data-testid="staff-iam-applications-list">
                  {apps.map(app => (
                    <li key={app.id}>
                      {app.current ? (
                        <div className="bg-ui-bg-subtle flex items-center justify-between rounded-md px-2.5 py-2">
                          <div className="min-w-0">
                            <Text size="small" weight="plus" className="truncate text-ui-fg-base">
                              {app.nameZh || app.name}
                            </Text>
                            {app.nameZh && app.nameZh !== app.name && (
                              <Text size="xsmall" className="truncate text-ui-fg-subtle">
                                {app.name}
                              </Text>
                            )}
                          </div>
                          <Badge color="green" size="2xsmall">
                            当前应用
                          </Badge>
                        </div>
                      ) : (
                        <a
                          href={app.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:bg-ui-bg-base-hover flex items-center justify-between rounded-md px-2.5 py-2 transition-colors"
                        >
                          <div className="min-w-0">
                            <Text size="small" weight="plus" className="truncate text-ui-fg-base">
                              {app.nameZh || app.name}
                            </Text>
                            {app.nameZh && app.nameZh !== app.name && (
                              <Text size="xsmall" className="truncate text-ui-fg-subtle">
                                {app.name}
                              </Text>
                            )}
                          </div>
                          <ArrowUpRightOnBox className="text-ui-fg-subtle h-3.5 w-3.5 shrink-0" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Popover.Content>
          </Popover>
        )}

        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
        >
          <ArrowRightOnRectangle className="h-3.5 w-3.5" />
          {signingOut ? '退出中…' : '退出登录'}
        </Button>
      </div>

      {logoutError && (
        <Alert variant="error" role="alert" className="max-w-md">
          <Text size="xsmall">{logoutError}</Text>
        </Alert>
      )}
    </div>
  )
}
