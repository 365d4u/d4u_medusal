'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import {
  Ban,
  FileText,
  History,
  Lock,
  Mail,
  MessageSquare,
  SlidersHorizontal,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { canManageComms } from '@/lib/permissions'
import { useStaffSession } from '@/lib/session-context'
import {
  DEFAULT_SMS_HOSTS,
  commsApi,
  translateSmsProvider,
  translateSmsProviderMode,
  type CommsChannels,
  type CommsOverview,
  type CommsTemplate,
  type InternalRecipientsRead,
  type SmsChannelRead,
} from '@/lib/comms-api'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CommsTemplatesTab } from './comms-templates-tab'
import { CommsChannelsTab } from './comms-channels-tab'
import { CommsLogsTab } from './comms-logs-tab'

type CommsTabKey = 'templates' | 'channels' | 'logs'

function resolveInitialTab(raw: string | null): CommsTabKey {
  if (raw === 'channels' || raw === 'logs') return raw
  return 'templates'
}

export function CommsCenterWorkbench() {
  const { locale, t } = useAdminI18n()
  const { session } = useStaffSession()
  const searchParams = useSearchParams()

  const canManage = canManageComms(session)

  const initialTemplateKey = (searchParams.get('template') || '').trim() || null

  const [activeTab, setActiveTab] = React.useState<CommsTabKey>(() =>
    resolveInitialTab(searchParams.get('tab'))
  )

  const [overview, setOverview] = React.useState<CommsOverview | null>(null)
  const [overviewLoading, setOverviewLoading] = React.useState(true)
  const [overviewError, setOverviewError] = React.useState<unknown>(null)

  const [templates, setTemplates] = React.useState<CommsTemplate[]>([])
  const [templatesLoading, setTemplatesLoading] = React.useState(true)
  const [templatesError, setTemplatesError] = React.useState<unknown>(null)

  const [logsRefreshTick, setLogsRefreshTick] = React.useState(0)

  const overviewSeqRef = React.useRef(0)
  const templatesSeqRef = React.useRef(0)

  const loadOverview = React.useCallback(async () => {
    const seq = ++overviewSeqRef.current
    setOverviewLoading(true)
    setOverviewError(null)
    try {
      const data = await commsApi.getOverview()
      if (seq !== overviewSeqRef.current) return
      setOverview(data)
    } catch (err) {
      if (seq !== overviewSeqRef.current) return
      setOverviewError(err)
    } finally {
      if (seq === overviewSeqRef.current) {
        setOverviewLoading(false)
      }
    }
  }, [])

  const loadTemplates = React.useCallback(async () => {
    const seq = ++templatesSeqRef.current
    setTemplatesLoading(true)
    setTemplatesError(null)
    try {
      const data = await commsApi.listTemplates()
      if (seq !== templatesSeqRef.current) return
      setTemplates(data.templates || [])
    } catch (err) {
      if (seq !== templatesSeqRef.current) return
      setTemplatesError(err)
    } finally {
      if (seq === templatesSeqRef.current) {
        setTemplatesLoading(false)
      }
    }
  }, [])

  React.useEffect(() => {
    void loadOverview()
    void loadTemplates()
  }, [loadOverview, loadTemplates])

  const channels: CommsChannels | null = React.useMemo(() => {
    if (!overview) return null
    return {
      sms_channel: overview.sms_channel,
      internal_recipients: overview.internal_recipients,
    }
  }, [overview])

  const allowedLinkHosts = React.useMemo(
    () =>
      overview?.sms_channel.allowed_link_hosts?.length
        ? overview.sms_channel.allowed_link_hosts
        : DEFAULT_SMS_HOSTS,
    [overview?.sms_channel.allowed_link_hosts]
  )

  const total7d = React.useMemo(() => {
    if (!overview) return 0
    return overview.stats_7d.reduce((sum, item) => sum + item.count, 0)
  }, [overview])

  const failed7d = React.useMemo(() => {
    if (!overview) return 0
    return overview.stats_7d
      .filter(item => item.status === 'failed')
      .reduce((sum, item) => sum + item.count, 0)
  }, [overview])

  const handleTemplateSaved = (updated: CommsTemplate) => {
    setTemplates(prev =>
      prev.map(item =>
        item.channel === updated.channel && item.template_key === updated.template_key
          ? updated
          : item
      )
    )
  }

  const handleSmsChannelSaved = (updated: SmsChannelRead) => {
    setOverview(prev => (prev ? { ...prev, sms_channel: updated } : prev))
  }

  const handleInternalRecipientsSaved = (updated: InternalRecipientsRead) => {
    setOverview(prev => (prev ? { ...prev, internal_recipients: updated } : prev))
  }

  const handleSwitchToLogs = () => {
    setActiveTab('logs')
    setLogsRefreshTick(n => n + 1)
    void loadOverview()
  }

  const smsModeLabel = overview
    ? translateSmsProviderMode(overview.sms_channel.provider_mode, locale).label
    : '—'

  return (
    <div className="space-y-6" data-testid="comms-center-workbench">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('短信与邮件中心', 'SMS & Email Center')}
            </h1>
            {!canManage && (
              <Badge variant="muted" data-testid="comms-readonly-badge">
                <Lock className="mr-1 h-3 w-3" />
                {t('只读浏览权限', 'Read-Only Access')}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              '统一管理客户通知邮件与短信文案、内部提醒收件人、短信通道配置、发送记录及退订名单。',
              'Manage customer email and SMS templates, internal notification recipients, SMS channel settings, delivery logs, and opt-outs.'
            )}
          </p>
        </div>
      </div>

      {/* Compact 4-Tile Status Overview */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="comms-overview-cards">
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t('邮件发信通道', 'Email Channel')}</span>
              <Mail className="h-3.5 w-3.5" />
            </div>
            <div className="mt-2 text-sm font-semibold text-foreground">
              {overview
                ? overview.smtp_configured
                  ? t('已就绪', 'Ready')
                  : t('未配置', 'Not Configured')
                : '—'}
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t('短信发送模式', 'SMS Mode')}</span>
              <MessageSquare className="h-3.5 w-3.5" />
            </div>
            <div className="mt-2 text-sm font-semibold text-foreground">{smsModeLabel}</div>
            {overview?.sms_channel.provider_mode === 'crm_gateway' && (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {t('默认通道：', 'Default: ')}
                {translateSmsProvider(
                  overview.sms_channel.routing_policy.default_provider,
                  locale
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t('近 7 天发送量', 'Last 7 Days')}</span>
              <History className="h-3.5 w-3.5" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-sm font-semibold tabular-nums text-foreground">
                {overview ? total7d : '—'}
              </span>
              {overview && failed7d > 0 && (
                <span className="text-[11px] text-red-700 tabular-nums dark:text-red-400">
                  {t(`失败 ${failed7d}`, `${failed7d} failed`)}
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t('短信退订/拦截号', 'SMS Opt-Outs')}</span>
              <Ban className="h-3.5 w-3.5" />
            </div>
            <div className="mt-2 text-sm font-semibold tabular-nums text-foreground">
              {overview ? overview.suppression_count : '—'}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 3 Clear Tabs */}
      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as CommsTabKey)}>
        <TabsList data-testid="comms-tabs-list">
          <TabsTrigger value="templates" data-testid="comms-tab-templates">
            <FileText className="mr-1.5 h-3.5 w-3.5" />
            {t('模板管理', 'Templates')}
          </TabsTrigger>
          <TabsTrigger value="channels" data-testid="comms-tab-channels">
            <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
            {t('通道与收件配置', 'Channels & Recipients')}
          </TabsTrigger>
          <TabsTrigger value="logs" data-testid="comms-tab-logs">
            <History className="mr-1.5 h-3.5 w-3.5" />
            {t('发送记录与退订名单', 'Delivery Logs & Opt-Outs')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="templates" data-testid="comms-tabpanel-templates">
          <CommsTemplatesTab
            templates={templates}
            loading={templatesLoading}
            loadError={templatesError}
            canManage={canManage}
            allowedLinkHosts={allowedLinkHosts}
            smsProviderMode={overview?.sms_channel.provider_mode ?? 'disabled'}
            smsRoutingPolicy={overview?.sms_channel.routing_policy}
            initialTemplateKey={initialTemplateKey}
            onReloadTemplates={loadTemplates}
            onTemplateSaved={handleTemplateSaved}
            onSwitchToLogs={handleSwitchToLogs}
          />
        </TabsContent>

        <TabsContent value="channels" data-testid="comms-tabpanel-channels">
          <CommsChannelsTab
            channels={channels}
            smtpConfigured={overview?.smtp_configured ?? false}
            templates={templates}
            loading={overviewLoading}
            loadError={overviewError}
            canManage={canManage}
            onReloadOverview={loadOverview}
            onSmsChannelSaved={handleSmsChannelSaved}
            onInternalRecipientsSaved={handleInternalRecipientsSaved}
            onSwitchToLogs={handleSwitchToLogs}
          />
        </TabsContent>

        <TabsContent value="logs" data-testid="comms-tabpanel-logs">
          <CommsLogsTab
            canManage={canManage}
            refreshTick={logsRefreshTick}
            onMutated={() => void loadOverview()}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
