'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CalendarSync, FolderSync, ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerMediaSyncLogsUnauthorizedHandler } from '@/lib/media-sync-logs-api'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { cn } from '@/lib/utils'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { DailySyncPanel } from '@/components/settings/daily-sync-panel'
import { MediaSyncLogsPanel } from '@/components/settings/media-sync-logs-panel'

type SyncTab = 'media' | 'daily-shipments'

function SyncSettingsPageInner() {
  const { t } = useAdminI18n()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { permissions, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    const onUnauthorized = () => {
      void refreshSession()
    }
    registerMediaSyncLogsUnauthorizedHandler(onUnauthorized)
    registerPhase3UnauthorizedHandler(onUnauthorized)
    return () => {
      registerMediaSyncLogsUnauthorizedHandler(null)
      registerPhase3UnauthorizedHandler(null)
    }
  }, [refreshSession])

  const canReadMedia = permissions.canReadMediaSyncLogs
  const canWriteWebsite = permissions.canWriteWebsite
  const hasAnyAccess = canReadMedia || canWriteWebsite

  const rawTab = (searchParams.get('tab') || '').trim().toLowerCase()
  const activeTab: SyncTab =
    rawTab === 'daily-shipments' && canWriteWebsite
      ? 'daily-shipments'
      : canReadMedia
        ? 'media'
        : 'daily-shipments'

  const setActiveTab = (nextTab: SyncTab) => {
    const target = nextTab === 'media' ? '/settings/sync?tab=media' : '/settings/sync?tab=daily-shipments'
    router.replace(target, { scroll: false })
  }

  if (loading) {
    return (
      <div className="space-y-4" data-testid="sync-settings-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  if (!hasAnyAccess) {
    return (
      <Card
        className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="sync-settings-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问数据与素材同步', 'Access Denied: Data & Media Sync')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「店铺设置」访问权限，请联系超级管理员开通后查看素材与数据同步状态。',
              'Requires Store Settings or Edit Storefront permissions to view sync logs and triggers.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：超级管理员、店铺设置查看或编辑店铺与网站设置', 'Required access: Superadmin, Store Settings (read), or Edit Storefront')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-5" data-testid="sync-settings-page">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('数据与素材同步', 'Data & Media Sync')}
        </h1>
        <p className="text-xs text-muted-foreground">
          {t(
            '集中查看企业网盘设计稿/成品素材同步日志与飞书每日出货同步任务。',
            'Monitor enterprise drive media sync logs and Feishu daily shipment synchronization.'
          )}
        </p>
      </div>

      {/* URL-Synced Tab Switcher */}
      <div
        role="tablist"
        aria-label={t('数据与素材同步分区', 'Sync Tabs')}
        className="flex flex-wrap items-center gap-1.5 border-b border-[#E5E2DC] pb-3 dark:border-zinc-800"
        data-testid="sync-tabs"
      >
        {canReadMedia && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'media'}
            onClick={() => setActiveTab('media')}
            data-testid="sync-tab-media"
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer',
              activeTab === 'media'
                ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                : 'border border-[#E5E2DC] bg-[#FFFFFF] text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
            )}
          >
            <FolderSync className="h-3.5 w-3.5 shrink-0" />
            <span>{t('企业网盘素材同步日志', 'Drive Media Sync Logs')}</span>
          </button>
        )}
        {canWriteWebsite && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'daily-shipments'}
            onClick={() => setActiveTab('daily-shipments')}
            data-testid="sync-tab-daily-shipments"
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer',
              activeTab === 'daily-shipments'
                ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                : 'border border-[#E5E2DC] bg-[#FFFFFF] text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
            )}
          >
            <CalendarSync className="h-3.5 w-3.5 shrink-0" />
            <span>{t('飞书每日出货同步', 'Feishu Daily Shipments')}</span>
          </button>
        )}
      </div>

      {activeTab === 'media' && canReadMedia && (
        <div data-testid="media-sync-logs-page">
          <MediaSyncLogsPanel />
        </div>
      )}

      {activeTab === 'daily-shipments' && canWriteWebsite && (
        <div data-testid="daily-sync-section">
          {canWriteWebsite && <DailySyncPanel />}
        </div>
      )}
    </div>
  )
}

export default function SyncSettingsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <SyncSettingsPageInner />
    </React.Suspense>
  )
}
