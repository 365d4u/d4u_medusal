'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Globe,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import { useAdminI18n } from '@/lib/i18n'
import {
  formatLocaleNumber,
  formatPhase3Error,
  formatSuccessRatePercent,
  phase3Api,
} from '@/lib/phase3-api'
import {
  DISPLAY_TRACKING_CHANNELS,
  SITE_VERIFICATION_META,
  TRACKING_CHANNEL_META,
  buildSiteVerificationsSavePayload,
  evaluateProductionGates,
  getChannelBrowserEnabled,
  getChannelEditCapabilities,
  getChannelPublicId,
  translateChannelDeliveryEngine,
  translateChannelDeliveryMode,
  type AdminTrackingChannel,
  type DisplayTrackingChannelKey,
  type SiteVerificationEntry,
  type TestEventChannelKey,
} from '@/lib/tracking-channels'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { TrackingChannelConfigSheet } from './tracking-channel-sheet'

interface TrackingChannelsPanelProps {
  canManageTracking: boolean
  refreshTick: number
  onAuthError?: (err: unknown) => void
}

function deliveryModeBadgeVariant(mode: string): BadgeProps['variant'] {
  switch (mode) {
    case 'production':
      return 'success'
    case 'test':
      return 'info'
    case 'dry_run':
      return 'warning'
    default:
      return 'muted'
  }
}

function formatP95(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

export function TrackingChannelsPanel({
  canManageTracking,
  refreshTick,
  onAuthError,
}: TrackingChannelsPanelProps) {
  const { locale, t } = useAdminI18n()
  const isEn = locale === 'en'
  const caps = getChannelEditCapabilities(canManageTracking)

  const [channels, setChannels] = React.useState<AdminTrackingChannel[]>([])
  const [status, setStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [activeChannelKey, setActiveChannelKey] =
    React.useState<DisplayTrackingChannelKey | null>(null)

  // Quick test state per row
  const [quickTestingKey, setQuickTestingKey] = React.useState<TestEventChannelKey | null>(null)

  // Site verifications editor state
  const [verificationsDraft, setVerificationsDraft] = React.useState<SiteVerificationEntry[]>([])
  const [newVerifyName, setNewVerifyName] = React.useState<string>(SITE_VERIFICATION_META[0].name)
  const [newVerifyContent, setNewVerifyContent] = React.useState('')
  const [verifyError, setVerifyError] = React.useState<string | null>(null)
  const [verifyConflict, setVerifyConflict] = React.useState(false)
  const [savingVerifications, setSavingVerifications] = React.useState(false)

  const seqRef = React.useRef(0)

  const loadChannels = React.useCallback(async () => {
    const seq = ++seqRef.current
    setStatus('loading')
    setErrorObj(null)
    try {
      const res = await phase3Api.getTrackingChannels()
      if (seq !== seqRef.current) return
      const list = Array.isArray(res.channels) ? res.channels : []
      setChannels(list)
      const siteVer = list.find(c => c.channel === 'site_verifications')
      const entries = Array.isArray(siteVer?.public_config)
        ? (siteVer.public_config as SiteVerificationEntry[])
        : []
      setVerificationsDraft(entries)
      setVerifyError(null)
      setVerifyConflict(false)
      setStatus('loaded')
    } catch (err) {
      if (seq !== seqRef.current) return
      onAuthError?.(err)
      setErrorObj(err)
      setStatus('error')
    }
  }, [onAuthError])

  React.useEffect(() => {
    void loadChannels()
  }, [loadChannels, refreshTick])

  const channelMap = React.useMemo(() => {
    const map = new Map<string, AdminTrackingChannel>()
    for (const ch of channels) {
      map.set(ch.channel, ch)
    }
    return map
  }, [channels])

  const activeChannel = activeChannelKey ? (channelMap.get(activeChannelKey) ?? null) : null
  const siteVerificationChannel = channelMap.get('site_verifications') ?? null
  const sampleGates = channels[0]?.production_gates
  const gateSummary = React.useMemo(() => evaluateProductionGates(sampleGates), [sampleGates])

  const availableVerifyPlatforms = React.useMemo(() => {
    const used = new Set(verificationsDraft.map(v => v.name))
    return SITE_VERIFICATION_META.filter(m => !used.has(m.name))
  }, [verificationsDraft])

  React.useEffect(() => {
    if (
      availableVerifyPlatforms.length > 0 &&
      !availableVerifyPlatforms.some(p => p.name === newVerifyName)
    ) {
      setNewVerifyName(availableVerifyPlatforms[0].name)
    }
  }, [availableVerifyPlatforms, newVerifyName])

  const handleQuickTest = async (channelKey: TestEventChannelKey) => {
    if (!caps.canSendTestEvent || quickTestingKey) return
    setQuickTestingKey(channelKey)
    try {
      const res = await phase3Api.sendTrackingTestEvent(channelKey, 'purchase')
      if (res.status === 'sent') {
        toast.success(
          t(
            `${TRACKING_CHANNEL_META[channelKey].nameZh} 测试事件已送达（HTTP ${res.http_status ?? '—'} · ${Math.round(res.duration_ms)} ms）`,
            `${TRACKING_CHANNEL_META[channelKey].nameEn} test delivered (HTTP ${res.http_status ?? '—'} · ${Math.round(res.duration_ms)} ms)`
          )
        )
      } else {
        toast.warning(
          t(
            `${TRACKING_CHANNEL_META[channelKey].nameZh} 自测返回 ${res.status}${res.error ? `：${res.error}` : ''}`,
            `${TRACKING_CHANNEL_META[channelKey].nameEn} test returned ${res.status}${res.error ? `: ${res.error}` : ''}`
          )
        )
      }
    } catch (err) {
      toast.error(formatPhase3Error(err, locale))
    } finally {
      setQuickTestingKey(null)
    }
  }

  const handleAddVerification = () => {
    if (!caps.canEditSiteVerifications) return
    setVerifyError(null)
    const content = newVerifyContent.trim()
    if (!content) {
      setVerifyError(t('请输入平台提供的验证码', 'Please enter the verification code from the platform.'))
      return
    }
    if (!/^[a-zA-Z0-9_+./=-]{1,512}$/.test(content)) {
      setVerifyError(
        t(
          '验证码格式无效，请仅粘贴 content 属性值，不要粘贴整段 HTML 标签。',
          'Invalid verification code. Paste only the content value, not the full meta tag.'
        )
      )
      return
    }
    if (verificationsDraft.some(item => item.name === newVerifyName)) {
      setVerifyError(t('该平台域名验证标签已存在', 'A verification tag for this platform already exists.'))
      return
    }
    setVerificationsDraft(prev => [...prev, { name: newVerifyName, content }])
    setNewVerifyContent('')
  }

  const handleRemoveVerification = (name: string) => {
    if (!caps.canEditSiteVerifications) return
    setVerifyError(null)
    setVerificationsDraft(prev => prev.filter(item => item.name !== name))
  }

  const handleSaveVerifications = async () => {
    if (!caps.canEditSiteVerifications) return
    setVerifyError(null)
    setVerifyConflict(false)
    const expectedVersion = siteVerificationChannel?.version ?? 0
    const built = buildSiteVerificationsSavePayload(verificationsDraft, expectedVersion)
    if (!built.ok) {
      setVerifyError(isEn ? built.errorEn : built.errorZh)
      return
    }
    setSavingVerifications(true)
    try {
      await phase3Api.updateTrackingChannel('site_verifications', built.payload)
      toast.success(
        t('域名验证标签已保存并立即生效', 'Domain verification tags saved and refreshed.')
      )
      await loadChannels()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409) {
        setVerifyConflict(true)
      }
      setVerifyError(formatPhase3Error(err, locale))
    } finally {
      setSavingVerifications(false)
    }
  }

  if (status === 'loading' && channels.length === 0) {
    return (
      <div className="space-y-4" data-testid="tracking-channels-loading">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-80 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    )
  }

  if (status === 'error' && channels.length === 0) {
    return (
      <Alert variant="destructive" data-testid="tracking-channels-error">
        <AlertTriangle className="h-4 w-4" />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <AlertTitle>
              {t('渠道配置加载失败', 'Unable to load tracking channels')}
            </AlertTitle>
            <AlertDescription>{formatPhase3Error(errorObj, locale)}</AlertDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadChannels()}
            className="shrink-0 bg-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('重试', 'Retry')}
          </Button>
        </div>
      </Alert>
    )
  }

  return (
    <div className="space-y-6" data-testid="tracking-channels-panel">
      {/* Environment Safety Lock Banner */}
      {sampleGates && (
        <Card className="border-[#E5E5E5] bg-[#F6F6F6] shadow-none" data-testid="tracking-production-gates-banner">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              {gateSummary.allPassed ? (
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              )}
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-[#0B0B0B]">
                  {gateSummary.allPassed
                    ? t('正式环境安全校验已通过', 'Production safety checks passed')
                    : t('环境安全锁已启用（保护非正式环境）', 'Environment safety lock active')}
                </p>
                <p className="text-xs text-zinc-600">
                  {gateSummary.allPassed
                    ? t(
                        '所有正式回传保护条件均已满足，已设为「正式」模式的渠道将发送真实转化。',
                        'All production safeguards are satisfied. Channels in Production mode will send live conversions.'
                      )
                    : t(
                        '当前站点未完全满足正式发布条件，即使保存为正式模式，系统也会自动阻止真实正式回传。',
                        'This environment does not meet all live release checks. Real production delivery stays blocked automatically.'
                      )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {([
                ['node_env', t('生产运行时', 'Prod Runtime')],
                ['business_environment', t('正式环境', 'Prod Env')],
                ['https_origin', t('HTTPS 域名', 'HTTPS Origin')],
                ['allowed_host', t('受信任域名', 'Trusted Host')],
              ] as const).map(([key, label]) => (
                <Badge
                  key={key}
                  variant={sampleGates[key] ? 'success' : 'warning'}
                  className="text-[11px]"
                >
                  {sampleGates[key] ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <Lock className="h-3 w-3" />
                  )}
                  {label}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 7 Channels Overview Table */}
      <Card className="border-[#E5E5E5] bg-white shadow-none">
        <CardHeader className="border-b border-[#E5E5E5] pb-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-[#0B0B0B]">
                {t('广告与分析渠道配置', 'Ad & Analytics Channels')}
              </CardTitle>
              <CardDescription className="text-xs text-zinc-600">
                {t(
                  '集中管理 7 大渠道的前端像素、服务端回传模式、密钥状态与近 24 小时送达健康度。保存后全站自动热刷新。',
                  'Manage storefront pixels, server delivery modes, credentials, and 24h health across all 7 channels. Changes hot-reload automatically.'
                )}
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadChannels()}
              className="w-fit border-[#E5E5E5] bg-white"
              data-testid="tracking-channels-refresh-btn"
            >
              <RefreshCw className={status === 'loading' ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
              {t('刷新状态', 'Refresh')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table data-testid="tracking-channels-table">
              <TableHeader>
                <TableRow className="border-[#E5E5E5] bg-[#F6F6F6] hover:bg-[#F6F6F6]">
                  <TableHead className="text-xs font-semibold text-[#0B0B0B]">
                    {t('渠道', 'Channel')}
                  </TableHead>
                  <TableHead className="text-xs font-semibold text-[#0B0B0B]">
                    {t('前端像素 / ID', 'Browser Tag / ID')}
                  </TableHead>
                  <TableHead className="text-xs font-semibold text-[#0B0B0B]">
                    {t('回传模式 & 方式', 'Delivery Mode')}
                  </TableHead>
                  <TableHead className="text-xs font-semibold text-[#0B0B0B]">
                    {t('密钥状态', 'Credentials')}
                  </TableHead>
                  <TableHead className="text-xs font-semibold text-[#0B0B0B]">
                    {t('近 24h 健康度', '24h Health')}
                  </TableHead>
                  <TableHead className="text-right text-xs font-semibold text-[#0B0B0B]">
                    {t('操作', 'Actions')}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {DISPLAY_TRACKING_CHANNELS.map(key => {
                  const row = channelMap.get(key)
                  const meta = TRACKING_CHANNEL_META[key]
                  const publicId = row ? getChannelPublicId(row) : null
                  const browserEnabled = row ? getChannelBrowserEnabled(row) : false
                  const stats = row?.stats_24h ?? {
                    sent: 0,
                    failed: 0,
                    rate: null,
                    p95_ms: null,
                    last_error: null,
                  }

                  return (
                    <TableRow
                      key={key}
                      className="border-[#E5E5E5] hover:bg-[#F6F6F6]/70"
                      data-testid={`tracking-channel-row-${key}`}
                    >
                      <TableCell className="align-top py-3.5">
                        <div className="font-medium text-sm text-[#0B0B0B]">
                          {isEn ? meta.nameEn : meta.nameZh}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 max-w-xs">
                          {isEn ? meta.subtitleEn : meta.subtitleZh}
                        </div>
                      </TableCell>

                      <TableCell className="align-top py-3.5">
                        <div className="flex flex-col gap-1">
                          <div>
                            <Badge variant={browserEnabled ? 'success' : 'muted'} className="text-[11px]">
                              {browserEnabled ? t('已开启', 'Enabled') : t('未开启', 'Off')}
                            </Badge>
                          </div>
                          <span className="font-mono text-xs text-zinc-700">
                            {publicId ?? '—'}
                          </span>
                        </div>
                      </TableCell>

                      <TableCell className="align-top py-3.5">
                        {meta.supportsServerDelivery && row ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={deliveryModeBadgeVariant(row.mode)} className="text-[11px]">
                              {translateChannelDeliveryMode(row.mode, locale)}
                            </Badge>
                            <Badge variant="outline" className="text-[11px] border-[#E5E5E5]">
                              {translateChannelDeliveryEngine(row.delivery_engine, locale)}
                            </Badge>
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-500">
                            {t('仅前端标签', 'Browser only')}
                          </span>
                        )}
                      </TableCell>

                      <TableCell className="align-top py-3.5">
                        {meta.supportsServerDelivery && row ? (
                          row.has_secret ? (
                            <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-mono">
                              <KeyRound className="h-3.5 w-3.5 shrink-0" />
                              <span>{row.secret_hint ?? '••••'}</span>
                            </div>
                          ) : (
                            <span className="text-xs text-zinc-500">
                              {t('未配置', 'Not set')}
                            </span>
                          )
                        ) : (
                          <span className="text-xs text-zinc-400">—</span>
                        )}
                      </TableCell>

                      <TableCell className="align-top py-3.5">
                        {meta.supportsServerDelivery ? (
                          <div className="space-y-0.5 text-xs tabular-nums">
                            <div className="flex items-center gap-2">
                              <span className="text-emerald-700">
                                {t('成功', 'OK')} {formatLocaleNumber(stats.sent, locale)}
                              </span>
                              <span className={stats.failed > 0 ? 'text-red-600 font-medium' : 'text-zinc-500'}>
                                {t('失败', 'Fail')} {formatLocaleNumber(stats.failed, locale)}
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-500">
                              {t('成功率', 'Rate')}: {formatSuccessRatePercent(stats.rate)} · P95:{' '}
                              {formatP95(stats.p95_ms)}
                            </div>
                            {stats.last_error && (
                              <div className="text-[11px] text-red-600 truncate max-w-[200px]" title={stats.last_error}>
                                {stats.last_error}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-400">—</span>
                        )}
                      </TableCell>

                      <TableCell className="align-top py-3.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {meta.supportsTestEvent && caps.canSendTestEvent && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={quickTestingKey === key}
                              onClick={() => void handleQuickTest(key as TestEventChannelKey)}
                              className="h-8 border-[#E5E5E5] bg-white text-xs"
                              data-testid={`tracking-channel-quick-test-${key}`}
                            >
                              <FlaskConical className="h-3.5 w-3.5" />
                              {quickTestingKey === key
                                ? t('自测中...', 'Testing...')
                                : t('一键自测', 'Test')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant={caps.isReadOnly ? 'outline' : 'default'}
                            size="sm"
                            onClick={() => setActiveChannelKey(key)}
                            className={
                              caps.isReadOnly
                                ? 'h-8 border-[#E5E5E5] bg-white text-xs text-[#0B0B0B]'
                                : 'h-8 bg-[#0B0B0B] text-white hover:bg-zinc-800 text-xs'
                            }
                            data-testid={`tracking-channel-configure-${key}`}
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                            {caps.isReadOnly ? t('查看', 'View') : t('配置', 'Configure')}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Site Verifications Section */}
      <Card className="border-[#E5E5E5] bg-white shadow-none" data-testid="tracking-site-verifications-card">
        <CardHeader className="border-b border-[#E5E5E5] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[#0B0B0B]" />
              <CardTitle className="text-base font-semibold text-[#0B0B0B]">
                {t('域名验证标签（Site Verifications）', 'Domain Verification Tags')}
              </CardTitle>
            </div>
            {siteVerificationChannel && (
              <Badge variant="outline" className="font-mono text-[11px] border-[#E5E5E5]">
                v{siteVerificationChannel.version}
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs text-zinc-600">
            {t(
              '仅支持白名单广告与搜索平台的域名所有权验证标签（自动输出至官网页面头部，保存即热生效）。',
              'Manage allowlisted domain ownership verification tags for Pinterest, Meta, Google, Bing, and TikTok. Changes take effect immediately.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-5">
          {verificationsDraft.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#E5E5E5] bg-[#F6F6F6] px-4 py-6 text-center text-xs text-zinc-500">
              {t('尚未配置任何域名验证标签', 'No domain verification tags configured yet.')}
            </div>
          ) : (
            <div className="space-y-2">
              {verificationsDraft.map(entry => {
                const meta = SITE_VERIFICATION_META.find(m => m.name === entry.name)
                return (
                  <div
                    key={entry.name}
                    className="flex flex-col gap-2 rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    data-testid={`site-verification-item-${entry.name}`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-[#0B0B0B]">
                          {meta ? (isEn ? meta.platformEn : meta.platformZh) : entry.name}
                        </span>
                        <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 border border-[#E5E5E5]">
                          {entry.name}
                        </code>
                      </div>
                      <p className="font-mono text-xs text-zinc-700 break-all">{entry.content}</p>
                    </div>
                    {!caps.isReadOnly && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveVerification(entry.name)}
                        className="h-7 shrink-0 text-red-600 hover:bg-red-50 hover:text-red-700"
                        data-testid={`site-verification-remove-${entry.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('移除', 'Remove')}
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {!caps.isReadOnly && availableVerifyPlatforms.length > 0 && (
            <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-[#E5E5E5] bg-white p-3.5 sm:grid-cols-[220px_1fr_auto] sm:items-end">
              <div className="space-y-1">
                <Label className="text-xs text-zinc-700">{t('验证平台', 'Platform')}</Label>
                <Select value={newVerifyName} onValueChange={setNewVerifyName}>
                  <SelectTrigger
                    className="bg-white border-[#E5E5E5]"
                    data-testid="site-verification-platform-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-white border-[#E5E5E5]">
                    {availableVerifyPlatforms.map(p => (
                      <SelectItem key={p.name} value={p.name}>
                        {isEn ? p.platformEn : p.platformZh}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="site-verification-code-input" className="text-xs text-zinc-700">
                  {t('验证码（content 值）', 'Verification Code (content)')}
                </Label>
                <Input
                  id="site-verification-code-input"
                  value={newVerifyContent}
                  onChange={e => setNewVerifyContent(e.target.value)}
                  placeholder={
                    SITE_VERIFICATION_META.find(m => m.name === newVerifyName)?.placeholder ?? ''
                  }
                  className="bg-white border-[#E5E5E5] font-mono text-xs"
                  data-testid="site-verification-code-input"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddVerification}
                className="border-[#E5E5E5] bg-white"
                data-testid="site-verification-add-btn"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('添加', 'Add')}
              </Button>
            </div>
          )}

          {verifyError && (
            <Alert variant="destructive" data-testid="site-verification-error">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <AlertDescription className="text-xs">{verifyError}</AlertDescription>
                {verifyConflict && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void loadChannels()}
                    className="shrink-0 bg-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('重新加载', 'Reload')}
                  </Button>
                )}
              </div>
            </Alert>
          )}

          {!caps.isReadOnly && (
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={savingVerifications}
                onClick={() => void handleSaveVerifications()}
                className="bg-[#0B0B0B] text-white hover:bg-zinc-800"
                data-testid="site-verification-save-btn"
              >
                {savingVerifications
                  ? t('保存中...', 'Saving...')
                  : t('保存域名验证标签', 'Save Domain Verifications')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <TrackingChannelConfigSheet
        channel={activeChannel}
        canManageTracking={canManageTracking}
        onClose={() => setActiveChannelKey(null)}
        onReloadChannels={loadChannels}
      />
    </div>
  )
}
