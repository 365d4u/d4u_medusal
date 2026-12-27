'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import { useAdminI18n } from '@/lib/i18n'
import { formatPhase3Error, phase3Api } from '@/lib/phase3-api'
import {
  GOOGLE_ADS_LABEL_KEYS,
  GOOGLE_ADS_LABEL_META,
  TRACKING_CHANNEL_META,
  TRACKING_DELIVERY_MODES,
  buildChannelSavePayload,
  buildChannelSecretPayload,
  createChannelFormDraft,
  evaluateProductionGates,
  getChannelEditCapabilities,
  getRequiredSecretFields,
  translateChannelDeliveryEngine,
  translateChannelDeliveryMode,
  type AdminTrackingChannel,
  type ChannelFormDraft,
  type DisplayTrackingChannelKey,
  type TestEventChannelKey,
  type TrackingDeliveryEngine,
  type TrackingDeliveryMode,
  type TrackingTestEventResponse,
} from '@/lib/tracking-channels'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'

interface TrackingChannelConfigSheetProps {
  channel: AdminTrackingChannel | null
  canManageTracking: boolean
  onClose: () => void
  onReloadChannels: () => Promise<void>
}

function testResultVariant(status: string): BadgeProps['variant'] {
  if (status === 'sent') return 'success'
  if (status === 'skipped_dry_run') return 'warning'
  return 'destructive'
}

export function TrackingChannelConfigSheet({
  channel,
  canManageTracking,
  onClose,
  onReloadChannels,
}: TrackingChannelConfigSheetProps) {
  const { locale, t } = useAdminI18n()
  const isEn = locale === 'en'
  const caps = getChannelEditCapabilities(canManageTracking)

  const channelKey =
    channel && channel.channel !== 'site_verifications'
      ? (channel.channel as DisplayTrackingChannelKey)
      : null
  const meta = channelKey ? TRACKING_CHANNEL_META[channelKey] : null

  const [draft, setDraft] = React.useState<ChannelFormDraft | null>(null)
  const [formError, setFormError] = React.useState<string | null>(null)
  const [versionConflict, setVersionConflict] = React.useState(false)
  const [savingConfig, setSavingConfig] = React.useState(false)

  // Secret write-only state
  const [secretInputs, setSecretInputs] = React.useState<Record<string, string>>({})
  const [secretError, setSecretError] = React.useState<string | null>(null)
  const [savingSecret, setSavingSecret] = React.useState(false)
  const [clearingSecret, setClearingSecret] = React.useState(false)

  // Test event state
  const [testEventType, setTestEventType] = React.useState<'purchase' | 'lead'>('purchase')
  const [testingEvent, setTestingEvent] = React.useState(false)
  const [testResult, setTestResult] = React.useState<TrackingTestEventResponse | null>(null)
  const [testError, setTestError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!channel || channel.channel === 'site_verifications') {
      setDraft(null)
      setFormError(null)
      setVersionConflict(false)
      setSecretInputs({})
      setSecretError(null)
      setTestResult(null)
      setTestError(null)
      return
    }
    setDraft(createChannelFormDraft(channel))
    setFormError(null)
    setVersionConflict(false)
    setSecretInputs({})
    setSecretError(null)
    setTestResult(null)
    setTestError(null)
  }, [channel])

  const gateSummary = React.useMemo(
    () => evaluateProductionGates(channel?.production_gates),
    [channel?.production_gates]
  )

  const secretFields = React.useMemo(() => {
    if (!channelKey || !draft) return []
    return getRequiredSecretFields(channelKey, draft.deliveryEngine)
  }, [channelKey, draft])

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!channel || !channelKey || !draft || !caps.canEditChannel) return
    setFormError(null)
    setVersionConflict(false)

    const built = buildChannelSavePayload(channelKey, draft, channel.version)
    if (!built.ok) {
      setFormError(isEn ? built.errorEn : built.errorZh)
      return
    }

    setSavingConfig(true)
    try {
      await phase3Api.updateTrackingChannel(channelKey, built.payload)
      toast.success(
        t('渠道配置已保存并立即生效', 'Channel configuration saved and refreshed.')
      )
      await onReloadChannels()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409) {
        setVersionConflict(true)
        setFormError(formatPhase3Error(err, locale))
      } else {
        setFormError(formatPhase3Error(err, locale))
      }
    } finally {
      setSavingConfig(false)
    }
  }

  const handleSaveSecret = async () => {
    if (!channel || !channelKey || !draft || !caps.canWriteSecret) return
    setSecretError(null)
    const built = buildChannelSecretPayload(channelKey, draft.deliveryEngine, secretInputs)
    if (!built.ok) {
      setSecretError(isEn ? built.errorEn : built.errorZh)
      return
    }
    setSavingSecret(true)
    try {
      await phase3Api.updateTrackingChannelSecret(channelKey, built.payload)
      setSecretInputs({})
      toast.success(t('服务端密钥已安全保存', 'Server credentials saved.'))
      await onReloadChannels()
    } catch (err) {
      setSecretError(formatPhase3Error(err, locale))
    } finally {
      setSavingSecret(false)
    }
  }

  const handleClearSecret = async () => {
    if (!channel || !channelKey || !caps.canClearSecret) return
    setSecretError(null)
    setClearingSecret(true)
    try {
      await phase3Api.updateTrackingChannelSecret(channelKey, { clear: true })
      setSecretInputs({})
      toast.success(
        t('已清空自定义密钥（若需停止发送请同时关闭渠道）', 'Custom credentials cleared. Disable the channel explicitly to stop sending.')
      )
      await onReloadChannels()
    } catch (err) {
      setSecretError(formatPhase3Error(err, locale))
    } finally {
      setClearingSecret(false)
    }
  }

  const handleSendTestEvent = async () => {
    if (!channel || !channelKey || !meta?.supportsTestEvent || !caps.canSendTestEvent) return
    setTestError(null)
    setTestResult(null)
    setTestingEvent(true)
    try {
      const res = await phase3Api.sendTrackingTestEvent(
        channelKey as TestEventChannelKey,
        testEventType
      )
      setTestResult(res)
      if (res.status === 'sent') {
        toast.success(t('测试事件发送成功', 'Test event delivered successfully.'))
      } else {
        toast.warning(t('测试事件已返回结果，请查看摘要', 'Test event finished. Check summary details.'))
      }
    } catch (err) {
      setTestError(formatPhase3Error(err, locale))
    } finally {
      setTestingEvent(false)
    }
  }

  return (
    <Sheet open={Boolean(channel && meta && draft)} onOpenChange={open => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-xl bg-white text-[#0B0B0B] border-l border-[#E5E5E5] p-0 flex flex-col"
        data-testid="tracking-channel-sheet"
      >
        {channel && meta && draft && channelKey && (
          <>
            <SheetHeader className="border-b border-[#E5E5E5] bg-[#F6F6F6] px-6 py-4">
              <div className="flex flex-wrap items-center gap-2 pr-6">
                <SheetTitle className="text-base font-semibold text-[#0B0B0B]">
                  {isEn ? meta.nameEn : meta.nameZh}
                </SheetTitle>
                <Badge variant="outline" className="font-mono text-[11px]">
                  v{channel.version}
                </Badge>
                {caps.isReadOnly && (
                  <Badge variant="muted" data-testid="channel-sheet-readonly-badge">
                    <Lock className="h-3 w-3" />
                    {t('只读', 'Read-only')}
                  </Badge>
                )}
              </div>
              <SheetDescription className="text-xs text-zinc-600">
                {isEn ? meta.subtitleEn : meta.subtitleZh}
              </SheetDescription>
            </SheetHeader>

            <ScrollArea className="flex-1 px-6 py-5">
              <div className="space-y-6 pb-6">
                {caps.isReadOnly && (
                  <Alert className="border-[#E5E5E5] bg-[#F6F6F6]" data-testid="channel-sheet-readonly-notice">
                    <Lock className="h-4 w-4 text-[#0B0B0B]" />
                    <AlertTitle className="text-xs font-semibold text-[#0B0B0B]">
                      {t('当前账号为只读权限', 'Read-only access')}
                    </AlertTitle>
                    <AlertDescription className="text-xs text-zinc-600">
                      {t(
                        '您可以查看渠道运行状态与公开编号，修改配置、写入密钥或发送测试事件需要「追踪管理」权限。',
                        'You can view channel posture and public IDs. Managing channel settings, credentials, or test events requires Tracking Management permission.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {channelKey === 'gtm_restricted' && (
                  <Alert className="border-amber-300 bg-amber-50 text-amber-950" data-testid="gtm-safety-redline-alert">
                    <ShieldAlert className="h-4 w-4 text-amber-700" />
                    <AlertTitle className="text-xs font-semibold">
                      {t('支付与账号页面永久屏蔽', 'Permanently blocked on sensitive routes')}
                    </AlertTitle>
                    <AlertDescription className="text-xs text-amber-900">
                      {t(
                        '为保障支付与账户安全，受控 GTM 仅在公开商品与营销页面加载，结账页、收款页、账号页、登录页与预览页在代码层永久禁止注入。',
                        'For payment and account safety, Restricted GTM only loads on public marketing pages. Checkout, payment, account, login, invoice, and preview pages are permanently excluded in code.'
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {/* Section 1: Public Config & Delivery Settings */}
                <form onSubmit={handleSaveConfig} className="space-y-4" data-testid="channel-config-form">
                  <div className="flex items-center justify-between rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] px-4 py-3">
                    <div>
                      <p className="text-sm font-medium text-[#0B0B0B]">
                        {t('启用前端追踪标签', 'Enable storefront browser tag')}
                      </p>
                      <p className="text-xs text-zinc-600">
                        {t(
                          '控制官网浏览器端是否加载此渠道标签（独立于服务端回传模式）',
                          'Controls whether this channel tag loads on the storefront independently of server delivery.'
                        )}
                      </p>
                    </div>
                    <Switch
                      checked={draft.enabled}
                      disabled={caps.isReadOnly || savingConfig}
                      onCheckedChange={checked =>
                        setDraft(prev => (prev ? { ...prev, enabled: checked } : prev))
                      }
                      aria-label={t('启用前端追踪标签', 'Enable storefront browser tag')}
                      data-testid="channel-enabled-switch"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="channel-public-id" className="text-xs font-medium text-[#0B0B0B]">
                      {isEn ? meta.idLabelEn : meta.idLabelZh}
                    </Label>
                    <Input
                      id="channel-public-id"
                      value={draft.publicId}
                      disabled={caps.isReadOnly || savingConfig}
                      placeholder={meta.idPlaceholder}
                      onChange={e =>
                        setDraft(prev => (prev ? { ...prev, publicId: e.target.value } : prev))
                      }
                      className="font-mono text-sm bg-white border-[#E5E5E5]"
                      data-testid="channel-public-id-input"
                    />
                    <p className="text-[11px] text-zinc-500">
                      {isEn ? meta.idHintEn : meta.idHintZh}
                    </p>
                  </div>

                  {meta.flagField && (
                    <div className="flex items-center justify-between rounded-lg border border-[#E5E5E5] bg-white px-4 py-3">
                      <Label
                        htmlFor="channel-extra-flag"
                        className="text-xs font-medium text-[#0B0B0B] cursor-pointer"
                      >
                        {isEn ? meta.flagLabelEn : meta.flagLabelZh}
                      </Label>
                      <Switch
                        id="channel-extra-flag"
                        checked={draft.flagValue}
                        disabled={caps.isReadOnly || savingConfig}
                        onCheckedChange={checked =>
                          setDraft(prev => (prev ? { ...prev, flagValue: checked } : prev))
                        }
                        data-testid="channel-flag-switch"
                      />
                    </div>
                  )}

                  {channelKey === 'google_ads' && (
                    <div className="space-y-3 rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] p-4">
                      <div>
                        <p className="text-xs font-semibold text-[#0B0B0B]">
                          {t('Google Ads 转化标签（可选）', 'Google Ads Conversion Labels (Optional)')}
                        </p>
                        <p className="text-[11px] text-zinc-600">
                          {t(
                            '填写各转化动作对应的 Label，留空则该动作不上报 Google Ads。',
                            'Provide the conversion label for each action; leave blank to skip.'
                          )}
                        </p>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {GOOGLE_ADS_LABEL_KEYS.map(labelKey => (
                          <div key={labelKey} className="space-y-1">
                            <Label
                              htmlFor={`gads-label-${labelKey}`}
                              className="text-[11px] text-zinc-700"
                            >
                              {isEn
                                ? GOOGLE_ADS_LABEL_META[labelKey].en
                                : GOOGLE_ADS_LABEL_META[labelKey].zh}
                            </Label>
                            <Input
                              id={`gads-label-${labelKey}`}
                              value={draft.googleAdsLabels[labelKey] ?? ''}
                              disabled={caps.isReadOnly || savingConfig}
                              placeholder="AbCdEf123456"
                              onChange={e =>
                                setDraft(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        googleAdsLabels: {
                                          ...prev.googleAdsLabels,
                                          [labelKey]: e.target.value,
                                        },
                                      }
                                    : prev
                                )
                              }
                              className="h-8 font-mono text-xs bg-white border-[#E5E5E5]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {meta.supportsServerDelivery && (
                    <div className="space-y-4 rounded-lg border border-[#E5E5E5] bg-white p-4">
                      <p className="text-xs font-semibold text-[#0B0B0B]">
                        {t('服务端转化回传设置', 'Server-Side Conversion Delivery')}
                      </p>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label className="text-xs text-zinc-700">
                            {t('运行模式', 'Delivery Mode')}
                          </Label>
                          <Select
                            value={draft.mode}
                            disabled={caps.isReadOnly || savingConfig}
                            onValueChange={val =>
                              setDraft(prev =>
                                prev ? { ...prev, mode: val as TrackingDeliveryMode } : prev
                              )
                            }
                          >
                            <SelectTrigger
                              className="bg-white border-[#E5E5E5]"
                              data-testid="channel-mode-select"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="bg-white border-[#E5E5E5]">
                              {TRACKING_DELIVERY_MODES.map(mode => (
                                <SelectItem key={mode} value={mode}>
                                  {translateChannelDeliveryMode(mode, locale)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-1.5">
                          <Label className="text-xs text-zinc-700">
                            {t('发送方式', 'Delivery Method')}
                          </Label>
                          <Select
                            value={draft.deliveryEngine}
                            disabled={caps.isReadOnly || savingConfig}
                            onValueChange={val =>
                              setDraft(prev =>
                                prev
                                  ? { ...prev, deliveryEngine: val as TrackingDeliveryEngine }
                                  : prev
                              )
                            }
                          >
                            <SelectTrigger
                              className="bg-white border-[#E5E5E5]"
                              data-testid="channel-engine-select"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="bg-white border-[#E5E5E5]">
                              <SelectItem value="direct">
                                {translateChannelDeliveryEngine('direct', locale)}
                              </SelectItem>
                              {meta.supportsZernioRelay && (
                                <SelectItem value="zernio">
                                  {translateChannelDeliveryEngine('zernio', locale)}
                                </SelectItem>
                              )}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {!meta.supportsDirectServer && draft.deliveryEngine === 'direct' && (
                        <p className="text-[11px] text-zinc-500">
                          {t(
                            '提示：当前渠道服务端回传推荐使用 Zernio 转发方式；直连模式下仅运行官网前端标签。',
                            'Note: Zernio Relay is recommended for server-side delivery on this channel; direct mode runs browser tags only.'
                          )}
                        </p>
                      )}

                      {meta.supportsTestCode && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <Label htmlFor="channel-test-code" className="text-xs text-zinc-700">
                              {t('测试事件码 (Test Event Code)', 'Test Event Code')}
                            </Label>
                            {!caps.isReadOnly && draft.testEventCode && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft(prev => (prev ? { ...prev, testEventCode: '' } : prev))
                                }
                                className="text-[11px] text-zinc-500 underline hover:text-[#0B0B0B] cursor-pointer"
                              >
                                {t('清空', 'Clear')}
                              </button>
                            )}
                          </div>
                          <Input
                            id="channel-test-code"
                            value={draft.testEventCode}
                            disabled={caps.isReadOnly || savingConfig}
                            placeholder="TEST12345"
                            onChange={e =>
                              setDraft(prev =>
                                prev ? { ...prev, testEventCode: e.target.value } : prev
                              )
                            }
                            className="font-mono text-xs bg-white border-[#E5E5E5]"
                            data-testid="channel-test-code-input"
                          />
                          <p className="text-[11px] text-zinc-500">
                            {t(
                              '仅用于测试模式和一键自测，留空保存将清除测试码。',
                              'Used for test mode and one-click self-tests. Save empty to clear.'
                            )}
                          </p>
                        </div>
                      )}

                      {draft.mode === 'production' && !gateSummary.allPassed && (
                        <Alert className="border-amber-300 bg-amber-50 text-amber-950">
                          <AlertTriangle className="h-4 w-4 text-amber-700" />
                          <AlertTitle className="text-xs font-semibold">
                            {t('当前环境安全锁未全部通过', 'Environment safety lock active')}
                          </AlertTitle>
                          <AlertDescription className="text-xs text-amber-900">
                            {t(
                              '您可以在此预先保存正式模式配置，但在满足全部正式环境校验前，系统不会对外发送真实正式转化。',
                              'You can save production settings here, but real production delivery remains locked until all environment safety checks pass.'
                            )}
                          </AlertDescription>
                        </Alert>
                      )}
                    </div>
                  )}

                  {formError && (
                    <Alert variant="destructive" data-testid="channel-config-error">
                      <AlertTriangle className="h-4 w-4" />
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <AlertTitle className="text-xs font-semibold">
                            {versionConflict
                              ? t('配置版本冲突（409）', 'Version Conflict (409)')
                              : t('保存失败', 'Could not save')}
                          </AlertTitle>
                          <AlertDescription className="text-xs">{formError}</AlertDescription>
                        </div>
                        {versionConflict && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void onReloadChannels()}
                            className="shrink-0 bg-white"
                            data-testid="channel-conflict-reload-btn"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            {t('加载最新', 'Reload')}
                          </Button>
                        )}
                      </div>
                    </Alert>
                  )}

                  {!caps.isReadOnly && (
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={savingConfig}
                        className="bg-[#0B0B0B] text-white hover:bg-zinc-800"
                        data-testid="channel-save-btn"
                      >
                        {savingConfig
                          ? t('保存中...', 'Saving...')
                          : t('保存渠道配置', 'Save Channel Settings')}
                      </Button>
                    </div>
                  )}
                </form>

                {/* Section 2: Server Secret Zone (Write-Only) */}
                {meta.supportsServerDelivery && secretFields.length > 0 && (
                  <>
                    <Separator className="bg-[#E5E5E5]" />
                    <div
                      className="space-y-4 rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] p-4"
                      data-testid="channel-secret-section"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <KeyRound className="h-4 w-4 text-[#0B0B0B]" />
                          <h3 className="text-sm font-semibold text-[#0B0B0B]">
                            {t('服务端密钥管理', 'Server Credentials')}
                          </h3>
                        </div>
                        {channel.has_secret ? (
                          <Badge variant="success" className="font-mono text-[11px]">
                            {t('已配置', 'Configured')}
                            {channel.secret_hint ? ` ${channel.secret_hint}` : ''}
                          </Badge>
                        ) : (
                          <Badge variant="muted" className="text-[11px]">
                            {t('未配置密钥', 'Not configured')}
                          </Badge>
                        )}
                      </div>

                      <p className="text-xs text-zinc-600">
                        {t(
                          '密钥采用只写保护，保存后仅显示脱敏尾号，不会回显明文。',
                          'Credentials are write-only. After saving, only the masked tail is shown and plaintext is never echoed.'
                        )}
                      </p>

                      {!caps.isReadOnly ? (
                        <>
                          <div className="space-y-3">
                            {secretFields.map(field => (
                              <div key={field.key} className="space-y-1">
                                <Label
                                  htmlFor={`secret-${field.key}`}
                                  className="text-xs font-medium text-[#0B0B0B]"
                                >
                                  {isEn ? field.labelEn : field.labelZh}
                                </Label>
                                <Input
                                  id={`secret-${field.key}`}
                                  type="password"
                                  autoComplete="new-password"
                                  value={secretInputs[field.key] ?? ''}
                                  disabled={savingSecret || clearingSecret}
                                  placeholder={isEn ? field.placeholderEn : field.placeholderZh}
                                  onChange={e =>
                                    setSecretInputs(prev => ({
                                      ...prev,
                                      [field.key]: e.target.value,
                                    }))
                                  }
                                  className="bg-white border-[#E5E5E5] font-mono text-xs"
                                  data-testid={`channel-secret-input-${field.key}`}
                                />
                              </div>
                            ))}
                          </div>

                          {secretError && (
                            <Alert variant="destructive" data-testid="channel-secret-error">
                              <AlertTriangle className="h-4 w-4" />
                              <AlertDescription className="text-xs">{secretError}</AlertDescription>
                            </Alert>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={clearingSecret || savingSecret || !channel.has_secret}
                              onClick={() => void handleClearSecret()}
                              className="bg-white border-[#E5E5E5] text-red-700 hover:bg-red-50 hover:text-red-800"
                              data-testid="channel-secret-clear-btn"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {clearingSecret
                                ? t('清空中...', 'Clearing...')
                                : t('清空密钥', 'Clear Credentials')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={savingSecret || clearingSecret}
                              onClick={() => void handleSaveSecret()}
                              className="bg-[#0B0B0B] text-white hover:bg-zinc-800"
                              data-testid="channel-secret-save-btn"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              {savingSecret
                                ? t('保存中...', 'Saving...')
                                : t('保存密钥', 'Save Credentials')}
                            </Button>
                          </div>
                        </>
                      ) : (
                        <p className="text-xs text-zinc-500">
                          {t(
                            '只读账号无法写入或清空服务端密钥。',
                            'Read-only accounts cannot write or clear server credentials.'
                          )}
                        </p>
                      )}
                    </div>
                  </>
                )}

                {/* Section 3: One-Click Self-Test */}
                {meta.supportsTestEvent && (
                  <>
                    <Separator className="bg-[#E5E5E5]" />
                    <div
                      className="space-y-3 rounded-lg border border-[#E5E5E5] bg-white p-4"
                      data-testid="channel-test-event-section"
                    >
                      <div className="flex items-center gap-2">
                        <FlaskConical className="h-4 w-4 text-[#0B0B0B]" />
                        <h3 className="text-sm font-semibold text-[#0B0B0B]">
                          {t('一键发送测试事件', 'One-Click Test Event')}
                        </h3>
                      </div>
                      <p className="text-xs text-zinc-600">
                        {channelKey === 'meta'
                          ? t(
                              '向 Meta 发送一条模拟测试转化（需先填写并保存上方测试事件码及访问令牌）。',
                              'Sends one synthetic test conversion to Meta (requires a saved Test Event Code and access token).'
                            )
                          : channelKey === 'pinterest'
                            ? t(
                                '向 Pinterest 测试接口发送一条模拟转化，不计入正式广告报表。',
                                'Sends one synthetic test conversion to Pinterest without affecting live reporting.'
                              )
                            : t(
                                '向 GA4 调试接口发送一条校验事件，即时返回参数检查结果。',
                                'Sends one validation event to the GA4 debug endpoint and returns verification feedback.'
                              )}
                      </p>

                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          value={testEventType}
                          disabled={caps.isReadOnly || testingEvent}
                          onValueChange={v => setTestEventType(v as 'purchase' | 'lead')}
                        >
                          <SelectTrigger
                            className="w-40 bg-white border-[#E5E5E5]"
                            data-testid="channel-test-event-type"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="bg-white border-[#E5E5E5]">
                            <SelectItem value="purchase">
                              {t('模拟支付 (Purchase)', 'Purchase')}
                            </SelectItem>
                            <SelectItem value="lead">
                              {t('模拟咨询 (Lead)', 'Lead')}
                            </SelectItem>
                          </SelectContent>
                        </Select>

                        <Button
                          type="button"
                          size="sm"
                          disabled={caps.isReadOnly || testingEvent}
                          onClick={() => void handleSendTestEvent()}
                          className="bg-[#0B0B0B] text-white hover:bg-zinc-800"
                          data-testid="channel-send-test-event-btn"
                        >
                          <FlaskConical className="h-3.5 w-3.5" />
                          {testingEvent
                            ? t('发送中...', 'Sending...')
                            : t('发送测试事件', 'Send Test Event')}
                        </Button>
                      </div>

                      {testError && (
                        <Alert variant="destructive" data-testid="channel-test-event-error">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription className="text-xs">{testError}</AlertDescription>
                        </Alert>
                      )}

                      {testResult && (
                        <div
                          className="space-y-2 rounded-md border border-[#E5E5E5] bg-[#F6F6F6] p-3 text-xs"
                          data-testid="channel-test-event-result"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={testResultVariant(testResult.status)}>
                              {testResult.status === 'sent' ? (
                                <CheckCircle2 className="h-3 w-3" />
                              ) : (
                                <AlertTriangle className="h-3 w-3" />
                              )}
                              {testResult.status}
                            </Badge>
                            <Badge variant="outline" className="font-mono tabular-nums">
                              HTTP {testResult.http_status ?? '—'}
                            </Badge>
                            <Badge variant="muted" className="font-mono tabular-nums">
                              {Math.round(testResult.duration_ms)} ms
                            </Badge>
                          </div>
                          {testResult.error && (
                            <p className="text-red-700 font-medium">{testResult.error}</p>
                          )}
                          <pre className="max-h-40 overflow-auto rounded border border-[#E5E5E5] bg-white p-2 font-mono text-[11px] text-[#0B0B0B]">
                            {JSON.stringify(testResult.summary ?? {}, null, 2)}
                          </pre>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </ScrollArea>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
