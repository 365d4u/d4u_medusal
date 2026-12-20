'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  RefreshCw,
} from 'lucide-react'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  computeCooldownRemainingSeconds,
  type StaffDirectorySync,
} from '@/lib/staff-access-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export interface DirectorySyncBarProps {
  sync: StaffDirectorySync
  totalDepartments: number
  activeEmployees: number
  syncing: boolean
  cooldownUntilMs: number | null
  syncNotice: { type: 'info' | 'warning' | 'error'; message: string } | null
  onManualSync: () => void
  onRefreshView: () => void
  refreshingView: boolean
}

export function DirectorySyncBar({
  sync,
  totalDepartments,
  activeEmployees,
  syncing,
  cooldownUntilMs,
  syncNotice,
  onManualSync,
  onRefreshView,
  refreshingView,
}: DirectorySyncBarProps) {
  const { t } = useAdminI18n()
  const [remainingSeconds, setRemainingSeconds] = React.useState<number>(() =>
    computeCooldownRemainingSeconds(sync.manualSyncAfter, cooldownUntilMs)
  )

  React.useEffect(() => {
    const tick = () => {
      setRemainingSeconds(computeCooldownRemainingSeconds(sync.manualSyncAfter, cooldownUntilMs))
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [sync.manualSyncAfter, cooldownUntilMs])

  const isHealthy = sync.directoryFresh && sync.departmentAccessEnabled
  const syncDisabled = syncing || remainingSeconds > 0

  return (
    <div
      className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
      data-testid="directory-sync-bar"
    >
      <div className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100">
              <Building2 className="h-4 w-4" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[#0B0B0B] dark:text-zinc-100">
                {t('飞书组织架构目录', 'Feishu Organization Directory')}
              </span>
              {isHealthy ? (
                <Badge
                  variant="success"
                  data-testid="directory-status-badge"
                  data-status="fresh"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  {t('同步新鲜', 'Directory Fresh')}
                </Badge>
              ) : (
                <Badge
                  variant="warning"
                  data-testid="directory-status-badge"
                  data-status="stale"
                >
                  <AlertTriangle className="h-3 w-3" />
                  {t('目录已过期 · 部门继承已暂停', 'Directory Stale · Dept Inheritance Paused')}
                </Badge>
              )}
              <span className="rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-0.5 text-xs font-medium text-[#0B0B0B] tabular-nums dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                {t(
                  `${totalDepartments} 个部门 · ${activeEmployees} 名在职成员`,
                  `${totalDepartments} depts · ${activeEmployees} active staff`
                )}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1 tabular-nums" data-testid="sync-last-synced">
              <Clock className="h-3 w-3 text-zinc-400" />
              {t('上次同步：', 'Last synced: ')}
              <strong className="font-medium text-[#0B0B0B] dark:text-zinc-200">
                {sync.lastSyncedAt ? formatDateTime(sync.lastSyncedAt) : t('暂无记录', 'Never')}
              </strong>
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums" data-testid="sync-last-trusted">
              {t('上次可信快照：', 'Last trusted: ')}
              <strong className="font-medium text-[#0B0B0B] dark:text-zinc-200">
                {sync.lastTrustedAt ? formatDateTime(sync.lastTrustedAt) : t('暂无记录', 'Never')}
              </strong>
            </span>
            {sync.nextSyncAt && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                {t('下次自动同步：', 'Next auto sync: ')}
                <span>{formatDateTime(sync.nextSyncAt)}</span>
              </span>
            )}
            <span
              className={
                sync.consecutiveFailures > 0
                  ? 'inline-flex items-center gap-1 font-medium text-red-700 dark:text-red-400 tabular-nums'
                  : 'inline-flex items-center gap-1 tabular-nums'
              }
              data-testid="sync-failures-count"
            >
              {t('连续失败：', 'Consecutive failures: ')}
              {sync.consecutiveFailures}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefreshView}
            disabled={refreshingView || syncing}
            data-testid="staff-refresh-btn"
            className="border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingView ? 'animate-spin' : ''}`} />
            {t('刷新列表', 'Refresh')}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onManualSync}
            disabled={syncDisabled}
            data-testid="directory-sync-btn"
            className="bg-[#0B0B0B] text-[#FFFFFF] hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing
              ? t('正在同步组织架构...', 'Syncing directory...')
              : remainingSeconds > 0
                ? t(
                    `同步冷却中 (${remainingSeconds}s)`,
                    `Cooldown (${remainingSeconds}s)`
                  )
                : t('立即同步组织架构', 'Sync Directory Now')}
          </Button>
        </div>
      </div>

      {!isHealthy && (
        <div
          className="flex items-start gap-2.5 border-t border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2.5 text-xs text-amber-900 dark:border-zinc-800 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="directory-stale-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
          <div className="space-y-0.5 leading-relaxed">
            <p className="font-medium">
              {t(
                '当前组织架构快照已超过有效周期，所有基于部门的角色继承已暂时挂起。',
                'The organization directory snapshot has exceeded its freshness window; department-inherited role access is paused.'
              )}
            </p>
            <p className="text-amber-800/90 dark:text-amber-300/90">
              {t(
                '系统保留上次可信名单供查看与管理；员工的个人角色及直接授权仍独立生效。完成一次成功同步后，部门继承将自动恢复。',
                'The last trusted directory remains visible; personal roles and direct grants remain active. Department inheritance resumes automatically after a successful sync.'
              )}
            </p>
          </div>
        </div>
      )}

      {syncNotice && (
        <div
          data-testid="directory-sync-notice"
          className={
            syncNotice.type === 'error'
              ? 'border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200'
              : syncNotice.type === 'warning'
                ? 'border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200'
                : 'border-t border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2 text-xs text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200'
          }
        >
          {syncNotice.message}
        </div>
      )}
    </div>
  )
}
