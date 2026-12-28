'use client'

import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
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
  RECIPIENT_SCENE_LIST,
  SMS_PROVIDER_MODES,
  buildInternalRecipientsWritePayload,
  buildSmsChannelWritePayload,
  commsApi,
  createInternalRecipientsDraft,
  createSmsChannelDraft,
  formatCommsError,
  getRecipientSceneMeta,
  isCommsVersionConflict,
  translateSmsProviderMode,
  type CommsChannels,
  type CommsTemplate,
  type InternalRecipientsDraft,
  type InternalRecipientsRead,
  type SmsChannelDraft,
  type SmsChannelRead,
} from '@/lib/comms-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { CommsTestSendDialog } from './comms-test-send-dialog'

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
  const showGatewayFields =
    smsDraft.provider_mode === 'crm_gateway' || smsDraft.provider_mode === 'zernio'
  const showComplianceGuardrails = smsDraft.provider_mode !== 'disabled'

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
                  {savingRecipients ? t('保存中...', 'Saving...') : t('保存收件人', 'Save Recipients')}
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
                  <div className="lg:col-span-4 space-y-0.5">
                    <div className="text-xs font-semibold text-foreground">{meta.title}</div>
                    <div className="text-[11px] leading-relaxed text-muted-foreground">
                      {meta.description}
                    </div>
                  </div>
                  <div className="lg:col-span-4 space-y-1">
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
                  <div className="lg:col-span-4 space-y-1">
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
            {t(`配置版本 v${channels.internal_recipients.version}`, `Version v${channels.internal_recipients.version}`)}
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
                  '选择短信发送模式并配置发信凭证与合规白名单。已保存的密钥仅展示尾号，留空提交将保留原密钥不变。',
                  'Choose the SMS delivery mode, credentials, and compliance guardrails. Saved keys show only the last 4 characters and remain unchanged when left blank.'
                )}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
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
                    {savingSms ? t('保存中...', 'Saving...') : t('保存通道配置', 'Save SMS Channel')}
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

          {/* Mode-Specific Fields */}
          {smsDraft.provider_mode === 'disabled' && (
            <div className="rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 text-xs text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
              {t(
                '短信通道当前已关闭。如需先在后台验证文案和日志记录，建议先切换至「模拟测试模式」。',
                'SMS delivery is currently turned off. Switch to Simulation Mode to verify templates and logs without sending real messages.'
              )}
            </div>
          )}

          {smsDraft.provider_mode === 'dry_run' && (
            <div className="flex items-start gap-2.5 rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-4 py-3 text-xs text-foreground dark:border-zinc-800 dark:bg-zinc-900">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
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

          {(showTelnyxFields || showGatewayFields) && (
            <div
              className="space-y-4 rounded-lg border border-[#E5E2DC] p-4 dark:border-zinc-800"
              data-testid="comms-sms-provider-fields"
            >
              {showGatewayFields && (
                <Alert>
                  <AlertDescription className="text-xs">
                    {t(
                      '当前通道模式为预留接入出口，保存配置后可在后续阶段平滑切换启用。',
                      'This outbound adapter is reserved for upcoming gateway integration; settings saved here will be preserved.'
                    )}
                  </AlertDescription>
                </Alert>
              )}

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

                {/* API Key (masked display, keep if blank, explicit clear) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="comms-sms-api-key">{t('通道密钥', 'Channel Access Key')}</Label>
                    {smsConfig.has_api_key && !smsDraft.clear_api_key && (
                      <Badge
                        variant="success"
                        className="font-mono text-[10px]"
                        data-testid="comms-sms-api-key-masked"
                      >
                        <KeyRound className="mr-1 h-2.5 w-2.5" />
                        {t('已配置', 'Configured')} {smsConfig.api_key_masked ?? '••••'}
                      </Badge>
                    )}
                    {smsDraft.clear_api_key && (
                      <Badge variant="warning" className="text-[10px]">
                        {t('保存后将清除', 'Will clear on save')}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      id="comms-sms-api-key"
                      type="password"
                      autoComplete="new-password"
                      readOnly={!canManage}
                      disabled={smsDraft.clear_api_key}
                      value={smsDraft.api_key_input}
                      placeholder={
                        smsConfig.has_api_key
                          ? t('留空保持原通道密钥不变，输入新密钥可覆盖', 'Leave blank to keep existing key')
                          : t('输入通道密钥（至少 8 位）', 'Enter channel key (min 8 chars)')
                      }
                      onChange={e =>
                        setSmsDraft(prev =>
                          prev
                            ? { ...prev, api_key_input: e.target.value, clear_api_key: false }
                            : prev
                        )
                      }
                      data-testid="comms-sms-api-key-input"
                    />
                    {canManage && smsConfig.has_api_key && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setSmsDraft(prev =>
                            prev
                              ? {
                                  ...prev,
                                  clear_api_key: !prev.clear_api_key,
                                  api_key_input: '',
                                }
                              : prev
                          )
                        }
                        data-testid="comms-sms-clear-api-key-btn"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {smsDraft.clear_api_key ? t('撤销清除', 'Undo') : t('清除', 'Clear')}
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {showTelnyxFields && (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="comms-sms-profile-id">
                        {t('发信配置编号（可选）', 'Messaging Profile ID (Optional)')}
                      </Label>
                      <Input
                        id="comms-sms-profile-id"
                        readOnly={!canManage}
                        value={smsDraft.messaging_profile_id}
                        placeholder={t('在 Telnyx 后台查看对应配置编号', 'Profile ID from Telnyx console')}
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
                          setSmsDraft(prev =>
                            prev ? { ...prev, campaign_id: e.target.value } : prev
                          )
                        }
                        data-testid="comms-sms-campaign-id-input"
                      />
                    </div>
                  </div>

                  <Separator />

                  {/* Callback Verification Toggle & Key */}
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
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor="comms-sms-callback-key">
                            {t('回调校验密钥', 'Callback Verification Key')}
                          </Label>
                          {smsConfig.has_webhook_secret && !smsDraft.clear_webhook_secret && (
                            <Badge variant="success" className="text-[10px]">
                              <CheckCircle2 className="mr-1 h-2.5 w-2.5" />
                              {t('已配置', 'Configured')}
                            </Badge>
                          )}
                          {smsDraft.clear_webhook_secret && (
                            <Badge variant="warning" className="text-[10px]">
                              {t('保存后将清除', 'Will clear on save')}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            id="comms-sms-callback-key"
                            type="password"
                            autoComplete="new-password"
                            readOnly={!canManage}
                            disabled={smsDraft.clear_webhook_secret}
                            value={smsDraft.webhook_secret_input}
                            placeholder={
                              smsConfig.has_webhook_secret
                                ? t('留空保持原回调校验密钥不变', 'Leave blank to keep existing verification key')
                                : t('粘贴 Telnyx 后台提供的回调验签公钥', 'Paste the callback verification public key')
                            }
                            onChange={e =>
                              setSmsDraft(prev =>
                                prev
                                  ? {
                                      ...prev,
                                      webhook_secret_input: e.target.value,
                                      clear_webhook_secret: false,
                                    }
                                  : prev
                              )
                            }
                            data-testid="comms-sms-callback-key-input"
                          />
                          {canManage && smsConfig.has_webhook_secret && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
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
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {smsDraft.clear_webhook_secret ? t('撤销清除', 'Undo') : t('清除', 'Clear')}
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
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
          onViewLogs={onSwitchToLogs}
        />
      )}
    </div>
  )
}
