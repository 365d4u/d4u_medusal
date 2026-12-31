'use client'

import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  KeyRound,
  Link2,
  Lock,
  Mail,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  DEFAULT_SMS_TEMPLATE_KEYS,
  DEFAULT_ZERNIO_API_BASE_URL,
  RECIPIENT_SCENE_LIST,
  SMS_PROVIDERS,
  SMS_PROVIDER_MODES,
  buildInternalRecipientsWritePayload,
  buildSmsChannelWritePayload,
  commsApi,
  createInternalRecipientsDraft,
  createSmsChannelDraft,
  formatCommsError,
  getAlternateSmsProvider,
  getRecipientSceneMeta,
  isCommsVersionConflict,
  translateSmsProvider,
  translateSmsProviderMode,
  translateSmsProviderShort,
  translateTemplateName,
  type CommsChannels,
  type CommsTemplate,
  type InternalRecipientsDraft,
  type InternalRecipientsRead,
  type SmsChannelDraft,
  type SmsChannelRead,
  type SmsProvider,
  type TemplateFallbackMode,
  type TemplateOverrideMode,
  type TemplateRouteOverrideDraft,
} from '@/lib/comms-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { CommsTestSendDialog } from './comms-test-send-dialog'

interface SecretKeyFieldProps {
  id: string
  label: string
  helper?: string
  hasSecret: boolean
  maskedValue?: string | null
  value: string
  clear: boolean
  canManage: boolean
  placeholderConfigured: string
  placeholderEmpty: string
  onChange: (value: string) => void
  onToggleClear: () => void
  inputTestId: string
  maskedTestId?: string
  clearBtnTestId?: string
}

function SecretKeyField({
  id,
  label,
  helper,
  hasSecret,
  maskedValue,
  value,
  clear,
  canManage,
  placeholderConfigured,
  placeholderEmpty,
  onChange,
  onToggleClear,
  inputTestId,
  maskedTestId,
  clearBtnTestId,
}: SecretKeyFieldProps) {
  const { t } = useAdminI18n()

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {hasSecret && !clear && (
          <Badge
            variant="success"
            className={maskedValue ? 'font-mono text-[10px]' : 'text-[10px]'}
            data-testid={maskedTestId}
          >
            {maskedValue ? (
              <KeyRound className="mr-1 h-2.5 w-2.5" />
            ) : (
              <CheckCircle2 className="mr-1 h-2.5 w-2.5" />
            )}
            {t('已配置', 'Configured')}
            {maskedValue ? ` ${maskedValue}` : ''}
          </Badge>
        )}
        {clear && (
          <Badge variant="warning" className="text-[10px]">
            {t('保存后将清除', 'Will clear on save')}
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="new-password"
          readOnly={!canManage}
          disabled={clear}
          value={value}
          placeholder={hasSecret ? placeholderConfigured : placeholderEmpty}
          onChange={e => onChange(e.target.value)}
          data-testid={inputTestId}
        />
        {canManage && hasSecret && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onToggleClear}
            data-testid={clearBtnTestId}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {clear ? t('撤销清除', 'Undo') : t('清除密钥', 'Clear Key')}
          </Button>
        )}
      </div>
      {helper && <p className="text-[11px] leading-relaxed text-muted-foreground">{helper}</p>}
    </div>
  )
}

interface CommsChannelsTabProps {
  channels: CommsChannels | null
  smtpConfigured: boolean
  templates: CommsTemplate[]
  loading: boolean
  loadError: unknown
  canManage: boolean
  onReloadOverview: () => Promise<void>
  onSmsChannelSaved: (updated: SmsChannelRead) => void
  onInternalRecipientsSaved: (updated: InternalRecipientsRead) => void
  onSwitchToLogs: () => void
}

export function CommsChannelsTab({
  channels,
  smtpConfigured,
  templates,
  loading,
  loadError,
  canManage,
  onReloadOverview,
  onSmsChannelSaved,
  onInternalRecipientsSaved,
  onSwitchToLogs,
}: CommsChannelsTabProps) {
  const { locale, t } = useAdminI18n()

  const [recipientsDraft, setRecipientsDraft] = React.useState<InternalRecipientsDraft | null>(null)
  const [smsDraft, setSmsDraft] = React.useState<SmsChannelDraft | null>(null)

  const [savingRecipients, setSavingRecipients] = React.useState(false)
  const [recipientsConflict, setRecipientsConflict] = React.useState<string | null>(null)

  const [savingSms, setSavingSms] = React.useState(false)
  const [smsConflict, setSmsConflict] = React.useState<string | null>(null)

  const [testSmsOpen, setTestSmsOpen] = React.useState(false)

  const syncedRecipientsStampRef = React.useRef<string>('')
  const syncedSmsStampRef = React.useRef<string>('')

  React.useEffect(() => {
    if (!channels) return
    const recStamp = `${channels.internal_recipients.version}:${channels.internal_recipients.updated_at ?? ''}`
    if (syncedRecipientsStampRef.current !== recStamp) {
      syncedRecipientsStampRef.current = recStamp
      setRecipientsDraft(createInternalRecipientsDraft(channels.internal_recipients))
      setRecipientsConflict(null)
    }

    const smsStamp = `${channels.sms_channel.version}:${channels.sms_channel.updated_at ?? ''}`
    if (syncedSmsStampRef.current !== smsStamp) {
      syncedSmsStampRef.current = smsStamp
      setSmsDraft(createSmsChannelDraft(channels.sms_channel))
      setSmsConflict(null)
    }
  }, [channels])

  const smsTemplateRows = React.useMemo(() => {
    const byKey = new Map<string, CommsTemplate>()
    for (const item of templates) {
      if (item.channel === 'sms') byKey.set(item.template_key, item)
    }
    const orderedKeys: string[] = []
    for (const key of DEFAULT_SMS_TEMPLATE_KEYS) {
      if (!orderedKeys.includes(key)) orderedKeys.push(key)
    }
    for (const key of byKey.keys()) {
      if (!orderedKeys.includes(key)) orderedKeys.push(key)
    }
    if (smsDraft) {
      for (const key of Object.keys(smsDraft.routing_template_overrides)) {
        if (!orderedKeys.includes(key)) orderedKeys.push(key)
      }
    }
    return orderedKeys.map(key => ({
      key,
      template: byKey.get(key) ?? null,
    }))
  }, [templates, smsDraft])

  const handleSaveRecipients = async () => {
    if (!canManage || !channels || !recipientsDraft || savingRecipients) return
    setSavingRecipients(true)
    setRecipientsConflict(null)
    try {
      const payload = buildInternalRecipientsWritePayload(
        recipientsDraft,
        channels.internal_recipients.version
      )
      const updated = await commsApi.updateInternalRecipients(payload)
      onInternalRecipientsSaved(updated)
      toast.success(t('内部通知收件人已保存', 'Internal recipients saved'))
    } catch (err) {
      if (isCommsVersionConflict(err)) {
        setRecipientsConflict(formatCommsError(err, locale))
      } else {
        toast.error(formatCommsError(err, locale))
      }
    } finally {
      setSavingRecipients(false)
    }
  }

  const handleSaveSmsChannel = async () => {
    if (!canManage || !channels || !smsDraft || savingSms) return
    setSavingSms(true)
    setSmsConflict(null)
    try {
      const payload = buildSmsChannelWritePayload(smsDraft, channels.sms_channel.version)
      const updated = await commsApi.updateSmsChannel(payload)
      onSmsChannelSaved(updated)
      toast.success(t('短信通道配置已保存', 'SMS channel settings saved'))
    } catch (err) {
      if (isCommsVersionConflict(err)) {
        setSmsConflict(formatCommsError(err, locale))
      } else {
        toast.error(formatCommsError(err, locale))
      }
    } finally {
      setSavingSms(false)
    }
  }

  const updateTemplateOverride = (
    templateKey: string,
    updater: (current: TemplateRouteOverrideDraft) => TemplateRouteOverrideDraft
  ) => {
    setSmsDraft(prev => {
      if (!prev) return prev
      const current: TemplateRouteOverrideDraft = prev.routing_template_overrides[templateKey] ?? {
        mode: 'default',
        channel_account_id: '',
        fallback_mode: 'inherit',
        fallback_channel_account_id: '',
      }
      const nextEntry = updater(current)
      const nextOverrides = { ...prev.routing_template_overrides }
      if (nextEntry.mode === 'default') {
        delete nextOverrides[templateKey]
      } else {
        nextOverrides[templateKey] = nextEntry
      }
      return { ...prev, routing_template_overrides: nextOverrides }
    })
  }

  if (loading && !channels) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    )
  }

  if (loadError && !channels) {
    return (
      <Alert variant="destructive" data-testid="comms-channels-load-error">
        <AlertTriangle className="h-4 w-4" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <AlertTitle>{t('加载通道配置失败', 'Failed to load channel configuration')}</AlertTitle>
            <AlertDescription>{formatCommsError(loadError, locale)}</AlertDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => void onReloadOverview()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t('重试', 'Retry')}
          </Button>
        </div>
      </Alert>
    )
  }

  if (!channels || !recipientsDraft || !smsDraft) return null

  const smsConfig = channels.sms_channel
  const showTelnyxFields = smsDraft.provider_mode === 'telnyx'
  const showCrmFields = smsDraft.provider_mode === 'crm_gateway'
  const showZernioFields = smsDraft.provider_mode === 'zernio'
  const showComplianceGuardrails = smsDraft.provider_mode !== 'disabled'
  const alternateGlobalProvider: SmsProvider = getAlternateSmsProvider(
    smsDraft.routing_default_provider
  )

  return (
    <div className="space-y-6" data-testid="comms-channels-tab">
      {/* Card 1: Email Status & Internal Notification Recipients */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-internal-recipients-card"
      >
        <CardHeader className="pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Mail className="h-4 w-4 text-foreground" />
                <CardTitle className="text-base font-semibold">
                  {t('邮件通道与内部通知收件人', 'Email Channel & Internal Notification Recipients')}
                </CardTitle>
                <Badge
                  variant={smtpConfigured ? 'success' : 'warning'}
                  data-testid="comms-smtp-status-badge"
                >
                  {smtpConfigured
                    ? t('发信服务已连接', 'Mail Server Ready')
                    : t('发信服务未配置', 'Mail Server Not Configured')}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                {t(
                  '按业务场景分别管理正式环境与测试环境的内部通知邮箱（多个邮箱用英文逗号分隔）；留空将自动使用系统默认邮箱。',
                  'Manage internal alert email addresses by scenario for production and test environments (comma-separated). Leave blank to use the system default.'
                )}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {!canManage && (
                <Badge variant="muted" className="text-[10px]">
                  <Lock className="mr-1 h-2.5 w-2.5" />
                  {t('只读模式', 'Read-only')}
                </Badge>
              )}
              {canManage && (
                <Button
                  type="button"
                  size="sm"
                  disabled={savingRecipients}
                  onClick={() => void handleSaveRecipients()}
                  className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                  data-testid="comms-save-recipients-btn"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingRecipients
                    ? t('保存中...', 'Saving...')
                    : t('保存收件人', 'Save Recipients')}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {recipientsConflict && (
            <Alert variant="destructive" data-testid="comms-recipients-conflict-alert">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AlertDescription className="text-xs">{recipientsConflict}</AlertDescription>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void onReloadOverview()}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('刷新最新版本', 'Load Latest')}
                </Button>
              </div>
            </Alert>
          )}

          <div className="divide-y divide-[#E5E2DC] rounded-lg border border-[#E5E2DC] dark:divide-zinc-800 dark:border-zinc-800">
            {RECIPIENT_SCENE_LIST.map(scene => {
              const meta = getRecipientSceneMeta(scene, locale)
              return (
                <div
                  key={scene}
                  className="grid grid-cols-1 gap-3 p-4 lg:grid-cols-12 lg:items-center"
                >
                  <div className="space-y-0.5 lg:col-span-4">
                    <div className="text-xs font-semibold text-foreground">{meta.title}</div>
                    <div className="text-[11px] leading-relaxed text-muted-foreground">
                      {meta.description}
                    </div>
                  </div>
                  <div className="space-y-1 lg:col-span-4">
                    <Label
                      htmlFor={`rec-${scene}-prod`}
                      className="text-[11px] text-muted-foreground"
                    >
                      {t('正式环境收件邮箱', 'Production Recipients')}
                    </Label>
                    <Input
                      id={`rec-${scene}-prod`}
                      readOnly={!canManage}
                      value={recipientsDraft[scene].production}
                      placeholder={t(
                        `留空默认：${meta.defaultProduction}`,
                        `Blank uses default: ${meta.defaultProduction}`
                      )}
                      onChange={e =>
                        setRecipientsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                [scene]: { ...prev[scene], production: e.target.value },
                              }
                            : prev
                        )
                      }
                      data-testid={`comms-recipient-${scene}-production`}
                    />
                  </div>
                  <div className="space-y-1 lg:col-span-4">
                    <Label
                      htmlFor={`rec-${scene}-test`}
                      className="text-[11px] text-muted-foreground"
                    >
                      {t('测试环境收件邮箱', 'Test Recipients')}
                    </Label>
                    <Input
                      id={`rec-${scene}-test`}
                      readOnly={!canManage}
                      value={recipientsDraft[scene].test}
                      placeholder={t(
                        `留空默认：${meta.defaultTest}`,
                        `Blank uses default: ${meta.defaultTest}`
                      )}
                      onChange={e =>
                        setRecipientsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                [scene]: { ...prev[scene], test: e.target.value },
                              }
                            : prev
                        )
                      }
                      data-testid={`comms-recipient-${scene}-test`}
                    />
                  </div>
                </div>
              )
            })}
          </div>

          <div className="text-[11px] text-muted-foreground tabular-nums">
            {t(
              `配置版本 v${channels.internal_recipients.version}`,
              `Version v${channels.internal_recipients.version}`
            )}
            {channels.internal_recipients.updated_at
              ? ` · ${t('上次保存于', 'Last saved')} ${formatDateTime(channels.internal_recipients.updated_at, locale)}`
              : ` · ${t('尚未自定义，当前全部使用系统默认收件人', 'Using system default recipients')}`}
          </div>
        </CardContent>
      </Card>

      {/* Card 2: SMS Channel Configuration */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-sms-channel-card"
      >
        <CardHeader className="pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <MessageSquare className="h-4 w-4 text-foreground" />
                <CardTitle className="text-base font-semibold">
                  {t('短信通道配置', 'SMS Channel Configuration')}
                </CardTitle>
                <Badge
                  variant={
                    smsConfig.provider_mode === 'disabled'
                      ? 'muted'
                      : smsConfig.provider_mode === 'dry_run'
                        ? 'info'
                        : 'success'
                  }
                  data-testid="comms-sms-mode-badge"
                >
                  {translateSmsProviderMode(smsConfig.provider_mode, locale).label}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                {t(
                  '选择短信发送模式并配置发信凭证、网站路由策略与合规白名单。已保存的密钥仅展示尾号，留空提交将保留原密钥不变。',
                  'Choose the SMS delivery mode, credentials, routing policy, and compliance guardrails. Saved keys show only the last 4 characters and remain unchanged when left blank.'
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!canManage && (
                <Badge variant="muted" className="text-[10px]">
                  <Lock className="mr-1 h-2.5 w-2.5" />
                  {t('只读模式', 'Read-only')}
                </Badge>
              )}
              {canManage && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setTestSmsOpen(true)}
                    data-testid="comms-channel-test-sms-btn"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {t('测试发送短信', 'Test Send SMS')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingSms}
                    onClick={() => void handleSaveSmsChannel()}
                    className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                    data-testid="comms-save-sms-channel-btn"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingSms
                      ? t('保存中...', 'Saving...')
                      : t('保存通道配置', 'Save SMS Channel')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {smsConflict && (
            <Alert variant="destructive" data-testid="comms-sms-conflict-alert">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AlertDescription className="text-xs">{smsConflict}</AlertDescription>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void onReloadOverview()}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('刷新最新版本', 'Load Latest')}
                </Button>
              </div>
            </Alert>
          )}

          {/* Mode Selector */}
          <div className="space-y-2">
            <Label>{t('短信发送模式', 'SMS Delivery Mode')}</Label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              {SMS_PROVIDER_MODES.map(mode => {
                const info = translateSmsProviderMode(mode, locale)
                const selected = smsDraft.provider_mode === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={!canManage}
                    onClick={() =>
                      setSmsDraft(prev => (prev ? { ...prev, provider_mode: mode } : prev))
                    }
                    data-testid={`comms-sms-mode-option-${mode}`}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-[#0B0B0B] bg-[#FAF9F6] dark:border-white dark:bg-zinc-900'
                        : 'border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950'
                    } ${canManage ? 'cursor-pointer hover:border-zinc-400' : 'cursor-default opacity-80'}`}
                  >
                    <div className="text-xs font-semibold text-foreground">{info.label}</div>
                    <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                      {info.description}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Mode: Disabled */}
          {smsDraft.provider_mode === 'disabled' && (
            <div className="rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 text-xs text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
              {t(
                '短信通道当前已关闭。如需先在后台验证文案和日志记录，建议先切换至「模拟测试模式」。',
                'SMS delivery is currently turned off. Switch to Simulation Mode to verify templates and logs without sending real messages.'
              )}
            </div>
          )}

          {/* Mode: Dry Run */}
          {smsDraft.provider_mode === 'dry_run' && (
            <div className="flex items-start gap-2.5 rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 text-xs text-foreground dark:border-zinc-800 dark:bg-zinc-900">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
              <div>
                <div className="font-medium">
                  {t('模拟测试模式已选中', 'Simulation Mode Active')}
                </div>
                <div className="mt-0.5 text-muted-foreground">
                  {t(
                    '此模式下无需填写运营商密钥，系统将完整执行号码校验、退订名单拦截和分条计费检查，并在发送记录中写入模拟记录。',
                    'No carrier key required. Validation, opt-out checks, and segment analysis run normally and are logged as simulated deliveries.'
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Mode: Direct Telnyx */}
          {showTelnyxFields && (
            <div
              className="space-y-4 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-4 dark:border-zinc-800 dark:bg-zinc-950"
              data-testid="comms-sms-provider-fields"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="comms-sms-from-number">
                    {t('发信号码（含国家区号）', 'Sender Number (with Country Code)')}
                  </Label>
                  <Input
                    id="comms-sms-from-number"
                    readOnly={!canManage}
                    value={smsDraft.from_number}
                    placeholder="+18005550100"
                    onChange={e =>
                      setSmsDraft(prev => (prev ? { ...prev, from_number: e.target.value } : prev))
                    }
                    data-testid="comms-sms-from-number-input"
                  />
                </div>

                <SecretKeyField
                  id="comms-sms-api-key"
                  label={t('通道密钥', 'Channel Access Key')}
                  hasSecret={smsConfig.has_api_key}
                  maskedValue={smsConfig.api_key_masked}
                  value={smsDraft.api_key_input}
                  clear={smsDraft.clear_api_key}
                  canManage={canManage}
                  placeholderConfigured={t(
                    '留空保持原通道密钥不变，输入新密钥可覆盖',
                    'Leave blank to keep existing key'
                  )}
                  placeholderEmpty={t('输入通道密钥（至少 8 位）', 'Enter channel key (min 8 chars)')}
                  onChange={val =>
                    setSmsDraft(prev =>
                      prev ? { ...prev, api_key_input: val, clear_api_key: false } : prev
                    )
                  }
                  onToggleClear={() =>
                    setSmsDraft(prev =>
                      prev
                        ? { ...prev, clear_api_key: !prev.clear_api_key, api_key_input: '' }
                        : prev
                    )
                  }
                  inputTestId="comms-sms-api-key-input"
                  maskedTestId="comms-sms-api-key-masked"
                  clearBtnTestId="comms-sms-clear-api-key-btn"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="comms-sms-profile-id">
                    {t('发信配置编号（可选）', 'Messaging Profile ID (Optional)')}
                  </Label>
                  <Input
                    id="comms-sms-profile-id"
                    readOnly={!canManage}
                    value={smsDraft.messaging_profile_id}
                    placeholder={t(
                      '在 Telnyx 后台查看对应配置编号',
                      'Profile ID from Telnyx console'
                    )}
                    onChange={e =>
                      setSmsDraft(prev =>
                        prev ? { ...prev, messaging_profile_id: e.target.value } : prev
                      )
                    }
                    data-testid="comms-sms-profile-id-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="comms-sms-campaign-id">
                    {t('运营商活动备案编号（可选）', 'Campaign Registration ID (Optional)')}
                  </Label>
                  <Input
                    id="comms-sms-campaign-id"
                    readOnly={!canManage}
                    value={smsDraft.campaign_id}
                    placeholder={t('用于后台记录 10DLC 备案号', 'For 10DLC campaign tracking')}
                    onChange={e =>
                      setSmsDraft(prev => (prev ? { ...prev, campaign_id: e.target.value } : prev))
                    }
                    data-testid="comms-sms-campaign-id-input"
                  />
                </div>
              </div>

              <Separator />

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-foreground">
                      {t('启用送达回执与 STOP 退订自动同步', 'Enable Delivery Receipt & STOP Sync')}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {t(
                        '开启后可实时接收运营商送达状态，并自动将回复 STOP 的客户加入退订名单。',
                        'Receives carrier delivery receipts and automatically records STOP opt-outs.'
                      )}
                    </div>
                  </div>
                  <Switch
                    checked={smsDraft.webhook_enabled}
                    disabled={!canManage}
                    onCheckedChange={checked =>
                      setSmsDraft(prev => (prev ? { ...prev, webhook_enabled: checked } : prev))
                    }
                    data-testid="comms-sms-webhook-enabled-switch"
                  />
                </div>

                {smsDraft.webhook_enabled && (
                  <SecretKeyField
                    id="comms-sms-callback-key"
                    label={t('回调校验密钥', 'Callback Verification Key')}
                    hasSecret={smsConfig.has_webhook_secret}
                    value={smsDraft.webhook_secret_input}
                    clear={smsDraft.clear_webhook_secret}
                    canManage={canManage}
                    placeholderConfigured={t(
                      '留空保持原回调校验密钥不变',
                      'Leave blank to keep existing verification key'
                    )}
                    placeholderEmpty={t(
                      '粘贴 Telnyx 后台提供的回调验签公钥',
                      'Paste the callback verification public key'
                    )}
                    onChange={val =>
                      setSmsDraft(prev =>
                        prev
                          ? { ...prev, webhook_secret_input: val, clear_webhook_secret: false }
                          : prev
                      )
                    }
                    onToggleClear={() =>
                      setSmsDraft(prev =>
                        prev
                          ? {
                              ...prev,
                              clear_webhook_secret: !prev.clear_webhook_secret,
                              webhook_secret_input: '',
                            }
                          : prev
                      )
                    }
                    inputTestId="comms-sms-callback-key-input"
                    clearBtnTestId="comms-sms-clear-callback-key-btn"
                  />
                )}
              </div>
            </div>
          )}

          {/* Mode: CRM Outbox (Gateway Connection + Website Routing Policy) */}
          {showCrmFields && (
            <div className="space-y-4" data-testid="comms-sms-provider-fields">
              {/* Sub-panel A: CRM Gateway Connection */}
              <div
                className="overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="comms-crm-connection-section"
              >
                <div className="flex items-center gap-2 border-b border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
                  <Link2 className="h-3.5 w-3.5 text-foreground" />
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      {t('CRM 通道连接配置', 'CRM Outbox Connection')}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {t(
                        '配置 CRM 统一发信接入地址、鉴权凭据与状态回传校验密钥；所有密钥仅展示尾号，留空提交保持不变。',
                        'Configure the CRM endpoint, credentials, and status callback key. Secrets display last 4 characters and remain unchanged when blank.'
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-4 p-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="comms-crm-api-base-url">
                        {t('CRM 接入地址', 'CRM Endpoint URL')}
                      </Label>
                      <Input
                        id="comms-crm-api-base-url"
                        readOnly={!canManage}
                        value={smsDraft.crm_api_base_url}
                        placeholder="https://crm.365d4u.com"
                        onChange={e =>
                          setSmsDraft(prev =>
                            prev ? { ...prev, crm_api_base_url: e.target.value } : prev
                          )
                        }
                        data-testid="comms-crm-api-base-url-input"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          '填写 HTTPS 根地址，无需附带具体发送路径后缀。',
                          'Enter the base HTTPS URL without the message endpoint path.'
                        )}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="comms-crm-token-url">
                        {t('鉴权地址（可选）', 'Token Auth URL (Optional)')}
                      </Label>
                      <Input
                        id="comms-crm-token-url"
                        readOnly={!canManage}
                        value={smsDraft.crm_token_url}
                        placeholder="https://crm.365d4u.com/auth/token"
                        onChange={e =>
                          setSmsDraft(prev =>
                            prev ? { ...prev, crm_token_url: e.target.value } : prev
                          )
                        }
                        data-testid="comms-crm-token-url-input"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          '填写后将使用客户端标识与密钥自动获取并刷新凭证；留空则直接使用下方访问令牌。',
                          'Set to auto-fetch and refresh access credentials with Client ID & Secret; leave blank to use Access Token.'
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="comms-crm-client-id">
                        {t('客户端标识', 'Client ID')}
                      </Label>
                      <Input
                        id="comms-crm-client-id"
                        readOnly={!canManage}
                        value={smsDraft.crm_client_id}
                        placeholder={t('填写 CRM 分配的客户端标识', 'Enter CRM client identifier')}
                        onChange={e =>
                          setSmsDraft(prev =>
                            prev ? { ...prev, crm_client_id: e.target.value } : prev
                          )
                        }
                        data-testid="comms-crm-client-id-input"
                      />
                    </div>

                    <SecretKeyField
                      id="comms-crm-client-secret"
                      label={t('客户端密钥', 'Client Secret')}
                      hasSecret={smsConfig.has_crm_client_secret}
                      maskedValue={smsConfig.crm_client_secret_masked}
                      value={smsDraft.crm_client_secret_input}
                      clear={smsDraft.clear_crm_client_secret}
                      canManage={canManage}
                      placeholderConfigured={t(
                        '留空保持原客户端密钥不变，输入新密钥可覆盖',
                        'Leave blank to keep existing client secret'
                      )}
                      placeholderEmpty={t(
                        '输入客户端密钥（至少 8 位）',
                        'Enter client secret (min 8 chars)'
                      )}
                      onChange={val =>
                        setSmsDraft(prev =>
                          prev
                            ? { ...prev, crm_client_secret_input: val, clear_crm_client_secret: false }
                            : prev
                        )
                      }
                      onToggleClear={() =>
                        setSmsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                clear_crm_client_secret: !prev.clear_crm_client_secret,
                                crm_client_secret_input: '',
                              }
                            : prev
                        )
                      }
                      inputTestId="comms-crm-client-secret-input"
                      maskedTestId="comms-crm-client-secret-masked"
                      clearBtnTestId="comms-crm-clear-client-secret-btn"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <SecretKeyField
                      id="comms-crm-bearer-token"
                      label={t('访问令牌', 'Access Token')}
                      helper={t(
                        '未填写鉴权地址时使用该长期访问令牌调用 CRM 接口。',
                        'Used when Token Auth URL is blank.'
                      )}
                      hasSecret={smsConfig.has_crm_bearer_token}
                      maskedValue={smsConfig.crm_bearer_token_masked}
                      value={smsDraft.crm_bearer_token_input}
                      clear={smsDraft.clear_crm_bearer_token}
                      canManage={canManage}
                      placeholderConfigured={t(
                        '留空保持原访问令牌不变，输入新令牌可覆盖',
                        'Leave blank to keep existing access token'
                      )}
                      placeholderEmpty={t(
                        '输入访问令牌（至少 8 位）',
                        'Enter access token (min 8 chars)'
                      )}
                      onChange={val =>
                        setSmsDraft(prev =>
                          prev
                            ? { ...prev, crm_bearer_token_input: val, clear_crm_bearer_token: false }
                            : prev
                        )
                      }
                      onToggleClear={() =>
                        setSmsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                clear_crm_bearer_token: !prev.clear_crm_bearer_token,
                                crm_bearer_token_input: '',
                              }
                            : prev
                        )
                      }
                      inputTestId="comms-crm-bearer-token-input"
                      maskedTestId="comms-crm-bearer-token-masked"
                      clearBtnTestId="comms-crm-clear-bearer-token-btn"
                    />

                    <SecretKeyField
                      id="comms-crm-webhook-secret"
                      label={t('状态回传密钥', 'Delivery Status Verification Key')}
                      helper={t(
                        '用于校验 CRM 回传的短信送达状态与客户退订/恢复同步消息。',
                        'Verifies delivery status and opt-out/opt-in sync callbacks from CRM.'
                      )}
                      hasSecret={smsConfig.has_crm_webhook_secret}
                      maskedValue={smsConfig.crm_webhook_secret_masked}
                      value={smsDraft.crm_webhook_secret_input}
                      clear={smsDraft.clear_crm_webhook_secret}
                      canManage={canManage}
                      placeholderConfigured={t(
                        '留空保持原状态回传密钥不变，输入新密钥可覆盖',
                        'Leave blank to keep existing status key'
                      )}
                      placeholderEmpty={t(
                        '输入状态回传密钥（至少 8 位）',
                        'Enter status verification key (min 8 chars)'
                      )}
                      onChange={val =>
                        setSmsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                crm_webhook_secret_input: val,
                                clear_crm_webhook_secret: false,
                              }
                            : prev
                        )
                      }
                      onToggleClear={() =>
                        setSmsDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                clear_crm_webhook_secret: !prev.clear_crm_webhook_secret,
                                crm_webhook_secret_input: '',
                              }
                            : prev
                        )
                      }
                      inputTestId="comms-crm-webhook-secret-input"
                      maskedTestId="comms-crm-webhook-secret-masked"
                      clearBtnTestId="comms-crm-clear-webhook-secret-btn"
                    />
                  </div>
                </div>
              </div>

              {/* Sub-panel B: Website SMS Routing Policy (Core Block) */}
              <div
                className="overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="comms-routing-policy-section"
              >
                <div className="flex items-center gap-2 border-b border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
                  <GitBranch className="h-3.5 w-3.5 text-foreground" />
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      {t('网站短信发送策略', 'Website SMS Routing Policy')}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {t(
                        '由网站统一决定默认通道、故障回退与按业务模板的精细分流，CRM 按指令执行发送。',
                        'Control global default channel, failover behavior, and per-template routing directly from the website.'
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-5 p-4">
                  {/* B1. Global Default Channel */}
                  <div className="space-y-3">
                    <div className="text-xs font-semibold text-foreground">
                      {t('全局默认通道', 'Global Default Channel')}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {SMS_PROVIDERS.map(provider => {
                        const selected = smsDraft.routing_default_provider === provider
                        return (
                          <button
                            key={provider}
                            type="button"
                            disabled={!canManage}
                            onClick={() =>
                              setSmsDraft(prev => {
                                if (!prev) return prev
                                const nextFallback = getAlternateSmsProvider(provider)
                                return {
                                  ...prev,
                                  routing_default_provider: provider,
                                  routing_fallback_provider: nextFallback,
                                }
                              })
                            }
                            data-testid={`comms-routing-default-${provider}`}
                            className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
                              selected
                                ? 'border-[#0B0B0B] bg-[#FAF9F6] dark:border-white dark:bg-zinc-900'
                                : 'border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950'
                            } ${canManage ? 'cursor-pointer hover:border-zinc-400' : 'cursor-default opacity-80'}`}
                          >
                            <span
                              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                selected
                                  ? 'border-[#0B0B0B] dark:border-white'
                                  : 'border-zinc-300 dark:border-zinc-700'
                              }`}
                            >
                              {selected && (
                                <span className="h-2 w-2 rounded-full bg-[#0B0B0B] dark:bg-white" />
                              )}
                            </span>
                            <div>
                              <div className="text-xs font-semibold text-foreground">
                                {translateSmsProvider(provider, locale)}
                              </div>
                              <div className="mt-0.5 text-[11px] text-muted-foreground">
                                {provider === 'telnyx'
                                  ? t(
                                      '默认通过 Telnyx 通道发出网站通知短信',
                                      'Route website SMS through Telnyx by default'
                                    )
                                  : t(
                                      '默认通过 Zernio 通道发出网站通知短信',
                                      'Route website SMS through Zernio by default'
                                    )}
                              </div>
                            </div>
                          </button>
                        )
                      })}
                    </div>

                    <div className="max-w-md space-y-1.5">
                      <Label htmlFor="comms-routing-default-account">
                        {t('指定号段账号编号（可选）', 'Channel Account ID (Optional)')}
                      </Label>
                      <Input
                        id="comms-routing-default-account"
                        readOnly={!canManage}
                        value={smsDraft.routing_default_channel_account_id}
                        placeholder={t(
                          '留空则使用 CRM 默认号段账号',
                          'Leave blank to use CRM default channel account'
                        )}
                        onChange={e =>
                          setSmsDraft(prev =>
                            prev
                              ? { ...prev, routing_default_channel_account_id: e.target.value }
                              : prev
                          )
                        }
                        data-testid="comms-routing-default-account-input"
                      />
                    </div>
                  </div>

                  <Separator />

                  {/* B2. Optional Failover */}
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          {t(
                            '主通道不可用时自动切换另一通道',
                            'Auto-switch to Backup Channel When Primary Is Unavailable'
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          {t(
                            '仅通道限流或故障时回退，客户已退订绝不回退。',
                            'Only switches on carrier rate-limit or outage; never retries opted-out numbers.'
                          )}
                        </div>
                      </div>
                      <Switch
                        checked={smsDraft.routing_fallback_enabled}
                        disabled={!canManage}
                        onCheckedChange={checked =>
                          setSmsDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  routing_fallback_enabled: checked,
                                  routing_fallback_provider: getAlternateSmsProvider(
                                    prev.routing_default_provider
                                  ),
                                }
                              : prev
                          )
                        }
                        data-testid="comms-routing-fallback-switch"
                      />
                    </div>

                    {smsDraft.routing_fallback_enabled && (
                      <div
                        className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] p-3.5 sm:grid-cols-2 dark:border-zinc-800 dark:bg-zinc-900"
                        data-testid="comms-routing-fallback-fields"
                      >
                        <div className="space-y-1.5">
                          <Label>{t('备用回退通道', 'Backup Channel')}</Label>
                          <div
                            className="flex h-9 items-center justify-between rounded-md border border-[#E5E2DC] bg-[#FFFFFF] px-3 text-xs font-medium text-foreground dark:border-zinc-800 dark:bg-zinc-950"
                            data-testid="comms-routing-fallback-provider"
                          >
                            <span>{translateSmsProvider(alternateGlobalProvider, locale)}</span>
                            <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                              {t('自动匹配另一通道', 'Alternate')}
                            </Badge>
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="comms-routing-fallback-account">
                            {t('备用通道号段账号编号（可选）', 'Backup Channel Account ID (Optional)')}
                          </Label>
                          <Input
                            id="comms-routing-fallback-account"
                            readOnly={!canManage}
                            value={smsDraft.routing_fallback_channel_account_id}
                            placeholder={t(
                              '留空则使用备用通道默认号段',
                              'Leave blank for backup channel default'
                            )}
                            onChange={e =>
                              setSmsDraft(prev =>
                                prev
                                  ? {
                                      ...prev,
                                      routing_fallback_channel_account_id: e.target.value,
                                    }
                                  : prev
                              )
                            }
                            data-testid="comms-routing-fallback-account-input"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <Separator />

                  {/* B3. Per-Template Overrides */}
                  <div className="space-y-2.5" data-testid="comms-routing-template-overrides">
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        {t('按业务模板单独指定通道', 'Per-Template Channel Overrides')}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(
                          '默认全部跟随上方全局策略；如需将发货通知、客服回复等业务分配至特定通道，可按行单独设置。',
                          'Templates follow the global default unless explicitly assigned to Telnyx or Zernio below.'
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-[#E5E2DC] rounded-lg border border-[#E5E2DC] dark:divide-zinc-800 dark:border-zinc-800">
                      {smsTemplateRows.map(({ key, template }) => {
                        const override = smsDraft.routing_template_overrides[key] ?? {
                          mode: 'default' as TemplateOverrideMode,
                          channel_account_id: '',
                          fallback_mode: 'inherit' as TemplateFallbackMode,
                          fallback_channel_account_id: '',
                        }
                        const displayName = translateTemplateName(
                          key,
                          template?.name ?? key,
                          locale
                        )
                        const isOverridden = override.mode !== 'default'
                        const altProvider: SmsProvider | null =
                          override.mode === 'telnyx' || override.mode === 'zernio'
                            ? getAlternateSmsProvider(override.mode)
                            : null

                        return (
                          <div
                            key={key}
                            className="space-y-3 p-3.5"
                            data-testid={`comms-routing-template-row-${key}`}
                          >
                            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium text-foreground">
                                  {displayName}
                                </span>
                                {template && (
                                  <Badge
                                    variant={template.enabled ? 'success' : 'muted'}
                                    className="px-1.5 py-0 text-[10px]"
                                  >
                                    {template.enabled
                                      ? t('已启用', 'Enabled')
                                      : t('已停用', 'Disabled')}
                                  </Badge>
                                )}
                              </div>

                              <div className="w-full sm:w-52">
                                <Select
                                  value={override.mode}
                                  disabled={!canManage}
                                  onValueChange={val => {
                                    const nextMode = val as TemplateOverrideMode
                                    updateTemplateOverride(key, cur => ({
                                      ...cur,
                                      mode: nextMode,
                                      fallback_mode:
                                        nextMode === 'default'
                                          ? 'inherit'
                                          : cur.fallback_mode === nextMode
                                            ? 'inherit'
                                            : cur.fallback_mode,
                                    }))
                                  }}
                                >
                                  <SelectTrigger
                                    className="h-8 text-xs"
                                    data-testid={`comms-routing-template-select-${key}`}
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="default">
                                      {t('跟随全局默认', 'Follow Global Default')}
                                    </SelectItem>
                                    <SelectItem value="telnyx">
                                      {t('指定 Telnyx', 'Use Telnyx')}
                                    </SelectItem>
                                    <SelectItem value="zernio">
                                      {t('指定 Zernio', 'Use Zernio')}
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            {isOverridden && altProvider && (
                              <div
                                className="grid grid-cols-1 gap-3 rounded-md border border-[#E5E2DC] bg-[#FAF9F6] p-3 sm:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-900"
                                data-testid={`comms-routing-template-detail-${key}`}
                              >
                                <div className="space-y-1">
                                  <Label
                                    htmlFor={`tpl-acc-${key}`}
                                    className="text-[11px] text-muted-foreground"
                                  >
                                    {t('指定号段账号编号（可选）', 'Channel Account ID (Optional)')}
                                  </Label>
                                  <Input
                                    id={`tpl-acc-${key}`}
                                    readOnly={!canManage}
                                    className="h-8 bg-[#FFFFFF] text-xs dark:bg-zinc-950"
                                    value={override.channel_account_id}
                                    placeholder={t('留空使用默认号段', 'Default account')}
                                    onChange={e =>
                                      updateTemplateOverride(key, cur => ({
                                        ...cur,
                                        channel_account_id: e.target.value,
                                      }))
                                    }
                                    data-testid={`comms-routing-template-account-${key}`}
                                  />
                                </div>

                                <div className="space-y-1">
                                  <Label
                                    htmlFor={`tpl-fb-${key}`}
                                    className="text-[11px] text-muted-foreground"
                                  >
                                    {t('故障回退设置', 'Failover Behavior')}
                                  </Label>
                                  <Select
                                    value={override.fallback_mode}
                                    disabled={!canManage}
                                    onValueChange={val =>
                                      updateTemplateOverride(key, cur => ({
                                        ...cur,
                                        fallback_mode: val as TemplateFallbackMode,
                                      }))
                                    }
                                  >
                                    <SelectTrigger
                                      id={`tpl-fb-${key}`}
                                      className="h-8 bg-[#FFFFFF] text-xs dark:bg-zinc-950"
                                      data-testid={`comms-routing-template-fallback-${key}`}
                                    >
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="inherit">
                                        {t('跟随全局回退设置', 'Follow Global Failover')}
                                      </SelectItem>
                                      <SelectItem value="none">
                                        {t('不启用回退', 'No Failover')}
                                      </SelectItem>
                                      <SelectItem value={altProvider}>
                                        {t(
                                          `回退至 ${translateSmsProviderShort(altProvider)}`,
                                          `Failover to ${translateSmsProviderShort(altProvider)}`
                                        )}
                                      </SelectItem>
                                    </SelectContent>
                                  </Select>
                                </div>

                                {override.fallback_mode === altProvider && (
                                  <div className="space-y-1">
                                    <Label
                                      htmlFor={`tpl-fb-acc-${key}`}
                                      className="text-[11px] text-muted-foreground"
                                    >
                                      {t('备用号段编号（可选）', 'Backup Account ID (Optional)')}
                                    </Label>
                                    <Input
                                      id={`tpl-fb-acc-${key}`}
                                      readOnly={!canManage}
                                      className="h-8 bg-[#FFFFFF] text-xs dark:bg-zinc-950"
                                      value={override.fallback_channel_account_id}
                                      placeholder={t('留空使用默认号段', 'Default backup account')}
                                      onChange={e =>
                                        updateTemplateOverride(key, cur => ({
                                          ...cur,
                                          fallback_channel_account_id: e.target.value,
                                        }))
                                      }
                                      data-testid={`comms-routing-template-fallback-account-${key}`}
                                    />
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Mode: Direct Zernio */}
          {showZernioFields && (
            <div
              className="overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              data-testid="comms-zernio-connection-section"
            >
              <div className="flex items-center gap-2 border-b border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
                <Link2 className="h-3.5 w-3.5 text-foreground" />
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    {t('Zernio 独立号配置', 'Zernio Direct Configuration')}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(
                      '直连 Zernio 通道发送短信，不经过 CRM 路由策略；接口密钥仅展示尾号，留空提交保持不变。',
                      'Send SMS directly via Zernio without CRM routing. Access key shows last 4 characters and remains unchanged when blank.'
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-4 p-4">
                <div className="space-y-1.5">
                  <Label htmlFor="comms-zernio-api-base-url">
                    {t('Zernio 接口地址', 'Zernio Endpoint URL')}
                  </Label>
                  <Input
                    id="comms-zernio-api-base-url"
                    readOnly={!canManage}
                    value={smsDraft.zernio_api_base_url}
                    placeholder={DEFAULT_ZERNIO_API_BASE_URL}
                    onChange={e =>
                      setSmsDraft(prev =>
                        prev ? { ...prev, zernio_api_base_url: e.target.value } : prev
                      )
                    }
                    data-testid="comms-zernio-api-base-url-input"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      `默认地址为 ${DEFAULT_ZERNIO_API_BASE_URL}，仅在更换独立接入点时调整。`,
                      `Defaults to ${DEFAULT_ZERNIO_API_BASE_URL}.`
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="comms-zernio-account-id">
                      {t('Zernio 账号编号', 'Zernio Account ID')}
                    </Label>
                    <Input
                      id="comms-zernio-account-id"
                      readOnly={!canManage}
                      value={smsDraft.zernio_account_id}
                      placeholder={t(
                        '填写 Zernio 后台分配的发信号段账号编号',
                        'Enter Zernio sender account ID'
                      )}
                      onChange={e =>
                        setSmsDraft(prev =>
                          prev ? { ...prev, zernio_account_id: e.target.value } : prev
                        )
                      }
                      data-testid="comms-zernio-account-id-input"
                    />
                  </div>

                  <SecretKeyField
                    id="comms-zernio-api-key"
                    label={t('Zernio 接口密钥', 'Zernio Access Key')}
                    hasSecret={smsConfig.has_zernio_api_key}
                    maskedValue={smsConfig.zernio_api_key_masked}
                    value={smsDraft.zernio_api_key_input}
                    clear={smsDraft.clear_zernio_api_key}
                    canManage={canManage}
                    placeholderConfigured={t(
                      '留空保持原接口密钥不变，输入新密钥可覆盖',
                      'Leave blank to keep existing key'
                    )}
                    placeholderEmpty={t(
                      '输入 Zernio 接口密钥（至少 8 位）',
                      'Enter Zernio key (min 8 chars)'
                    )}
                    onChange={val =>
                      setSmsDraft(prev =>
                        prev
                          ? { ...prev, zernio_api_key_input: val, clear_zernio_api_key: false }
                          : prev
                      )
                    }
                    onToggleClear={() =>
                      setSmsDraft(prev =>
                        prev
                          ? {
                              ...prev,
                              clear_zernio_api_key: !prev.clear_zernio_api_key,
                              zernio_api_key_input: '',
                            }
                          : prev
                      )
                    }
                    inputTestId="comms-zernio-api-key-input"
                    maskedTestId="comms-zernio-api-key-masked"
                    clearBtnTestId="comms-zernio-clear-api-key-btn"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Compliance Guardrails */}
          {showComplianceGuardrails && (
            <div className="space-y-4 rounded-lg border border-[#E5E2DC] p-4 dark:border-zinc-800">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-foreground">
                    {t('仅限美国与加拿大（+1）手机号', 'Restrict to US & Canada (+1) Numbers Only')}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(
                      '建议开启，防止误发高额国际短信并确保符合北美短信合规要求。',
                      'Recommended to prevent international SMS fees and keep North American compliance.'
                    )}
                  </div>
                </div>
                <Switch
                  checked={smsDraft.us_ca_only}
                  disabled={!canManage}
                  onCheckedChange={checked =>
                    setSmsDraft(prev => (prev ? { ...prev, us_ca_only: checked } : prev))
                  }
                  data-testid="comms-sms-us-ca-only-switch"
                />
              </div>

              <Separator />

              <div className="space-y-1.5">
                <Label htmlFor="comms-sms-allowed-hosts">
                  {t('官网链接白名单域名（每行一个）', 'Approved Website Link Domains (One per Line)')}
                </Label>
                <Textarea
                  id="comms-sms-allowed-hosts"
                  readOnly={!canManage}
                  rows={3}
                  className="font-mono text-xs"
                  value={smsDraft.allowed_link_hosts_text}
                  onChange={e =>
                    setSmsDraft(prev =>
                      prev ? { ...prev, allowed_link_hosts_text: e.target.value } : prev
                    )
                  }
                  data-testid="comms-sms-allowed-hosts-input"
                />
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    '仅允许短信中出现此处列出的官网或短链域名，非白名单链接在模板编辑时会标黄提醒并在发送时自动拦截。',
                    'Only domains listed here are permitted in SMS links. Unlisted domains trigger a yellow warning in the editor and are blocked on delivery.'
                  )}
                </p>
              </div>
            </div>
          )}

          <div className="text-[11px] text-muted-foreground tabular-nums">
            {t(`配置版本 v${smsConfig.version}`, `Version v${smsConfig.version}`)}
            {smsConfig.updated_at
              ? ` · ${t('上次保存于', 'Last saved')} ${formatDateTime(smsConfig.updated_at, locale)}`
              : ` · ${t('使用系统初始配置', 'Initial system defaults')}`}
          </div>
        </CardContent>
      </Card>

      {canManage && (
        <CommsTestSendDialog
          open={testSmsOpen}
          onOpenChange={setTestSmsOpen}
          channel="sms"
          templates={templates}
          smsProviderMode={smsConfig.provider_mode}
          smsRoutingPolicy={smsConfig.routing_policy}
          onViewLogs={onSwitchToLogs}
        />
      )}
    </div>
  )
}
